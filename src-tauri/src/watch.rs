//! 目录监听：notify 递归监听 → 200ms 节流聚合 → `fs-changed` 推给前端。
//!
//! 聚合窗口内的 remove / create 若大小相同，用 sha2 计算新文件内容哈希，
//! 与监听起步时建立的内容指纹比对；命中即判定为「重命名」，事件里给出
//! `rename` + 新旧路径，前端据此迁移 boards / versions / routes / notes /
//! references 里的旧 rel_path。
//!
//! 为了不让界面被全量哈希拖慢，监听启动后在后台线程建立指纹索引；配对时
//! 只对大小能对上的候选文件读取内容。超过 [`MAX_HASH_BYTES`] 的文件不哈希，
//! 这类文件的移动会退化成「删除 + 新增」。

use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{BufReader, Read};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use notify::event::{ModifyKind, RenameMode};
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter};

use crate::scanner;

/// 事件聚合窗口：从第一条事件起算，窗口结束时把同类事件合并成一条推送。
pub const THROTTLE_MS: u64 = 200;

/// 超过这个大小的文件不做内容哈希。
pub const MAX_HASH_BYTES: u64 = 64 * 1024 * 1024;

/// 监听起步时后台建索引的总读取预算；超出后只记大小、不记哈希，
/// 避免超大目录在启动瞬间占满磁盘 IO（这类文件的移动退化为删除+新增）。
pub const MAX_PRIME_BYTES: u64 = 512 * 1024 * 1024;

/// 推给前端的变更类型。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ChangeKind {
    Create,
    Remove,
    Modify,
    Rename,
}

/// `fs-changed` 事件负载。
///
/// `rename` 的 `paths` 是 `[旧路径, 新路径, 旧路径, 新路径, …]`，前端按相邻
/// 两个一组配对；其余类型 `paths` 是普通 rel_path 列表。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FsChanged {
    pub kind: ChangeKind,
    pub paths: Vec<String>,
}

/// notify 原始事件里的一条路径变化（重命名先拆成 remove + create）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum RawChange {
    Create(String),
    Remove(String),
    Modify(String),
}

/// 文件内容指纹：大小 + 可选 sha256（大文件或读取失败时为空）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileFingerprint {
    pub rel_path: String,
    pub size: u64,
    pub hash: Option<String>,
}

/// 一次重命名配对。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RenamePair {
    pub from: String,
    pub to: String,
}

/// 纯逻辑：把同一批 remove / create 按 size + sha256 配成重命名。
///
/// 只有两侧都有哈希且完全相等才算命中；大小不同或哈希未知一律不配对，
/// 由调用方回退成普通的删除 + 新增。
pub fn match_renames(
    removed: &[FileFingerprint],
    created: &[FileFingerprint],
) -> Vec<RenamePair> {
    let mut used = vec![false; removed.len()];
    let mut pairs = Vec::new();

    for created_file in created {
        let Some(created_hash) = created_file.hash.as_deref() else {
            continue;
        };
        let hit = removed.iter().enumerate().find_map(|(index, removed_file)| {
            if used[index] || removed_file.size != created_file.size {
                return None;
            }
            match removed_file.hash.as_deref() {
                Some(hash) if hash == created_hash => Some(index),
                _ => None,
            }
        });
        if let Some(index) = hit {
            used[index] = true;
            pairs.push(RenamePair {
                from: removed[index].rel_path.clone(),
                to: created_file.rel_path.clone(),
            });
        }
    }

    pairs
}

/// 聚合窗口内累计的原始变化。
#[derive(Debug, Default)]
pub(crate) struct Batch {
    created: Vec<String>,
    removed: Vec<String>,
    modified: Vec<String>,
}

impl Batch {
    fn push(&mut self, change: RawChange) {
        let (bucket, path) = match change {
            RawChange::Create(path) => (&mut self.created, path),
            RawChange::Remove(path) => (&mut self.removed, path),
            RawChange::Modify(path) => (&mut self.modified, path),
        };
        if !bucket.iter().any(|item| item == &path) {
            bucket.push(path);
        }
    }

