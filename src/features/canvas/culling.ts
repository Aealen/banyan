/**
 * 画布视口裁剪的纯计算（不含 DOM，方便单独推演与测试）。
 *
 * 相机把 world 映射到视口：`屏幕 = world * zoom + (camera.x, camera.y)`。
 * 反解得到当前可见的世界矩形，再向四周各多留一屏，落在矩形内的卡片才渲染。
 * 拖拽中的卡片由调用方额外放行（它跟着指针走，必须始终存在）。
 */
import type { Camera } from "@/lib/workspace";

export interface Size {
  width: number;
  height: number;
}

/** 世界坐标下的卡片外框。 */
export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WorldRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** 视口外额外保留的屏数：1 表示上下左右各多渲染一屏。 */
export const CULL_MARGIN_SCREENS = 1;

/**
 * 相机 + 视口尺寸 → 可见世界矩形（含 `marginScreens` 屏余量）。
 *
 * 视口为 0（尚未测量）时返回空矩形，调用方应据此关闭裁剪，
 * 避免首帧把卡片全部藏掉、测不到尺寸。
 */
export function visibleWorldRect(
  camera: Camera,
  viewport: Size,
  marginScreens: number = CULL_MARGIN_SCREENS,
): WorldRect {
  const zoom = camera.zoom || 1;
  const width = viewport.width / zoom;
  const height = viewport.height / zoom;
  const left = -camera.x / zoom;
  const top = -camera.y / zoom;
  return {
    left: left - width * marginScreens,
    top: top - height * marginScreens,
    right: left + width * (1 + marginScreens),
    bottom: top + height * (1 + marginScreens),
  };
}

/** 卡片外框与矩形是否相交（边缘相接不算，避免刚好卡在边界反复进出）。 */
export function intersects(rect: WorldRect, box: Box): boolean {
  return (
    box.x < rect.right &&
    box.x + box.width > rect.left &&
    box.y < rect.bottom &&
    box.y + box.height > rect.top
  );
}
