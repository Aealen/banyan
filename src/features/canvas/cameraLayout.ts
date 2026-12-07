/**
 * 相机可用区域与遮挡避让的纯几何计算（不含 DOM）。
 *
 * 坐标约定：矩形都在视口坐标系里，原点是画布 viewport 的左上角，单位是屏幕像素。
 * 浮层（项目地图、未放入提示条）会实际盖住画布，fit 时不能按整块视口计算；
 * 但也不能永远扣掉一条固定高度的空带，因此按每次传入的真实边界求最大空矩形。
 */

export interface Size {
  width: number;
  height: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 与 DOMRect 同构的最小字段，便于把测量结果直接传进来。 */
export interface RectLike {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface LayoutOptions {
  /** 视口四周留白（屏幕像素）。 */
  padding?: number;
  /** 与浮层之间至少留出的缝（屏幕像素）。 */
  gap?: number;
}

export interface FitOptions extends LayoutOptions {
  /** 窄窗口下优先保证可读性的最小倍率。 */
  minZoom?: number;
  /** 适应内容时最多放大到原尺寸。 */
  maxZoom?: number;
  /**
   * 内容的实际形状（世界坐标矩形，如每张卡片的 rect）。
   * 给了就先尝试整视口 fit：包围盒装进整个 inset 视口，再按形状验证是否
   * 真的压到浮层——L 形内容在浮层方向的“空角”不算碰撞，可拿到远高于
   * 按包围盒避让的倍率；有碰撞则退回自由区保守路径。
   */
  shapes?: readonly ContentBox[];
}

/** 内容在世界坐标里的包围盒；省略 x/y 表示从原点开始。 */
export interface ContentBox extends Size {
  x?: number;
  y?: number;
}

export interface FitResult {
  /** 相机平移量（屏幕像素）。 */
  x: number;
  y: number;
  zoom: number;
  /** 实际用于摆放内容的空矩形，便于调用方或测试检查是否避开浮层。 */
  area: Rect;
}

export interface RevealOffset {
  /** 让目标矩形进入可用区所需的屏幕平移量。 */
  dx: number;
  dy: number;
}

const EPSILON = 1e-6;

export function localRect(viewport: RectLike, rect: RectLike): Rect | null {
  if (viewport.width <= 0 || viewport.height <= 0) return null;
  if (rect.width <= 0 || rect.height <= 0) return null;
  return {
    x: rect.left - viewport.left,
    y: rect.top - viewport.top,
    width: rect.width,
    height: rect.height,
  };
}

/** 两个矩形是否真正重叠；边缘相接不算，避免浮层边缘反复触发避让。 */
export function overlaps(a: Rect, b: Rect): boolean {
  return (
    a.x < b.x + b.width - EPSILON &&
    a.x + a.width > b.x + EPSILON &&
    a.y < b.y + b.height - EPSILON &&
    a.y + a.height > b.y + EPSILON
  );
}

/** 把矩形裁到边界内；完全在边界外时返回 null。 */
export function clipRect(rect: Rect, bounds: Rect): Rect | null {
  const left = Math.max(rect.x, bounds.x);
  const top = Math.max(rect.y, bounds.y);
  const right = Math.min(rect.x + rect.width, bounds.x + bounds.width);
  const bottom = Math.min(rect.y + rect.height, bounds.y + bounds.height);
  if (right - left <= EPSILON || bottom - top <= EPSILON) return null;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

function insetBounds(viewport: Size, padding: number): Rect {
  const safePadding = Math.max(0, padding);
  return {
    x: safePadding,
    y: safePadding,
    width: Math.max(0, viewport.width - safePadding * 2),
    height: Math.max(0, viewport.height - safePadding * 2),
  };
}

function inflate(rect: Rect, gap: number): Rect {
  const safeGap = Math.max(0, gap);
  return {
    x: rect.x - safeGap,
    y: rect.y - safeGap,
    width: rect.width + safeGap * 2,
    height: rect.height + safeGap * 2,
  };
}

function areaOf(rect: Rect): number {
  return rect.width * rect.height;
}

function uniqueSorted(values: number[]): number[] {
  const sorted = [...values].sort((a, b) => a - b);
  const result: number[] = [];
  for (const value of sorted) {
    if (!result.length || Math.abs(value - result[result.length - 1]) > 0.01) {
      result.push(value);
    }
  }
  return result;
}

/**
 * 视口内避开所有浮层的空矩形候选。
 *
 * 用浮层的左右/上下边界把视口切成若干区间，枚举完全不含浮层的矩形并按面积从大到小排序。
 * 浮层只占右下角时，左侧仍然是一个整高的候选区域，不会整块扣掉底部一条空带；
 * 浮层收起后尺寸变小，候选区域自然变大。
 */
export function freeAreas(
  viewport: Size,
  obstacles: Rect[],
  options: LayoutOptions = {},
): Rect[] {
  const bounds = insetBounds(viewport, options.padding ?? 24);
  if (bounds.width <= 0 || bounds.height <= 0) return [];

  const gap = options.gap ?? 8;
  const blocked = obstacles
    .map((obstacle) => clipRect(inflate(obstacle, gap), bounds))
    .filter((rect): rect is Rect => rect !== null);

  if (!blocked.length) return [bounds];

  const xs = uniqueSorted([
    bounds.x,
    bounds.x + bounds.width,
    ...blocked.flatMap((rect) => [rect.x, rect.x + rect.width]),
  ]);
  const ys = uniqueSorted([
    bounds.y,
    bounds.y + bounds.height,
    ...blocked.flatMap((rect) => [rect.y, rect.y + rect.height]),
  ]);

  const areas: Rect[] = [];
  for (let xi = 0; xi < xs.length - 1; xi += 1) {
    for (let xj = xi + 1; xj < xs.length; xj += 1) {
      const width = xs[xj] - xs[xi];
      if (width <= EPSILON) continue;
      for (let yi = 0; yi < ys.length - 1; yi += 1) {
        for (let yj = yi + 1; yj < ys.length; yj += 1) {
          const height = ys[yj] - ys[yi];
          if (height <= EPSILON) continue;
          const candidate = { x: xs[xi], y: ys[yi], width, height };
          if (blocked.some((rect) => overlaps(candidate, rect))) continue;
          areas.push(candidate);
        }
      }
    }
  }

  return areas.sort((a, b) => areaOf(b) - areaOf(a));
}

/** 视口内可用的最大空矩形；浮层遮满时退回加了 padding 的整块视口。 */
export function usableViewRect(
  viewport: Size,
  obstacles: Rect[],
  options: LayoutOptions = {},
): Rect {
  return (
    freeAreas(viewport, obstacles, options)[0] ??
    insetBounds(viewport, options.padding ?? 24)
  );
}

/**
 * 适应内容：在避开浮层的空矩形里选能给出最大自然倍率的一块，并把内容居中。
 *
 * 自然倍率低于最小可读倍率时仍然使用这块空矩形，只是把倍率抬到下限：
 * 内容会溢出，但优先保住可读性，同时把浮层占掉的角落让出来（而不是回到
 * 整块视口居中、让底部浮层盖住便签）；溢出部分可通过平移查看。
 */
export function fitView(
  viewport: Size,
  content: ContentBox,
  obstacles: Rect[],
  options: FitOptions = {},
): FitResult {
  const padding = options.padding ?? 24;
  const gap = options.gap ?? 8;
  // 默认下限与 zoom.ts 的 MIN_ZOOM 一致（0.5）：宁可溢出靠平移查看，
  // 也不把四版本链这类横向内容缩到读不清。
  const minZoom = Math.max(0.01, options.minZoom ?? 0.5);
  const maxZoom = Math.max(minZoom, options.maxZoom ?? 1);
  const bounds = insetBounds(viewport, padding);

  if (content.width <= 0 || content.height <= 0) {
    return { x: 0, y: 0, zoom: 1, area: bounds };
  }

  const contentX = content.x ?? 0;
  const contentY = content.y ?? 0;

  // 形状感知候选：包围盒直接装整块 inset 视口，倍率必然不低于自由区路径
  // （整视口 ⊇ 任何空矩形）；仅当真实节点形状仍压到浮层时才放弃。
  const shapes = options.shapes;
  if (shapes && shapes.length) {
    const fullScale = Math.min(
      maxZoom,
      bounds.width / content.width,
      bounds.height / content.height,
    );
    const fullZoom = Math.min(maxZoom, Math.max(minZoom, fullScale));
    const scaledWidth = content.width * fullZoom;
    const scaledHeight = content.height * fullZoom;
    const x =
      bounds.x + (bounds.width - scaledWidth) / 2 - contentX * fullZoom;
    const y =
      bounds.y + (bounds.height - scaledHeight) / 2 - contentY * fullZoom;
    const blocked = obstacles.map((obstacle) => inflate(obstacle, gap));
    const touches = shapes.some((shape) => {
      const rect: Rect = {
        x: x + (shape.x ?? 0) * fullZoom,
        y: y + (shape.y ?? 0) * fullZoom,
        width: shape.width * fullZoom,
        height: shape.height * fullZoom,
      };
      return blocked.some((obstacle) => overlaps(rect, obstacle));
    });
    if (!touches) {
      return { x, y, zoom: fullZoom, area: bounds };
    }
  }

  const areas = freeAreas(viewport, obstacles, { padding, gap });
  const candidates = areas.length ? areas : [bounds];
  let best = candidates[0];
  let bestScale = Number.NEGATIVE_INFINITY;

  for (const area of candidates) {
    const scale = Math.min(
      maxZoom,
      area.width / content.width,
      area.height / content.height,
    );
    if (
      scale > bestScale + EPSILON ||
      (Math.abs(scale - bestScale) <= EPSILON &&
        areaOf(area) > areaOf(best))
    ) {
      best = area;
      bestScale = scale;
    }
  }

  const area = best;
  const zoom = Math.min(maxZoom, Math.max(minZoom, bestScale));
  const scaledWidth = content.width * zoom;
  const scaledHeight = content.height * zoom;

  return {
    x:
      area.x +
      (area.width - scaledWidth) / 2 -
      (content.x ?? 0) * zoom,
    y:
      area.y +
      (area.height - scaledHeight) / 2 -
      (content.y ?? 0) * zoom,
    zoom,
    area,
  };
}

/**
 * 把目标矩形移进可用区：只在它越界或与浮层相交时做最小平移。
 *
 * 候选位置由「夹回 padding 内」和「贴到每个浮层的四边」组合而成，
 * 从中选位移最小且不与任何浮层相交的位置；目标本身已经可见时返回 (0, 0)。
 */
export function revealOffset(
  box: Rect,
  viewport: Size,
  obstacles: Rect[],
  options: LayoutOptions = {},
): RevealOffset {
  const bounds = insetBounds(viewport, options.padding ?? 18);
  if (bounds.width <= 0 || bounds.height <= 0) return { dx: 0, dy: 0 };

  const gap = options.gap ?? 8;
  const blocked = obstacles.map((obstacle) => inflate(obstacle, gap));

  const minX = bounds.x;
  const maxX = Math.max(minX, bounds.x + bounds.width - box.width);
  const minY = bounds.y;
  const maxY = Math.max(minY, bounds.y + bounds.height - box.height);
  const clampedX = Math.min(Math.max(box.x, minX), maxX);
  const clampedY = Math.min(Math.max(box.y, minY), maxY);

  const xs = uniqueSorted([
    clampedX,
    ...blocked.flatMap((rect) => [rect.x - box.width, rect.x + rect.width]),
  ]).filter((value) => value >= minX - EPSILON && value <= maxX + EPSILON);
  const ys = uniqueSorted([
    clampedY,
    ...blocked.flatMap((rect) => [rect.y - box.height, rect.y + rect.height]),
  ]).filter((value) => value >= minY - EPSILON && value <= maxY + EPSILON);

  let best: { x: number; y: number; score: number } | null = null;
  for (const x of xs) {
    for (const y of ys) {
      const candidate = { x, y, width: box.width, height: box.height };
      if (blocked.some((rect) => overlaps(candidate, rect))) continue;
      const dx = x - box.x;
      const dy = y - box.y;
      const score = dx * dx + dy * dy;
      if (!best || score < best.score) best = { x, y, score };
    }
  }

  if (!best) {
    return { dx: clampedX - box.x, dy: clampedY - box.y };
  }
  return { dx: best.x - box.x, dy: best.y - box.y };
}
