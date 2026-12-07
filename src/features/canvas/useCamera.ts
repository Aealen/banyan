/**
 * 每层相机（world 的 translate + scale）。
 *
 * 相机存在 `store.cameras[folder]`，一层一份：
 * - `fitted: true` 表示这一层还没被手动调整过，每次进入都按内容重新自适应；
 * - 平移/缩放后写回 `fitted: false`，下次进来保持原位；
 * - 返回父级时 store 会删掉父层相机，于是这里会再次自适应（原型行为）。
 *
 * 坐标约定：相机坐标是相对视口的屏幕像素；world 内部一律是画布坐标。
 */
import { useCallback, useLayoutEffect, useRef } from "react";
import type { RefObject } from "react";
import { useWorkspace } from "@/store/workspace";
import type { Camera, Point } from "@/lib/workspace";
import { clamp, clampZoom, MIN_ZOOM } from "./zoom";
import {
  fitView,
  localRect,
  revealOffset,
  type ContentBox,
  type Rect,
} from "./cameraLayout";

export const DEFAULT_CAMERA: Camera = { x: 0, y: 0, zoom: 1, fitted: true };

/** 浮在画布上、会遮挡内容的控件；每次计算时现量，收起后自动释放所占区域。 */
const OVERLAY_SELECTOR = ".project-map-slot, .unplaced-bar";
/** 适应内容时四周留白与浮层缝；连线可能绕到内容框外，留白给足。 */
const FIT_PADDING = 48;
const FIT_GAP = 10;
/** 可读性下限与 MIN_ZOOM 一致：宁可溢出靠平移，也不把版本链缩到读不清。 */
const FIT_MIN_ZOOM = MIN_ZOOM;
/** 定位单张卡片时四周的留白与浮层缝。 */
const REVEAL_PADDING = 18;
const REVEAL_GAP = 8;

export interface BoardSize {
  width: number;
  height: number;
}

/** 与原型 setCamera 一致：四周至少保留一段可见画布，避免拖到内容完全消失。 */
function clampCamera(
  next: Camera,
  width: number,
  height: number,
  world: BoardSize,
): Camera {
  if (!world.width) return next;
  const marginX = Math.min(64, width / 4, (world.width * next.zoom) / 2);
  const marginY = Math.min(64, height / 4, (world.height * next.zoom) / 2);
  return {
    ...next,
    x: clamp(next.x, marginX - world.width * next.zoom, width - marginX),
    y: clamp(next.y, marginY - world.height * next.zoom, height - marginY),
  };
}

export interface CameraController {
  camera: Camera;
  cameraRef: RefObject<Camera>;
  worldSizeRef: RefObject<BoardSize>;
  /** 写入相机（会先按视口与世界尺寸夹紧）。 */
  applyCamera: (next: Camera) => void;
  setBoardSize: (size: BoardSize) => void;
  /**
   * 适应内容：缩放不高于 100%，但不低于 MIN_ZOOM（0.5）；可传入内容的实际
   * 包围盒与各卡片的真实形状——给了形状会先尝试整视口取景，仅当节点真的
   * 压到浮层时才按自由区保守避让（L 形内容不再被包围盒拖累倍率）。
   */
  fit: (content?: ContentBox, shapes?: readonly ContentBox[]) => void;
  /** 视口坐标 → 画布坐标。 */
  viewPosition: (x: number, y: number) => Point;
  /** 以某个视口点为锚缩放。 */
  zoomAt: (zoom: number, point: Point) => void;
  /** 以视口中心为锚缩放（缩放按钮用）。 */
  zoomFromCenter: (factor: number) => void;
  /** 把元素平移进可视区（返回点高亮、焦点跟随）。 */
  reveal: (element: HTMLElement) => void;
  /**
   * 按世界坐标把一张卡片平移进可视区。
   *
   * 视口裁剪后卡片可能还没有挂到 DOM（目标在屏幕外），不能依赖元素测量，
   * 因此定位统一走这里；坐标与尺寸直接来自 store / 缓存。
   */
  revealBox: (box: { x: number; y: number; width: number; height: number }) => void;
}

