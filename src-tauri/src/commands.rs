//! Tauri 命令层：前端只通过这里访问磁盘、系统程序与 SQLite。

use std::fs;
use std::path::{Path, PathBuf};

use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

use crate::creator;
use crate::preview::{self, Base64Payload, ProjectRootState};
use crate::scanner::{self, Entry, ScanDiff, ScanResult};
use crate::store::{self, DbState, ProjectState};
use crate::watch::{self, WatcherState};

/// 扫描目录，返回相对路径清单；超过上限时 `truncated` 为 true。
///
/// 扫描的同时记住项目根，供预览命令做越界校验。
#[tauri::command]
pub async fn scan_directory(
    path: String,
    preview_root: State<'_, ProjectRootState>,
) -> Result<ScanResult, String> {
    let result = scanner::scan_directory(&path)?;
    preview::remember_root(&preview_root, &result.root)?;
    Ok(result)
}

/// 对账：重新扫描目录，并与前端当前持有的文件清单比对。
#[derive(Debug, Clone, serde::Serialize)]
pub struct ReconcileResult {
    /// 扫描返回的规范根路径（保留盘符与目录名大小写）。
    pub root: String,
    pub entries: Vec<Entry>,
    pub added: Vec<String>,
    pub removed: Vec<String>,
    pub truncated: bool,
    /// 本次扫描耗时（毫秒），与 `scan_directory` 同口径。
    pub elapsed_ms: u64,
}

#[tauri::command]
pub async fn reconcile_directory(
    root: String,
    known: Vec<String>,
    preview_root: State<'_, ProjectRootState>,
) -> Result<ReconcileResult, String> {
    let scan = scanner::scan_directory(&root)?;
    preview::remember_root(&preview_root, &scan.root)?;
    let ScanDiff { added, removed } = scanner::diff_file_paths(&known, &scan.entries);
    Ok(ReconcileResult {
        root: scan.root,
        entries: scan.entries,
        added,
        removed,
        truncated: scan.truncated,
        elapsed_ms: scan.elapsed_ms,
    })
}

/// 只对给定 rel_path 取元数据，供监听事件做增量更新。
#[tauri::command]
pub fn stat_paths(root: String, paths: Vec<String>) -> Result<Vec<Entry>, String> {
    if root.trim().is_empty() {
        return Err("扫描路径为空".to_string());
    }
    Ok(scanner::stat_paths(&root, &paths))
}

/// 读取文件内容并返回 base64；只允许当前项目根内的文件，最多 20 MB。
#[tauri::command]
pub fn read_file_base64(
    path: String,
    max_bytes: u64,
    preview_root: State<'_, ProjectRootState>,
) -> Result<Base64Payload, String> {
    preview::read_base64(&preview_root, &path, max_bytes)
}

/// 读取文本文件前 `max_bytes` 字节；同样只允许当前项目根内的文件。
#[tauri::command]
pub fn read_text_preview(
    path: String,
    max_bytes: u64,
    preview_root: State<'_, ProjectRootState>,
) -> Result<String, String> {
    preview::read_text(&preview_root, &path, max_bytes)
}

/// 开始监听一个目录（递归）；再次调用会先停掉旧监听。
#[tauri::command]
pub fn watch_directory(
    path: String,
    app: AppHandle,
    state: State<'_, WatcherState>,
) -> Result<(), String> {
    watch::start_watch(app, &path, &state)
}

/// 停止当前目录监听；没有监听时是空操作。
#[tauri::command]
pub fn unwatch_directory(state: State<'_, WatcherState>) -> Result<(), String> {
    watch::stop_watch(&state);
    Ok(())
}

/// 按项目 id 读取整体状态；没有记录时返回 null。
#[tauri::command]
pub fn load_state(
    project_id: String,
    state: State<'_, DbState>,
) -> Result<Option<ProjectState>, String> {
    let conn = state
        .conn
        .lock()
        .map_err(|_| "数据库连接状态异常（锁中毒）".to_string())?;
    store::load_state(&conn, &project_id)
}

