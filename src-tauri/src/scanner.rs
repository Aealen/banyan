//! 目录扫描：把用户接入的项目文件夹读成一条扁平的相对路径清单。
//!
//! 只读磁盘，不修改任何文件；文件夹结构不落库，每次接入时重新扫描。

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Instant, SystemTime};

use chrono::{DateTime, SecondsFormat, Utc};
use serde::Serialize;
use walkdir::{DirEntry, WalkDir};

/// 单次扫描返回的最大条目数（不含根目录自身）。
pub const MAX_ENTRIES: usize = 2000;

/// 递归深度上限；根目录为第 0 层，最多向下走 12 层。
pub const MAX_DEPTH: usize = 12;

/// 按目录名跳过的噪声目录（大小写不敏感，兼容 Windows）。
pub(crate) const SKIP_DIR_NAMES: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    ".obsidian",
    ".zcode",
    "$RECYCLE.BIN",
    "dist",
];

/// 条目类型，序列化为 `"dir"` / `"file"`。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum EntryKind {
    Dir,
    File,
}

/// 扫描结果中的一个条目。
///
/// `rel_path` 相对扫描根目录，统一用 `/` 分隔；根目录自身不出现在结果里。
#[derive(Debug, Clone, Serialize)]
pub struct Entry {
    pub rel_path: String,
    pub name: String,
    pub kind: EntryKind,
    /// 文件扩展名（小写，不含点）；目录或没有扩展名时为 `null`。
    pub ext: Option<String>,
    /// 文件字节数；目录固定为 0。
    pub size: u64,
    /// 修改时间，RFC 3339 UTC 字符串（如 `2026-12-04T09:30:00Z`）；读取失败时为 `null`。
    pub modified: Option<String>,
}

/// 一次扫描的完整结果。
#[derive(Debug, Clone, Serialize)]
pub struct ScanResult {
    /// 实际扫描的根目录（规范化后的原始路径，保留盘符与目录名大小写）。
    pub root: String,
    pub entries: Vec<Entry>,
    /// 条目数超过 [`MAX_ENTRIES`] 时为 true，表示结果已被截断。
    pub truncated: bool,
    /// 本次扫描耗时（毫秒）。前端据此在状态区提示大目录性能。
    pub elapsed_ms: u64,
}

/// 已知文件清单与新扫描结果的差异（只比较文件，不含目录）。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct ScanDiff {
    /// 新扫描里出现、已知清单里没有的文件 rel_path。
    pub added: Vec<String>,
    /// 已知清单里有、新扫描里没有的文件 rel_path。
    pub removed: Vec<String>,
}

/// 递归扫描 `root`，返回相对路径清单。
///
/// - 跳过 [`SKIP_DIR_NAMES`] 中的目录（含其整棵子树）；
/// - 深度超过 [`MAX_DEPTH`] 的条目不再深入；
/// - 条目超过 [`MAX_ENTRIES`] 时截断，并把 `truncated` 置为 true；
/// - 单个条目读取失败（权限等）会被跳过，不中断整次扫描。
pub fn scan_directory(root: &str) -> Result<ScanResult, String> {
    if root.trim().is_empty() {
        return Err("扫描路径为空".to_string());
    }

    // 计时覆盖遍历、元数据读取与最终排序，前端看到的就是这次扫描的真实代价。
    let started = Instant::now();

    // 规范化到磁盘上的真实路径：保留盘符与目录名的原始大小写，
    // 修掉旧记录里被统一成小写盘符的显示问题。
    let canonical = canonical_root(root);
    let root_path = PathBuf::from(&canonical);
    if !root_path.is_dir() {
        return Err(format!("目录不存在或不是文件夹：{}", root_path.display()));
    }

    let mut entries: Vec<Entry> = Vec::new();
    let mut truncated = false;

    let walker = WalkDir::new(&root_path)
        .max_depth(MAX_DEPTH)
        .follow_links(false)
        .into_iter()
        .filter_entry(|entry| !is_skipped_dir(entry));

    for item in walker {
        // 权限不足、路径失效等错误只影响当前条目，跳过继续。
        let dir_entry = match item {
            Ok(dir_entry) => dir_entry,
            Err(_) => continue,
        };

        // 根目录自身不作为条目返回。
        if dir_entry.depth() == 0 {
            continue;
        }

        // 已经收满上限后还有新条目，说明被截断了。
        if entries.len() >= MAX_ENTRIES {
            truncated = true;
            break;
        }

        entries.push(to_entry(&root_path, &dir_entry));
    }

    // 固定顺序，避免前端每次拿到不同的排列。
    entries.sort_by(|a, b| a.rel_path.cmp(&b.rel_path));

    Ok(ScanResult {
        root: canonical,
        entries,
        truncated,
        elapsed_ms: started.elapsed().as_millis() as u64,
    })
}

