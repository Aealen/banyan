/**
 * 嵌套画布 —— 每层独立的 world 与相机。
 *
 * 交互全部照 `原型/版衍-工作台.html`：
 * 1. 世界：`world` 绝对定位 + `translate(x,y) scale(zoom)`，相机按目录存 store；
 * 2. 拖动：文件夹卡片与文件卡片都可拖，超过 5px 才算拖动；拖动不改选中，
 *    原地松开才是点击（文件夹进入、文件选中）；坐标按 zoom 换算，最小 12；
 * 3. 连线：EdgeLayer；
 * 4. 滚轮语义缩放：以指针为锚，缩小到 0.65 返回上一级，放大到 1.38 且指着
 *    文件夹时进入；一串滚动只跨一层；
 * 5. 层级过渡：store.openFolder 走 View Transitions（transitions.ts）；
 * 6. 平移与键盘；
 * 7. `setBoardSize` 把 DOM 尺寸同步给 world，空状态提示。
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  DragEvent as ReactDragEvent,
  FocusEvent as ReactFocusEvent,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
} from "react";
import { ArtboardIcon, MinusIcon, PlusIcon } from "@/components/icons";
import { useWorkspace } from "@/store/workspace";
import { flushWorkspacePersistence } from "@/store/persistence";
import {
  childrenOf,
  folderName,
  folderPoint,
  folders,
} from "@/lib/sample";
import {
  FILE_DRAG_TYPE,
  edition,
  fileFor,
  filesOf,
  isAdopted,
  routeFor,
  routeLabel,
} from "@/lib/workspace";
import type { Camera, Point, WorkspaceData } from "@/lib/workspace";
import { placeholderFile } from "@/lib/fsEvents";
import { DocCard } from "./DocCard";
import { EdgeLayer, type EdgeBox } from "./EdgeLayer";
import { FolderTile } from "./FolderTile";
import { NoteCard } from "./NoteCard";
import { useCamera } from "./useCamera";
import { ProjectMap } from "@/features/navigation/ProjectMap";
import { intersects, visibleWorldRect, type Size } from "./culling";
import {
  ARROW_STEP,
  DRAG_THRESHOLD,
  MAX_ZOOM,
  MIN_POSITION,
  MIN_ZOOM,
  PAN_STEP,
  ZOOM_STEP,
  clamp,
  wheelDestination,
  wheelZoom,
} from "./zoom";
import "./canvas.css";

const ARROWS: Record<string, readonly [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

type Gesture =
  | {
      kind: "pan";
      pointerId: number;
      startX: number;
      startY: number;
      view: Camera;
      folder: string;
    }
  | {
      kind: "drag";
      cardKind: "folder" | "file";
      id: string;
      pointerId: number;
      startX: number;
      startY: number;
      point: Point;
      zoom: number;
      folder: string;
      started: boolean;
      next?: Point;
    };

interface WheelGesture {
  dir: string;
  direction: number;
  origin: Camera;
  time: number;
  navigated: boolean;
}

/** 尚未测量到 DOM 尺寸时的兜底（与原型 cardSize 一致）。 */
function fallbackCardSize(id: string, data: WorkspaceData): Size {
  if (data.notes[id]) return { width: 210, height: 164 };
  if (data.versions[id]) return { width: 194, height: 212 };
  return { width: 234, height: 72 };
}

/** 文件夹卡片兜底尺寸：CSS 固定宽 194、最小高 96。 */
const FOLDER_CARD_FALLBACK: Size = { width: 194, height: 96 };

/**
 * 整层内容的包围盒（world 坐标 + 24 留白）。
 *
 * 必须按数据算，不能只看 DOM：视口裁剪后屏幕外的卡片没有被渲染，
 * 用 DOM 量会把画布尺寸算小，导致 fit 与相机夹紧落在可见子集上。
 */
