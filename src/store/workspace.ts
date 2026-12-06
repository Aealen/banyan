/**
 * 工作区 UI 状态。
 *
 * 本阶段只承载应用壳：目录导航、选中、画布/列表视图、详情开关、侧栏抽屉。
 * 画布相机、卡片拖动、版本登记等写操作在后续阶段接入；`undo` 栈与
 * `checkpoint` 的数据结构先按原型保留，保证下一阶段直接可用。
 */
import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import {
  PROJECT_NAME,
  PROJECT_ROOT,
  createSampleData,
  folderName,
  folderTrail,
  folders,
  resetFolderTree,
  setFolderTree,
  setProjectRoot,
} from "@/lib/sample";
import {
  BROWSER_NOTICE,
  buildDirectoryTree,
  describeScan,
  describeSlowScan,
  dirOfRelPath,
  displayNameOf,
  emptyWorkspaceData,
  fileEntryFromCopiedPath,
  fileNameOfRelPath,
  isTauriRuntime,
  mergeRestoredData,
  normalizeRootPath,
  parseWorkspaceState,
  readRememberedRoot,
  rememberRoot,
  resolveExpanded,
  resolveFolder,
  resolveSelected,
} from "@/lib/directory";
import type {
  PersistedWorkspace,
  ProjectRecord,
  ReconcileResult,
  ScanResult,
} from "@/lib/directory";
import {
  computeMissing,
  migrateWorkspacePaths,
  remapRelPath,
  upsertFiles,
} from "@/lib/fsEvents";
import type { FsBatch } from "@/lib/fsEvents";
import {
  AUTO_PLACE_LIMIT,
  fileFor,
  filesOf,
  hasCard,
  latestVersionId,
  nameFor,
  pathFor,
  routeFor,
  routeLabel,
  unplacedFiles,
  versionFor,
} from "@/lib/workspace";
import type { Camera, FileEntry, Note, Point, WorkspaceData } from "@/lib/workspace";
import {
  buildVersion,
  freePosition,
  validateVersionDraft,
  versionCopyName,
} from "@/features/versions/model";
import type { VersionDraft } from "@/features/versions/model";
import { buildNote } from "@/features/notes/model";
import type { NoteDraft } from "@/features/notes/model";
import { MIN_POSITION } from "@/features/canvas/zoom";
import {
  playBoardFade,
  prefersReducedMotion,
  runBoardTransition,
  supportsViewTransition,
} from "@/features/canvas/transitions";

export type WorkspaceView = "graph" | "list";
export type WorkspaceMode = "organized" | "intake";

/** 文件监听状态：浏览器降级为 unavailable，出错时保留提示文案。 */
export type WatchStatus = "idle" | "active" | "unavailable" | "error";

/** 当前打开的写操作弹窗；trigger 用于关闭后把焦点还给触发按钮。 */
export type WorkspaceDialog =
  | {
      kind: "version";
      targetId: string;
      fork: boolean;
      /** 拖线建关系时预选的「登记为新版的文件」，直接选中该候选。 */
      existingId?: string;
      trigger: HTMLElement | null;
    }
  | { kind: "mark"; targetId: string; trigger: HTMLElement | null }
  | { kind: "note"; noteId: string | null; trigger: HTMLElement | null }
  | { kind: "place"; trigger: HTMLElement | null }
  | {
      kind: "newEntry";
      entryKind: NewEntryKind;
      trigger: HTMLElement | null;
    };

/** 新建条目的类型：空文件（默认补 .txt）或文件夹。 */
export type NewEntryKind = "file" | "folder";

export interface UndoEntry {
  data: WorkspaceData;
  folder: string;
  selected: string | null;
}

/** 层级切换的附加参数：方向、过渡原点（视口坐标）、提交后回调。 */
export interface OpenFolderOptions {
  /** 原型按目录深度推断方向；滚轮进出时显式给出。 */
  direction?: "in" | "out";
  /** 过渡结束后是否把焦点交给返回点/标题。 */
  focus?: boolean;
  /** 触发滚轮缩放时的指针位置（client 坐标），用于 transform-origin。 */
  origin?: Point;
  /** 状态提交后的回调（如在过渡结束后选中目标条目）。 */
  onCommit?: () => void;
}

interface WorkspaceState {
  data: WorkspaceData;
  projectName: string;
  rootPath: string;
  folder: string;
  selected: string | null;
  /** 每个目录记住离开时的选中项。 */
  selections: Record<string, string | null>;
  cameras: Record<string, Camera>;
  expanded: string[];
  view: WorkspaceView;
  mode: WorkspaceMode;
  undo: UndoEntry[];
  status: string;
  /** 刚从哪个子文件夹返回，用于画布上的“返回点”高亮。 */
  returnFolder: string | null;
  detailOpen: boolean;
  sidebarOpen: boolean;
  /** 层级过渡进行中：滚轮与再次导航都要让路。 */
  navigating: boolean;
  /** 写操作弹窗；同一时刻最多一个。 */
  dialog: WorkspaceDialog | null;
  /** 正在预览的文件；trigger 用于关闭后把焦点还给触发元素。 */
  preview: { id: string; trigger: HTMLElement | null } | null;
  /** 顶栏搜索面板是否打开。 */
  searchOpen: boolean;
  /** 一次性定位请求：画布把对应卡片平移进可视区后即清除。 */
  revealRequest: { id: string; nonce: number } | null;
  /** 规范化后的项目根路径；null 表示当前是示例工作区。 */
  projectId: string | null;
  /** 就地提示（扫描失败、空目录、浏览器降级等）；null 表示无提示。 */
  notice: string | null;
  /** 正在等待系统目录选择框或扫描结果。 */
  busy: boolean;
  /** 文件监听状态与就地提示（降级/失败）。 */
  watchStatus: WatchStatus;
  watchMessage: string | null;

