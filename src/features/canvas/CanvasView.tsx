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
  nameFor,
  routeFor,
  routeLabel,
} from "@/lib/workspace";
import type { Camera, Point, WorkspaceData } from "@/lib/workspace";
import { placeholderFile } from "@/lib/fsEvents";
import { DocCard } from "./DocCard";
import { EdgeLayer, type EdgeBox } from "./EdgeLayer";
import { FolderTile } from "./FolderTile";
import { LinkMenu, type LinkMenuChoice } from "./LinkMenu";
import { CanvasMenu } from "./CanvasMenu";
import { NoteCard } from "./NoteCard";
import { UnplacedBar } from "./UnplacedBar";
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
    }
  | {
      kind: "link";
      pointerId: number;
      /** 拖线起点所在文件卡。 */
      fromId: string;
      /** 起点（来源卡右边缘中点）的世界坐标，拖动中保持不变。 */
      fromPoint: Point;
      folder: string;
    };

interface LinkingPath {
  /** 起点：来源卡右边缘中点的世界坐标。 */
  from: Point;
  /** 终点：指针的世界坐标。 */
  to: Point;
}

interface LinkMenuState {
  fromId: string;
  toId: string;
  /** 松手位置，相对 viewport 左上角。 */
  x: number;
  y: number;
}

/** 右键菜单：文件卡上是卡片操作，空白处是新建入口。 */
type CanvasMenuState =
  | { kind: "card"; id: string; x: number; y: number }
  | { kind: "blank"; x: number; y: number };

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

/**
 * `elementFromPoint` 的兜底：直接按卡片的屏幕矩形判断指针落在哪张上。
 *
 * 拖线期间指针被连接点捕获，某些内核下命中测试会绕过卡片，返回浮层或空；
 * 矩形判定不依赖绘制顺序，取 DOM 顺序最靠后（视觉最上层）的一张。
 */
function cardByRect(
  clientX: number,
  clientY: number,
  fromId: string,
): HTMLElement | null {
  const world = document.querySelector("[data-canvas-world]");
  if (!world) return null;
  let hit: HTMLElement | null = null;
  for (const card of Array.from(world.querySelectorAll<HTMLElement>(".node[data-id]"))) {
    const id = card.dataset.id;
    if (!id || id === fromId) continue;
    if (card.classList.contains("note-card")) continue;
    const rect = card.getBoundingClientRect();
    if (
      clientX >= rect.left &&
      clientX <= rect.right &&
      clientY >= rect.top &&
      clientY <= rect.bottom
    ) {
      hit = card;
    }
  }
  return hit;
}

/** 压在卡片上的浮层：落点不能穿透它们。 */
const OVERLAY_SELECTOR =
  ".project-map, .project-map-toggle, .board-foot, .unplaced-bar, .link-menu, .canvas-menu";

/** 右键文件卡：目前只有「创建新版本」，其他操作等界面收敛后再加。 */
const CARD_MENU_ITEMS = [{ key: "version", label: "创建新版本" }];

