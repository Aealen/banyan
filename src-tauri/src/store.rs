//! SQLite 持久化。
//!
//! MVP 有意简化：只有 `projects` 一张表，画布、卡片、版本关系、相机等全部状态
//! 由前端序列化为一个 JSON 字符串存进 `state_json`。等数据模型稳定后再拆表，
//! 现阶段换来的是改前端状态结构不需要动 Rust 侧。

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use chrono::{SecondsFormat, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use tauri::{AppHandle, Manager};

/// 数据库文件名，落在 Tauri 的应用数据目录下。
pub const DB_FILE_NAME: &str = "banyan.db";

/// 由 Tauri 托管的数据库状态；命令通过 `State<'_, DbState>` 取用。
pub struct DbState {
    pub conn: Mutex<Connection>,
}

/// 一条项目状态记录。
#[derive(Debug, Clone, Serialize)]
pub struct ProjectState {
    pub id: String,
    pub root_path: String,
    pub name: String,
    pub state_json: String,
    pub updated_at: String,
}

/// 应用数据目录下的数据库路径；目录不存在时创建。
pub fn database_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|err| format!("无法定位应用数据目录：{err}"))?;

    fs::create_dir_all(&dir)
        .map_err(|err| format!("创建应用数据目录失败（{}）：{err}", dir.display()))?;

    Ok(dir.join(DB_FILE_NAME))
}

/// 打开数据库并确保表结构存在。
pub fn open(path: &Path) -> Result<Connection, String> {
    let conn = Connection::open(path)
        .map_err(|err| format!("打开数据库失败（{}）：{err}", path.display()))?;

    // WAL 让读写不互相阻塞；单机应用足够。
    conn.execute_batch("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;")
        .map_err(|err| format!("初始化数据库参数失败：{err}"))?;

    init_schema(&conn)?;
    Ok(conn)
}

fn init_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS projects (
            id         TEXT PRIMARY KEY,
            root_path  TEXT NOT NULL UNIQUE,
            name       TEXT NOT NULL,
            state_json TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );",
    )
    .map_err(|err| format!("创建 projects 表失败：{err}"))
}

/// 按项目 id 读取状态；不存在时返回 `Ok(None)`。
pub fn load_state(conn: &Connection, project_id: &str) -> Result<Option<ProjectState>, String> {
    conn.query_row(
        "SELECT id, root_path, name, state_json, updated_at
           FROM projects
          WHERE id = ?1",
        params![project_id],
        |row| {
            Ok(ProjectState {
                id: row.get(0)?,
                root_path: row.get(1)?,
                name: row.get(2)?,
                state_json: row.get(3)?,
                updated_at: row.get(4)?,
            })
        },
    )
    .optional()
    .map_err(|err| format!("读取项目状态失败：{err}"))
}

/// 写入（upsert）项目状态，返回落库后的记录。
///
/// `root_path` 上有唯一约束：同一目录只保留一个项目。如果另一个 id 已占用
/// 该目录，会在同一个事务里删掉旧记录，保证「重新导入同一文件夹」不会报唯一冲突。
pub fn save_state(
    conn: &mut Connection,
    project_id: &str,
    root_path: &str,
    name: &str,
    state_json: &str,
) -> Result<ProjectState, String> {
    let updated_at = now_iso();

    let tx = conn
        .transaction()
        .map_err(|err| format!("开启事务失败：{err}"))?;

    tx.execute(
        "DELETE FROM projects WHERE root_path = ?1 AND id <> ?2",
        params![root_path, project_id],
    )
    .map_err(|err| format!("清理同目录的旧项目记录失败：{err}"))?;

    tx.execute(
        "INSERT INTO projects (id, root_path, name, state_json, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(id) DO UPDATE SET
             root_path  = excluded.root_path,
             name       = excluded.name,
             state_json = excluded.state_json,
             updated_at = excluded.updated_at",
        params![project_id, root_path, name, state_json, updated_at],
    )
    .map_err(|err| format!("保存项目状态失败：{err}"))?;

    tx.commit()
        .map_err(|err| format!("提交项目状态失败：{err}"))?;

    Ok(ProjectState {
        id: project_id.to_string(),
        root_path: root_path.to_string(),
        name: name.to_string(),
        state_json: state_json.to_string(),
        updated_at,
    })
}

fn now_iso() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_db_path(tag: &str) -> PathBuf {
        let unique = format!(
            "banyan-store-{tag}-{}-{}",
            std::process::id(),
            Utc::now().timestamp_nanos_opt().unwrap_or(0)
        );
        std::env::temp_dir().join(format!("{unique}.db"))
    }

    #[test]
    fn save_load_and_upsert_roundtrip() {
        let path = temp_db_path("upsert");
        let mut conn = open(&path).unwrap();

        assert!(load_state(&conn, "p1").unwrap().is_none());

        let first = save_state(
            &mut conn,
            "p1",
            "M:/docs/demo",
            "演示项目",
            r#"{"cards":[]}"#,
        )
        .unwrap();
        assert_eq!(first.id, "p1");
        assert!(first.updated_at.ends_with('Z'));

        let loaded = load_state(&conn, "p1").unwrap().unwrap();
        assert_eq!(loaded.root_path, "M:/docs/demo");
        assert_eq!(loaded.name, "演示项目");
        assert_eq!(loaded.state_json, r#"{"cards":[]}"#);

        // 同 id 再写一次走 UPDATE，不产生重复行。
        save_state(
            &mut conn,
            "p1",
            "M:/docs/demo",
            "演示项目 v2",
            r#"{"cards":[{"id":"c1"}]}"#,
        )
        .unwrap();

        let loaded = load_state(&conn, "p1").unwrap().unwrap();
        assert_eq!(loaded.name, "演示项目 v2");
        assert_eq!(loaded.state_json, r#"{"cards":[{"id":"c1"}]}"#);
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM projects", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 1);

        drop(conn);
        std::fs::remove_file(&path).ok();
    }

    #[test]
    fn same_root_path_replaces_previous_project() {
        let path = temp_db_path("root-unique");
        let mut conn = open(&path).unwrap();

        save_state(&mut conn, "old-id", "M:/docs/same", "旧", "{}").unwrap();
        save_state(&mut conn, "new-id", "M:/docs/same", "新", "{}").unwrap();

        assert!(load_state(&conn, "old-id").unwrap().is_none());
        assert!(load_state(&conn, "new-id").unwrap().is_some());
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM projects", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 1);

        drop(conn);
        std::fs::remove_file(&path).ok();
    }
}