/// 保存（upsert）项目整体状态。
#[tauri::command]
pub fn save_state(
    project_id: String,
    root_path: String,
    name: String,
    state_json: String,
    state: State<'_, DbState>,
) -> Result<ProjectState, String> {
    let mut conn = state
        .conn
        .lock()
        .map_err(|_| "数据库连接状态异常（锁中毒）".to_string())?;
    store::save_state(&mut conn, &project_id, &root_path, &name, &state_json)
}

/// 弹出系统目录选择框；用户取消时返回 null。
///
/// 使用异步命令 + blocking_pick_folder：Tauri 的异步命令运行在运行时线程，
/// 不会阻塞主线程（插件文档明确 blocking API 不能在主线程调用）。
#[tauri::command]
pub async fn pick_directory(app: AppHandle) -> Result<Option<String>, String> {
    let picked = app.dialog().file().blocking_pick_folder();

    let path = picked
        .and_then(|file_path| {
            // simplified() 去掉 Windows 上 \\?\ 前缀，前端拿到的路径更干净。
            file_path.simplified().into_path().ok()
        })
        .map(|path_buf| path_buf.to_string_lossy().into_owned());

    Ok(path)
}

/// 用系统默认程序打开文件或文件夹。
#[tauri::command]
pub fn open_in_system(path: String, app: AppHandle) -> Result<(), String> {
    if path.trim().is_empty() {
        return Err("打开路径为空".to_string());
    }
    if !Path::new(&path).exists() {
        return Err(format!("路径不存在：{path}"));
    }

    app.opener()
        .open_path(path, None::<&str>)
        .map_err(|err| format!("调用系统程序打开失败：{err}"))
}

/// 在项目目录内新建空文件或文件夹，返回创建后的绝对路径。
///
/// `dir` 是目标目录的绝对路径，先用 `resolve_dir_in_root` 收敛到项目根内；
/// `name` 只是名字，不能带路径分隔符；同名时追加全角序号，不覆盖已有内容。
#[tauri::command]
pub fn create_entry(
    dir: String,
    name: String,
    kind: String,
    preview_root: State<'_, ProjectRootState>,
) -> Result<String, String> {
    let parent = preview::resolve_dir_in_root(&preview_root, &dir)?;
    let entry_kind = creator::EntryKind::parse(&kind)?;
    let created = creator::create(&parent, &name, entry_kind)?;
    Ok(created.to_string_lossy().into_owned())
}

/// 把源文件复制到它所在的目录，返回新文件的绝对路径。
///
/// `new_file_name` 只是文件名（不能带目录）。同目录已有同名文件时，在扩展名
/// 之前追加全角括号序号：`方案.docx` → `方案（2）.docx` → `方案（3）.docx`。
/// 标注 async：文件复制放到运行时线程，避免大文件阻塞界面。
#[tauri::command(async)]
pub fn duplicate_file(source_path: String, new_file_name: String) -> Result<String, String> {
    let source = Path::new(&source_path);
    let target = copy_to_unique_name(source, &new_file_name)?;
    Ok(target.to_string_lossy().into_owned())
}

