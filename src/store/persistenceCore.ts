/**
 * 浏览器示例缓存的编排层（不含 window / 真实 store，全部依赖注入）。
 *
 * 语义（刷新闭环的关键）：浏览器示例工作区的**每次**状态变化都在订阅回调里
 * 同步写 localStorage —— 样例只有几十个节点，序列化毫秒级；Ctrl+R / IAB
 * reload 等任何关闭路径都不依赖 beforeunload / pagehide 是否触发。
 * 真实项目（SQLite）不经过这里，仍走 persistence 的 600ms 防抖。
 *
 * 结果字符串用于编排测试断言："written" / "unchanged" / "failed" / "offtarget"。
 */
import { snapshotWorkspace } from "@/lib/directory";
import type { SnapshotSource } from "@/lib/directory";
import { isSampleWorkspaceState, serializeBrowserCache, writeBrowserCache } from "./browserPreview";
import type { CacheStorage, SampleMode } from "./browserPreview";

/** 编排层关心的最小状态切面（真实 store 的子集，结构兼容）。 */
export interface ControllerState extends SnapshotSource {
  projectId: string | null;
  rootPath: string;
  mode: SampleMode;
}

export interface BrowserCacheHost {
  getState(): ControllerState;
  isTauriRuntime(): boolean;
  /** 每次取，storage 可能暂时不可用（隐私模式等）。 */
  storage(): CacheStorage | null;
  setStatus(message: string): void;
}

export type WriteResult = "written" | "unchanged" | "failed" | "offtarget";

export function createBrowserCacheController(host: BrowserCacheHost) {
  /** 最近一次成功写入的完整 envelope，去重基线。 */
  let lastCache: string | null = null;
  /** 当前跟踪的浏览器目标键：`browser:<mode>`；null 表示未跟踪。 */
  let targetKey: string | null = null;
  let warned = false;

  function targetOf(state: ControllerState): string | null {
    if (host.isTauriRuntime()) return null;
    if (!isSampleWorkspaceState(state.projectId, state.rootPath)) return null;
    return `browser:${state.mode}`;
  }

  /** 把当前 state 同步写进 cache；不变 / 写失败 / 目标不符时各自短路。 */
  function writeLatest(force = false): WriteResult {
    const state = host.getState();
    const target = targetOf(state);
    if (!target) return "offtarget";
    const storage = host.storage();
    if (!storage) {
      return reportFailure();
    }
    const raw = serializeBrowserCache(state.mode, snapshotWorkspace(state), state.data.files);
    if (!force && raw === lastCache) return "unchanged";
    if (!writeBrowserCache(storage, state.mode, raw)) {
      return reportFailure();
    }
    lastCache = raw;
    targetKey = target;
    warned = false;
    return "written";
  }

  function reportFailure(): "failed" {
    if (!warned) {
      warned = true;
      host.setStatus("浏览器本地缓存写入失败，刷新后可能丢失最近的画布调整。");
    }
    return "failed";
  }

  return {
    /**
     * 订阅回调入口：浏览器目标下**每次状态变化都同步写**（含相机），
     * 内容不变（status/瞬态字段）时去重短路。切到非浏览器目标（真实项目 /
     * Tauri 示例）时重置基线并停止写。
     */
    onStateChanged(state: ControllerState): WriteResult {
      const target = targetOf(state);
      if (!target) {
        if (targetKey !== null) {
          // 换到真实项目 / Tauri 示例：作浏览器侧基线失效，绝不把真实数据写进来。
          targetKey = null;
          lastCache = null;
        }
        return "offtarget";
      }
      if (target !== targetKey) {
        // 示例 ↔ 真实项目 ↔ 换演示模式：换键重建基线，下一写为全量。
        targetKey = target;
        lastCache = null;
      }
      return writeLatest();
    },

    /** 读最新状态；显式保存时重新写入，不依赖内存中的去重记录。 */
    flushNow(force = false): WriteResult {
      return writeLatest(force);
    },

    /** 测试与重置用。 */
    reset(): void {
      lastCache = null;
      targetKey = null;
      warned = false;
    },
  };
}