    fn is_empty(&self) -> bool {
        self.created.is_empty() && self.removed.is_empty() && self.modified.is_empty()
    }
}

/// 后台线程共享状态：监听根、事件出口、内容指纹索引与停止标志。
struct Shared {
    root: PathBuf,
    app: AppHandle,
    index: Mutex<HashMap<String, FileFingerprint>>,
    stopped: AtomicBool,
}

impl Shared {
    fn absolute(&self, rel: &str) -> PathBuf {
        self.root.join(rel)
    }

    fn lock_index(&self) -> std::sync::MutexGuard<'_, HashMap<String, FileFingerprint>> {
        // 某个线程 panic 不应让监听整体失效，取回内部数据继续。
        self.index
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
    }
}

/// 正在运行的监听句柄；drop 时 watcher 停止产生事件。
pub struct WatchHandle {
    watcher: RecommendedWatcher,
    shared: Arc<Shared>,
}

/// Tauri 管理的监听状态：同一时刻只监听一个目录。
#[derive(Default)]
pub struct WatcherState(pub Mutex<Option<WatchHandle>>);

/// 开始监听 `requested`（会先停掉上一个监听）。
pub fn start_watch(
    app: AppHandle,
    requested: &str,
    state: &WatcherState,
) -> Result<(), String> {
    let root_text = scanner::canonical_root(requested);
    let root = PathBuf::from(&root_text);
    if !root.is_dir() {
        return Err(format!("目录不存在或不是文件夹：{root_text}"));
    }

    stop_watch(state);

    let shared = Arc::new(Shared {
        root,
        app,
        index: Mutex::new(HashMap::new()),
        stopped: AtomicBool::new(false),
    });

    let (tx, rx) = mpsc::channel::<RawChange>();
    let event_shared = shared.clone();
    let mut watcher = notify::recommended_watcher(move |result: notify::Result<Event>| {
        if event_shared.stopped.load(Ordering::Relaxed) {
            return;
        }
        let Ok(event) = result else {
            return;
        };
        for change in classify_event(&event, &event_shared.root) {
            if tx.send(change).is_err() {
                break;
            }
        }
    })
    .map_err(|err| format!("创建文件监听失败：{err}"))?;

    watcher
        .watch(&shared.root, RecursiveMode::Recursive)
        .map_err(|err| format!("监听目录失败：{err}"))?;

    spawn_prime_index(shared.clone());
    spawn_worker(shared.clone(), rx);

    let mut guard = state
        .0
        .lock()
        .map_err(|_| "监听状态异常（锁中毒）".to_string())?;
    *guard = Some(WatchHandle { watcher, shared });
    Ok(())
}

/// 停止当前监听；没有监听时是空操作。
pub fn stop_watch(state: &WatcherState) {
    let Ok(mut guard) = state.0.lock() else {
        return;
    };
    if let Some(handle) = guard.take() {
        handle.shared.stopped.store(true, Ordering::Relaxed);
        drop(handle.watcher);
    }
}

