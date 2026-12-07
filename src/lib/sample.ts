/**
 * 原型示例数据 —— 与 `原型/版衍-工作台.html` 的 “整理之后” 状态逐项对齐。
 *
 * 目录树、文件清单、画布坐标、版本关系、便签、标记、采用关系、引用关系
 * 全部原样迁移；仅把原型里的 Map/Set/对象字面量换成可序列化的普通对象，
 * 便于 zustand 做快照与撤销。
 */
import type { FileEntry, FileType, Point, WorkspaceData } from "./workspace";
import { arrangeBoard } from "./boardLayout";

export interface FolderMeta {
  name: string;
  parent: string | null;
}

export const PROJECT_NAME = "南溪片区更新项目";
export const PROJECT_ROOT = "D:/项目/南溪片区更新";

/** 原型 `folders`：示例数据的目录树。 */
const sampleFolders: Record<string, FolderMeta> = {
  root: { name: "项目根目录", parent: null },
  research: { name: "01 项目资料", parent: "root" },
  plans: { name: "02 业务方案", parent: "root" },
  costs: { name: "03 测算资料", parent: "root" },
  delivery: { name: "04 交付成果", parent: "root" },
  reviews: { name: "评审资料", parent: "plans" },
  submissions: { name: "报批材料", parent: "plans" },
  feedback: { name: "意见汇总", parent: "reviews" },
};

/**
 * 当前活动的目录树，键即目录 id，`parent` 指向上级。
 *
 * 接入真实目录时由 `setFolderTree` 原地替换内容，因此各处 `import { folders }`
 * 拿到的引用始终有效；切换回示例工作区时再 `resetFolderTree`。
 */
export const folders: Record<string, FolderMeta> = { ...sampleFolders };

/** 原地替换目录树（保留对象引用，组件里的 import 不需要刷新）。 */
export function setFolderTree(next: Record<string, FolderMeta>): void {
  for (const key of Object.keys(folders)) delete folders[key];
  Object.assign(folders, next);
}

/** 恢复示例目录树。 */
export function resetFolderTree(): void {
  setFolderTree(sampleFolders);
}

/** 当前工作区根路径（示例模式为 `PROJECT_ROOT`，真实目录为扫描根）。 */
let activeRoot = PROJECT_ROOT;

export function getProjectRoot(): string {
  return activeRoot;
}

export function setProjectRoot(root: string): void {
  activeRoot = root;
}

export const FILE_TYPE_NAMES: Record<FileType, string> = {
  docx: "Word",
  xlsx: "Excel",
  pdf: "PDF",
  other: "文件",
};

export function folderName(dir: string): string {
  return folders[dir]?.name ?? dir;
}

export function childrenOf(dir: string): string[] {
  return Object.keys(folders).filter((id) => folders[id].parent === dir);
}

/** 从根到目标目录的 id 链。 */
export function folderTrail(dir: string): string[] {
  const trail: string[] = [];
  let next: string | null = dir;
  while (next) {
    trail.unshift(next);
    next = folders[next]?.parent ?? null;
  }
  return trail;
}

/** 目录摘要文案；大目录列表预先聚合计数后复用同一格式。 */
export function folderSummaryText(childCount: number, fileCount: number): string {
  return `${childCount} 个文件夹 · ${fileCount} 个文件`;
}

export function folderSummary(dir: string, files: FileEntry[]): string {
  const fileCount = files.filter((file) => file.dir === dir).length;
  return folderSummaryText(childrenOf(dir).length, fileCount);
}

/** 原型 `originals`，顺序即侧栏与列表中的展示顺序。 */
export const originals: FileEntry[] = [
  { id: "f1", dir: "research", name: "需求调研纪要.pdf", type: "pdf", size: "1.2 MB", modified: "2026-11-05 14:20" },
  { id: "f2", dir: "research", name: "现状调查.xlsx", type: "xlsx", size: "3.8 MB", modified: "2026-10-28 09:12" },
  { id: "f3", dir: "plans", name: "业务方案_初稿.docx", type: "docx", size: "824 KB", modified: "2026-11-06 18:40" },
  { id: "f4", dir: "plans", name: "业务方案_内审修订.docx", type: "docx", size: "861 KB", modified: "2026-11-12 15:32" },
  { id: "f5", dir: "plans", name: "业务方案_评审修订.docx", type: "docx", size: "890 KB", modified: "2026-11-19 11:05" },
  { id: "f6", dir: "plans", name: "业务方案_定稿.docx", type: "docx", size: "905 KB", modified: "2026-11-26 16:48" },
  { id: "f7", dir: "plans", name: "业务方案_备选方案B.docx", type: "docx", size: "795 KB", modified: "2026-11-18 10:22" },
  { id: "f8", dir: "costs", name: "成本测算.xlsx", type: "xlsx", size: "2.1 MB", modified: "2026-11-16 14:00" },
  { id: "f9", dir: "delivery", name: "报审说明.pdf", type: "pdf", size: "1.6 MB", modified: "2026-11-27 09:30" },
  { id: "f10", dir: "root", name: "项目说明.docx", type: "docx", size: "132 KB", modified: "2026-11-03 09:00" },
  { id: "f11", dir: "root", name: "项目进度表.xlsx", type: "xlsx", size: "94 KB", modified: "2026-11-21 10:30" },
  { id: "f12", dir: "reviews", name: "评审会议纪要.pdf", type: "pdf", size: "758 KB", modified: "2026-11-18 16:40" },
  { id: "f13", dir: "feedback", name: "评审意见处理表.xlsx", type: "xlsx", size: "286 KB", modified: "2026-11-20 11:00" },
  { id: "f14", dir: "submissions", name: "报批材料清单.xlsx", type: "xlsx", size: "158 KB", modified: "2026-11-27 14:00" },
];

