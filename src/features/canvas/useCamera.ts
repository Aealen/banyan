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
import { clamp, clampZoom } from "./zoom";

export const DEFAULT_CAMERA: Camera = { x: 0, y: 0, zoom: 1, fitted: true };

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
  /** 适应内容：缩放不高于 100%，但不小于 85%。 */
  fit: () => void;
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

  const fit = useCallback(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const width = viewport.clientWidth;
    const height = viewport.clientHeight;
    if (!width || !height) return;
    const size = worldSizeRef.current;
    // 窄窗口优先让文字可读，剩余内容通过平移查看（原型 fitCanvas）。
    const preferred = Math.min(
      1,
      width / (size.width || width),
      height / (size.height || height),
    );
    const zoom = Math.max(0.85, preferred);
    applyCamera({ x: 0, y: 0, zoom, fitted: true });
  }, [applyCamera, viewportRef]);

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
      const padding = 18;
      const view = cameraRef.current;
      const { zoom } = view;
      const left = view.x + element.offsetLeft * zoom;
      const top = view.y + element.offsetTop * zoom;
      const rightPadding = Math.max(
        padding,
        viewport.clientWidth - padding - element.offsetWidth * zoom,
      );
      const bottomPadding = Math.max(
        padding,
        viewport.clientHeight - padding - element.offsetHeight * zoom,
      );
      const x = view.x + clamp(left, padding, rightPadding) - left;
      const y = view.y + clamp(top, padding, bottomPadding) - top;
      if (x !== view.x || y !== view.y) {
        applyCamera({ x, y, zoom, fitted: false });
      }
    },
    [applyCamera, viewportRef],
  );

  const revealBox = useCallback(
    (box: { x: number; y: number; width: number; height: number }) => {
      const viewport = viewportRef.current;
      if (!viewport) return;
      const padding = 18;
      const view = cameraRef.current;
      const { zoom } = view;
      const left = view.x + box.x * zoom;
      const top = view.y + box.y * zoom;
      const rightPadding = Math.max(
        padding,
        viewport.clientWidth - padding - box.width * zoom,
      );
      const bottomPadding = Math.max(
        padding,
        viewport.clientHeight - padding - box.height * zoom,
      );
      const x = view.x + clamp(left, padding, rightPadding) - left;
      const y = view.y + clamp(top, padding, bottomPadding) - top;
      if (x !== view.x || y !== view.y) {
        applyCamera({ x, y, zoom, fitted: false });
      }
    },
    [applyCamera, viewportRef],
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