/// 把 notify 事件翻译成相对根目录的路径变化；根目录外与噪声目录一律丢弃。
pub(crate) fn classify_event(event: &Event, root: &Path) -> Vec<RawChange> {
    let mut changes = Vec::new();

    match &event.kind {
        EventKind::Create(_) => {
            for path in &event.paths {
                if let Some(rel) = rel_path_of(root, path) {
                    changes.push(RawChange::Create(rel));
                }
            }
        }
        EventKind::Remove(_) => {
            for path in &event.paths {
                if let Some(rel) = rel_path_of(root, path) {
                    changes.push(RawChange::Remove(rel));
                }
            }
        }
        EventKind::Modify(ModifyKind::Name(mode)) => match mode {
            RenameMode::Both => {
                // notify 约定 paths = [from, to]；拆成一删一增，交给哈希配对。
                if let Some(from) = event.paths.first().and_then(|path| rel_path_of(root, path)) {
                    changes.push(RawChange::Remove(from));
                }
                if let Some(to) = event.paths.get(1).and_then(|path| rel_path_of(root, path)) {
                    changes.push(RawChange::Create(to));
                }
            }
            RenameMode::From => {
                if let Some(from) = event.paths.first().and_then(|path| rel_path_of(root, path)) {
                    changes.push(RawChange::Remove(from));
                }
            }
            RenameMode::To => {
                if let Some(to) = event.paths.first().and_then(|path| rel_path_of(root, path)) {
                    changes.push(RawChange::Create(to));
                }
            }
            _ => {
                // 平台只给了任意一侧：按路径当前是否存在判断方向。
                for path in &event.paths {
                    let Some(rel) = rel_path_of(root, path) else {
                        continue;
                    };
                    if path.exists() {
                        changes.push(RawChange::Create(rel));
                    } else {
                        changes.push(RawChange::Remove(rel));
                    }
                }
            }
        },
        EventKind::Modify(_) => {
            for path in &event.paths {
                if let Some(rel) = rel_path_of(root, path) {
                    changes.push(RawChange::Modify(rel));
                }
            }
        }
        _ => {}
    }

    changes
}

fn rel_path_of(root: &Path, path: &Path) -> Option<String> {
    let relative = path.strip_prefix(root).ok()?;
    let parts: Vec<String> = relative
        .components()
        .map(|component| component.as_os_str().to_string_lossy().into_owned())
        .collect();
    if parts.is_empty() {
        // 根目录自身的 modify 事件没有增量意义。
        return None;
    }
    let rel = parts.join("/");
    if is_ignored_rel(&rel) {
        return None;
    }
    Some(rel)
}

fn is_ignored_rel(rel: &str) -> bool {
    rel.split('/').any(|part| {
        scanner::SKIP_DIR_NAMES
            .iter()
            .any(|skip| part.eq_ignore_ascii_case(skip))
    })
}

fn spawn_worker(shared: Arc<Shared>, rx: mpsc::Receiver<RawChange>) {
    thread::spawn(move || {
        let mut batch = Batch::default();
        let mut deadline: Option<Instant> = None;

        loop {
            if shared.stopped.load(Ordering::Relaxed) {
                break;
            }

            let received = match deadline {
                Some(at) => {
                    let now = Instant::now();
                    if now >= at {
                        flush(&shared, std::mem::take(&mut batch));
                        deadline = None;
                        continue;
                    }
                    match rx.recv_timeout(at - now) {
                        Ok(change) => Some(change),
                        Err(RecvTimeoutError::Timeout) => {
                            flush(&shared, std::mem::take(&mut batch));
                            deadline = None;
                            continue;
                        }
                        Err(RecvTimeoutError::Disconnected) => break,
                    }
                }
                None => match rx.recv() {
                    Ok(change) => Some(change),
                    Err(_) => break,
                },
            };

            if let Some(change) = received {
                batch.push(change);
                if deadline.is_none() {
                    deadline = Some(Instant::now() + Duration::from_millis(THROTTLE_MS));
                }
            }
        }

        // 退出前最后一批事件仍然值得推送。
        if !batch.is_empty() {
            flush(&shared, batch);
        }
    });
}