  /** 选择并接入一个本地文件夹；浏览器环境只提示，不抛错。 */
  openDirectory: () => Promise<void>;
  /** 切回原型示例数据。 */
  openSampleWorkspace: () => void;
  /** 启动时按上次记录的 root_path 重新扫描并恢复画布。 */
  restoreLastWorkspace: () => Promise<void>;
  dismissNotice: () => void;
  /** 重新扫描并与当前文件清单对账（工具条「刷新」与启动/目录结构变化后）。 */
  refreshWorkspace: () => Promise<void>;
  /** 应用一批 `fs-changed` 事件带来的增量变化。 */
  applyFsBatch: (batch: FsBatch) => void;
  /** 由监听模块写入状态；浏览器降级时给出监听不可用提示。 */
  setWatchStatus: (status: WatchStatus, message: string | null) => void;

  toggleExpanded: (dir: string) => void;
  openFolder: (dir: string, options?: OpenFolderOptions) => void;
  goUp: () => void;
  select: (id: string, options?: { detail?: boolean }) => void;
  /** 从详情、列表或面包屑跳转：必要时先切到文件所在目录。 */
  showItem: (id: string) => void;
  /** 打开/关闭顶栏搜索面板。 */
  openSearch: () => void;
  closeSearch: () => void;
  /** 画布完成一次定位后清掉请求，避免重复平移。 */
  clearRevealRequest: () => void;
  setView: (view: WorkspaceView) => void;
  setMode: (mode: WorkspaceMode) => void;
  undoLast: () => void;
  setStatus: (status: string) => void;
  notImplemented: (label: string) => void;
  toggleDetail: () => void;
  toggleSidebar: () => void;
  closePanels: () => void;

  /** 画布相机：每层独立记忆，fitted 表示“自适应内容”。 */
  setCamera: (dir: string, camera: Camera) => void;
  /** 拖动文件/便签卡片：写入 data.boards[folder][id]，并进撤销栈。 */
  moveCard: (folder: string, id: string, point: Point) => void;
  /** 拖动子文件夹卡片：写入 data.folderBoards[folder][child]，并进撤销栈。 */
  moveFolderCard: (folder: string, child: string, point: Point) => void;

  /** 新建修订版 / 基于此版另开方案弹窗；existingId 可预选「选用已有文件」。 */
  openVersionDialog: (targetId: string, fork?: boolean, existingId?: string) => void;
  /** 拖线建关系：把 from 记为 to 的参考资料；同向重复时只提示不重复加。 */
  addReference: (from: string, to: string) => void;
  /** 添加/编辑标记弹窗。 */
  openMarkDialog: (targetId: string) => void;
  /** 添加/编辑便签弹窗；不传 noteId 为新增。 */
  openNoteDialog: (noteId?: string) => void;
  /** 在磁盘上新建空文件或文件夹的弹窗（画布右键空白）。 */
  openNewEntryDialog: (entryKind: NewEntryKind) => void;
  /** 按弹窗里填的名字在磁盘上创建；成功返回 null，失败返回可展示的错误文案。 */
  createEntry: (name: string) => Promise<string | null>;
  /** 打开「放入文件」弹窗：只列出尚未在当前层画布上的文件。 */
  openPlaceDialog: () => void;
  /**
   * 把文件引用放入当前层画布；不传位置时按 `freePosition` 找空位。
   * 已在画布上的文件不重复放入，改为定位并选中。
   */
  placeFile: (id: string, point?: Point) => void;
  /** 把当前层所有未放入的直属文件一次性放入画布（进撤销栈）。 */
  placeAllInFolder: () => void;
  /** 关闭当前弹窗并把焦点还给触发按钮。 */
  closeDialog: () => void;
  /** 打开文件预览模态；便签与不存在的节点会被忽略。 */
  openPreview: (id: string) => void;
  /** 关闭预览并把焦点还给触发元素。 */
  closePreview: () => void;
  /** 提交版本登记；返回错误文案时弹窗保持打开。真实工作区会先复制磁盘文件。 */
  createVersion: (draft: VersionDraft) => Promise<string | null>;
  /** 提交便签；返回错误文案时弹窗保持打开。 */
  saveNote: (draft: NoteDraft) => string | null;
  /** 保存或清空标记；返回错误文案时弹窗保持打开。 */
  saveMark: (targetId: string, text: string) => string | null;
  /** 把某个版本设为所属方案的当前采用。 */
  adoptVersion: (id: string) => void;
  /** 移出当前画布；文件保留，便签同时删除。 */
  removeCard: (id: string) => void;
  /** 用系统默认程序打开文件。 */
  openFile: (id: string) => Promise<void>;
}

type ShellState = Pick<
  WorkspaceState,
  | "data"
  | "folder"
  | "selected"
  | "selections"
  | "cameras"
  | "expanded"
  | "view"
  | "mode"
  | "undo"
  | "status"
  | "returnFolder"
  | "detailOpen"
  | "sidebarOpen"
  | "navigating"
  | "dialog"
  | "preview"
>;

function initialState(mode: WorkspaceMode): ShellState {
  const organized = mode === "organized";
  const view: WorkspaceView = organized ? "graph" : "list";
  return {
    data: createSampleData(organized),
    folder: organized ? "plans" : "root",
    selected: organized ? "f6" : null,
    selections: {},
    cameras: {},
    expanded: organized ? ["root", "plans"] : ["root"],
    view,
    mode,
    undo: [],
    status: "拖动画布空白处可平移。文件卡片保留原文件位置。",
    returnFolder: null,
    // 原型只在宽屏默认展开详情；窄屏按抽屉处理。
    detailOpen: typeof window !== "undefined" && window.innerWidth > 1200,
    sidebarOpen: false,
    navigating: false,
    dialog: null,
    preview: null,
  };
}

/** 会话内撤销栈上限，与原型一致。 */
const UNDO_LIMIT = 30;

/** 定位请求序号：同一张卡片连续搜索两次也能再次触发画布平移。 */
let revealSerial = 0;

function withUndo(
  state: WorkspaceState,
  data: WorkspaceData,
): Pick<WorkspaceState, "data" | "undo"> {
  const entry: UndoEntry = {
    data: state.data,
    folder: state.folder,
    selected: state.selected,
  };
  return { data, undo: [...state.undo, entry].slice(-UNDO_LIMIT) };
}

