//! 文件预览读取：只读、限量、只允许访问当前项目根目录内的文件。
//!
//! 前端不会拿到任意路径的读权限：`read_file_base64` / `read_text_preview`
//! 都先确认目标文件位于最近一次扫描/对账的项目根之下，再做截断读取。
//! 上限固定为 20 MB，超出部分不读，结果里把 `truncated` 置为 true。

use std::fs::{self, File};
use std::io::{Read, Take};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use serde::Serialize;

/// 单个预览文件允许读取的最大字节数（20 MB）。
pub const MAX_PREVIEW_BYTES: u64 = 20 * 1024 * 1024;

/// 当前项目根目录；由 `scan_directory` / `reconcile_directory` 更新。
///
/// 预览命令只接受这个根目录内部的绝对路径，避免前端借预览接口读取任意文件。
#[derive(Default)]
pub struct ProjectRootState(pub Mutex<Option<PathBuf>>);

/// `read_file_base64` 的返回：MIME 类型、base64 内容与是否被截断。
#[derive(Debug, Clone, Serialize)]
pub struct Base64Payload {
    pub mime: String,
    pub base64: String,
    pub truncated: bool,
}

/// 记住本次打开的项目根目录（取文件系统规范化后的绝对路径）。
pub fn remember_root(state: &ProjectRootState, root: &str) -> Result<(), String> {
    let canonical = Path::new(root)
        .canonicalize()
        .map_err(|err| format!("无法解析项目根目录「{root}」：{err}"))?;
    let mut slot = state
        .0
        .lock()
        .map_err(|_| "项目根状态异常（锁中毒）".to_string())?;
    *slot = Some(canonical);
    Ok(())
}

/// 取出已记住的项目根；还没打开项目时报错。
fn current_root(state: &ProjectRootState) -> Result<PathBuf, String> {
    let slot = state
        .0
        .lock()
        .map_err(|_| "项目根状态异常（锁中毒）".to_string())?;
    slot.clone()
        .ok_or_else(|| "尚未打开项目目录，无法操作文件。".to_string())
}

/// 把请求路径解析成根目录内的规范文件路径；越界、缺失、非文件都拒绝。
fn resolve_in_root(state: &ProjectRootState, path: &str) -> Result<PathBuf, String> {
    let root = current_root(state)?;

    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("预览路径为空。".to_string());
    }

    let candidate = Path::new(trimmed);
    if !candidate.is_absolute() {
        return Err(format!("预览路径必须是绝对路径：{trimmed}"));
    }

    // canonicalize 同时展开 `..` 与符号链接，越界判断才可靠。
    let canonical = candidate
        .canonicalize()
        .map_err(|_| format!("文件不存在或无法访问：{trimmed}"))?;

    if !canonical.starts_with(&root) {
        return Err("拒绝访问项目目录之外的文件。".to_string());
    }
    if !canonical.is_file() {
        return Err(format!("目标不是文件：{trimmed}"));
    }
    Ok(canonical)
}

/// 把请求路径解析成根目录内的规范目录路径；越界、缺失、非目录都拒绝。
///
/// 新建条目前用它收敛目标目录，保证不会写到项目根之外。
pub fn resolve_dir_in_root(state: &ProjectRootState, path: &str) -> Result<PathBuf, String> {
    let root = current_root(state)?;

    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("目标目录为空。".to_string());
    }

    let candidate = Path::new(trimmed);
    if !candidate.is_absolute() {
        return Err(format!("目标目录必须是绝对路径：{trimmed}"));
    }

    let canonical = candidate
        .canonicalize()
        .map_err(|_| format!("目录不存在或无法访问：{trimmed}"))?;

    if !canonical.starts_with(&root) {
        return Err("拒绝在项目目录之外新建条目。".to_string());
    }
    if !canonical.is_dir() {
        return Err(format!("目标不是目录：{trimmed}"));
    }
    Ok(canonical)
}

/// 读取文件前 `limit` 字节；`limit` 会被夹在 1 字节到 20 MB 之间。
fn read_head(path: &Path, max_bytes: u64) -> Result<(Vec<u8>, bool), String> {
    let limit = max_bytes.clamp(1, MAX_PREVIEW_BYTES);
    let metadata = fs::metadata(path)
        .map_err(|err| format!("读取文件信息失败（{}）：{err}", path.display()))?;
    let total = metadata.len();

    let file =
        File::open(path).map_err(|err| format!("打开文件失败（{}）：{err}", path.display()))?;
    let mut reader: Take<File> = file.take(limit);
    let mut buffer = Vec::with_capacity(limit.min(total) as usize);
    reader
        .read_to_end(&mut buffer)
        .map_err(|err| format!("读取文件失败（{}）：{err}", path.display()))?;

    let truncated = total > buffer.len() as u64;
    Ok((buffer, truncated))
}

/// 按扩展名推断 MIME；未知类型退回 `application/octet-stream`。
pub fn mime_for(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        "pdf" => "application/pdf",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "xls" => "application/vnd.ms-excel",
        "csv" => "text/csv",
        "txt" | "log" | "md" | "markdown" => "text/plain",
        "json" => "application/json",
        "html" | "htm" => "text/html",
        "xml" => "application/xml",
        _ => "application/octet-stream",
    }
}

