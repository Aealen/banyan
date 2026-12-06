/**
 * 项目地图的「地图」视图 —— 当前层画布的缩微导览。
 *
 * 把当前层的子文件夹卡、文件卡与便签按世界坐标缩放进一块 3:2 的小地图：
 * - 节点只画小圆角矩形、不显示文字：文件夹淡绿、便签暖色、普通文件白底灰边，
 *   已登记版本的文件用主色描边加粗；
 * - 描边框表示当前相机看到的世界矩形，订阅 `store.cameras[folder]` 实时跟随。
 *   setCamera 是同步写入（每帧平移都会落一次 store），因此不需要再在画布上
 *   派发自定义事件；
 * - 点击把该世界点移到视口中心，按住拖动连续平移；写入一律走 useCamera 的
 *   applyCamera（夹紧视口 + 同步 world transform），不直接改 store 绕过过渡逻辑；
 * - 区域内的滚轮被吞掉，既不缩放画布也不触发层级切换。
 *
 * 画布视口尺寸从 `[data-canvas-viewport]` 现取并用 ResizeObserver 跟随，
 * 不往 store 里加字段。
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent, RefObject } from "react";
import { estimatedCardSize, type Size } from "@/features/versions/model";
import { childrenOf, folderPoint } from "@/lib/sample";
import type { Camera, Point, WorkspaceData } from "@/lib/workspace";
import { useWorkspace } from "@/store/workspace";

/** 小地图四周为内容留出的世界坐标内边距。 */
const MAP_PADDING = 24;
/** 文件夹卡片的兜底尺寸，与画布 FOLDER_CARD_FALLBACK 一致（裁剪在屏幕外的卡片没有实测值）。 */
const FOLDER_SIZE: Size = { width: 194, height: 96 };
/** 拖动判定阈值（屏幕像素），小于它按点击处理。 */
const DRAG_THRESHOLD = 3;
/** store 里还没有这一层的相机时的缺省值。 */
const ZERO_CAMERA: Camera = { x: 0, y: 0, zoom: 1 };

type NodeKind = "folder" | "file" | "note";

interface MiniNode {
  id: string;
  kind: NodeKind;
  /** 已登记版本：描边用主色加粗。 */
  registered: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface DragState {
  pointerId: number;
  originX: number;
  originY: number;
  startWorld: Point;
  startCamera: Camera;
  moved: boolean;
}

/** 当前层的全部节点：子文件夹按顺序兜底，文件/便签取 boards 坐标。 */
function collectNodes(data: WorkspaceData, folder: string): MiniNode[] {
  const nodes: MiniNode[] = [];

  childrenOf(folder).forEach((child, index) => {
    // folderBoards 尚未记录时按子文件夹顺序回退，与 FolderTile 的排布一致。
    const point = data.folderBoards[folder]?.[child] ?? folderPoint(index);
    nodes.push({
      id: `folder:${child}`,
      kind: "folder",
      registered: false,
      x: point.x,
      y: point.y,
      width: FOLDER_SIZE.width,
      height: FOLDER_SIZE.height,
    });
  });

  for (const [id, point] of Object.entries(data.boards[folder] ?? {})) {
    const size = estimatedCardSize(id, data);
    nodes.push({
      id,
      kind: data.notes[id] ? "note" : "file",
      registered: Boolean(data.versions[id]),
      x: point.x,
      y: point.y,
      width: size.width,
      height: size.height,
    });
  }

  return nodes;
}

/** 节点包围盒 + 四周 24 世界单位的留白。 */
function boundsOf(nodes: MiniNode[]): Bounds {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const node of nodes) {
    minX = Math.min(minX, node.x);
    minY = Math.min(minY, node.y);
    maxX = Math.max(maxX, node.x + node.width);
    maxY = Math.max(maxY, node.y + node.height);
  }
  return {
    x: minX - MAP_PADDING,
    y: minY - MAP_PADDING,
    width: maxX - minX + MAP_PADDING * 2,
    height: maxY - minY + MAP_PADDING * 2,
  };
}

/** 两个矩形的并集：取景必须同时装下全部节点与当前视野框。 */
function unionBounds(a: Bounds, b: Bounds): Bounds {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
}

/** 客户端坐标 → SVG viewBox 世界坐标（自动处理 meet 缩放留下的留白）。 */
function worldPointOf(
  svg: SVGSVGElement,
  clientX: number,
  clientY: number,
): Point | null {
  const matrix = svg.getScreenCTM();
  if (!matrix) return null;
  const point = new DOMPoint(clientX, clientY).matrixTransform(matrix.inverse());
  return { x: point.x, y: point.y };
}

/** 画布视口尺寸：现取 DOM，不新增 store 字段。 */
function useCanvasViewportSize(ref: RefObject<HTMLDivElement | null>): Size {
  const [size, setSize] = useState<Size>({ width: 0, height: 0 });

  // 布局阶段先同步一次，避免首帧画不出视野框（与 CanvasView 测视口的做法一致）。
  useLayoutEffect(() => {
    const host =
      ref.current?.closest<HTMLElement>("[data-canvas-viewport]") ??
      document.querySelector<HTMLElement>("[data-canvas-viewport]");
    if (!host) return;

    const sync = () => {
      const width = host.clientWidth;
      const height = host.clientHeight;
      setSize((prev) =>
        prev.width === width && prev.height === height ? prev : { width, height },
      );
    };
    sync();

    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", sync);
      return () => window.removeEventListener("resize", sync);
    }
    const observer = new ResizeObserver(sync);
    observer.observe(host);
    return () => observer.disconnect();
  }, [ref]);

  return size;
}

export interface MinimapProps {
  /** useCamera 的 applyCamera：先按视口夹紧，再同步 world transform。 */
  onCamera: (camera: Camera) => void;
}