/** 打开弹窗前记住触发按钮，关闭后焦点回到它。 */
function activeTrigger(): HTMLElement | null {
  if (typeof document === "undefined") return null;
  const active = document.activeElement;
  return active instanceof HTMLElement ? active : null;
}

function restoreFocus(trigger: HTMLElement | null): void {
  if (!trigger?.isConnected) return;
  const focus = () => trigger.focus({ preventScroll: true });
  // 等 dialog 从 top layer 移除后再还焦点，避免被 inert 拦下。
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(focus);
  else focus();
}

function isWideScreen(): boolean {
  return typeof window === "undefined" || window.innerWidth > 1200;
}

function existsAsNode(data: WorkspaceData, id: string): boolean {
  return (
    Boolean(fileFor(data, id)) ||
    Object.hasOwn(data.notes, id) ||
    data.missing.includes(id)
  );
}

/**
 * 自动摆放的起点：视口左上角 (26,30) 换算成当前层的世界坐标（原型
 * `freePosition` 里 `viewPosition(26,30)` 的同款做法），保证新卡片落在
 * 用户当前看得到的位置。
 */
function boardOrigin(state: Pick<WorkspaceState, "cameras" | "folder">): Point {
  const camera = state.cameras[state.folder] ?? { x: 0, y: 0, zoom: 1 };
  const zoom = camera.zoom || 1;
  return {
    x: Math.max(MIN_POSITION, Math.round((26 - camera.x) / zoom)),
    y: Math.max(MIN_POSITION, Math.round((30 - camera.y) / zoom)),
  };
}

/**
 * 进入或刷新一层时，自动把该层直属文件铺到画布上。
 *
 * 只补「尚未放入画布」且「没有被用户移出过」的文件；单层直属文件超过
 * AUTO_PLACE_LIMIT 时整层不自动放入，交给画布上的提示条处理。
 * 已存在卡片的坐标不动，也不负责撤销栈与选中（调用方用纯 set 合入）。
 */
function autoPlaceBoard(
  data: WorkspaceData,
  dir: string,
  origin: Point,
): WorkspaceData {
  const direct = filesOf(data, dir);
  if (direct.length === 0 || direct.length > AUTO_PLACE_LIMIT) return data;
  const pending = unplacedFiles(data, dir);
  if (pending.length === 0) return data;

  // 每放下一张卡就更新一次 data，下一张的 freePosition 才能避开它。
  let next = data;
  for (const file of pending) {
    const positions = { ...(next.boards[dir] ?? {}) };
    positions[file.id] = freePosition(next, dir, file.id, origin);
    next = { ...next, boards: { ...next.boards, [dir]: positions } };
  }
  return next;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return String(error);
}

/** 当前层目录的绝对路径：项目根 + 目录链；统一用 `/` 连接，Rust 端会规范化。 */
function absoluteDirPath(rootPath: string, folder: string): string {
  const trail = folderTrail(folder)
    .slice(1)
    .map((dir) => folderName(dir));
  return [rootPath.replace(/[\\/]+$/, ""), ...trail].join("/");
}

// ---------------------------------------------------------------- 目录树维护
// `folders` 是模块级可变对象（见 lib/sample.ts），监听增量更新时原地增删，
// 组件通过 import 到的同一引用读最新结构。

/** 递归补齐父目录，保证新出现的深层目录也能显示在侧栏。 */
function ensureFolderChain(rel: string, name: string): void {
  if (!rel || rel === "root" || folders[rel]) return;
  const parent = dirOfRelPath(rel);
  if (parent !== "root" && !folders[parent]) {
    ensureFolderChain(parent, fileNameOfRelPath(parent));
  }
  folders[rel] = { name, parent };
}

/** 删除目录及其整棵子树（目录 id 就是相对路径前缀）。 */
function removeFolderSubtree(rel: string): void {
  for (const key of Object.keys(folders)) {
    if (key === rel || key.startsWith(`${rel}/`)) delete folders[key];
  }
}

/** 目录改名：整棵子树的 id 一起搬家。 */
function moveFolderSubtree(from: string, to: string): void {
  const moved: Array<[string, string]> = [];
  for (const key of Object.keys(folders)) {
    if (key === from || key.startsWith(`${from}/`)) {
      moved.push([key, remapRelPath(key, from, to)]);
    }
  }
  for (const [key] of moved) delete folders[key];
  for (const [, newKey] of moved) {
    folders[newKey] = {
      name: fileNameOfRelPath(newKey),
      parent: dirOfRelPath(newKey),
    };
  }
}

function describeFsBatch(batch: FsBatch): string {
  const parts: string[] = [];
  if (batch.renames.length) parts.push(`重命名 ${batch.renames.length} 项`);
  if (batch.created.length) parts.push(`新增 ${batch.created.length} 项`);
  if (batch.removed.length) parts.push(`移除 ${batch.removed.length} 项`);
  if (batch.modified.length) parts.push(`更新 ${batch.modified.length} 项`);
  return parts.length ? `磁盘已同步：${parts.join("，")}。` : "磁盘状态已同步。";
}

/** 目录结构变动后延迟做一次全量对账，避免连续事件反复扫描。 */
let rescanTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleRescan(projectId: string): void {
  if (rescanTimer) return;
  rescanTimer = setTimeout(() => {
    rescanTimer = null;
    // 期间切换了工作区就不再对账，避免把旧目录的扫描结果落到新工作区。
    if (useWorkspace.getState().projectId !== projectId) return;
    void useWorkspace.getState().refreshWorkspace();
  }, 500);
}

/** 启动恢复只尝试一次；StrictMode 下 effect 会执行两遍。 */
let restoreAttempted = false;