/// 把用户给的路径换成磁盘上的真实路径（保留原始大小写），用于展示与持久化。
///
/// `fs::canonicalize` 在 Windows 上会返回 `\\?\` 长路径前缀，这里去掉并把
/// `\\?\UNC\` 还原成 `\\server\share`。路径不存在时原样返回，交给调用方报错。
pub fn canonical_root(root: &str) -> String {
    match Path::new(root).canonicalize() {
        Ok(path) => simplify_windows_path(&path.to_string_lossy()),
        Err(_) => root.trim().to_string(),
    }
}

fn simplify_windows_path(path: &str) -> String {
    if let Some(rest) = path.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = path.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        path.to_string()
    }
}

/// 只对给定 rel_path 取元数据，给监听事件做增量更新用。
///
/// 不递归、不读目录内容；不存在或越界的路径直接跳过（重命名/删除后常见）。
pub fn stat_paths(root: &str, paths: &[String]) -> Vec<Entry> {
    let base = Path::new(root);
    let mut result = Vec::new();
    for rel in paths {
        let rel = rel.replace('\\', "/");
        let trimmed = rel.trim_matches('/');
        if trimmed.is_empty() || trimmed.split('/').any(|part| part == "..") {
            continue;
        }
        // 只接受相对路径；避免 "C:/..." 之类绝对路径通过 join 逃出根目录。
        if Path::new(trimmed).is_absolute() || trimmed.contains(':') {
            continue;
        }
        let absolute = base.join(trimmed);
        let Ok(metadata) = fs::metadata(&absolute) else {
            continue;
        };
        let is_dir = metadata.is_dir();
        if !is_dir && !metadata.is_file() {
            continue;
        }
        let name = trimmed.rsplit('/').next().unwrap_or(trimmed).to_string();
        let ext = if is_dir {
            None
        } else {
            absolute
                .extension()
                .and_then(|value| value.to_str())
                .map(|value| value.to_ascii_lowercase())
        };
        result.push(Entry {
            rel_path: trimmed.to_string(),
            name,
            kind: if is_dir { EntryKind::Dir } else { EntryKind::File },
            ext,
            size: if is_dir { 0 } else { metadata.len() },
            modified: metadata.modified().ok().map(system_time_to_iso),
        });
    }
    result.sort_by(|a, b| a.rel_path.cmp(&b.rel_path));
    result
}

/// 对账：已知文件清单（前端当前持有的 rel_path）vs 新扫描结果。
///
/// 只比较文件；目录增删由前端按扫描结果整体重建。
pub fn diff_file_paths(known: &[String], entries: &[Entry]) -> ScanDiff {
    let known: std::collections::HashSet<&str> =
        known.iter().map(|path| path.as_str()).collect();
    let current: std::collections::HashSet<&str> = entries
        .iter()
        .filter(|entry| entry.kind == EntryKind::File)
        .map(|entry| entry.rel_path.as_str())
        .collect();

    let mut added: Vec<String> = current
        .iter()
        .filter(|path| !known.contains(**path))
        .map(|path| (*path).to_string())
        .collect();
    let mut removed: Vec<String> = known
        .iter()
        .filter(|path| !current.contains(**path))
        .map(|path| (*path).to_string())
        .collect();
    added.sort();
    removed.sort();
    ScanDiff { added, removed }
}