/// 监听启动后在后台给文件建立 (size, sha256) 索引，供重命名比对。
fn spawn_prime_index(shared: Arc<Shared>) {
    thread::spawn(move || {
        let walker = walkdir::WalkDir::new(&shared.root)
            .max_depth(scanner::MAX_DEPTH)
            .follow_links(false)
            .into_iter()
            .filter_entry(|entry| {
                if entry.depth() == 0 || !entry.file_type().is_dir() {
                    return true;
                }
                let name = entry.file_name().to_string_lossy();
                !scanner::SKIP_DIR_NAMES
                    .iter()
                    .any(|skip| name.eq_ignore_ascii_case(skip))
            });

        let mut budget = MAX_PRIME_BYTES;
        for item in walker {
            if shared.stopped.load(Ordering::Relaxed) {
                return;
            }
            let Ok(entry) = item else {
                continue;
            };
            if entry.depth() == 0 || !entry.file_type().is_file() {
                continue;
            }
            let Some(rel) = rel_path_of(&shared.root, entry.path()) else {
                continue;
            };
            let Ok(metadata) = entry.metadata() else {
                continue;
            };
            let size = metadata.len();
            let hash = if size <= budget {
                budget -= size;
                hash_file(entry.path(), size)
            } else {
                None
            };
            let mut index = shared.lock_index();
            index.insert(
                rel.clone(),
                FileFingerprint {
                    rel_path: rel,
                    size,
                    hash,
                },
            );
        }
    });
}

/// 一次聚合窗口结束：配对重命名、更新索引、推送事件。
fn flush(shared: &Shared, batch: Batch) {
    if batch.is_empty() {
        return;
    }
    let Batch {
        mut created,
        mut removed,
        mut modified,
    } = batch;

    // 1) 被删路径的旧指纹（监听起步时建立）。
    let mut removed_meta: Vec<FileFingerprint> = Vec::new();
    {
        let index = shared.lock_index();
        for rel in &removed {
            if let Some(meta) = index.get(rel) {
                removed_meta.push(meta.clone());
            }
        }
    }

    // 2) 只对大小能对上的新文件计算内容哈希（避免全量读取）。
    let candidate_sizes: HashSet<u64> = removed_meta.iter().map(|meta| meta.size).collect();
    let mut created_meta: Vec<FileFingerprint> = Vec::new();
    for rel in &created {
        let absolute = shared.absolute(rel);
        let Ok(metadata) = fs::metadata(&absolute) else {
            continue;
        };
        if !metadata.is_file() || !candidate_sizes.contains(&metadata.len()) {
            continue;
        }
        created_meta.push(FileFingerprint {
            rel_path: rel.clone(),
            size: metadata.len(),
            hash: hash_file(&absolute, metadata.len()),
        });
    }

    // 3) size + sha256 配对。
    let pairs = match_renames(&removed_meta, &created_meta);
    let renamed_from: HashSet<&str> = pairs.iter().map(|pair| pair.from.as_str()).collect();
    let renamed_to: HashSet<&str> = pairs.iter().map(|pair| pair.to.as_str()).collect();
    removed.retain(|rel| !renamed_from.contains(rel.as_str()));
    created.retain(|rel| !renamed_to.contains(rel.as_str()));

    // 4) 同一路径既删又增（覆盖保存、先删后建）：实际就是一次修改。
    let removed_set: HashSet<String> = removed.iter().cloned().collect();
    let created_set: HashSet<String> = created.iter().cloned().collect();
    let replaced: Vec<String> = removed_set.intersection(&created_set).cloned().collect();
    if !replaced.is_empty() {
        removed.retain(|rel| !replaced.contains(rel));
        created.retain(|rel| !replaced.contains(rel));
        for rel in replaced {
            if !modified.contains(&rel) {
                modified.push(rel);
            }
        }
    }

    // 5) 更新索引：已删的移除，新增/修改的重新取指纹。
    {
        let mut index = shared.lock_index();
        for rel in &removed {
            index.remove(rel);
        }
        let mut created_lookup: HashMap<String, FileFingerprint> = created_meta
            .into_iter()
            .map(|meta| (meta.rel_path.clone(), meta))
            .collect();
        for pair in &pairs {
            index.remove(&pair.from);
            if let Some(meta) = created_lookup.remove(&pair.to) {
                index.insert(pair.to.clone(), meta);
            }
        }
        for rel in &created {
            if let Some(meta) = fingerprint_of(shared, rel) {
                index.insert(rel.clone(), meta);
            }
        }
        for rel in &modified {
            if let Some(meta) = fingerprint_of(shared, rel) {
                index.insert(rel.clone(), meta);
            }
        }
    }

    // 6) 推送：先重命名，再新增/删除/修改。
    if !pairs.is_empty() {
        let mut paths = Vec::with_capacity(pairs.len() * 2);
        for pair in &pairs {
            paths.push(pair.from.clone());
            paths.push(pair.to.clone());
        }
        emit(shared, ChangeKind::Rename, paths);
    }
    if !created.is_empty() {
        emit(shared, ChangeKind::Create, created);
    }
    if !removed.is_empty() {
        emit(shared, ChangeKind::Remove, removed);
    }
    if !modified.is_empty() {
        emit(shared, ChangeKind::Modify, modified);
    }
}