export const useWorkspace = create<WorkspaceState>()((set, get) => ({
  projectName: PROJECT_NAME,
  rootPath: PROJECT_ROOT,
  ...initialState("organized"),
  projectId: null,
  notice: null,
  busy: false,
  watchStatus: "idle",
  watchMessage: null,
  searchOpen: false,
  revealRequest: null,

  openDirectory: async () => {
    if (get().busy) return;
    if (!isTauriRuntime()) {
      set({ notice: BROWSER_NOTICE, status: BROWSER_NOTICE });
      return;
    }

    set({ busy: true, notice: null });
    try {
      const picked = await invoke<string | null>("pick_directory");
      if (!picked) {
        set({ busy: false });
        return;
      }

      // 显示与保存一律用扫描返回的真实路径（保留盘符与目录名大小写）；
      // normalizeRootPath 只作为 project_id 与比较键。
      const chosen = picked.trim();
      if (!chosen) {
        set({ busy: false });
        return;
      }
      let scan: ScanResult;
      try {
        scan = await invoke<ScanResult>("scan_directory", { path: chosen });
      } catch (error) {
        set({
          busy: false,
          notice: `无法读取文件夹「${displayNameOf(chosen)}」：${errorMessage(error)}`,
          status: "读取目录失败，仍停留在当前工作区。",
        });
        return;
      }

      const displayRoot = scan.root.trim() || chosen;
      const root = normalizeRootPath(displayRoot);
      const tree = buildDirectoryTree(displayRoot, scan.entries);
      const name = displayNameOf(displayRoot);
      // 大目录扫描慢到影响体验时，在状态区给出提示（与截断/空目录提示合并）。
      const slowScan = describeSlowScan(
        scan.entries.length,
        scan.elapsed_ms,
        scan.truncated,
      );
      const notice = [describeScan(tree, scan), slowScan]
        .filter(Boolean)
        .join(" ") || null;
      // 先替换模块级目录树，再提交状态，保证同一帧内读到的是新结构。
      setFolderTree(tree.folders);
      setProjectRoot(displayRoot);
      rememberRoot(displayRoot);

      // 重新打开同一个目录：只刷新文件清单，保留已有画布与关系，避免清空。
      const current = get();
      const sameProject =
        current.projectId !== null &&
        current.projectId.toLowerCase() === root.toLowerCase();
      if (sameProject) {
        const data: WorkspaceData = {
          ...current.data,
          files: tree.files,
        };
        data.missing = computeMissing(data);
        const folder = resolveFolder(tree, current.folder);
        set({
          // 盘符/目录大小写修正不换项目记录，只更新展示路径。
          projectId: current.projectId,
          projectName: name,
          rootPath: displayRoot,
          data: autoPlaceBoard(
            data,
            folder,
            boardOrigin({ cameras: current.cameras, folder }),
          ),
          folder,
          selected: resolveSelected(data, current.selected),
          busy: false,
          notice,
          status: [`已重新扫描「${name}」，画布状态保持不变。`, slowScan]
            .filter(Boolean)
            .join(" "),
        });
        return;
      }

      set({
        projectId: root,
        projectName: name,
        rootPath: displayRoot,
        data: autoPlaceBoard(
          emptyWorkspaceData(tree.files),
          "root",
          boardOrigin({ cameras: {}, folder: "root" }),
        ),
        folder: "root",
        selected: null,
        selections: {},
        cameras: {},
        expanded: ["root"],
        view: "list",
        undo: [],
        returnFolder: null,
        dialog: null,
        preview: null,
        sidebarOpen: false,
        detailOpen: isWideScreen(),
        busy: false,
        navigating: false,
        notice,
        status: [
          tree.files.length
            ? `已接入「${name}」，共 ${tree.files.length} 个文件。`
            : `「${name}」里没有可显示的文件。`,
          slowScan,
        ]
          .filter(Boolean)
          .join(" "),
      });
    } catch (error) {
      set({
        busy: false,
        notice: `打开文件夹失败：${errorMessage(error)}`,
        status: "打开文件夹失败，仍停留在当前工作区。",
      });
    }
  },

  openSampleWorkspace: () => {
    if (get().projectId === null) return;
    resetFolderTree();
    setProjectRoot(PROJECT_ROOT);
    set({
      ...initialState("organized"),
      projectId: null,
      projectName: PROJECT_NAME,
      rootPath: PROJECT_ROOT,
      busy: false,
      notice: null,
      status: "已切回示例工作区。",
    });
  },

  restoreLastWorkspace: async () => {
    if (restoreAttempted) return;
    restoreAttempted = true;
    if (!isTauriRuntime()) return;

    const remembered = readRememberedRoot();
    if (!remembered) return;

    // 恢复时优先用库里保存的原始 root_path 展示（保留用户当初选择的大小写与
    // 分隔符）；localStorage 只作为找不到记录时的回退。project_id 始终用规范化路径。
    const chosen = remembered.trim();
    if (!chosen) return;
    const root = normalizeRootPath(chosen);
    try {
      // 读取失败只影响画布恢复，不阻止目录本身打开。
      let saved: PersistedWorkspace | null = null;
      let displayRoot = chosen;
      try {
        const record = await invoke<ProjectRecord | null>("load_state", {
          projectId: root,
        });
        saved = record ? parseWorkspaceState(record.state_json) : null;
        const stored = record?.root_path.trim();
        if (stored && normalizeRootPath(stored) === root) {
          displayRoot = stored;
        }
      } catch (error) {
        console.warn("读取上次的工作区状态失败", error);
      }

      const scan = await invoke<ScanResult>("scan_directory", { path: displayRoot });
      // 扫描返回磁盘上的真实路径：旧记录里的小写盘符在这里被纠正，
      // 随后 rememberRoot / save_state 都会写回正确大小写。
      const resolvedRoot = scan.root.trim() || displayRoot;
      const tree = buildDirectoryTree(resolvedRoot, scan.entries);

      setFolderTree(tree.folders);
      setProjectRoot(resolvedRoot);
      rememberRoot(resolvedRoot);

      const data = saved ? mergeRestoredData(tree, saved) : emptyWorkspaceData(tree.files);
      // 启动对账：画布/版本仍引用、但磁盘上已经没有的文件标记为缺失。
      data.missing = computeMissing(data);
      const folder = saved ? resolveFolder(tree, saved.folder) : "root";
      const cameras = saved?.cameras ?? {};
      // 恢复后把当前层的直属文件补进画布（用户移出过的不再自动回来）。
      const restoredData = autoPlaceBoard(
        data,
        folder,
        boardOrigin({ cameras, folder }),
      );
      const name = displayNameOf(resolvedRoot);
      const slowScan = describeSlowScan(
        scan.entries.length,
        scan.elapsed_ms,
        scan.truncated,
      );

      set({
        // 沿用恢复时查询用的项目 id，只把展示/落库的 root_path 换成规范路径，
        // 避免盘符大小写修正导致项目记录搬家。
        projectId: root,
        projectName: name,
        rootPath: resolvedRoot,
        data: restoredData,
        folder,
        selected: resolveSelected(data, saved?.selected ?? null),
        selections: {},
        cameras,
        // 重启后恢复上次的视图与目录树展开状态；旧数据没有这些字段时回退。
        expanded: resolveExpanded(tree, saved?.expanded ?? [], folder),
        view: saved?.view ?? "list",
        mode: "organized",
        undo: [],
        returnFolder: null,
        dialog: null,
        preview: null,
        sidebarOpen: false,
        detailOpen: isWideScreen(),
        busy: false,
        navigating: false,
        notice:
          [describeScan(tree, scan), slowScan].filter(Boolean).join(" ") || null,
        status: [
          saved ? `已恢复上次的工作区「${name}」。` : `已重新扫描「${name}」。`,
          slowScan,
        ]
          .filter(Boolean)
          .join(" "),
      });
    } catch (error) {
      set({
        notice: `上次的工作目录无法恢复（${errorMessage(error)}），仍显示示例工作区。`,
        status: "恢复上次工作区失败，已回到示例数据。",
      });
    }
  },

  dismissNotice: () => set({ notice: null }),

  setWatchStatus: (status, message) =>
    set({ watchStatus: status, watchMessage: message }),

  refreshWorkspace: async () => {
    const state = get();
    if (state.projectId === null) {
      set({ status: "示例工作区不扫描磁盘，无需刷新。" });
      return;
    }
    if (state.busy) return;
    if (!isTauriRuntime()) {
      set({ notice: BROWSER_NOTICE, status: BROWSER_NOTICE });
      return;
    }

    set({ busy: true });
    try {
      const result = await invoke<ReconcileResult>("reconcile_directory", {
        root: state.rootPath,
        known: state.data.files.map((file) => file.id),
      });

      const resolvedRoot = result.root.trim() || state.rootPath;
      const tree = buildDirectoryTree(resolvedRoot, result.entries);
      setFolderTree(tree.folders);
      setProjectRoot(resolvedRoot);
      rememberRoot(resolvedRoot);

      const current = get();
      const data: WorkspaceData = { ...current.data, files: tree.files };
      data.missing = computeMissing(data);
      const folder = resolveFolder(tree, current.folder);
      // 刷新可能带回新文件：补进当前层画布（移出名单与超限层除外）。
      const nextData = autoPlaceBoard(
        data,
        folder,
        boardOrigin({ cameras: current.cameras, folder }),
      );
      const slowScan = describeSlowScan(
        result.entries.length,
        result.elapsed_ms,
        result.truncated,
      );

      set({
        // 刷新只纠正展示/落库的根路径，项目 id 保持稳定。
        projectId: state.projectId,
        projectName: displayNameOf(resolvedRoot),
        rootPath: resolvedRoot,
        data: nextData,
        folder,
        selected: resolveSelected(nextData, current.selected),
        expanded: resolveExpanded(tree, current.expanded, folder),
        busy: false,
        notice:
          [
            describeScan(tree, {
              root: resolvedRoot,
              entries: result.entries,
              truncated: result.truncated,
            }),
            slowScan,
          ]
            .filter(Boolean)
            .join(" ") || null,
        status: [
          result.added.length || result.removed.length
            ? `已刷新：新增 ${result.added.length} 个、移除 ${result.removed.length} 个文件。`
            : "已刷新，文件清单没有变化。",
          slowScan,
        ]
          .filter(Boolean)
          .join(" "),
      });
    } catch (error) {
      set({
        busy: false,
        notice: `刷新失败：${errorMessage(error)}`,
        status: "刷新目录失败，仍保留当前清单。",
      });
    }
  },

  applyFsBatch: (batch) => {
    const state = get();
    if (state.projectId === null) return;
    const touched =
      batch.created.length +
      batch.removed.length +
      batch.modified.length +
      batch.renames.length +
      batch.entries.length;
    if (touched === 0) return;

    let data = state.data;
    let selected = state.selected;
    let structureChanged = false;
    const renamedFrom = new Set(batch.renames.map((rename) => rename.from));

    // 1) 重命名跟随：先迁移引用，再补文件元数据。
    for (const rename of batch.renames) {
      data = migrateWorkspacePaths(data, rename.from, rename.to);
      if (selected === rename.from) {
        selected = rename.to;
      } else if (selected?.startsWith(`${rename.from}/`)) {
        selected = remapRelPath(selected, rename.from, rename.to);
      }
      if (folders[rename.from]) {
        moveFolderSubtree(rename.from, rename.to);
        structureChanged = true;
      }
    }

    // 2) 删除：目录从侧栏移除、目录里的文件从清单移除，但画布卡片与版本关系
    //    保留，由第 4 步的 missing 标记灰显（目录回来时一并复原）。
    for (const rel of batch.removed) {
      if (renamedFrom.has(rel)) continue;
      if (folders[rel]) {
        removeFolderSubtree(rel);
        const prefix = `${rel}/`;
        data = {
          ...data,
          files: data.files.filter(
            (file) => file.id !== rel && !file.id.startsWith(prefix),
          ),
        };
        structureChanged = true;
      } else {
        data = {
          ...data,
          files: data.files.filter((file) => file.id !== rel),
        };
      }
    }

    // 3) 新增/修改：目录补进侧栏，文件覆盖或追加。
    for (const entry of batch.entries) {
      if (entry.kind !== "dir") continue;
      const rel = entry.rel_path.replace(/\\/g, "/");
      if (rel && !folders[rel]) {
        ensureFolderChain(rel, entry.name || fileNameOfRelPath(rel));
        structureChanged = true;
      }
    }
    data = { ...data, files: upsertFiles(data.files, batch.entries) };

    // 4) 缺失标记按当前引用重算：删掉的文件进 missing，回来的文件自动复原。
    const missing = computeMissing(data);
    const missingSet = new Set(missing);
    const present = new Set(data.files.map((file) => file.id));
    if (
      selected &&
      !present.has(selected) &&
      !missingSet.has(selected) &&
      !Object.hasOwn(data.notes, selected)
    ) {
      // 选中的节点已被彻底删除（且没有画布卡片留下），清掉选中避免详情悬空。
      selected = null;
    }
    const folder = folders[state.folder] ? state.folder : "root";
    const expanded = state.expanded.filter((dir) => Boolean(folders[dir]));

    // 监听带回的新文件也自动补进当前层画布（移出名单与超限层除外）。
    const placedData = autoPlaceBoard(
      { ...data, missing },
      folder,
      boardOrigin({ cameras: state.cameras, folder }),
    );

    set({
      data: placedData,
      selected,
      folder,
      expanded,
      status: describeFsBatch(batch),
    });

    // 目录结构变过（新建/删除/改名目录）时，子树里的文件清单无法从单个
    // 事件推全，延迟做一次全量对账。
    if (structureChanged) scheduleRescan(state.projectId);
  },


  toggleExpanded: (dir) =>
    set((state) => ({
      expanded: state.expanded.includes(dir)
        ? state.expanded.filter((item) => item !== dir)
        : [...state.expanded, dir],
    })),

  openFolder: (dir, options) => {
    const state = get();
    if (!folders[dir] || dir === state.folder || state.navigating) return;

    // 原型按目录深度推断方向；滚轮进出时由调用方显式给出。
    const way =
      options?.direction ??
      (folderTrail(dir).length > folderTrail(state.folder).length ? "in" : "out");

    const commit = () => {
      const current = get();
      if (dir === current.folder) return;

      const previous = current.folder;
      const previousTrail = folderTrail(previous);
      const dirIndex = previousTrail.indexOf(dir);
      const returnPoint = dirIndex >= 0 ? (previousTrail[dirIndex + 1] ?? null) : null;

      const remembered = current.selections[dir] ?? null;
      const selected =
        remembered && existsAsNode(current.data, remembered) ? remembered : null;

      // 返回父级时丢弃它的相机，让这一层重新自适应（原型同款行为）。
      const cameras = { ...current.cameras };
      if (returnPoint) delete cameras[dir];

      // 进入该层时自动铺开直属文件；用户主动移出过的文件不会回来。
      const data = autoPlaceBoard(
        current.data,
        dir,
        boardOrigin({ cameras, folder: dir }),
      );

      set({
        data,
        folder: dir,
        selections: { ...current.selections, [previous]: current.selected },
        selected,
        cameras,
        returnFolder: returnPoint,
        expanded: Array.from(new Set([...current.expanded, ...folderTrail(dir)])),
        status: returnPoint
          ? `已返回「${folderName(dir)}」，刚离开「${folderName(returnPoint)}」。`
          : `已进入「${folderName(dir)}」。拖动画布空白处可平移。`,
        // 原型 closeDrawers：切层后收起抽屉，窄屏连带收起详情。
        sidebarOpen: false,
        detailOpen: isWideScreen() ? current.detailOpen : false,
      });
      options?.onCommit?.();
    };

    const reduced = prefersReducedMotion();
    if (reduced || !supportsViewTransition()) {
      commit();
      if (!reduced) playBoardFade();
      return;
    }

    // 过渡期间锁住滚轮与再次导航。
    set({ navigating: true });
    void runBoardTransition(way, options?.origin, commit)
      .catch(() => {})
      .finally(() => set({ navigating: false }));
  },

  goUp: () => {
    const { folder, openFolder } = get();
    const parent = folders[folder]?.parent;
    if (parent) openFolder(parent);
  },

  select: (id, options) => {
    const state = get();
    if (!existsAsNode(state.data, id)) return;
    set({
      selected: id,
      ...(options?.detail ? { detailOpen: true, sidebarOpen: false } : {}),
    });
  },

  showItem: (id) => {
    const state = get();
    const file = fileFor(state.data, id);
    const note: Note | undefined = Object.hasOwn(state.data.notes, id)
      ? state.data.notes[id]
      : undefined;
    const dir = file?.dir ?? note?.dir;
    const onCurrentBoard = hasCard(state.data, state.folder, id);

    // 列表视图没有画布卡片，只保留选中；画布视图才请求平移进可视区。
    const reveal = () => {
      if (get().view !== "graph") return;
      revealSerial += 1;
      set({ revealRequest: { id, nonce: revealSerial } });
    };

    if (dir && dir !== state.folder && (state.view !== "graph" || !onCurrentBoard)) {
      // 层级切换带 View Transition，提交后再选中，避免把选择写到旧目录上。
      get().openFolder(dir, {
        onCommit: () => {
          get().select(id, { detail: true });
          reveal();
        },
      });
      return;
    }
    if (note && state.view !== "graph") get().setView("graph");
    get().select(id, { detail: true });
    reveal();
  },

  setView: (view) => set({ view }),

  setMode: (mode) => {
    if (mode === get().mode) return;
    // 示例数据模式只调整演示数据；真实目录工作区不受影响。
    if (get().projectId !== null) return;
    set(initialState(mode));
  },

  undoLast: () => {
    const state = get();
    const entry = state.undo.at(-1);
    if (!entry) return;
    set({
      data: entry.data,
      folder: entry.folder,
      selected: entry.selected,
      undo: state.undo.slice(0, -1),
      returnFolder: null,
      status: `已撤销「${folderName(entry.folder)}」中的上一步。`,
    });
  },

  setStatus: (status) => set({ status }),

  notImplemented: (label) =>
    set({ status: `「${label}」将在后续阶段接入。` }),

  toggleDetail: () =>
    set((state) => ({ detailOpen: !state.detailOpen, sidebarOpen: false })),

  toggleSidebar: () =>
    set((state) => ({ sidebarOpen: !state.sidebarOpen, detailOpen: false })),

  closePanels: () => set({ sidebarOpen: false, detailOpen: false }),

  openSearch: () => set({ searchOpen: true }),

  closeSearch: () => set({ searchOpen: false }),

  clearRevealRequest: () => set({ revealRequest: null }),

  setCamera: (dir, camera) =>
    set((state) => ({ cameras: { ...state.cameras, [dir]: camera } })),

  moveCard: (folder, id, point) => {
    const state = get();
    const board = state.data.boards[folder];
    if (!board?.[id]) return;
    const data: WorkspaceData = {
      ...state.data,
      boards: { ...state.data.boards, [folder]: { ...board, [id]: point } },
    };
    set({ ...withUndo(state, data), status: "已调整卡片位置。" });
  },

  moveFolderCard: (folder, child, point) => {
    const state = get();
    // 真实目录接入后 folderBoards 初始为空，第一次拖动时按落点补上记录。
    if (folders[child]?.parent !== folder) return;
    const board = state.data.folderBoards[folder] ?? {};
    const data: WorkspaceData = {
      ...state.data,
      folderBoards: {
        ...state.data.folderBoards,
        [folder]: { ...board, [child]: point },
      },
    };
    set({ ...withUndo(state, data), status: "已调整文件夹位置。" });
  },

  openVersionDialog: (targetId, fork = false, existingId) => {
    const state = get();
    if (!fileFor(state.data, targetId)) return;
    const version = versionFor(state.data, targetId);
    if (
      !fork &&
      version &&
      latestVersionId(state.data, targetId) !== targetId
    ) {
      set({ status: "只有最新版可以继续修订，旧版请另开方案。" });
      return;
    }
    set({
      dialog: {
        kind: "version",
        targetId,
        fork,
        ...(existingId ? { existingId } : {}),
        trigger: activeTrigger(),
      },
    });
  },

  /** 拖线建关系：两端都必须是工作区里存在的文件，同向重复只提示。 */
  addReference: (from, to) => {
    const state = get();
    if (from === to) return;
    if (!fileFor(state.data, from) || !fileFor(state.data, to)) return;
    if (state.data.references.some((item) => item.from === from && item.to === to)) {
      set({ status: "这两份文件已经关联过。" });
      return;
    }
    const data: WorkspaceData = {
      ...state.data,
      references: [...state.data.references, { from, to }],
    };
    set({
      ...withUndo(state, data),
      status: `已记为「${nameFor(state.data, from)}」是「${nameFor(state.data, to)}」的参考资料。`,
    });
  },

  openMarkDialog: (targetId) => {
    if (!fileFor(get().data, targetId)) return;
    set({
      dialog: { kind: "mark", targetId, trigger: activeTrigger() },
    });
  },

  openNoteDialog: (noteId) => {
    const state = get();
    if (noteId && !state.data.notes[noteId]) return;
    set({
      dialog: { kind: "note", noteId: noteId ?? null, trigger: activeTrigger() },
    });
  },

  openPlaceDialog: () =>
    set({ dialog: { kind: "place", trigger: activeTrigger() } }),

  openNewEntryDialog: (entryKind) =>
    set({ dialog: { kind: "newEntry", entryKind, trigger: activeTrigger() } }),

  createEntry: async (name) => {
    const state = get();
    const entryKind =
      state.dialog?.kind === "newEntry" ? state.dialog.entryKind : "file";
    if (state.projectId === null) {
      return "示例工作区不写磁盘：接入真实目录后才能新建文件或文件夹。";
    }
    if (!isTauriRuntime()) return BROWSER_NOTICE;

    const dir = absoluteDirPath(state.rootPath, state.folder);
    set({ busy: true });
    try {
      const created = await invoke<string>("create_entry", {
        dir,
        name,
        kind: entryKind,
      });
      const finalName = created.split(/[\\/]/).pop() ?? name.trim();
      set({ busy: false, dialog: null });
      // 重新对账让新条目立刻出现在侧栏与画布上，不依赖监听事件是否及时到达。
      await get().refreshWorkspace();
      set({
        status: `已在「${folderName(state.folder)}」新建${
          entryKind === "folder" ? "文件夹" : "文件"
        }「${finalName}」。`,
      });
      return null;
    } catch (error) {
      set({ busy: false });
      return `新建失败：${errorMessage(error)}`;
    }
  },

  placeFile: (id, point) => {
    const state = get();
    const file = fileFor(state.data, id);
    if (!file) return;

    const folder = state.folder;
    const closing = state.dialog?.kind === "place" ? state.dialog : null;

    // 同一层画布上已有这张卡片：不重复放入，只定位并选中（原型 placeFile）。
    if (hasCard(state.data, folder, id)) {
      set({
        ...(closing ? { dialog: null } : {}),
        selected: id,
        view: "graph",
        detailOpen: true,
        sidebarOpen: false,
        status: `「${file.name}」已在「${folderName(folder)}」画布上，已为你定位。`,
      });
      restoreFocus(closing?.trigger ?? null);
      return;
    }

    const positions = { ...(state.data.boards[folder] ?? {}) };
    positions[id] = freePosition(
      state.data,
      folder,
      id,
      point ?? boardOrigin(state),
    );

    set({
      ...withUndo(state, {
        ...state.data,
        boards: { ...state.data.boards, [folder]: positions },
        // 显式放入即撤销「移出画布」的标记，后续自动放入不再跳过它。
        dismissed: state.data.dismissed.filter((item) => item !== id),
      }),
      ...(closing ? { dialog: null } : {}),
      selected: id,
      view: "graph",
      detailOpen: true,
      sidebarOpen: false,
      status: `已将「${file.name}」放入「${folderName(folder)}」。文件仍保留在原目录。`,
    });
    restoreFocus(closing?.trigger ?? null);
  },

  placeAllInFolder: () => {
    const state = get();
    const folder = state.folder;
    const pending = unplacedFiles(state.data, folder);
    if (pending.length === 0) return;

    // 一次铺开整层：每放下一张就更新 data，后续 freePosition 才能避开它。
    let data = state.data;
    const origin = boardOrigin(state);
    for (const file of pending) {
      const positions = { ...(data.boards[folder] ?? {}) };
      positions[file.id] = freePosition(data, folder, file.id, origin);
      data = { ...data, boards: { ...data.boards, [folder]: positions } };
    }

    const placed = new Set(pending.map((file) => file.id));
    data = { ...data, dismissed: data.dismissed.filter((id) => !placed.has(id)) };

    set({
      ...withUndo(state, data),
      status: `已把本层 ${pending.length} 个文件放入画布。`,
    });
  },

  closeDialog: () => {
    const state = get();
    if (!state.dialog) return;
    set({ dialog: null });
    restoreFocus(state.dialog.trigger);
  },

  openPreview: (id) => {
    const state = get();
    if (Object.hasOwn(state.data.notes, id)) return;
    // 已缺失的文件也允许打开：预览里会就地说明「文件已缺失」。
    if (!fileFor(state.data, id) && !state.data.missing.includes(id)) return;
    set({ preview: { id, trigger: activeTrigger() } });
  },

  closePreview: () => {
    const state = get();
    if (!state.preview) return;
    set({ preview: null });
    restoreFocus(state.preview.trigger);
  },

  createVersion: async (draft) => {
    const state = get();
    const invalid = validateVersionDraft(state.data, draft);
    if (invalid) return invalid;

    // 真实工作区：先让 Rust 把源文件复制到同目录，再把复制件登记为版本。
    // 示例工作区（projectId === null）保持原来的纯前端演示副本逻辑。
    let copiedFile: FileEntry | undefined;
    if (draft.method === "copy" && state.projectId !== null) {
      const file = fileFor(state.data, draft.targetId);
      if (!file) return "找不到这份文件。";
      const newName = versionCopyName(state.data, draft);
      if (!newName) return "无法生成新文件名。";

      try {
        const createdPath = await invoke<string>("duplicate_file", {
          sourcePath: pathFor(file, state.rootPath),
          newFileName: newName,
        });
        copiedFile = fileEntryFromCopiedPath(state.rootPath, createdPath, file);
      } catch (error) {
        return `复制文件失败：${errorMessage(error)}`;
      }
    }

    // 复制期间用户可能切了目录或改了状态，用最新状态构建画布位置。
    const current = get();
    const result = buildVersion(current.data, current.folder, draft, {
      copiedFile,
    });
    if (!result.ok) return result.error;

    const trigger = current.dialog?.trigger ?? null;
    set({
      ...withUndo(current, result.data),
      selected: result.targetId,
      view: "graph",
      detailOpen: true,
      sidebarOpen: false,
      status: result.status,
      dialog: null,
    });
    restoreFocus(trigger);
    return null;
  },

  saveNote: (draft) => {
    const state = get();
    const result = buildNote(state.data, state.folder, draft);
    if (!result.ok) return result.error;

    const trigger = state.dialog?.trigger ?? null;
    set({
      ...withUndo(state, result.data),
      selected: result.noteId,
      view: "graph",
      detailOpen: true,
      sidebarOpen: false,
      status: result.status,
      dialog: null,
    });
    restoreFocus(trigger);
    return null;
  },

  saveMark: (targetId, text) => {
    const state = get();
    if (!fileFor(state.data, targetId)) return "找不到这份文件。";
    const trimmed = text.trim();
    if (!trimmed && !state.data.marks[targetId]) {
      return "请输入标记文字。";
    }

    const marks = { ...state.data.marks };
    if (trimmed) marks[targetId] = trimmed;
    else delete marks[targetId];

    const trigger = state.dialog?.trigger ?? null;
    set({
      ...withUndo(state, { ...state.data, marks }),
      status: trimmed ? "已保存标记。" : "已移除标记。",
      dialog: null,
    });
    restoreFocus(trigger);
    return null;
  },

  adoptVersion: (id) => {
    const state = get();
    const route = routeFor(state.data, id);
    if (!route) return;
    set({
      ...withUndo(state, {
        ...state.data,
        adopted: { ...state.data.adopted, [route.family]: id },
      }),
      status: `已将「${routeLabel(state.data, id)}」设为当前采用。`,
    });
  },

  removeCard: (id) => {
    const state = get();
    if (!hasCard(state.data, state.folder, id)) return;
    const isNote = Boolean(state.data.notes[id]);

    const positions = { ...(state.data.boards[state.folder] ?? {}) };
    delete positions[id];
    const notes = { ...state.data.notes };
    if (isNote) delete notes[id];

    const data: WorkspaceData = {
      ...state.data,
      boards: { ...state.data.boards, [state.folder]: positions },
      notes,
      // 文件卡片被主动移出：记入名单，之后自动铺开时不再把它放回来。
      ...(isNote
        ? {}
        : { dismissed: [...new Set([...state.data.dismissed, id])] }),
    };
    // 卡片移出后不再引用这份文件，缺失标记随之清掉。
    data.missing = computeMissing(data);

    set({
      ...withUndo(state, data),
      selected: isNote ? null : state.selected,
      status: isNote ? "已移除便签。" : "已移出画布，文件仍在原目录。",
    });
  },

  openFile: async (id) => {
    const state = get();
    const file = fileFor(state.data, id);
    if (!file) return;
    const path = pathFor(file, state.rootPath);
    if (!isTauriRuntime()) {
      set({ status: "浏览器预览无法调用系统程序，请在桌面应用里打开文件。" });
      return;
    }
    try {
      await invoke("open_in_system", { path });
      set({ status: `已请求系统程序打开「${file.name}」。` });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      set({ status: `打开文件失败：${message}` });
    }
  },
}));