/** 子文件夹卡片的排布：每行 4 个，横向 190+80、纵向 112+80。 */
export function folderPoint(index: number): Point {
  return { x: 26 + 270 * (index % 4), y: 26 + 192 * Math.floor(index / 4) };
}

export function createSampleData(organized: boolean): WorkspaceData {
  // 先按宽松网格粗铺（256+80 / 76+64），最后统一交给 arrangeBoard 整理。
  const boards: Record<string, Record<string, Point>> = {};
  for (const dir of Object.keys(folders)) {
    const firstRowY = 26 + 192 * Math.ceil(childrenOf(dir).length / 4);
    const entries: Record<string, Point> = {};
    originals
      .filter((file) => file.dir === dir)
      .forEach((file, index) => {
        entries[file.id] = {
          x: 26 + 336 * (index % 3),
          y: firstRowY + 140 * Math.floor(index / 3),
        };
      });
    boards[dir] = entries;
  }

  const folderBoards: Record<string, Record<string, Point>> = {};
  for (const dir of Object.keys(folders)) {
    const entries: Record<string, Point> = {};
    childrenOf(dir).forEach((child, index) => {
      entries[child] = folderPoint(index);
    });
    folderBoards[dir] = entries;
  }

  const data: WorkspaceData = {
    files: originals.map((file) => ({ ...file })),
    boards,
    folderBoards,
    versions: {},
    routes: {},
    notes: {},
    marks: {},
    adopted: {},
    references: [],
    missing: [],
    dismissed: [],
  };

  if (organized) {
    // 原型“整理之后”的画布：主方案四版横排，备选方案与关联文件在下排。
    data.boards.plans = {
      f3: { x: 26, y: 146 },
      f4: { x: 248, y: 158 },
      f5: { x: 470, y: 146 },
      f6: { x: 692, y: 158 },
      f7: { x: 326, y: 396 },
      f1: { x: 31, y: 390 },
      f8: { x: 62, y: 479 },
      "note-demo": { x: 592, y: 382 },
    };

    data.versions = {
      f3: { route: "main", number: 1, source: null, title: "初稿", summary: "梳理调研结果，形成方案框架。" },
      f4: { route: "main", number: 2, source: "f3", title: "内审修订", summary: "补充实施边界，明确责任分工。" },
      f5: { route: "main", number: 3, source: "f4", title: "评审修订", summary: "吸收评审意见，完善资金安排。" },
      f6: { route: "main", number: 4, source: "f5", title: "定稿", summary: "确定实施时序，统一测算口径。" },
      f7: { route: "phased", number: 1, source: "f4", title: "分期实施备选", summary: "保留分期实施思路，供下一轮比选。" },
    };
    data.routes = {
      main: { name: "主方案", family: "f3" },
      phased: { name: "分期实施方案", family: "f3", fork: true },
    };
    data.notes = {
      "note-demo": { text: "下次评审前，和交通组确认分期出入口。", target: "f7", dir: "plans" },
    };
    data.marks = { f5: "已评审" };
    data.adopted = { f3: "f6" };
    data.references = [
      { from: "f1", to: "f4" },
      { from: "f8", to: "f5" },
    ];
  }

  // 返回前逐层整理：示例画布直接按关系布局生成，保证初始可读；
  // 已有真实工作区（含浏览器缓存）走持久化恢复，不受这里影响。
  for (const dir of Object.keys(folders)) {
    const layout = arrangeBoard(data, dir, childrenOf(dir));
    data.boards[dir] = layout.board;
    data.folderBoards[dir] = layout.folders;
  }

  return data;
}