fn emit(shared: &Shared, kind: ChangeKind, paths: Vec<String>) {
    let _ = shared.app.emit("fs-changed", FsChanged { kind, paths });
}

fn fingerprint_of(shared: &Shared, rel: &str) -> Option<FileFingerprint> {
    let absolute = shared.absolute(rel);
    let metadata = fs::metadata(&absolute).ok()?;
    if !metadata.is_file() {
        return None;
    }
    let size = metadata.len();
    Some(FileFingerprint {
        rel_path: rel.to_string(),
        size,
        hash: hash_file(&absolute, size),
    })
}

/// 流式计算 sha256；超过 [`MAX_HASH_BYTES`] 时直接返回 None（不做全量读取）。
fn hash_file(path: &Path, size: u64) -> Option<String> {
    if size > MAX_HASH_BYTES {
        return None;
    }
    let file = File::open(path).ok()?;
    let mut reader = BufReader::new(file);
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let read = reader.read(&mut buffer).ok()?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    let digest = hasher.finalize();
    let mut text = String::with_capacity(digest.len() * 2);
    for byte in digest.iter() {
        use std::fmt::Write;
        let _ = write!(&mut text, "{byte:02x}");
    }
    Some(text)
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Utc;

    fn temp_root(tag: &str) -> PathBuf {
        let unique = format!(
            "banyan-watch-{tag}-{}-{}",
            std::process::id(),
            Utc::now().timestamp_nanos_opt().unwrap_or(0)
        );
        let dir = std::env::temp_dir().join(unique);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn fingerprint(path: &str, size: u64, hash: Option<&str>) -> FileFingerprint {
        FileFingerprint {
            rel_path: path.to_string(),
            size,
            hash: hash.map(|value| value.to_string()),
        }
    }

    #[test]
    fn match_renames_requires_same_size_and_hash() {
        let removed = vec![
            fingerprint("a/old.docx", 9, Some("h1")),
            fingerprint("a/same-size.docx", 9, Some("h2")),
            fingerprint("a/no-hash.docx", 9, None),
        ];
        let created = vec![
            fingerprint("b/new.docx", 9, Some("h1")),
            fingerprint("b/other-content.docx", 9, Some("h9")),
            fingerprint("b/unknown.docx", 9, None),
            fingerprint("b/different-size.docx", 10, Some("h1")),
        ];

        assert_eq!(
            match_renames(&removed, &created),
            vec![RenamePair {
                from: "a/old.docx".to_string(),
                to: "b/new.docx".to_string(),
            }]
        );
    }

    #[test]
    fn match_renames_handles_multiple_pairs() {
        let removed = vec![
            fingerprint("x/one.txt", 3, Some("aa")),
            fingerprint("x/two.txt", 4, Some("bb")),
        ];
        let created = vec![
            fingerprint("y/two.txt", 4, Some("bb")),
            fingerprint("y/one.txt", 3, Some("aa")),
        ];

        let mut pairs = match_renames(&removed, &created);
        pairs.sort_by(|a, b| a.from.cmp(&b.from));
        assert_eq!(
            pairs,
            vec![
                RenamePair {
                    from: "x/one.txt".to_string(),
                    to: "y/one.txt".to_string(),
                },
                RenamePair {
                    from: "x/two.txt".to_string(),
                    to: "y/two.txt".to_string(),
                },
            ]
        );
    }

    #[test]
    fn hash_file_matches_identical_content_and_differs_otherwise() {
        let root = temp_root("hash");
        let a = root.join("a.txt");
        let b = root.join("b.txt");
        let c = root.join("c.txt");
        fs::write(&a, b"hello banyan").unwrap();
        fs::write(&b, b"hello banyan").unwrap();
        fs::write(&c, b"HELLO BANYAN").unwrap();

        let hash_a = hash_file(&a, 12).unwrap();
        let hash_b = hash_file(&b, 12).unwrap();
        let hash_c = hash_file(&c, 12).unwrap();
        assert_eq!(hash_a.len(), 64, "sha256 应为 64 位十六进制: {hash_a}");
        assert_eq!(hash_a, hash_b);
        assert_ne!(hash_a, hash_c);

        // 大小相同、内容不同 → 不会配对。
        let removed = vec![fingerprint("old.txt", 12, Some(&hash_a))];
        let created = vec![fingerprint("new.txt", 12, Some(&hash_c))];
        assert!(match_renames(&removed, &created).is_empty());

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn classify_maps_notify_events_to_relative_paths() {
        let root = temp_root("classify");
        let root_text = scanner::canonical_root(root.to_str().unwrap());
        let root = PathBuf::from(&root_text);

        let mut create = Event::new(EventKind::Create(notify::event::CreateKind::File));
        create = create.add_path(root.join("sub").join("a.txt"));
        assert_eq!(
            classify_event(&create, &root),
            vec![RawChange::Create("sub/a.txt".to_string())]
        );

        let mut modify = Event::new(EventKind::Modify(ModifyKind::Data(
            notify::event::DataChange::Content,
        )));
        modify = modify.add_path(root.join("b.txt"));
        assert_eq!(
            classify_event(&modify, &root),
            vec![RawChange::Modify("b.txt".to_string())]
        );

        let mut rename = Event::new(EventKind::Modify(ModifyKind::Name(RenameMode::Both)));
        rename = rename.add_path(root.join("old.txt"));
        rename = rename.add_path(root.join("new.txt"));
        assert_eq!(
            classify_event(&rename, &root),
            vec![
                RawChange::Remove("old.txt".to_string()),
                RawChange::Create("new.txt".to_string()),
            ]
        );

        let mut from = Event::new(EventKind::Modify(ModifyKind::Name(RenameMode::From)));
        from = from.add_path(root.join("moved.txt"));
        assert_eq!(
            classify_event(&from, &root),
            vec![RawChange::Remove("moved.txt".to_string())]
        );

        // 根目录自身与噪声目录不产生变化。
        let root_event = Event::new(EventKind::Modify(ModifyKind::Any)).add_path(root.clone());
        assert!(classify_event(&root_event, &root).is_empty());

        let noise = Event::new(EventKind::Create(notify::event::CreateKind::File))
            .add_path(root.join("node_modules").join("junk.js"));
        assert!(classify_event(&noise, &root).is_empty());

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn batch_deduplicates_same_path_and_kind() {
        let mut batch = Batch::default();
        batch.push(RawChange::Create("a.txt".to_string()));
        batch.push(RawChange::Create("a.txt".to_string()));
        batch.push(RawChange::Remove("b.txt".to_string()));
        assert_eq!(batch.created, vec!["a.txt".to_string()]);
        assert_eq!(batch.removed, vec!["b.txt".to_string()]);
        assert!(batch.modified.is_empty());
        assert!(!batch.is_empty());
    }
}
