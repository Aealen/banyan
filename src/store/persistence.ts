/**
 * 工作区持久化：状态变化后 600ms 防抖调用 Rust 的 `save_state`。
 *
 * 只保存 boards / folderBoards / versions / routes / notes / marks / adopted /
 * references / cameras / folder / selected；files 每次启动由 `scan_directory`
 * 重建，避免把磁盘现状写死进库。
 *
 * 浏览器预览没有 Tauri 运行时，`projectId` 恒为 null，这里不会触发任何 invoke。
 */
import { invoke } from "@tauri-apps/api/core";
import { snapshotWorkspace } from "@/lib/directory";
import { useWorkspace } from "./workspace";

const SAVE_DELAY = 600;

let started = false;
let timer: ReturnType<typeof setTimeout> | null = null;
let lastSaved: string | null = null;
let warned = false;
/** 串行化保存，避免旧快照晚到覆盖新快照。 */
let queue: Promise<void> = Promise.resolve();

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return String(error);
}

async function persist(
  projectId: string,
  rootPath: string,
  name: string,
  json: string,
): Promise<void> {
  try {
    await invoke("save_state", {
      projectId,
      rootPath,
      name,
      stateJson: json,
    });
    lastSaved = json;
    warned = false;
  } catch (error) {
    // 连续失败只提示一次，避免每 600ms 刷新状态栏。
    if (!warned) {
      warned = true;
      useWorkspace.getState().setStatus(`保存工作区失败：${messageOf(error)}`);
    }
  }
}

/** 启动一次即可；严格模式下组件重复挂载也不会重复订阅。 */
export function startWorkspacePersistence(): void {
  if (started) return;
  started = true;

  useWorkspace.subscribe((state) => {
    if (!state.projectId) {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      lastSaved = null;
      return;
    }

    const json = snapshotWorkspace(state);
    if (json === lastSaved) return;

    if (timer) clearTimeout(timer);
    const { projectId, rootPath, projectName } = state;
    timer = setTimeout(() => {
      timer = null;
      queue = queue.then(() => persist(projectId, rootPath, projectName, json));
    }, SAVE_DELAY);
  });
}

/**
 * 立即落盘当前快照（拖放、放入文件等动作后调用，不等 600ms 防抖）。
 * 没有真实项目（示例工作区）或快照没变化时直接返回。
 */
export function flushWorkspacePersistence(): void {
  const state = useWorkspace.getState();
  if (!state.projectId) return;
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  const json = snapshotWorkspace(state);
  if (json === lastSaved) return;
  const { projectId, rootPath, projectName } = state;
  queue = queue.then(() => persist(projectId, rootPath, projectName, json));
}
