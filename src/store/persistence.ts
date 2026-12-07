/**
 * 工作区持久化（两类目标互斥）：
 *
 * - 浏览器预览的示例工作区（projectId 为 null 且根路径是示例根）：**每次
 *   状态变化都在订阅回调里同步写 localStorage**（见 ./persistenceCore）。
 *   样例只有几十个节点，写入毫秒级；Ctrl+R / IAB reload 等任何关闭路径
 *   都不依赖 beforeunload / pagehide 是否触发。真实项目数据绝不进
 *   localStorage；Tauri 里的示例工作区不落任何缓存。
 * - 真实项目（Tauri 运行时 + projectId）：状态变化 600ms 防抖后调用 Rust
 *   的 `save_state`（SQLite），保存串行化，避免旧快照晚到覆盖新快照。
 *
 * 切换目标（真实项目 ↔ 示例 ↔ 换演示模式）时作废对方排队中的保存，防止
 * 互相污染。落库内容由 snapshotWorkspace 裁定；selectedRelation / dialog /
 * undo / layoutRequest 等瞬态状态不落库。
 */
import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime, snapshotWorkspace } from "@/lib/directory";
import { folders } from "@/lib/sample";
import { useWorkspace } from "./workspace";
import { createBrowserCacheController } from "./persistenceCore";
import {
  buildBrowserRestore,
  isSampleWorkspaceState,
  parseBrowserCache,
  readBrowserCache,
} from "./browserPreview";
import type { CacheStorage } from "./browserPreview";

const SAVE_DELAY = 600;

let started = false;
let timer: ReturnType<typeof setTimeout> | null = null;

interface SqliteSnapshot {
  projectId: string;
  rootPath: string;
  name: string;
  json: string;
}

/** 仅记录已写入的快照；排队中的保存要到真正执行时再判断是否重复。 */
let lastSaved: SqliteSnapshot | null = null;
let warnedProject: string | null = null;
/** 串行化 SQLite 保存，避免旧快照晚到覆盖新快照。 */
let queue: Promise<void> = Promise.resolve();

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return String(error);
}

async function persist(projectId: string, report: boolean): Promise<void> {
  const state = useWorkspace.getState();
  if (state.projectId !== projectId) return;
  // 排队时只记项目，实际写入前取最新状态，避免撤销后又写回旧坐标。
  const { rootPath, projectName: name } = state;
  const json = snapshotWorkspace(state);
  if (!report && lastSaved?.projectId === projectId && lastSaved.rootPath === rootPath &&
      lastSaved.name === name && lastSaved.json === json) return;

  try {
    await invoke("save_state", { projectId, rootPath, name, stateJson: json });
    lastSaved = { projectId, rootPath, name, json };
    warnedProject = null;
    if (report && useWorkspace.getState().projectId === projectId) {
      useWorkspace.getState().setStatus("已保存工作区。");
    }
  } catch (error) {
    // 自动保存连续失败只提示一次；显式保存始终反馈实际结果。
    if (useWorkspace.getState().projectId === projectId &&
        (report || warnedProject !== projectId)) {
      warnedProject = projectId;
      useWorkspace.getState().setStatus(`保存工作区失败：${messageOf(error)}`);
    }
  }
}

function enqueueSqliteSave(projectId: string, report = false): Promise<void> {
  queue = queue.then(() => persist(projectId, report));
  return queue;
}

/** localStorage 访问本身也可能因隐私设置抛异常，按无 storage 处理。 */
function browserStorage(): CacheStorage | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

/** 浏览器示例缓存编排：每次状态变化同步写，见 ./persistenceCore。 */
const browserCache = createBrowserCacheController({
  getState: () => useWorkspace.getState(),
  isTauriRuntime,
  storage: browserStorage,
  setStatus: (message) => useWorkspace.getState().setStatus(message),
});

function cancelSqliteTimer(): void {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
}

/**
 * 浏览器里恢复上次的示例画布；必须在 subscribe 之前同步执行，
 * 否则初始相机订阅会把刚读出的缓存覆盖掉。StrictMode 下本函数
 * 只会被调用一次（started guard）。
 */
function restoreBrowserSampleWorkspace(): void {
  if (isTauriRuntime()) return;
  const storage = browserStorage();
  if (!storage) return;
  const state = useWorkspace.getState();
  if (!isSampleWorkspaceState(state.projectId, state.rootPath)) return;

  const mode = state.mode;
  const cached = parseBrowserCache(readBrowserCache(storage, mode));
  const plan = cached ? buildBrowserRestore(cached, mode, { ...folders }) : null;
  if (!plan) {
    // 无缓存（首次启动用当前样例初始布局）或缓存不可用：按无缓存处理，
    // 不删除任何键，也不把初始状态提前写回。
    return;
  }
  useWorkspace.setState({
    data: plan.data,
    folder: plan.folder,
    selected: plan.selected,
    selections: {},
    cameras: plan.cameras,
    expanded: plan.expanded,
    view: plan.view,
    undo: [],
    redo: [],
    selectedRelation: null,
    relationUnlinkRequest: null,
    returnFolder: null,
    status: "已恢复上次的示例画布。",
  });
}

/** 启动一次即可；严格模式下组件重复挂载也不会重复订阅。 */
export function startWorkspacePersistence(): void {
  if (started) return;
  started = true;

  restoreBrowserSampleWorkspace();

  useWorkspace.subscribe((state, previous) => {
    if (browserCache.onStateChanged(state) !== "offtarget" || !state.projectId) {
      cancelSqliteTimer();
      lastSaved = null;
      return;
    }

    // 只有快照所用的字段变化才触发防抖。即使撤销回上次保存的内容，
    // 也要让排队中的任务看到最新状态，由实际写入时的快照去重。
    if (
      state.projectId === previous.projectId &&
      state.rootPath === previous.rootPath &&
      state.projectName === previous.projectName &&
      state.data === previous.data &&
      state.cameras === previous.cameras &&
      state.folder === previous.folder &&
      state.selected === previous.selected &&
      state.view === previous.view &&
      state.expanded === previous.expanded
    ) return;

    const { projectId } = state;
    scheduleSqliteSave(() => { void enqueueSqliteSave(projectId); });
  });
}

function scheduleSqliteSave(task: () => void): void {
  cancelSqliteTimer();
  timer = setTimeout(() => {
    timer = null;
    task();
  }, SAVE_DELAY);
}

/**
 * 立即保存工作区状态，不等 SQLite 防抖。显式保存需要反馈实际结果；
 * 拖放等静默冲刷仍只在失败时提示。
 */
export async function flushWorkspacePersistence({ report = false } = {}): Promise<void> {
  const state = useWorkspace.getState();
  const flushed = browserCache.flushNow(report);
  if (flushed !== "offtarget") {
    if (report) {
      state.setStatus(flushed === "failed" ? "保存示例画布失败。" : "已保存示例画布。");
    }
    return;
  }

  if (!state.projectId) {
    if (report) state.setStatus("桌面示例不保存。打开项目目录后可以保存工作区。");
    return;
  }
  cancelSqliteTimer();
  await enqueueSqliteSave(state.projectId, report);
}
