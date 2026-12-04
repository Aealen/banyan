# Banyan（版衍）产品方案

> 把项目文件夹画成可演化的文档图谱。
> 英文名 Banyan：榕树气生根落地成新树，一树成林——引用不搬家，多点生长。
> 中文名版衍：版本派生，一版从一版衍生出来，可单线继承也可分叉成林；bǎn yǎn 与 Banyan 谐音相连。

## 1. 定位

- **一句话**：项目文件夹 → 可演化的文档图谱，让版本迭代顺序一眼可见。
- **目标用户**：规划、设计、工程咨询（控规、环评、民居考察、勘察报告）。
- **核心差异**：
  1. 版本演化语义（自动归组 + 可纠正），不是又一个文件夹浏览器；
  2. 文件拖到主题上只加引用不搬家，磁盘结构不被破坏；
  3. 行业文件形态适配（DWG / Word / Excel / PDF 空格预览）；
  4. 本地优先，文件本体永不上传。

## 2. 核心设计原则

1. **图谱是视图，磁盘是真相**。图谱不拥有文件，只记录引用；磁盘删除 → 图上悬挂标记，不静默消失。
2. **归组可纠正**。自动归组必有误判，一键拆开/合并，并记住用户的纠正。
3. **图是导航器，不是全量视图**。默认只展开主题层，版本组折叠成一个节点，点开才看文件。
4. **AI 只读 + 逐条撤销**。MCP 服务端默认只读，写操作逐条审计、可撤销。
5. **先反向生成，再手工建图**。冷启动靠"指向已有文件夹自动成图"，不要求用户从零画图。

## 3. 技术架构

| 层 | 选型 | 说明 |
|---|---|---|
| 壳 | Tauri 2.x | 打包小、内存低、Rust 后端直连 |
| 前端 | React 19 + TypeScript + Vite + Tailwind + shadcn/ui | 新建时注入 `@react-bits` registry |
| 画布 | `@xyflow/react` + `@dagrejs/dagre` | 节点是 React 组件，可塞缩略图/版本徽章；树形自动布局 |
| 状态 | zustand | 轻量 |
| 本地库 | rusqlite（bundled） | 索引、归组结果、审计 |
| 预览 | pdf.js / mammoth / SheetJS；DWG 走 ODA File Converter 子进程 | 分阶段引入 |

### Rust 核心 crate

| crate | 用途 | 阶段 |
|---|---|---|
| walkdir | 目录扫描 | M0 |
| notify | 文件监听（增量更新） | M1 |
| rusqlite | SQLite 索引 | M0 |
| sha2 | 文件内容哈希（去重/变更检测） | M0 |
| regex | 文件名归一（版本词剥离） | M0 |
| similar | 文本相似度（归组辅助） | M1 |
| rayon | 并行扫描/哈希 | M0 |
| serde / serde_json | IPC 序列化 | M0 |
| anyhow / thiserror | 错误处理 | M0 |
| chrono | 时间处理 | M0 |
| tantivy | 全文搜索 | M2 |
| rmcp | MCP 服务端 | M3 |
| age / argon2 | E2E 加密同步 | M3 |

## 4. 数据模型（初版）

```sql
-- 项目：一个被管理的文件夹根
projects(id, name, root_path, created_at, updated_at)

-- 主题节点：图上的组织节点（用户/AI 创建）
topics(id, project_id, parent_id, title, kind, x, y, collapsed,
       created_at, updated_at)

-- 文件引用：文件拖到主题上 = 加引用，不搬家
doc_refs(id, project_id, topic_id, file_path, file_hash, size, mtime,
         ext, version_group_id, parent_doc_ref_id, created_at)
-- parent_doc_ref_id：版本派生关系（可空）
--   线性链 = 单亲继承（v1 ← v2 ← v3），旧版退役、历史留档
--   分叉   = 同一父版派生多个并行子版（v2 ← v2a、v2b），多线并存

-- 版本组：同族文件归一（初稿/修改稿/定稿）
version_groups(id, project_id, name, corrected_by_user, created_at)

-- 流程边：跨文档流转（申报→受理→批复），与版本链区分
flow_edges(id, project_id, from_doc_ref, to_doc_ref, label)

-- 变更审计：AI/用户写操作，逐条可撤销
mutations(id, project_id, actor, op, payload, undone, created_at)
```

要点：

- **版本关系用 parent_doc_ref_id 表达**：版本组内部是一棵派生树，不是一条链。线性链是单亲继承（旧版退役、历史留档），分叉是同一父版派生多个并行子版（多线并存）。不要假设版本组一定是线性的。
- **两种边并存**：版本边（同族迭代/派生）与流程边（跨文档流转）。设计文档是版本链，业务文档是流程流转，不能压成同一种。
- **corrected_by_user** 标记该组被人工纠正过，后续扫描不得覆盖。

