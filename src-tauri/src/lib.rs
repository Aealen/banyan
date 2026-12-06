//! 版衍应用入口：注册插件、数据库状态与前端可调用的命令。

mod commands;
mod creator;
mod preview;
mod scanner;
mod store;
mod watch;

use std::sync::Mutex;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            // 数据库放在应用数据目录下（Windows: %APPDATA%\<identifier>\banyan.db）。
            let db_path = store::database_path(app.handle())?;
            let conn = store::open(&db_path)?;
            app.manage(store::DbState {
                conn: Mutex::new(conn),
            });
            // 同一时刻只监听一个项目目录；切换工作区时替换。
            app.manage(watch::WatcherState::default());
            // 预览读取的项目根；由 scan/reconcile 命令更新。
            app.manage(preview::ProjectRootState::default());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::scan_directory,
            commands::reconcile_directory,
            commands::stat_paths,
            commands::watch_directory,
            commands::unwatch_directory,
            commands::load_state,
            commands::save_state,
            commands::open_in_system,
            commands::pick_directory,
            commands::duplicate_file,
            commands::create_entry,
            commands::read_file_base64,
            commands::read_text_preview,
        ])
        .run(tauri::generate_context!())
        .expect("启动版衍失败");
}
