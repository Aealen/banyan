//! 在项目目录内新建空文件或文件夹（画布右键「新建文件 / 新建文件夹」）。
//!
//! 定位只做“在已存在的目录下建一个条目”：目录本身是否在项目根内，由调用方
//! 先用 `preview::resolve_dir_in_root` 收敛，这里不再判断越界。

use std::fs::{self, File};
use std::path::{Path, PathBuf};

/// 新建条目的类型。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EntryKind {
    File,
    Folder,
}

impl EntryKind {
    /// 前端传来的类型字符串；未知值直接报错，不猜默认。
    pub fn parse(value: &str) -> Result<Self, String> {
        match value.trim() {
            "file" => Ok(Self::File),
            "folder" => Ok(Self::Folder),
            other => Err(format!("不支持的条目类型：{other}")),
        }
    }
}

/// 创建条目并返回最终路径；同名时追加全角序号，不覆盖已有内容。
pub fn create(dir: &Path, name: &str, kind: EntryKind) -> Result<PathBuf, String> {
    if !dir.is_dir() {
        return Err(format!("目标目录不存在：{}", dir.display()));
    }
    let name = normalize_name(name, kind)?;
    let target = unique_path(dir, &name, kind);

    match kind {
        EntryKind::File => File::create(&target)
            .map(|_| ())
            .map_err(|err| format!("新建文件失败（{}）：{err}", target.display()))?,
        EntryKind::Folder => fs::create_dir(&target)
            .map_err(|err| format!("新建文件夹失败（{}）：{err}", target.display()))?,
    }
    Ok(target)
}

/// 去掉首尾空白并校验；文件没写扩展名时补 `.txt`，建出来才是能直接打开的文件。
fn normalize_name(name: &str, kind: EntryKind) -> Result<String, String> {
    let trimmed = name.trim();
    validate_name(trimmed)?;
    if kind == EntryKind::File && !trimmed.contains('.') {
        return Ok(format!("{trimmed}.txt"));
    }
    Ok(trimmed.to_string())
}

/// 名称校验：只允许纯名字，不允许路径分隔符、Windows 保留字符与尾随点/空格。
fn validate_name(name: &str) -> Result<(), String> {
    if name.is_empty() {
        return Err("名称不能为空。".to_string());
    }
    if name == "." || name == ".." || name.contains('/') || name.contains('\\') {
        return Err(format!("名称不能包含路径分隔符：{name}"));
    }
    if name
        .chars()
        .any(|ch| ch.is_control() || matches!(ch, '<' | '>' | ':' | '"' | '|' | '?' | '*'))
        || name.ends_with('.')
        || name.ends_with(' ')
    {
        return Err(format!("名称包含不允许的字符：{name}"));
    }
    Ok(())
}

/// 同名避让：文件在扩展名前插序号，文件夹直接接在末尾。
fn unique_path(dir: &Path, name: &str, kind: EntryKind) -> PathBuf {
    let direct = dir.join(name);
    if !direct.exists() {
        return direct;
    }

    let (stem, ext) = match kind {
        EntryKind::File => split_name(name),
        EntryKind::Folder => (name, ""),
    };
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
fn split_name(name: &str) -> (&str, &str) {
    match name.rfind('.') {
        Some(index) if index > 0 => (&name[..index], &name[index..]),
        _ => (name, ""),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let unique = format!(
            "banyan-creator-{tag}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|value| value.as_nanos())
                .unwrap_or(0)
        );
        let dir = std::env::temp_dir().join(unique);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn creates_empty_file_and_appends_txt() {
        let dir = temp_dir("file");
        let created = create(&dir, "会议纪要", EntryKind::File).unwrap();

        assert_eq!(created.file_name().unwrap(), "会议纪要.txt");
        assert!(created.is_file());
        assert_eq!(fs::metadata(&created).unwrap().len(), 0);
    }

    #[test]
    fn keeps_given_extension() {
        let dir = temp_dir("ext");
        let created = create(&dir, "方案.md", EntryKind::File).unwrap();

        assert_eq!(created.file_name().unwrap(), "方案.md");
        assert!(created.is_file());
    }

    #[test]
    fn avoids_name_collision_before_extension() {
        let dir = temp_dir("dup");
        create(&dir, "方案.docx", EntryKind::File).unwrap();
        let second = create(&dir, "方案.docx", EntryKind::File).unwrap();

        assert_eq!(second.file_name().unwrap(), "方案（2）.docx");
    }

    #[test]
    fn creates_folder_and_avoids_collision_at_end() {
        let dir = temp_dir("folder");
        let first = create(&dir, "阶段资料", EntryKind::Folder).unwrap();
        let second = create(&dir, "阶段资料", EntryKind::Folder).unwrap();

        assert_eq!(first.file_name().unwrap(), "阶段资料");
        assert!(first.is_dir());
        assert_eq!(second.file_name().unwrap(), "阶段资料（2）");
    }

    /// 文件夹名里带点不能被当成扩展名拆开。
    #[test]
    fn folder_with_dot_keeps_whole_name() {
        let dir = temp_dir("folderdot");
        create(&dir, "v1.2 底图", EntryKind::Folder).unwrap();
        let second = create(&dir, "v1.2 底图", EntryKind::Folder).unwrap();

        assert_eq!(second.file_name().unwrap(), "v1.2 底图（2）");
    }

    #[test]
    fn rejects_names_with_separators_and_reserved_chars() {
        let dir = temp_dir("reject");
        for bad in ["", "..", "a/b", "a\\b", "a:b", "name.", "a*b"] {
            assert!(
                create(&dir, bad, EntryKind::File).is_err(),
                "{bad:?} 应该被拒绝"
            );
        }
    }

    /// 首尾空白顺手去掉，而不是报错——用户多打一个空格不该失败。
    #[test]
    fn trims_surrounding_whitespace() {
        let dir = temp_dir("trim");
        let created = create(&dir, "  方案说明  ", EntryKind::File).unwrap();

        assert_eq!(created.file_name().unwrap(), "方案说明.txt");
    }

    #[test]
    fn rejects_missing_directory() {
        let dir = temp_dir("missing").join("不存在");
        assert!(create(&dir, "x", EntryKind::File).is_err());
    }

    #[test]
    fn parses_kind_and_rejects_unknown() {
        assert_eq!(EntryKind::parse("file").unwrap(), EntryKind::File);
        assert_eq!(EntryKind::parse(" folder ").unwrap(), EntryKind::Folder);
        assert!(EntryKind::parse("link").is_err());
    }
}
