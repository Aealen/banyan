/**
 * 文件监听的 Tauri 桥：订阅 `fs-changed`、短窗口合并、调用 `stat_paths`
 * 补齐元数据，再把一批变化交给 store 增量应用。
 *
 * 浏览器预览没有 Tauri 运行时：这里不订阅也不报错，只在状态里标记
 * `unavailable`，侧栏给出「监听不可用」提示，刷新按钮仍可手动对账。
 */
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { isTauriRuntime } from "@/lib/directory";
import type { ScanEntry } from "@/lib/directory";
import type { FsChangedEvent, PathRename } from "@/lib/fsEvents";
import { useWorkspace } from "./workspace";

/** 前端二次合并窗口：Rust 已按 200ms 聚合，这里只削掉相邻批次的抖动。 */
const BATCH_MS = 80;

const UNAVAILABLE_MESSAGE =
  "浏览器预览不支持文件监听，磁盘变化需要点「刷新」手动同步；桌面应用中会自动更新。";

let unlisten: UnlistenFn | null = null;
let generation = 0;
let buffer: FsChangedEvent[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let flushing = false;

function clearTimer(): void {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
}

function releaseListener(): void {
  if (unlisten) {
    const off = unlisten;
    unlisten = null;
    off();
  }
}

/** 停止监听并释放前端订阅；浏览器环境保持「监听不可用」提示。 */
export function stopFsWatch(): void {
  generation += 1;
  buffer = [];
  clearTimer();
  releaseListener();
  if (isTauriRuntime()) {
    void invoke("unwatch_directory").catch(() => {});
  }
  if (useWorkspace.getState().watchStatus !== "unavailable") {
    useWorkspace.getState().setWatchStatus("idle", null);
  }
}

/** 开始监听；重复调用会替换旧订阅（切换工作区时）。 */
export async function startFsWatch(rootPath: string): Promise<void> {
  if (!isTauriRuntime()) {
    useWorkspace.getState().setWatchStatus("unavailable", UNAVAILABLE_MESSAGE);
    return;
  }

  generation += 1;
  const mine = generation;
  buffer = [];
  clearTimer();
  releaseListener();

  try {
    await invoke("watch_directory", { path: rootPath });
    // 期间又被 stop/start 过：让新的监听赢，不要再动 Rust 侧。
    if (mine !== generation) return;

    const off = await listen<FsChangedEvent>("fs-changed", (event) => {
      enqueue(event.payload, mine);
    });
    if (mine !== generation) {
      off();
      return;
    }
    unlisten = off;
    useWorkspace.getState().setWatchStatus("active", null);
  } catch (error) {
    if (mine !== generation) return;
    useWorkspace
      .getState()
      .setWatchStatus("error", `文件监听不可用：${messageOf(error)}`);
  }
}

/** 浏览器环境下显式标记监听不可用（启动时调用，示例工作区也提示）。 */
export function markWatchUnavailable(): void {
  if (isTauriRuntime()) return;
  useWorkspace.getState().setWatchStatus("unavailable", UNAVAILABLE_MESSAGE);
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return String(error);
}

function enqueue(payload: FsChangedEvent, mine: number): void {
  if (mine !== generation) return;
  if (!payload?.paths?.length) return;
  buffer.push(payload);
  scheduleDrain(mine);
}

function scheduleDrain(mine: number): void {
  if (timer || flushing) return;
  timer = setTimeout(() => {
    timer = null;
    void drain(mine);
  }, BATCH_MS);
}

async function drain(mine: number): Promise<void> {
  if (flushing) return;
  flushing = true;
  try {
    while (buffer.length) {
      if (mine !== generation) {
        buffer = [];
        return;
      }
      const events = buffer;
      buffer = [];

      const merged = mergeEvents(events);
      if (!merged) continue;

      const store = useWorkspace.getState();
      if (!store.projectId) continue;
      const projectId = store.projectId;

      // 只 stat 新增/修改/重命名目标的元数据；删除无需回读。
      const targets = new Set<string>([...merged.created, ...merged.modified]);
      for (const rename of merged.renames) targets.add(rename.to);

      let entries: ScanEntry[] = [];
      if (targets.size > 0) {
        try {
          entries = await invoke<ScanEntry[]>("stat_paths", {
            root: store.rootPath,
            paths: [...targets],
          });
        } catch (error) {
          console.warn("读取磁盘变化失败", error);
        }
      }
      // stat 期间可能切了工作区或停了监听：旧批次不要再落到新状态上。
      if (
        mine !== generation ||
        useWorkspace.getState().projectId !== projectId
      ) {
        continue;
      }

      useWorkspace.getState().applyFsBatch({ ...merged, entries });
    }
  } finally {
    flushing = false;
    if (buffer.length) scheduleDrain(mine);
  }
}

interface MergedEvents {
  created: string[];
  removed: string[];
  modified: string[];
  renames: PathRename[];
}

/** 把多条 `fs-changed` 合并成同一批；重命名涉及的路径不再重复处理。 */
function mergeEvents(events: FsChangedEvent[]): MergedEvents | null {
  const created = new Set<string>();
  const removed = new Set<string>();
  const modified = new Set<string>();
  const renames: PathRename[] = [];

  for (const event of events) {
    switch (event.kind) {
      case "rename": {
        for (let index = 0; index + 1 < event.paths.length; index += 2) {
          renames.push({ from: event.paths[index], to: event.paths[index + 1] });
        }
        break;
      }
      case "create":
        event.paths.forEach((path) => created.add(path));
        break;
      case "remove":
        event.paths.forEach((path) => removed.add(path));
        break;
      case "modify":
        event.paths.forEach((path) => modified.add(path));
        break;
      default:
        break;
    }
  }

  for (const rename of renames) {
    created.delete(rename.to);
    removed.delete(rename.from);
    modified.delete(rename.to);
    modified.delete(rename.from);
  }

  if (
    created.size === 0 &&
    removed.size === 0 &&
    modified.size === 0 &&
    renames.length === 0
  ) {
    return null;
  }

  return {
    created: [...created],
    removed: [...removed],
    modified: [...modified],
    renames,
  };
}