fn is_skipped_dir(entry: &DirEntry) -> bool {
    // 用户选中的根目录即使叫 dist 也要扫，只跳过它下面的噪声目录。
    if entry.depth() == 0 || !entry.file_type().is_dir() {
        return false;
    }
    let name = entry.file_name().to_string_lossy();
    SKIP_DIR_NAMES
        .iter()
        .any(|skip| name.eq_ignore_ascii_case(skip))
}

fn to_entry(root: &Path, entry: &DirEntry) -> Entry {
    let path = entry.path();
    let is_dir = entry.file_type().is_dir();
    let metadata = entry.metadata().ok();

    let size = if is_dir {
        0
    } else {
        metadata.as_ref().map(|meta| meta.len()).unwrap_or(0)
    };
    let modified = metadata
        .and_then(|meta| meta.modified().ok())
        .map(system_time_to_iso);
    let ext = if is_dir {
        None
    } else {
        path.extension()
            .and_then(|ext| ext.to_str())
            .map(|ext| ext.to_ascii_lowercase())
    };

    Entry {
        rel_path: relative_slash_path(root, path),
        name: entry.file_name().to_string_lossy().into_owned(),
        kind: if is_dir { EntryKind::Dir } else { EntryKind::File },
        ext,
        size,
        modified,
    }
}

/// 生成 `a/b/c` 形式的相对路径，屏蔽 Windows 的 `\` 分隔符。
fn relative_slash_path(root: &Path, path: &Path) -> String {
    let relative = path.strip_prefix(root).unwrap_or(path);
    let parts: Vec<String> = relative
        .components()
        .map(|component| component.as_os_str().to_string_lossy().into_owned())
        .collect();
    parts.join("/")
}

