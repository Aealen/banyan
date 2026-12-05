# Banyan MVP 设计

> 基于 `原型/版衍-工作台.html` 已验证的交互收敛为第一个可交付版本。
> 原型是讨论稿，本文档定义真正要建的东西；两者冲突时以本文件为准。

## 1. 目标场景

规划／咨询人员接到一个真实项目文件夹：几十份文档散在多级目录里，初稿、修订稿、定稿和备选方案混在一起。MVP 让他能：

1. 指向已有目录，看到现有文件与文件夹；
2. 在嵌套画布上把文件摆成看得懂的样子；
3. 手工登记「这一版从哪一版来」「另开过哪套方案」；
4. 用标记和便签记下状态与待办；
5. 随时打开原文件继续工作。

**不推断历史版本。** 接入目录只读现状，所有版本关系由用户显式建立。

## 2. 范围

### 包含（MVP）

| 模块 | 内容 |
|---|---|
| 接入 | 选择本地项目文件夹，扫描目录树与文件（只读，不改磁盘） |
| 嵌套画布 | 每层显示直属子文件夹 + 已放入的文件卡片；滚轮缩放层级导航（进入／返回）；平移；拖动摆放文件夹与卡片 |
| 文件引用 | 从侧栏拖入或「放入文件」，只加引用不移动原文件 |
| 版本 | 新建修订版（示例副本占位／选用已有文件）、从某版另开方案、设为当前采用、版本历史 |
| 标记与便签 | 卡片标记、独立便签、便签关联文件 |
| 撤销 | 会话内多步撤销 |
| 打开文件 | 调用系统默认程序 |
| 持久化 | SQLite 保存画布、关系与相机；重启恢复 |

### 不包含（M1+）

文件监听、内置预览、DWG、全文搜索、MCP。**云同步与多人协作不在产品范围内**（定位是本地文件管理）；**语义自动版本识别不做**（版本关系始终手工登记）。

## 3. 技术栈

| 层 | 选型 | 说明 |
|---|---|---|
| 壳 | Tauri 2.x | 单二进制、Rust 后端 |
| 前端 | React 19 + TypeScript + Vite | |
| 样式 | Tailwind + shadcn/ui | 沿用原型的 token 与质感 |
| 动效 | @react-bits registry | 已确认加入 |
| 状态 | zustand | |
| 画布 | **自绘**（world + transform 相机 + SVG 连线 + View Transitions） | 原型已验证；嵌套层切换与 xyflow 的 viewport 模型冲突，不引入 |
| 本地库 | rusqlite（bundled） | |
| 扫描 | walkdir | |

## 4. 数据模型

```sql
projects(id, root_path UNIQUE, name, created_at)
cards(id, project_id, folder_path, kind, file_path, note_id, x, y)   -- kind: file | note
notes(id, text, target_file_path)
versions(id, project_id, file_path, route_id, number, source_version_id, title, summary)
routes(id, project_id, family_file_path, name, forked)
marks(id, project_id, file_path, text)
adopted(project_id, family_file_path, version_id)
references_(id, project_id, from_path, to_path)
folder_placements(project_id, folder_path, child_folder_path, x, y)
cameras(project_id, folder_path, x, y, zoom, fitted)
```

要点：

- 文件夹结构来自磁盘扫描，**不落库**；只存用户摆放位置（`folder_placements`）。
- 版本以文件路径为锚；同一路径在磁盘消失时标记悬挂，不静默删除。
- 撤销为会话内内存栈，不入库。

## 5. 任务拆解

| 任务 | 内容 | 验收 |
|---|---|---|
| T0.1 | `create-tauri-app` + Tailwind + shadcn init + `@react-bits` registry | `pnpm tauri dev` 起窗口 |
| T0.2 | Rust `scan_project`：walkdir 扫描目录树 | 1000 文件 < 3s |
| T0.3 | SQLite schema + CRUD 命令 | 写入/读取幂等 |
| T0.4 | 应用壳：顶栏、侧栏树、详情栏（移植原型） | 布局与原型一致 |
| T0.5 | 画布：相机、层级、拖动、连线、语义缩放、View Transitions | 滚轮进出目录、拖动与连线正常 |
| T0.6 | 版本操作：登记修订版、另开方案、设为采用、历史 | 全流程可走通 |
| T0.7 | 标记、便签、撤销 | 与原型行为一致 |
| T0.8 | 打开文件 + 持久化联调 + 验收 | 重启恢复画布 |

## 6. 验收标准

- 打开真实项目目录，10 秒内出图；
- 重启应用后画布位置、关系、相机完全恢复；
- 完成「登记已有修订稿 → 从旧版另开方案 → 返回父级 → 撤销」全流程；
- 双击或按钮可调起系统程序打开文件；
- 1440 与 1024 宽度可用，窄屏不横向溢出；
- `pnpm test`（若引入）与 `cargo test` 通过。

## 7. 已定决策

| 日期 | 决策 | 理由 |
|---|---|---|
| 2026-12-04 | 采用 Tauri 2 | Rust 拿引擎与分发，Web 拿画布与中文输入 |
| 2026-12-04 | 画布自绘，不引 xyflow | 原型已验证嵌套语义缩放；xyflow 的 viewport 模型不适配逐层世界 |
| 2026-12-04 | 版本关系全部手工登记 | 接入目录不可信地推断历史 |
| 2026-12-04 | 文件夹位置存入 `folder_placements` | 拖拽是用户整理的核心动作 |