export function Minimap({ onCamera }: MinimapProps) {
  const folder = useWorkspace((state) => state.folder);
  const data = useWorkspace((state) => state.data);
  const camera = useWorkspace((state) => state.cameras[folder]) ?? ZERO_CAMERA;

  const wrapRef = useRef<HTMLDivElement>(null);
  const viewport = useCanvasViewportSize(wrapRef);

  const nodes = useMemo(() => collectNodes(data, folder), [data, folder]);
  const bounds = useMemo(
    () => (nodes.length ? boundsOf(nodes) : null),
    [nodes],
  );

  const [dragging, setDragging] = useState(false);
  const drag = useRef<DragState | null>(null);

  // 滚轮只属于面板：非 passive 才能同时拦下冒泡（画布缩放）与默认滚动。
  useEffect(() => {
    const node = wrapRef.current;
    if (!node) return;
    const onWheel = (event: WheelEvent) => {
      event.stopPropagation();
      event.preventDefault();
    };
    node.addEventListener("wheel", onWheel, { passive: false });
    return () => node.removeEventListener("wheel", onWheel);
  }, []);

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<SVGSVGElement>) => {
      if (!event.isPrimary || event.button !== 0) return;
      event.stopPropagation();
      const world = worldPointOf(
        event.currentTarget,
        event.clientX,
        event.clientY,
      );
      if (!world) return;
      drag.current = {
        pointerId: event.pointerId,
        originX: event.clientX,
        originY: event.clientY,
        startWorld: world,
        startCamera: camera,
        moved: false,
      };
      event.currentTarget.setPointerCapture(event.pointerId);
      setDragging(true);
    },
    [camera],
  );

  const onPointerMove = useCallback(
    (event: ReactPointerEvent<SVGSVGElement>) => {
      const current = drag.current;
      if (!current || current.pointerId !== event.pointerId) return;
      if (!current.moved) {
        const distance = Math.hypot(
          event.clientX - current.originX,
          event.clientY - current.originY,
        );
        if (distance < DRAG_THRESHOLD) return;
        current.moved = true;
      }

      const world = worldPointOf(
        event.currentTarget,
        event.clientX,
        event.clientY,
      );
      if (!world) return;
      // 视野框跟着指针走：指针在世界里移动多少，相机就朝反方向平移同样的世界距离，
      // 缩放保持不变，因此框的位移与指针完全一致，不会跳。
      onCamera({
        x:
          current.startCamera.x -
          (world.x - current.startWorld.x) * current.startCamera.zoom,
        y:
          current.startCamera.y -
          (world.y - current.startWorld.y) * current.startCamera.zoom,
        zoom: current.startCamera.zoom,
        fitted: false,
      });
    },
    [onCamera],
  );

  const onPointerUp = useCallback(
    (event: ReactPointerEvent<SVGSVGElement>) => {
      const current = drag.current;
      if (!current || current.pointerId !== event.pointerId) return;
      drag.current = null;
      setDragging(false);
      try {
        event.currentTarget.releasePointerCapture(event.pointerId);
      } catch {
        // 指针捕获已随 pointercancel 释放，忽略。
      }
      if (current.moved) return;
      if (!viewport.width || !viewport.height) return;

      // 单击：把点到的世界点移到视口中心，缩放不变。
      const world =
        worldPointOf(event.currentTarget, event.clientX, event.clientY) ??
        current.startWorld;
      onCamera({
        x: viewport.width / 2 - world.x * camera.zoom,
        y: viewport.height / 2 - world.y * camera.zoom,
        zoom: camera.zoom,
        fitted: false,
      });
    },
    [camera.zoom, onCamera, viewport.height, viewport.width],
  );

  const onPointerCancel = useCallback(() => {
    drag.current = null;
    setDragging(false);
  }, []);

  /** 当前视口在世界坐标里的矩形（相机平移为负、缩放为 zoom）。 */
  const viewRect =
    viewport.width > 0 && viewport.height > 0
      ? {
          x: -camera.x / camera.zoom,
          y: -camera.y / camera.zoom,
          width: viewport.width / camera.zoom,
          height: viewport.height / camera.zoom,
        }
      : null;

  // 视野框可能比节点包围盒更大（默认 fit 时整个视口比内容宽），
  // 取景取两者并集，否则框的四边会被 SVG 视口裁掉、只剩一片染色。
  const frame = bounds && viewRect ? unionBounds(bounds, viewRect) : bounds;

  return (
    <div className="pm-minimap" ref={wrapRef}>
      {!frame ? (
        <p className="pm-minimap-empty">这一层还没有节点</p>
      ) : (
        <svg
          className={`pm-minimap-svg${dragging ? " dragging" : ""}`}
          viewBox={`${frame.x} ${frame.y} ${frame.width} ${frame.height}`}
          preserveAspectRatio="xMidYMid meet"
          role="img"
          aria-label={`当前画布缩略图，共 ${nodes.length} 个节点`}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerCancel}
          onLostPointerCapture={onPointerCancel}
        >
          <g className="pm-mini-nodes">
            {nodes.map((node) => (
              <rect
                key={node.id}
                className={`pm-mini-node ${node.kind}${node.registered ? " registered" : ""}`}
                x={node.x}
                y={node.y}
                width={node.width}
                height={node.height}
                rx={6}
                ry={6}
                vectorEffect="non-scaling-stroke"
              />
            ))}
          </g>
          {viewRect && (
            <rect
              className="pm-mini-view"
              x={viewRect.x}
              y={viewRect.y}
              width={viewRect.width}
              height={viewRect.height}
              rx={4}
              ry={4}
              vectorEffect="non-scaling-stroke"
            />
          )}
        </svg>
      )}
    </div>
  );
}