function computeBoardSize(
  data: WorkspaceData,
  folder: string,
  children: string[],
  sizes: Record<string, Size>,
): Size {
  let width = 0;
  let height = 0;
  const bump = (point: Point, size: Size) => {
    width = Math.max(width, point.x + size.width + 24);
    height = Math.max(height, point.y + size.height + 24);
  };
  children.forEach((child, index) => {
    const point = data.folderBoards[folder]?.[child] ?? folderPoint(index);
    bump(point, sizes[child] ?? FOLDER_CARD_FALLBACK);
  });
  for (const [id, point] of Object.entries(data.boards[folder] ?? {})) {
    bump(point, sizes[id] ?? fallbackCardSize(id, data));
  }
  return { width, height };
}

/** 拖拽是否来自侧栏的文件行（dragover 阶段只能读 types，不能读 data）。 */
function hasFilePayload(event: ReactDragEvent<HTMLElement>): boolean {
  return Array.from(event.dataTransfer.types).includes(FILE_DRAG_TYPE);
}

export function CanvasView() {
  const folder = useWorkspace((state) => state.folder);
  const data = useWorkspace((state) => state.data);
  const selected = useWorkspace((state) => state.selected);
  const status = useWorkspace((state) => state.status);
  const returnFolder = useWorkspace((state) => state.returnFolder);
  const navigating = useWorkspace((state) => state.navigating);
  const revealRequest = useWorkspace((state) => state.revealRequest);
  const clearRevealRequest = useWorkspace((state) => state.clearRevealRequest);
  const openFolder = useWorkspace((state) => state.openFolder);
  const select = useWorkspace((state) => state.select);
  const moveCard = useWorkspace((state) => state.moveCard);
  const moveFolderCard = useWorkspace((state) => state.moveFolderCard);
  const placeFile = useWorkspace((state) => state.placeFile);
  const openPreview = useWorkspace((state) => state.openPreview);

  const viewportRef = useRef<HTMLDivElement>(null);
  const worldRef = useRef<HTMLDivElement>(null);
  const cam = useCamera(folder, viewportRef, worldRef);

  const [sizes, setSizes] = useState<Record<string, Size>>({});
  const [dragPreview, setDragPreview] = useState<{ id: string; point: Point } | null>(
    null,
  );
  const [panning, setPanning] = useState(false);
  /** 侧栏文件正拖在画布上方：高亮落点反馈。 */
  const [receiving, setReceiving] = useState(false);

  const gesture = useRef<Gesture | null>(null);
  const wheelGesture = useRef<WheelGesture | null>(null);
  const suppressClick = useRef<string | null>(null);

  // 事件监听只注册一次，靠这个 ref 读最新的层/数据/导航锁。
  const latest = useRef({ folder, data, navigating });
  latest.current = { folder, data, navigating };

  const children = useMemo(() => childrenOf(folder), [folder, data]);
  const board = data.boards[folder] ?? {};
  const empty = Object.keys(board).length + children.length === 0;
  const percent = Math.round(cam.camera.zoom * 100);

  const [viewportSize, setViewportSize] = useState<Size>({ width: 0, height: 0 });

  // 尺寸缓存给「未渲染」的卡片兜底，布局副作用里需要读最新值。
  const sizesRef = useRef(sizes);
  sizesRef.current = sizes;

  /** 整层包围盒按数据算：裁剪后屏幕外的卡片不在 DOM 里，不能只量已渲染的。 */
  const boardSize = useMemo(
    () => computeBoardSize(data, folder, children, sizes),
    [children, data, folder, sizes],
  );

  // 内容变化：同步 world 尺寸；没有手动调过的层重新自适应。
  useLayoutEffect(() => {
    cam.setBoardSize(boardSize);
    if (cam.cameraRef.current.fitted) cam.fit();
  }, [boardSize, cam.setBoardSize, cam.cameraRef, cam.fit]);

  /** 量已渲染卡片的真实尺寸并合并进缓存（屏幕外的卡片保留旧值）。 */
  const measureSizes = useCallback(() => {
    const world = worldRef.current;
    if (!world) return;
    const measured: Record<string, Size> = {};
    world.querySelectorAll<HTMLElement>(".folder-tiles .folder-card").forEach((card) => {
      const id = card.dataset.folder;
      if (id) measured[id] = { width: card.offsetWidth, height: card.offsetHeight };
    });
    world.querySelectorAll<HTMLElement>(".nodes .node").forEach((card) => {
      const id = card.dataset.id;
      if (id) measured[id] = { width: card.offsetWidth, height: card.offsetHeight };
    });

    setSizes((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const [id, size] of Object.entries(measured)) {
        const before = prev[id];
        if (
          !before ||
          before.width !== size.width ||
          before.height !== size.height
        ) {
          next[id] = size;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, []);

  const measureFrame = useRef(0);
  const scheduleMeasure = useCallback(() => {
    if (measureFrame.current) return;
    measureFrame.current = requestAnimationFrame(() => {
      measureFrame.current = 0;
      measureSizes();
    });
  }, [measureSizes]);

  // 每次提交后把测量合并到一帧：相机平移时卡片进出视口，缓存要跟着补。
  useLayoutEffect(scheduleMeasure);
  useEffect(
    () => () => {
      if (measureFrame.current) cancelAnimationFrame(measureFrame.current);
    },
    [],
  );

  // 视口尺寸：裁剪与 fit 都依赖它。布局阶段先同步一次，避免首帧把卡片全画出来。
  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const sync = () => {
      const width = viewport.clientWidth;
      const height = viewport.clientHeight;
      setViewportSize((prev) =>
        prev.width === width && prev.height === height ? prev : { width, height },
      );
      if (cam.cameraRef.current.fitted) cam.fit();
      else cam.applyCamera({ ...cam.cameraRef.current });
    };
    sync();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(sync);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [cam.cameraRef, cam.fit, cam.applyCamera]);

  /** 视口裁剪：只渲染可见区域外扩一屏内的卡片，拖动中的卡片始终保留。 */
  const culling = viewportSize.width > 0 && viewportSize.height > 0;
  const cullRect = useMemo(
    () => visibleWorldRect(cam.camera, viewportSize),
    [cam.camera, viewportSize],
  );
  const nearViewport = (id: string, point: Point, size: Size): boolean => {
    if (!culling || dragPreview?.id === id) return true;
    return intersects(cullRect, {
      x: point.x,
      y: point.y,
      width: size.width,
      height: size.height,
    });
  };

  // 返回父级：把刚离开的文件夹平移进可视区。目标可能还在屏幕外、尚未渲染，
  // 因此按 store 坐标定位而不是查 DOM。
  useLayoutEffect(() => {
    if (!returnFolder) return;
    const current = latest.current;
    const index = childrenOf(current.folder).indexOf(returnFolder);
    if (index < 0) return;
    const point =
      current.data.folderBoards[current.folder]?.[returnFolder] ?? folderPoint(index);
    cam.revealBox({
      x: point.x,
      y: point.y,
      ...(sizesRef.current[returnFolder] ?? FOLDER_CARD_FALLBACK),
    });
  }, [folder, returnFolder, cam.revealBox]);

  // 搜索/详情定位：同样按 store 坐标平移，被裁剪的卡片也能定位。
  useLayoutEffect(() => {
    if (!revealRequest) return;
    const current = latest.current;
    const point = current.data.boards[current.folder]?.[revealRequest.id];
    if (point) {
      cam.revealBox({
        x: point.x,
        y: point.y,
        ...(sizesRef.current[revealRequest.id] ??
          fallbackCardSize(revealRequest.id, current.data)),
      });
    }
    clearRevealRequest();
  }, [revealRequest, cam.revealBox, clearRevealRequest]);

  // 空白拖动 = 平移相机；卡片/文件夹拖动 = 摆放。
  const finishGesture = useCallback(
    (event: PointerEvent, cancel: boolean) => {
      const current = gesture.current;
      if (!current || event.pointerId !== current.pointerId) return;
      gesture.current = null;

      if (current.kind === "pan") {
        try {
          viewportRef.current?.releasePointerCapture(event.pointerId);
        } catch {
          // 指针没有被捕获，忽略。
        }
        setPanning(false);
        return;
      }

      const { started, next } = current;
      setDragPreview(null);
      if (!started || !next) return;
      // 取消的拖动还原位置即可，不能吞掉随后的点击。
      if (cancel) return;
      // 拖过就不算点击：下一次 click 直接吞掉。
      suppressClick.current = current.id;
      if (current.folder !== latest.current.folder) return;
      if (next.x === current.point.x && next.y === current.point.y) return;

      if (current.cardKind === "folder") {
        moveFolderCard(current.folder, current.id, next);
      } else {
        moveCard(current.folder, current.id, next);
      }
    },
    [moveCard, moveFolderCard],
  );

  useEffect(() => {
    const onMove = (event: PointerEvent) => {
      const current = gesture.current;
      if (!current || event.pointerId !== current.pointerId) return;
      if (current.folder !== latest.current.folder) {
        gesture.current = null;
        setPanning(false);
        setDragPreview(null);
        return;
      }

      if (current.kind === "pan") {
        cam.applyCamera({
          x: current.view.x + event.clientX - current.startX,
          y: current.view.y + event.clientY - current.startY,
          zoom: current.view.zoom,
          fitted: false,
        });
        return;
      }

      const dx = event.clientX - current.startX;
      const dy = event.clientY - current.startY;
      if (!current.started && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      current.started = true;

      const next: Point = {
        x: Math.max(MIN_POSITION, Math.round(current.point.x + dx / current.zoom)),
        y: Math.max(MIN_POSITION, Math.round(current.point.y + dy / current.zoom)),
      };
      current.next = next;
      setDragPreview({ id: current.id, point: next });
    };

    const onUp = (event: PointerEvent) => finishGesture(event, false);
    const onCancel = (event: PointerEvent) => finishGesture(event, true);

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
    };
  }, [cam.applyCamera, finishGesture]);

  // 滚轮语义缩放：必须非 passive 才能 preventDefault。
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;

    const onWheel = (event: WheelEvent) => {
      if (!event.deltaY || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
      event.preventDefault();
      if (gesture.current || latest.current.navigating) return;

      const direction = Math.sign(event.deltaY);
      const now = performance.now();
      const dir = latest.current.folder;
      let wheel = wheelGesture.current;
      if (
        !wheel ||
        wheel.direction !== direction ||
        now - wheel.time > 200 ||
        (!wheel.navigated && wheel.dir !== dir)
      ) {
        wheel = {
          dir,
          direction,
          origin: { ...cam.cameraRef.current },
          time: now,
          navigated: false,
        };
      }
      wheel.time = now;
      wheelGesture.current = wheel;
      // 这串滚动已经切过层：剩下的增量全部丢弃，保证只跨一层。
      if (wheel.navigated) return;

      const unit =
        event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientHeight : 1;
      const delta = clamp(event.deltaY * unit, -180, 180);
      const zoom = wheelZoom(cam.cameraRef.current.zoom, delta);

      const pointed = document.elementFromPoint(event.clientX, event.clientY);
      const folderUnderPointer =
        pointed?.closest<HTMLElement>(".folder-card[data-folder]")?.dataset.folder ??
        null;
      const destination = wheelDestination({
        direction,
        zoom,
        parent: folders[dir]?.parent ?? null,
        folderUnderPointer,
      });

      if (destination) {
        // 记住滚动开始时的视角；这串滚动到此为止。
        cam.applyCamera(wheel.origin);
        wheel.navigated = true;
        openFolder(destination, {
          direction: direction > 0 ? "out" : "in",
          focus: false,
          origin: { x: event.clientX, y: event.clientY },
        });
        return;
      }

      const bounds = viewport.getBoundingClientRect();
      cam.zoomAt(zoom, {
        x: event.clientX - bounds.left,
        y: event.clientY - bounds.top,
      });
    };

    viewport.addEventListener("wheel", onWheel, { passive: false });
    return () => viewport.removeEventListener("wheel", onWheel);
  }, [cam.applyCamera, cam.cameraRef, cam.zoomAt, openFolder]);

  /** folderBoards 尚未记录时按子文件夹顺序兜底，与 FolderTile 的排布一致。 */
  const folderFallbackPoint = (folderId: string, childId: string): Point => {
    const index = childrenOf(folderId).indexOf(childId);
    return folderPoint(index >= 0 ? index : 0);
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!event.isPrimary || event.button !== 0) return;
    const target = event.target as HTMLElement;
    const tile = target.closest<HTMLElement>(".folder-card[data-folder]");
    const card = target.closest<HTMLElement>(".node[data-id]");

    if (!tile && !card) {
      gesture.current = {
        kind: "pan",
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        view: { ...cam.cameraRef.current },
        folder: latest.current.folder,
      };
      viewportRef.current?.setPointerCapture(event.pointerId);
      setPanning(true);
      return;
    }

    // 新的按下意味着上一次拖动的 click 已经过去了。
    suppressClick.current = null;
    const id = tile ? tile.dataset.folder! : card!.dataset.id!;
    const current = latest.current.folder;
    const source = latest.current.data;
    const point = tile
      ? source.folderBoards[current]?.[id] ?? folderFallbackPoint(current, id)
      : source.boards[current]?.[id] ?? { x: 0, y: 0 };

    gesture.current = {
      kind: "drag",
      cardKind: tile ? "folder" : "file",
      id,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      point: { ...point },
      zoom: cam.cameraRef.current.zoom,
      folder: current,
      started: false,
    };
  };

  const onClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;

    const tile = target.closest<HTMLElement>(".folder-card[data-folder]");
    if (tile) {
      const id = tile.dataset.folder!;
      if (suppressClick.current === id) {
        suppressClick.current = null;
        return;
      }
      openFolder(id, { origin: { x: event.clientX, y: event.clientY } });
      return;
    }

    const card = target.closest<HTMLElement>(".node[data-id]");
    if (!card) return;
    const id = card.dataset.id!;
    if (suppressClick.current === id) {
      suppressClick.current = null;
      return;
    }
    select(id, { detail: true });
  };

  /** 双击文件卡片打开预览；便签与文件夹不参与。 */
  const onDoubleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    if (target.closest<HTMLElement>(".folder-card[data-folder]")) return;
    const card = target.closest<HTMLElement>(".node[data-id]");
    if (!card) return;
    const id = card.dataset.id!;
    if (latest.current.data.notes[id]) return;
    event.preventDefault();
    openPreview(id);
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = ARROWS[event.key];
    if (!step) return;
    const target = event.target as HTMLElement;
    const tile = target.closest<HTMLElement>(".folder-card[data-folder]");
    const card = target.closest<HTMLElement>(".node[data-id]");
    const current = latest.current.folder;

    if (tile) {
      event.preventDefault();
      const id = tile.dataset.folder!;
      const point =
        latest.current.data.folderBoards[current]?.[id] ??
        folderFallbackPoint(current, id);
      const next = {
        x: Math.max(MIN_POSITION, point.x + step[0] * ARROW_STEP),
        y: Math.max(MIN_POSITION, point.y + step[1] * ARROW_STEP),
      };
      if (next.x === point.x && next.y === point.y) return;
      moveFolderCard(current, id, next);
      requestAnimationFrame(() => {
        worldRef.current
          ?.querySelector<HTMLElement>(`.folder-card[data-folder="${id}"]`)
          ?.focus({ preventScroll: true });
      });
      return;
    }

    if (card) {
      event.preventDefault();
      const id = card.dataset.id!;
      const point = latest.current.data.boards[current]?.[id];
      if (!point) return;
      const next = {
        x: Math.max(MIN_POSITION, point.x + step[0] * ARROW_STEP),
        y: Math.max(MIN_POSITION, point.y + step[1] * ARROW_STEP),
      };
      if (next.x === point.x && next.y === point.y) return;
      moveCard(current, id, next);
      select(id);
      requestAnimationFrame(() => {
        const size =
          sizesRef.current[id] ?? fallbackCardSize(id, latest.current.data);
        cam.revealBox({ x: next.x, y: next.y, ...size });
        worldRef.current
          ?.querySelector<HTMLElement>(`.node[data-id="${id}"]`)
          ?.focus({ preventScroll: true });
      });
      return;
    }

    // 焦点在空白画布上：方向键平移相机。
    if (event.target === viewportRef.current) {
      event.preventDefault();
      const view = cam.cameraRef.current;
      cam.applyCamera({
        x: view.x - step[0] * PAN_STEP,
        y: view.y - step[1] * PAN_STEP,
        zoom: view.zoom,
        fitted: false,
      });
    }
  };

  const onFocusIn = (event: ReactFocusEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    if (target.matches(".node:focus-visible, .folder-card:focus-visible")) {
      cam.reveal(target);
    }
  };

  // 卡片聚光：只写 CSS 变量，不进状态。
  const onHoverMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const surface = (event.target as HTMLElement).closest<HTMLElement>(
      ".node, .folder-card",
    );
    if (!surface) return;
    const bounds = surface.getBoundingClientRect();
    surface.style.setProperty("--mx", `${event.clientX - bounds.left}px`);
    surface.style.setProperty("--my", `${event.clientY - bounds.top}px`);
  };

  // 侧栏拖入：dragover 只做接收判定与高亮，位置在 drop 时按指针换算。
  const onDragOver = (event: ReactDragEvent<HTMLDivElement>) => {
    if (!hasFilePayload(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    if (!receiving) setReceiving(true);
  };

  const onDragLeave = (event: ReactDragEvent<HTMLDivElement>) => {
    const next = event.relatedTarget;
    if (next instanceof Node && viewportRef.current?.contains(next)) return;
    setReceiving(false);
  };

  const onDrop = (event: ReactDragEvent<HTMLDivElement>) => {
    if (!hasFilePayload(event)) return;
    event.preventDefault();
    setReceiving(false);

    const id = event.dataTransfer.getData(FILE_DRAG_TYPE);
    const viewport = viewportRef.current;
    if (!id || !viewport) return;

    // 指针位置 → 视口坐标 → 世界坐标（除以 zoom、减去相机偏移），最小 12。
    const bounds = viewport.getBoundingClientRect();
    const point = cam.viewPosition(
      event.clientX - bounds.left,
      event.clientY - bounds.top,
    );
    placeFile(id, {
      x: Math.max(MIN_POSITION, Math.round(point.x)),
      y: Math.max(MIN_POSITION, Math.round(point.y)),
    });
    // 拖放是明确的落子动作，立即落盘，不等 600ms 防抖。
    flushWorkspacePersistence();
  };

  // 连线用卡片中心与实测尺寸；拖动时把预览坐标代入，边跟着走。
  const boxes = useMemo<EdgeBox[]>(() => {
    const current = data.boards[folder] ?? {};
    return Object.entries(current).map(([id, point]) => {
      const placed = dragPreview?.id === id ? dragPreview.point : point;
      const size = sizes[id] ?? fallbackCardSize(id, data);
      return {
        id,
        x: placed.x,
        y: placed.y,
        width: size.width,
        height: size.height,
      };
    });
  }, [data, folder, sizes, dragPreview]);

  return (
    <>
      <div
        ref={viewportRef}
        className={`viewport${panning ? " panning" : ""}${receiving ? " receiving" : ""}`}
        data-canvas-viewport=""
        tabIndex={0}
        aria-label="文件夹画布"
        onPointerDown={onPointerDown}
        onClick={onClick}
        onDoubleClick={onDoubleClick}
        onKeyDown={onKeyDown}
        onFocus={onFocusIn}
        onPointerMove={onHoverMove}
        onDragEnter={onDragOver}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
      >
        <div ref={worldRef} className="world" data-canvas-world="">
          <EdgeLayer boxes={boxes} data={data} selected={selected} />

          <div className="folder-tiles">
            {children.map((child, index) => {
              const point = data.folderBoards[folder]?.[child] ?? folderPoint(index);
              const shown = dragPreview?.id === child ? dragPreview.point : point;
              const size = sizes[child] ?? FOLDER_CARD_FALLBACK;
              if (!nearViewport(child, shown, size)) return null;
              return (
                <FolderTile
                  key={child}
                  id={child}
                  name={folderName(child)}
                  point={shown}
                  fileCount={filesOf(data, child).length}
                  childCount={childrenOf(child).length}
                  returning={returnFolder === child}
                />
              );
            })}
          </div>

          <div className="nodes">
            {Object.entries(board).map(([id, point]) => {
              const shown = dragPreview?.id === id ? dragPreview.point : point;
              const size = sizes[id] ?? fallbackCardSize(id, data);
              if (!nearViewport(id, shown, size)) return null;
              const note = data.notes[id];
              if (note) {
                return (
                  <NoteCard
                    key={id}
                    id={id}
                    point={shown}
                    text={note.text}
                    selected={selected === id}
                  />
                );
              }

              const missing = data.missing.includes(id);
              // 文件已被删除：卡片保留，用占位元数据渲染并灰显。
              const file =
                fileFor(data, id) ?? (missing ? placeholderFile(id) : null);
              if (!file) return null;

              const version = data.versions[id];
              if (!version) {
                const caption = missing
                  ? "文件已缺失"
                  : data.marks[id] ||
                    (file.dir === folder ? "文件引用" : `来自 ${folderName(file.dir)}`);
                return (
                  <DocCard
                    key={id}
                    variant="reference"
                    id={id}
                    point={shown}
                    file={file}
                    selected={selected === id}
                    caption={caption}
                    missing={missing}
                  />
                );
              }

              const route = routeFor(data, id) ?? {
                name: version.route,
                family: id,
              };
              return (
                <DocCard
                  key={id}
                  variant="version"
                  id={id}
                  point={shown}
                  file={file}
                  selected={selected === id}
                  version={version}
                  route={route}
                  adopted={isAdopted(data, id)}
                  mark={data.marks[id]}
                  edition={edition(data, id)}
                  label={routeLabel(data, id)}
                  missing={missing}
                />
              );
            })}
          </div>
        </div>

        {empty && (
          <div className="board-empty">
            <div>
              <ArtboardIcon />
              <h2>这张画布暂时是空的</h2>
              <p>拖入文件或点击「放入文件」，即可添加引用。</p>
            </div>
          </div>
        )}

        <ProjectMap />
      </div>

      <div className="board-foot">
        <p className="board-status" role="status" aria-live="polite">
          {status}
        </p>
        <div className="zoom-tools" role="group" aria-label="画布缩放">
          <button
            type="button"
            className="icon-btn"
            disabled={cam.camera.zoom <= MIN_ZOOM}
            aria-label="缩小画布"
            title="缩小画布"
            onClick={() => cam.zoomFromCenter(1 / ZOOM_STEP)}
          >
            <MinusIcon />
          </button>
          <button
            type="button"
            className="zoom-level"
            onClick={cam.fit}
            title="适应内容"
            aria-label={`适应内容，当前缩放 ${percent}%`}
          >
            {percent}%
          </button>
          <button
            type="button"
            className="icon-btn"
            disabled={cam.camera.zoom >= MAX_ZOOM}
            aria-label="放大画布"
            title="放大画布"
            onClick={() => cam.zoomFromCenter(ZOOM_STEP)}
          >
            <PlusIcon />
          </button>
        </div>
      </div>
    </>
  );
}