/** 右键空白：三个新建入口，顺序按使用频率排。 */
const BLANK_MENU_ITEMS = [
  { key: "note", label: "新建便签" },
  { key: "file", label: "新建文件" },
  { key: "folder", label: "新建文件夹" },
];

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
  const setStatus = useWorkspace((state) => state.setStatus);
  const moveCard = useWorkspace((state) => state.moveCard);
  const moveFolderCard = useWorkspace((state) => state.moveFolderCard);
  const placeFile = useWorkspace((state) => state.placeFile);
  const openPreview = useWorkspace((state) => state.openPreview);
  const openVersionDialog = useWorkspace((state) => state.openVersionDialog);
  const openNoteDialog = useWorkspace((state) => state.openNoteDialog);
  const openNewEntryDialog = useWorkspace((state) => state.openNewEntryDialog);
  const addReference = useWorkspace((state) => state.addReference);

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
  /** 正在从文件卡右边缘拖线：世界坐标的起点与当前指针位置。 */
  const [linking, setLinking] = useState<LinkingPath | null>(null);
  /** 松手后弹出的关系菜单；打开期间指针手势已结束。 */
  const [linkMenu, setLinkMenu] = useState<LinkMenuState | null>(null);
  /** 右键弹出的小菜单：文件卡上只有「创建新版本」，空白处是三个新建入口。 */
  const [canvasMenu, setCanvasMenu] = useState<CanvasMenuState | null>(null);

  const gesture = useRef<Gesture | null>(null);
  const wheelGesture = useRef<WheelGesture | null>(null);
  const suppressClick = useRef<string | null>(null);
  /** 拖线结束后补发的那次 click 不算选中；在 pointerup 之后的下一个任务清掉。 */
  const linkClickGuard = useRef<string | null>(null);
  /** 拖线时的高亮落点卡片：直接写 data-link-target，避免逐帧重渲染卡片。 */
  const linkTargetEl = useRef<HTMLElement | null>(null);
  const linkMenuRef = useRef<LinkMenuState | null>(null);
  linkMenuRef.current = linkMenu;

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

  /** 拖线落点：指针下的另一张文件卡。便签、文件夹、缺失文件与来源自己都不算。 */
  const fileCardAt = useCallback(
    (clientX: number, clientY: number, fromId: string): HTMLElement | null => {
      const under = document.elementFromPoint(clientX, clientY);
      // 浮层优先：压在卡片上的面板不能被穿透成落点。
      if (under instanceof Element && under.closest(OVERLAY_SELECTOR)) {
        return null;
      }
      const card =
        (under instanceof Element
          ? under.closest<HTMLElement>(".node[data-id]")
          : null) ?? cardByRect(clientX, clientY, fromId);
      const id = card?.dataset.id;
      if (!card || !id || id === fromId) return null;
      if (card.classList.contains("note-card")) return null;
      const current = latest.current.data;
      // 缺失文件既不能登记版本也不能成为参考资料，直接不作为落点。
      if (!fileFor(current, id) || current.missing.includes(id)) return null;
      return card;
    },
    [],
  );

  /** 落点高亮直接写 data-link-target：只在目标变化时动 DOM，不触发卡片重渲染。 */
  const highlightLinkTarget = useCallback((card: HTMLElement | null) => {
    if (linkTargetEl.current === card) return;
    if (linkTargetEl.current) delete linkTargetEl.current.dataset.linkTarget;
    linkTargetEl.current = card;
    if (card) card.dataset.linkTarget = "";
  }, []);

  /** 把焦点交回某张卡片（关闭菜单、版本弹窗关闭后的落点）。 */
  const focusCard = useCallback((id: string) => {
    worldRef.current
      ?.querySelector<HTMLElement>(`.node[data-id="${CSS.escape(id)}"]`)
      ?.focus({ preventScroll: true });
  }, []);

  /** 取消进行中的拖线（Esc / 换层）：收回指针捕获，清掉虚线与高亮。 */
  const cancelLink = useCallback(() => {
    const current = gesture.current;
    if (current?.kind === "link") {
      try {
        viewportRef.current?.releasePointerCapture(current.pointerId);
      } catch {
        // 指针没有被捕获，忽略。
      }
    }
    gesture.current = null;
    setLinking(null);
    highlightLinkTarget(null);
    linkClickGuard.current = null;
  }, [highlightLinkTarget]);

  /** 关闭关系菜单并把焦点还给来源卡（Esc / 点击外部 / 取消）。 */
  const closeLinkMenu = useCallback(() => {
    const menu = linkMenuRef.current;
    if (!menu) return;
    setLinkMenu(null);
    focusCard(menu.fromId);
  }, [focusCard]);

  /** 右键：文件卡给卡片操作，空白处给三个新建入口，其余（文件夹/便签/浮层）不出菜单。 */
  const onContextMenu = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      if (linking) return;
      const card = fileCardAt(event.clientX, event.clientY, "");
      const id = card?.dataset.id;
      const bounds = viewportRef.current?.getBoundingClientRect();
      // 画布内一律压掉系统/运行时的默认右键菜单（dev 下会冒出「刷新/检查」）。
      event.preventDefault();
      if (!bounds) return;
      // 拖拽可能留下文字选区，菜单里不该出现蓝色高亮。
      window.getSelection()?.removeAllRanges();
      setLinkMenu(null);

      const x = event.clientX - bounds.left;
      const y = event.clientY - bounds.top;
      if (id) {
        setCanvasMenu({ kind: "card", id, x, y });
        return;
      }

      // 文件夹、便签与浮层（项目地图/缩放条/提示条）不算空白，不出新建菜单。
      const under = document.elementFromPoint(event.clientX, event.clientY);
      if (
        under instanceof Element &&
        (under.closest(".folder-card") ||
          under.closest(".note-card") ||
          under.closest(OVERLAY_SELECTOR))
      ) {
        setCanvasMenu(null);
        return;
      }
      setCanvasMenu({ kind: "blank", x, y });
    },
    [fileCardAt, linking],
  );

  const closeCanvasMenu = useCallback(() => setCanvasMenu(null), []);

  const pickCanvasMenu = useCallback(
    (key: string) => {
      const menu = canvasMenu;
      if (!menu) return;
      setCanvasMenu(null);
      if (menu.kind === "card") {
        if (key === "version") openVersionDialog(menu.id);
        return;
      }
      if (key === "note") openNoteDialog();
      else if (key === "file") openNewEntryDialog("file");
      else if (key === "folder") openNewEntryDialog("folder");
    },
    [canvasMenu, openNewEntryDialog, openNoteDialog, openVersionDialog],
  );

  /** 菜单选择：版本关系复用现有弹窗，参考资料立即写入 store。 */
  const pickLinkMenu = useCallback(
    (choice: LinkMenuChoice) => {
      const menu = linkMenuRef.current;
      if (!menu) return;
      setLinkMenu(null);
      // 先把焦点交给来源卡：版本弹窗会记住打开时的焦点，关闭后自然回到这里。
      focusCard(menu.fromId);
      if (choice === "reference") {
        addReference(menu.fromId, menu.toId);
      } else if (choice === "version") {
        openVersionDialog(menu.fromId, false, menu.toId);
      }
    },
    [addReference, focusCard, openVersionDialog],
  );

  // 拖线进行中按 Esc 取消；菜单打开时由 LinkMenu 自己处理 Esc。
  const linkingActive = linking !== null;
  useEffect(() => {
    if (!linkingActive) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      cancelLink();
    };
    window.addEventListener("keydown", onKeyDown);
    // 拖线跨越卡外的标题栏/侧栏时会顺带刷出文字选区，连线期间禁掉整页选择。
    document.body.classList.add("is-linking");
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      document.body.classList.remove("is-linking");
    };
  }, [linkingActive, cancelLink]);

  // 换层时收起右键菜单，避免它以旧坐标残留到另一张画布上。
  useEffect(() => {
    setCanvasMenu(null);
  }, [folder]);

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

      if (current.kind === "link") {
        setLinking(null);
        highlightLinkTarget(null);
        if (cancel) return;
        const target = fileCardAt(event.clientX, event.clientY, current.fromId);
        const toId = target?.dataset.id;
        const bounds = viewportRef.current?.getBoundingClientRect();
        if (!toId || !bounds) {
          // 松手没落在可连的卡片上：给一句话，别让手势静默失败。
          const under = document.elementFromPoint(event.clientX, event.clientY);
          setStatus(
            under instanceof Element && under.closest(".folder-card")
              ? "文件夹不参与连线：请把虚线拖到另一张文件卡上。"
              : "没有连上：请把虚线拖到另一张文件卡上（便签、文件夹与卡片自身都不算）。",
          );
          return;
        }
        // 拖拽沿途可能刷出文字选区，菜单里不该带蓝色高亮。
        window.getSelection()?.removeAllRanges();
        setLinkMenu({
          fromId: current.fromId,
          toId,
          x: event.clientX - bounds.left,
          y: event.clientY - bounds.top,
        });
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
    [fileCardAt, highlightLinkTarget, moveCard, moveFolderCard, setStatus],
  );

  useEffect(() => {
    const onMove = (event: PointerEvent) => {
      const current = gesture.current;
      if (!current || event.pointerId !== current.pointerId) return;
      if (current.folder !== latest.current.folder) {
        gesture.current = null;
        setPanning(false);
        setDragPreview(null);
        setLinking(null);
        highlightLinkTarget(null);
        return;
      }

      if (current.kind === "link") {
        const bounds = viewportRef.current?.getBoundingClientRect();
        if (!bounds) return;
        setLinking({
          from: current.fromPoint,
          to: cam.viewPosition(
            event.clientX - bounds.left,
            event.clientY - bounds.top,
          ),
        });
        highlightLinkTarget(
          fileCardAt(event.clientX, event.clientY, current.fromId),
        );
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

    const onUp = (event: PointerEvent) => {
      // 补发的 click 在 pointerup 同一个任务里派发，下一个任务再解除拦截。
      const guarded = linkClickGuard.current;
      finishGesture(event, false);
      if (guarded) {
        window.setTimeout(() => {
          if (linkClickGuard.current === guarded) linkClickGuard.current = null;
        }, 0);
      }
    };
    const onCancel = (event: PointerEvent) => {
      linkClickGuard.current = null;
      finishGesture(event, true);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
    };
  }, [cam.applyCamera, cam.viewPosition, fileCardAt, finishGesture, highlightLinkTarget]);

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

  /**
   * 连接点按下：开始拖线。事件已在连接点上 stopPropagation，
   * 所以卡片拖动、画布平移与选中都不会被触发。
   */
  const startLink = useCallback(
    (event: ReactPointerEvent<HTMLSpanElement>, fromId: string) => {
      if (!event.isPrimary || event.button !== 0) return;
      const currentFolder = latest.current.folder;
      const point = latest.current.data.boards[currentFolder]?.[fromId];
      if (!point) return;
      const size =
        sizesRef.current[fromId] ??
        fallbackCardSize(fromId, latest.current.data);
      const fromPoint = { x: point.x + size.width, y: point.y + size.height / 2 };
      const bounds = viewportRef.current?.getBoundingClientRect();
      gesture.current = {
        kind: "link",
        pointerId: event.pointerId,
        fromId,
        fromPoint,
        folder: currentFolder,
      };
      linkClickGuard.current = fromId;
      viewportRef.current?.setPointerCapture(event.pointerId);
      setLinking({
        from: fromPoint,
        to: bounds
          ? cam.viewPosition(event.clientX - bounds.left, event.clientY - bounds.top)
          : fromPoint,
      });
    },
    [cam.viewPosition],
  );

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

    // 拖线结束补发的 click 不选中卡片；连接点本身的点击也不选中。
    if (linkClickGuard.current) return;
    if (target.closest("[data-link-handle]")) return;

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

  /** 双击文件卡片打开预览；便签、文件夹与连线起点不参与。 */
  const onDoubleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    if (target.closest("[data-link-handle]")) return;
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
        className={`viewport${panning ? " panning" : ""}${receiving ? " receiving" : ""}${
          linking ? " linking" : ""
        }`}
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
        onContextMenu={onContextMenu}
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
                    onLinkPointerDown={startLink}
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
                  onLinkPointerDown={startLink}
                />
              );
            })}
          </div>

          {/* 拖线预览：world 坐标系里的虚线，叠在卡片之上、不接收指针。 */}
          {linking && (
            <svg className="link-layer" aria-hidden="true">
              <line
                className="link-line"
                x1={linking.from.x}
                y1={linking.from.y}
                x2={linking.to.x}
                y2={linking.to.y}
              />
            </svg>
          )}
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

        {/* 小地图的平移/定位复用同一份 applyCamera：夹紧 + 同步 world transform。 */}
        <ProjectMap onCamera={cam.applyCamera} />
        <UnplacedBar />

        {linkMenu && (
          <LinkMenu
            x={linkMenu.x}
            y={linkMenu.y}
            fromName={nameFor(data, linkMenu.fromId)}
            toName={nameFor(data, linkMenu.toId)}
            toRegistered={Boolean(data.versions[linkMenu.toId])}
            onPick={pickLinkMenu}
            onDismiss={closeLinkMenu}
          />
        )}

        {canvasMenu && (
          <CanvasMenu
            x={canvasMenu.x}
            y={canvasMenu.y}
            title={
              canvasMenu.kind === "card"
                ? `「${nameFor(data, canvasMenu.id)}」的操作`
                : "新建"
            }
            items={canvasMenu.kind === "card" ? CARD_MENU_ITEMS : BLANK_MENU_ITEMS}
            onPick={pickCanvasMenu}
            onDismiss={closeCanvasMenu}
          />
        )}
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