fn system_time_to_iso(time: SystemTime) -> String {
    let datetime: DateTime<Utc> = time.into();
    datetime.to_rfc3339_opts(SecondsFormat::Secs, true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::time::{Duration, Instant};

    /// 在系统临时目录下建一个独立测试目录，调用方负责清理。
    fn temp_root(tag: &str) -> PathBuf {
        let unique = format!(
            "banyan-scanner-{tag}-{}-{}",
            std::process::id(),
            Utc::now().timestamp_nanos_opt().unwrap_or(0)
        );
        let dir = std::env::temp_dir().join(unique);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn skips_noise_dirs_and_uses_slash_paths() {
        let root = temp_root("skip");
        fs::write(root.join("a.txt"), "hello").unwrap();
        fs::create_dir_all(root.join("sub")).unwrap();
        fs::write(root.join("sub").join("b.md"), "# b").unwrap();
        for noise in ["node_modules", ".git", "dist", "target"] {
            fs::create_dir_all(root.join(noise)).unwrap();
            fs::write(root.join(noise).join("junk.bin"), "x").unwrap();
        }

        let result = scan_directory(root.to_str().unwrap()).unwrap();

        let rel_paths: Vec<&str> = result
            .entries
            .iter()
            .map(|entry| entry.rel_path.as_str())
            .collect();
        assert!(rel_paths.contains(&"a.txt"), "缺少 a.txt: {rel_paths:?}");
        assert!(rel_paths.contains(&"sub/b.md"), "缺少 sub/b.md: {rel_paths:?}");
        assert!(rel_paths.contains(&"sub"), "缺少 sub 目录: {rel_paths:?}");
        assert!(
            rel_paths.iter().all(|path| !path.starts_with("node_modules")
                && !path.starts_with(".git")
                && !path.starts_with("dist")
                && !path.starts_with("target")),
            "噪声目录未被跳过: {rel_paths:?}"
        );
        assert!(!result.truncated);
        assert!(result.root.contains("banyan-scanner-skip"));

        let file = result
            .entries
            .iter()
            .find(|entry| entry.rel_path == "a.txt")
            .unwrap();
        assert_eq!(file.kind, EntryKind::File);
        assert_eq!(file.ext.as_deref(), Some("txt"));
        assert_eq!(file.size, 5);
        assert!(file.modified.as_deref().unwrap().ends_with('Z'));

        let dir = result
            .entries
            .iter()
            .find(|entry| entry.rel_path == "sub")
            .unwrap();
        assert_eq!(dir.kind, EntryKind::Dir);
        assert_eq!(dir.size, 0);
        assert_eq!(dir.ext, None);

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn respects_depth_limit() {
        let root = temp_root("depth");
        // 建 14 层目录，最后一层超出 MAX_DEPTH。
        let mut current = root.clone();
        for level in 1..=14 {
            current = current.join(format!("d{level}"));
            fs::create_dir_all(&current).unwrap();
        }
        assert_eq!(MAX_DEPTH, 12);

        let result = scan_directory(root.to_str().unwrap()).unwrap();
        let rel_paths: Vec<&str> = result
            .entries
            .iter()
            .map(|entry| entry.rel_path.as_str())
            .collect();

        assert!(rel_paths.contains(&"d1/d2/d3"), "浅层目录缺失: {rel_paths:?}");
        assert!(rel_paths.iter().any(|path| path == &"d1/d2/d3/d4/d5/d6/d7/d8/d9/d10/d11/d12"));
        assert!(
            rel_paths.iter().all(|path| !path.contains("d13")),
            "超过深度上限的条目不应出现: {rel_paths:?}"
        );

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn truncates_at_max_entries() {
        let root = temp_root("truncate");
        for index in 0..(MAX_ENTRIES + 1) {
            fs::write(root.join(format!("f{index:04}.txt")), "x").unwrap();
        }

        let result = scan_directory(root.to_str().unwrap()).unwrap();

        assert_eq!(result.entries.len(), MAX_ENTRIES);
        assert!(result.truncated);

        fs::remove_dir_all(&root).ok();
    }

    /// 深层目录性能：5 层、每个目录 3 个子目录（共 363 个目录），
    /// 每个目录放 1 个文件（共 363 个文件、726 个条目），要求 3 秒内扫完。
    #[test]
    fn scans_deep_directory_tree_within_budget() {
        const LEVELS: usize = 5;
        const BRANCHES: usize = 3;
        const EXPECTED_DIRS: usize = 3 + 9 + 27 + 81 + 243;

        let root = temp_root("perf");
        let mut parents = vec![root.clone()];

        for level in 1..=LEVELS {
            let mut next = Vec::new();
            for parent in &parents {
                for branch in 0..BRANCHES {
                    let dir = parent.join(format!("level{level}_{branch}"));
                    fs::create_dir_all(&dir).unwrap();
                    fs::write(dir.join("f.txt"), "x").unwrap();
                    next.push(dir);
                }
            }
            parents = next;
        }

        let started = Instant::now();
        let result = scan_directory(root.to_str().unwrap()).unwrap();
        let elapsed = started.elapsed();

        assert!(
            elapsed < Duration::from_secs(3),
            "扫描 {EXPECTED_DIRS} 个目录 / {EXPECTED_DIRS} 个文件耗时 {elapsed:?}，超过 3 秒"
        );
        println!(
            "深层目录扫描：{EXPECTED_DIRS} 个目录 / {EXPECTED_DIRS} 个文件（{} 个条目），耗时 {elapsed:?}",
            result.entries.len()
        );
        assert!(!result.truncated);
        assert_eq!(
            result.entries.len(),
            EXPECTED_DIRS + EXPECTED_DIRS,
            "条目总数应为目录 + 文件各 {EXPECTED_DIRS} 个"
        );
        assert_eq!(
            result
                .entries
                .iter()
                .filter(|entry| entry.kind == EntryKind::Dir)
                .count(),
            EXPECTED_DIRS
        );
        assert_eq!(
            result
                .entries
                .iter()
                .filter(|entry| entry.kind == EntryKind::File)
                .count(),
            EXPECTED_DIRS
        );
        assert!(
            result
                .entries
                .iter()
                .all(|entry| !entry.rel_path.contains('\\')),
            "rel_path 不应包含反斜杠"
        );

        let deepest_path = "level1_0/level2_0/level3_0/level4_0/level5_0/f.txt";
        let deepest = result
            .entries
            .iter()
            .find(|entry| entry.rel_path == deepest_path)
            .unwrap_or_else(|| panic!("缺少深层文件 {deepest_path}"));
        assert_eq!(deepest.kind, EntryKind::File);
        assert_eq!(deepest.name, "f.txt");
        assert_eq!(deepest.ext.as_deref(), Some("txt"));
        assert_eq!(deepest.rel_path, deepest_path);

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn stat_paths_reports_only_existing_entries() {
        let root = temp_root("stat");
        fs::create_dir_all(root.join("sub")).unwrap();
        fs::write(root.join("sub").join("b.md"), "hello").unwrap();

        let entries = stat_paths(
            root.to_str().unwrap(),
            &[
                "sub".to_string(),
                "sub/b.md".to_string(),
                "gone.txt".to_string(),
                "../escape.txt".to_string(),
                "C:/Windows/system32".to_string(),
            ],
        );

        let paths: Vec<&str> = entries.iter().map(|entry| entry.rel_path.as_str()).collect();
        assert_eq!(paths, vec!["sub", "sub/b.md"]);
        let dir = &entries[0];
        assert_eq!(dir.kind, EntryKind::Dir);
        assert_eq!(dir.size, 0);
        let file = &entries[1];
        assert_eq!(file.kind, EntryKind::File);
        assert_eq!(file.size, 5);
        assert_eq!(file.ext.as_deref(), Some("md"));

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn diff_file_paths_reports_added_and_removed_files_only() {
        let root = temp_root("diff");
        fs::write(root.join("keep.txt"), "k").unwrap();
        fs::write(root.join("fresh.txt"), "f").unwrap();
        fs::create_dir_all(root.join("empty")).unwrap();

        let scan = scan_directory(root.to_str().unwrap()).unwrap();
        let diff = diff_file_paths(
            &["keep.txt".to_string(), "gone.txt".to_string()],
            &scan.entries,
        );

        assert_eq!(diff.added, vec!["fresh.txt".to_string()]);
        assert_eq!(diff.removed, vec!["gone.txt".to_string()]);
        // 目录不参与对账。
        assert!(diff.added.iter().all(|path| path != "empty"));

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn canonical_root_keeps_existing_path() {
        let root = temp_root("canonical");
        let text = canonical_root(root.to_str().unwrap());
        assert!(Path::new(&text).is_dir(), "规范化结果应指向真实目录: {text}");
        assert!(!text.starts_with(r"\\?\"), "不应保留长路径前缀: {text}");
        assert!(
            text.to_lowercase().contains("banyan-scanner-canonical"),
            "规范化结果应保留测试目录名: {text}"
        );

        // 不存在的路径原样返回，由调用方负责报错。
        let missing = canonical_root("definitely-not-exists/banyan");
        assert_eq!(missing, "definitely-not-exists/banyan");

        fs::remove_dir_all(&root).ok();
    }

    /// 外部压测目录：默认忽略，需显式指定目录后手动运行：
    ///
    /// ```text
    /// BANYAN_BENCH_ROOT=D:/tmp/banyan-perf \
    ///   cargo test --manifest-path src-tauri/Cargo.toml bench_scan_external_directory \
    ///   -- --ignored --nocapture
    /// ```
    ///
    /// 不设环境变量时直接返回，避免 `--ignored` 批量跑时误报失败。
    #[test]
    #[ignore = "性能压测：需要 BANYAN_BENCH_ROOT 指向外部目录"]
    fn bench_scan_external_directory() {
        let Ok(root) = std::env::var("BANYAN_BENCH_ROOT") else {
            println!("跳过：未设置 BANYAN_BENCH_ROOT");
            return;
        };
        let result = scan_directory(&root).expect("扫描外部压测目录失败");
        let files = result
            .entries
            .iter()
            .filter(|entry| entry.kind == EntryKind::File)
            .count();
        let dirs = result.entries.len() - files;
        println!(
            "BENCH root={} entries={} files={} dirs={} elapsed_ms={} truncated={}",
            result.root,
            result.entries.len(),
            files,
            dirs,
            result.elapsed_ms,
            result.truncated
        );
        assert!(result.elapsed_ms <= 10_000, "扫描耗时异常");
    }
}