## 5. 版本归组启发式（M0）

1. 文件名归一：剥离版本词（初稿/修改/定稿/终版/final/v1/v2/v3/日期/_副本/（1）），得到基名。
2. 候选组：同目录 + 同基名 + 同扩展名。
3. 组内默认按 mtime 升序建线性链；检测到并行变体标记（方案A/方案B、不同甲方名等）时，建成同一父版下的分叉。
4. 内容哈希完全相同 → 标记为重复，不算新版本。
5. 用户纠正优先于自动结果（写入 `corrected_by_user`）。

M1 增强：文本 diff 相似度聚类、跨目录同名归组、命名习惯学习。

## 6. M0 里程碑：验证核心假设

**目标**：指向一个已有项目文件夹 → 自动扫描 → 归组成版本链 → 自动布局出图 → 点击节点用系统程序打开文件。

| 任务 | 内容 | 验收 |
|---|---|---|
| T0.1 | Tauri 2 脚手架 + React 19 + TS + Vite + Tailwind + shadcn init + `@react-bits` registry | `pnpm tauri dev` 起窗口 |
| T0.2 | Rust `scan_project`：walkdir 递归扫描，返回文件树 JSON | 1000 文件内 < 3s |
| T0.3 | Rust `group_versions`：文件名归一 + mtime 排序 | 演示文件夹归组正确率可人工核对 |
| T0.4 | SQLite 索引：projects / doc_refs / version_groups | 重启后图谱不丢 |
| T0.5 | 前端：选文件夹（plugin-dialog）+ 扫描进度 | 可选中任意项目文件夹 |
| T0.6 | 前端：画布（xyflow + dagre），主题节点 + 版本组折叠节点 | 300 节点内流畅 |
| T0.7 | 节点点击 → plugin-opener 打开文件 | 双击调起系统程序 |
| T0.8 | 端到端验收 | 指向真实项目文件夹，10 秒内出图 |

M0 不做：文件监听、预览、AI 归组、MCP、云同步、看板视图。

## 7. 依赖清单

### 前端

```
react react-dom typescript vite
@xyflow/react @dagrejs/dagre zustand
tailwindcss shadcn/ui lucide-react
@tauri-apps/api @tauri-apps/plugin-dialog @tauri-apps/plugin-opener
```

### Rust

```
tauri tauri-plugin-dialog tauri-plugin-opener
serde serde_json walkdir rusqlite sha2 regex similar rayon
anyhow thiserror chrono
```

### 后续（按里程碑引入）

```
notify（M1 监听）  tantivy（M2 搜索）  rmcp（M3 MCP）
age argon2（M3 加密同步）  pdfium-render 或 pdf.js（M2 预览）
```

## 8. 风险与待验证

| 风险 | 影响 | 验证方式 | 时点 |
|---|---|---|---|
| DWG 预览 | 产品命门，行业刚需 | ODA File Converter 子进程 PoC：授权条款、转换速度、字体丢失 | 立项第一周 |
| 归组误判 | 用户失去信任 | 用真实项目文件夹人工核对正确率 | M0 验收 |
| 大图性能 | 500+ 节点卡顿 | Web 画布虚拟化渲染压测 | M0 后 |
| 中文 IME | 节点命名高频操作 | Tauri WebView 兜底，实测各平台 | M0 验收 |
| E2E 同步 vs 团队协作 | 密文同步下多人共享图谱难 | 明确取舍：单人交付优先，团队场景后置 | M3 前决策 |
| 冷启动迁移成本 | 用户不建图 | 反向生成必须做到"零输入出图" | M0 核心 |

## 9. 后续里程碑

- **M1 版本组交互**：拆/合/纠正、文件监听增量更新、相似度归组。
- **M2 预览与搜索**：PDF/Office 空格预览、全文搜索（tantivy）。
- **M3 行业与 AI**：DWG 预览、MCP 服务端、流程边/看板视图。
- **M4 同步**：E2E 加密云同步（age + argon2），密钥不离机。

## 10. 已定决策

| 日期 | 决策 | 理由 |
|---|---|---|
| 2026-12-04 | 技术栈 Tauri 2.x + React + TS | Rust 拿引擎（扫描/索引/加密/单二进制），Web 拿画布与中文 IME |
| 2026-12-04 | 项目名 Banyan / 版衍 | 衍是上位概念（版本派生树：线性继承与分叉都是派生），与 Banyan 气生根派生新树同构，bǎn yǎn ≈ banyan 谐音相连 |
| 2026-12-04 | 画布选 `@xyflow/react` | 节点即 React 组件，生态成熟，dagre 树形布局开箱即用 |
| 2026-12-04 | 前端注入 `@react-bits` registry | 节点动画/加载态可直接取用 |