export function useCamera(
  folder: string,
  viewportRef: RefObject<HTMLDivElement | null>,
  worldRef: RefObject<HTMLDivElement | null>,
): CameraController {
  const stored = useWorkspace((state) => state.cameras[folder]);
  const storeCamera = useWorkspace((state) => state.setCamera);
  const camera = stored ?? DEFAULT_CAMERA;

  const cameraRef = useRef<Camera>(camera);
  const worldSizeRef = useRef<BoardSize>({ width: 0, height: 0 });

  const applyCamera = useCallback(
    (next: Camera) => {
      const viewport = viewportRef.current;
      let clamped = next;
      if (viewport) {
        const width = viewport.clientWidth;
        const height = viewport.clientHeight;
        if (width && height) {
          clamped = clampCamera(next, width, height, worldSizeRef.current);
        }
      }
      cameraRef.current = clamped;
      storeCamera(folder, clamped);
      const world = worldRef.current;
      if (world) {
        world.style.transform = `translate(${clamped.x}px, ${clamped.y}px) scale(${clamped.zoom})`;
      }
    },
    [folder, storeCamera, viewportRef, worldRef],
  );

  const setBoardSize = useCallback(
    (size: BoardSize) => {
      worldSizeRef.current = size;
      const world = worldRef.current;
      if (world) {
        world.style.width = `${size.width}px`;
        world.style.height = `${size.height}px`;
      }
    },
    [worldRef],
  );

  /**
   * 现量视口内的遮挡浮层。只在 fit/定位这些离散动作里调用，
   * 不进渲染循环、也不写 React 状态。
   */
  const measureObstacles = useCallback((): Rect[] => {
    const viewport = viewportRef.current;
    if (!viewport) return [];
    const bounds = viewport.getBoundingClientRect();
    const obstacles: Rect[] = [];
    viewport.querySelectorAll<HTMLElement>(OVERLAY_SELECTOR).forEach((element) => {
      const measured = localRect(bounds, element.getBoundingClientRect());
      if (measured) obstacles.push(measured);
    });
    return obstacles;
  }, [viewportRef]);

  const fit = useCallback(
    (content?: ContentBox, shapes?: readonly ContentBox[]) => {
      const viewport = viewportRef.current;
      if (!viewport) return;
      const width = viewport.clientWidth;
      const height = viewport.clientHeight;
      if (!width || !height) return;
      const size = worldSizeRef.current;
      // 内容包围盒可能不从原点开始（画布上方留白不参与取景）；没传时退回整块 world。
      const box = content ?? { x: 0, y: 0, width: size.width, height: size.height };
      // 按实际浮层边界取可用区；形状感知候选在 fitView 内部先行验证。
      const next = fitView(
        { width, height },
        box,
        measureObstacles(),
        {
          padding: FIT_PADDING,
          gap: FIT_GAP,
          minZoom: FIT_MIN_ZOOM,
          ...(shapes && shapes.length ? { shapes } : {}),
        },
      );
      applyCamera({ x: next.x, y: next.y, zoom: next.zoom, fitted: true });
    },
    [applyCamera, measureObstacles, viewportRef],
  );

  const viewPosition = useCallback((x: number, y: number): Point => {
    const view = cameraRef.current;
    return { x: (x - view.x) / view.zoom, y: (y - view.y) / view.zoom };
  }, []);

  const zoomAt = useCallback(
    (zoom: number, point: Point) => {
      const anchor = viewPosition(point.x, point.y);
      applyCamera({
        x: point.x - anchor.x * zoom,
        y: point.y - anchor.y * zoom,
        zoom,
        fitted: false,
      });
    },
    [applyCamera, viewPosition],
  );

  const zoomFromCenter = useCallback(
    (factor: number) => {
      const viewport = viewportRef.current;
      if (!viewport) return;
      zoomAt(clampZoom(cameraRef.current.zoom * factor), {
        x: viewport.clientWidth / 2,
        y: viewport.clientHeight / 2,
      });
    },
    [viewportRef, zoomAt],
  );

  const reveal = useCallback(
    (element: HTMLElement) => {
      const viewport = viewportRef.current;
      if (!viewport) return;
      const view = cameraRef.current;
      const { zoom } = view;
      const box = {
        x: view.x + element.offsetLeft * zoom,
        y: view.y + element.offsetTop * zoom,
        width: element.offsetWidth * zoom,
        height: element.offsetHeight * zoom,
      };
      const { dx, dy } = revealOffset(
        box,
        { width: viewport.clientWidth, height: viewport.clientHeight },
        measureObstacles(),
        { padding: REVEAL_PADDING, gap: REVEAL_GAP },
      );
      if (dx || dy) {
        applyCamera({ x: view.x + dx, y: view.y + dy, zoom, fitted: false });
      }
    },
    [applyCamera, measureObstacles, viewportRef],
  );

  const revealBox = useCallback(
    (box: { x: number; y: number; width: number; height: number }) => {
      const viewport = viewportRef.current;
      if (!viewport) return;
      const view = cameraRef.current;
      const { zoom } = view;
      const screenBox = {
        x: view.x + box.x * zoom,
        y: view.y + box.y * zoom,
        width: box.width * zoom,
        height: box.height * zoom,
      };
      const { dx, dy } = revealOffset(
        screenBox,
        { width: viewport.clientWidth, height: viewport.clientHeight },
        measureObstacles(),
        { padding: REVEAL_PADDING, gap: REVEAL_GAP },
      );
      if (dx || dy) {
        applyCamera({ x: view.x + dx, y: view.y + dy, zoom, fitted: false });
      }
    },
    [applyCamera, measureObstacles, viewportRef],
  );

  // store 中的相机变了（切层、撤销、缩放按钮）→ 同步 ref 与 world 变换。
  useLayoutEffect(() => {
    cameraRef.current = camera;
  }, [camera]);

  useLayoutEffect(() => {
    const world = worldRef.current;
    if (!world) return;
    world.style.transform = `translate(${camera.x}px, ${camera.y}px) scale(${camera.zoom})`;
  }, [camera.x, camera.y, camera.zoom, worldRef]);

  return {
    camera,
    cameraRef,
    worldSizeRef,
    applyCamera,
    setBoardSize,
    fit,
    viewPosition,
    zoomAt,
    zoomFromCenter,
    reveal,
    revealBox,
  };
}