/// 读取文件内容并编码为 base64；超过上限时只返回前 20 MB。
pub fn read_base64(
    state: &ProjectRootState,
    path: &str,
    max_bytes: u64,
) -> Result<Base64Payload, String> {
    let file = resolve_in_root(state, path)?;
    let (bytes, truncated) = read_head(&file, max_bytes)?;
    Ok(Base64Payload {
        mime: mime_for(&file).to_string(),
        base64: BASE64.encode(bytes),
        truncated,
    })
}

/// 读取文本前 `max_bytes` 字节；非法 UTF-8 用替换字符兜底，并去掉 BOM。
pub fn read_text(
    state: &ProjectRootState,
    path: &str,
    max_bytes: u64,
) -> Result<String, String> {
    let file = resolve_in_root(state, path)?;
    let (bytes, _) = read_head(&file, max_bytes)?;
    let text = String::from_utf8_lossy(&bytes);
    Ok(text
        .strip_prefix('\u{feff}')
        .unwrap_or(text.as_ref())
        .to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Utc;

    fn temp_dir(tag: &str) -> PathBuf {
        let unique = format!(
            "banyan-preview-{tag}-{}-{}",
            std::process::id(),
            Utc::now().timestamp_nanos_opt().unwrap_or(0)
        );
        let dir = std::env::temp_dir().join(unique);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn state_for(root: &Path) -> ProjectRootState {
        let state = ProjectRootState::default();
        remember_root(&state, &root.to_string_lossy()).unwrap();
        state
    }

    #[test]
    fn reads_file_inside_root_with_mime_and_truncation() {
        let dir = temp_dir("inside");
        let file = dir.join("note.txt");
        fs::write(&file, "hello world").unwrap();
        let state = state_for(&dir);

        let payload = read_base64(&state, &file.to_string_lossy(), 5).unwrap();
        assert_eq!(payload.mime, "text/plain");
        assert!(payload.truncated);
        assert_eq!(
            BASE64.decode(&payload.base64).unwrap(),
            b"hello".to_vec()
        );

        let full = read_base64(&state, &file.to_string_lossy(), 1024).unwrap();
        assert!(!full.truncated);
        assert_eq!(BASE64.decode(&full.base64).unwrap(), b"hello world".to_vec());

        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn rejects_paths_outside_root_and_relative_paths() {
        let root = temp_dir("root");
        let outside = temp_dir("outside");
        let secret = outside.join("secret.txt");
        fs::write(&secret, "top secret").unwrap();
        let state = state_for(&root);

        let outside_err = read_base64(&state, &secret.to_string_lossy(), 1024).unwrap_err();
        assert!(outside_err.contains("项目目录之外"), "{outside_err}");

        let relative_err = read_text(&state, "README.md", 1024).unwrap_err();
        assert!(relative_err.contains("绝对路径"), "{relative_err}");

        fs::remove_dir_all(&root).ok();
        fs::remove_dir_all(&outside).ok();
    }

    #[test]
    fn errors_without_project_root() {
        let state = ProjectRootState::default();
        let err = read_text(&state, "C:/whatever.txt", 1024).unwrap_err();
        assert!(err.contains("尚未打开项目目录"), "{err}");
    }

    #[test]
    fn text_preview_strips_bom_and_limits_bytes() {
        let dir = temp_dir("text");
        let file = dir.join("note.md");
        fs::write(&file, "\u{feff}# 标题\n正文").unwrap();
        let state = state_for(&dir);

        let text = read_text(&state, &file.to_string_lossy(), 5).unwrap();
        assert_eq!(text, "# ");

        let full = read_text(&state, &file.to_string_lossy(), 1024).unwrap();
        assert!(full.starts_with("# 标题"));

        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn mime_lookup_by_extension() {
        assert_eq!(mime_for(Path::new("a.PNG")), "image/png");
        assert_eq!(mime_for(Path::new("a.pdf")), "application/pdf");
        assert_eq!(
            mime_for(Path::new("a.docx")),
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        );
        assert_eq!(mime_for(Path::new("a.zip")), "application/octet-stream");
    }

    /// 新建条目前的目标目录校验：只放行项目根内的既有目录。
    #[test]
    fn resolves_directory_only_inside_root() {
        let root = temp_dir("dir-root");
        let sub = root.join("资料");
        fs::create_dir_all(&sub).unwrap();
        let state = state_for(&root);

        let resolved = resolve_dir_in_root(&state, &sub.to_string_lossy()).unwrap();
        assert!(resolved.is_dir());
        assert!(resolved.starts_with(root.canonicalize().unwrap()));

        // 根之外的目录
        assert!(resolve_dir_in_root(&state, &std::env::temp_dir().to_string_lossy()).is_err());
        // 不存在的目录
        let missing = root.join("不存在");
        assert!(resolve_dir_in_root(&state, &missing.to_string_lossy()).is_err());
        // 文件不是目录
        let file = root.join("a.txt");
        fs::write(&file, b"x").unwrap();
        assert!(resolve_dir_in_root(&state, &file.to_string_lossy()).is_err());

        fs::remove_dir_all(&root).ok();
    }
}
