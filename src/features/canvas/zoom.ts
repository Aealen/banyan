/**
 * 相机缩放与滚轮语义缩放的纯逻辑（不含 DOM）。
 *
 * 原型常量：
 * - 可视缩放区间 0.50 ~ 2.20；
 * - 缩小到 0.65 时返回上一级；
 * - 放大到 1.38 且指针悬停在文件夹卡片上时进入该目录；
 * - 滚轮每像素按 `exp(-delta * 0.002)` 变化，单次 delta 夹在 ±180。
 */

export const MIN_ZOOM = 0.5;
export const MAX_ZOOM = 2.2;
/** 缩到这个倍率以下返回父级。 */
export const PARENT_ZOOM = 0.65;
/** 放大到这个倍率以上、且指向文件夹时进入。 */
export const FOLDER_ZOOM = 1.38;
/** 缩放按钮每次的倍率。 */
export const ZOOM_STEP = 1.15;
/** 方向键平移相机的步长（视口像素）。 */
export const PAN_STEP = 48;
/** 方向键移动卡片的步长（世界坐标）。 */
export const ARROW_STEP = 16;
/** 拖动判定阈值：超过 5px 才算拖动。 */
export const DRAG_THRESHOLD = 5;
/** 卡片/文件夹的最小坐标。 */
export const MIN_POSITION = 12;

export function clamp(value: number, low: number, high: number): number {
  return Math.max(low, Math.min(high, value));
}

export function clampZoom(zoom: number): number {
  return clamp(zoom, MIN_ZOOM, MAX_ZOOM);
}

/** 滚轮增量 → 目标倍率。 */
export function wheelZoom(zoom: number, deltaY: number): number {
  return clampZoom(zoom * Math.exp(-deltaY * 0.002));
}

export interface WheelContext {
  /** deltaY 的符号：正数向下滚（缩小），负数向上滚（放大）。 */
  direction: number;
  /** 应用滚轮增量后的目标倍率。 */
  zoom: number;
  /** 当前层的父目录 id。 */
  parent: string | null;
  /** 指针正下方的文件夹卡片 id（没有则 null）。 */
  folderUnderPointer: string | null;
}

/**
 * 语义缩放的目的地：缩小到阈值返回父级，放大到阈值且指着文件夹则进入。
 * 返回 null 表示这次滚轮只缩放、不切层。
 */
export function wheelDestination({
  direction,
  zoom,
  parent,
  folderUnderPointer,
}: WheelContext): string | null {
  if (direction > 0 && zoom <= PARENT_ZOOM) return parent;
  if (direction < 0 && zoom >= FOLDER_ZOOM) return folderUnderPointer;
  return null;
}
