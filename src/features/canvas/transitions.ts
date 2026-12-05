/**
 * 层级切换的镜头过渡（View Transitions）。
 *
 * 原型 `openFolder` 的过渡协议：
 * - `#viewport` 有 `view-transition-name: board`，进入/返回用不同的关键帧：
 *   旧层放大淡出、新层从 0.97 推入（进入）；反向则旧层缩小淡出、新层从 1.03 推入；
 * - 360ms，`cubic-bezier(.22,1,.36,1)`，transform-origin 跟随触发点（指针）；
 * - 浏览器不支持 View Transitions 时退回 240ms 的 `world` 淡入；
 * - `prefers-reduced-motion` 时直接切换。
 *
 * View Transitions 必须截取“更新前的 DOM”和“更新后的 DOM”，而 React 的状态提交
 * 是异步的，所以提交回调里用 `flushSync` 同步落 DOM，否则新快照仍是旧画面。
 */
import { flushSync } from "react-dom";

export type NavDirection = "in" | "out";

export interface ScreenPoint {
  x: number;
  y: number;
}

interface ViewTransitionLike {
  finished: Promise<void>;
  ready: Promise<void>;
  updateCallbackDone: Promise<void>;
}

type DocumentWithViewTransition = Document & {
  startViewTransition?: (
    callback: () => void | Promise<void>,
  ) => ViewTransitionLike;
};

const clamp = (value: number, low: number, high: number) =>
  Math.max(low, Math.min(high, value));

export function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

export function supportsViewTransition(): boolean {
  if (typeof document === "undefined") return false;
  return typeof (document as DocumentWithViewTransition).startViewTransition === "function";
}

/** 把指针位置换算成视口内坐标，写到 `--vt-x/--vt-y` 供关键帧取 transform-origin。 */
function setOrigin(origin?: ScreenPoint): void {
  const root = document.documentElement;
  if (!origin) {
    root.style.removeProperty("--vt-x");
    root.style.removeProperty("--vt-y");
    return;
  }
  const viewport = document.querySelector<HTMLElement>("[data-canvas-viewport]");
  const bounds = viewport?.getBoundingClientRect();
  const x = bounds ? clamp(origin.x - bounds.left, 0, bounds.width) : origin.x;
  const y = bounds ? clamp(origin.y - bounds.top, 0, bounds.height) : origin.y;
  root.style.setProperty("--vt-x", `${x}px`);
  root.style.setProperty("--vt-y", `${y}px`);
}

/** 不支持 View Transitions 时的退路：新层淡入，不动相机。 */
export function playBoardFade(): void {
  if (typeof document === "undefined") return;
  const world = document.querySelector<HTMLElement>("[data-canvas-world]");
  if (!world || typeof world.animate !== "function") return;
  world.getAnimations().forEach((animation) => animation.cancel());
  world.animate([{ opacity: 0.45 }, { opacity: 1 }], {
    duration: 240,
    easing: "cubic-bezier(.22,1,.36,1)",
  });
}

/**
 * 执行一次有方向的层级过渡。返回的 Promise 在过渡结束（或失败）后完成，
 * 调用方据此解除导航锁。
 */
export function runBoardTransition(
  direction: NavDirection,
  origin: ScreenPoint | undefined,
  commit: () => void,
): Promise<void> {
  const doc = document as DocumentWithViewTransition;
  if (typeof doc.startViewTransition !== "function") {
    commit();
    return Promise.resolve();
  }

  const root = document.documentElement;
  root.dataset.nav = direction;
  setOrigin(origin);

  try {
    const transition = doc.startViewTransition(() => {
      flushSync(commit);
    });
    return transition.finished
      .catch(() => {})
      .finally(() => {
        delete root.dataset.nav;
        root.style.removeProperty("--vt-x");
        root.style.removeProperty("--vt-y");
      });
  } catch {
    // 已有过渡在跑时 startViewTransition 会抛错：直接提交，别卡住导航锁。
    delete root.dataset.nav;
    commit();
    return Promise.resolve();
  }
}