/// `duplicate_file` 的实现主体；独立出来便于单元测试。
fn copy_to_unique_name(source: &Path, new_file_name: &str) -> Result<PathBuf, String> {
    let name = new_file_name.trim();
    if source.as_os_str().is_empty() {
        return Err("源文件路径为空".to_string());
    }
    if !source.is_absolute() {
        return Err(format!("源文件路径必须是绝对路径：{}", source.display()));
    }
    if !source.is_file() {
        return Err(format!("源文件不存在或不是文件：{}", source.display()));
    }
    if name.is_empty() {
        return Err("新文件名称为空".to_string());
    }
    if name == "." || name == ".." || name.contains('/') || name.contains('\\') {
        return Err(format!("新文件名不合法：{new_file_name}"));
    }
    // Windows 文件名不允许这些字符；前端也会清洗，这里兜底防止直接 invoke。
    if name
        .chars()
        .any(|ch| ch.is_control() || matches!(ch, '<' | '>' | ':' | '"' | '|' | '?' | '*'))
        || name.ends_with('.')
        || name.ends_with(' ')
    {
        return Err(format!("新文件名不合法：{new_file_name}"));
    }

    let parent = source
        .parent()
        .ok_or_else(|| format!("无法定位源文件所在目录：{}", source.display()))?;
    let target = unique_destination(parent, name);

    fs::copy(source, &target).map_err(|err| {
        format!(
            "复制文件失败（{} → {}）：{err}",
            source.display(),
            target.display()
        )
    })?;

    Ok(target)
}

/// 在 `dir` 下找一个不冲突的文件名：`stem（2）ext`、`stem（3）ext` …
fn unique_destination(dir: &Path, name: &str) -> PathBuf {
    let direct = dir.join(name);
    if !direct.exists() {
        return direct;
    }

    let (stem, ext) = split_file_name(name);
    let mut suffix = 2;
    loop {
        let candidate = dir.join(format!("{stem}（{suffix}）{ext}"));
        if !candidate.exists() {
            return candidate;
        }
        suffix += 1;
    }
}

/// 拆成（主名, 带点的扩展名）；隐藏文件如 `.gitignore` 整体视为主名。
fn split_file_name(name: &str) -> (&str, &str) {
    match name.rfind('.') {
        Some(index) if index > 0 => (&name[..index], &name[index..]),
        _ => (name, ""),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Utc;

    fn temp_dir(tag: &str) -> PathBuf {
        let unique = format!(
            "banyan-commands-{tag}-{}-{}",
            std::process::id(),
            Utc::now().timestamp_nanos_opt().unwrap_or(0)
        );
        let dir = std::env::temp_dir().join(unique);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn copies_file_into_source_directory() {
        let dir = temp_dir("copy");
        let source = dir.join("方案.docx");
        fs::write(&source, b"hello").unwrap();

        let copied = copy_to_unique_name(&source, "方案_初稿.docx").unwrap();

        assert_eq!(copied.parent().unwrap(), dir);
        assert_eq!(copied.file_name().unwrap(), "方案_初稿.docx");
        assert_eq!(fs::read(&copied).unwrap(), b"hello");
        // 源文件保持不变。
        assert_eq!(fs::read(&source).unwrap(), b"hello");

        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn appends_incrementing_suffix_before_extension() {
        let dir = temp_dir("suffix");
        let source = dir.join("方案.docx");
        fs::write(&source, b"x").unwrap();
        fs::write(dir.join("方案_初稿.docx"), b"existing").unwrap();

        let second = copy_to_unique_name(&source, "方案_初稿.docx").unwrap();
        assert_eq!(second.file_name().unwrap(), "方案_初稿（2）.docx");

        let third = copy_to_unique_name(&source, "方案_初稿.docx").unwrap();
        assert_eq!(third.file_name().unwrap(), "方案_初稿（3）.docx");

        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn rejects_missing_source_and_bad_names() {
        let dir = temp_dir("invalid");
        let source = dir.join("a.txt");
        fs::write(&source, b"x").unwrap();

        assert!(copy_to_unique_name(&dir.join("missing.txt"), "b.txt").is_err());
        assert!(copy_to_unique_name(Path::new("relative.txt"), "b.txt").is_err());
        assert!(copy_to_unique_name(&source, "   ").is_err());
        assert!(copy_to_unique_name(&source, "../b.txt").is_err());
        assert!(copy_to_unique_name(&source, "sub/b.txt").is_err());
        assert!(copy_to_unique_name(&source, "b?.txt").is_err());

        fs::remove_dir_all(&dir).ok();
    }
}
