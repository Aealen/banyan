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
  useImperativeHandle,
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
  Ref,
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
import { FOLDER_CARD_SIZE, cardSizeFor } from "@/lib/cardGeometry";
import { relationFor, relationKey, type RelationSelection } from "@/lib/relations";
import {
  shortcutAria,
  shortcutTitle,
  type CanvasShortcutController,
} from "@/features/shortcuts/shortcuts";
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

/** 右键菜单：文件卡上是卡片操作，空白处是新建入口，拖线落到便签上是关联确认。 */
type CanvasMenuState =
  | { kind: "card"; id: string; x: number; y: number }
  | { kind: "blank"; x: number; y: number }
  | { kind: "noteLink"; noteId: string; fileId: string; x: number; y: number };

interface WheelGesture {
  dir: string;
  direction: number;
  origin: Camera;
  time: number;
  navigated: boolean;
}

/**
 * 整层内容的包围盒（world 坐标 + 24 留白）与实际内容框。
 *
 * 必须按数据算，不能只看 DOM：视口裁剪后屏幕外的卡片没有被渲染，
 * 用 DOM 量会把画布尺寸算小，导致 fit 与相机夹紧落在可见子集上。
 * `size` 保持从 world 原点起算的整块尺寸（world DOM 与裁剪用），
 * `content` 是卡片实际占用的范围，fit 用它居中，避免把画布上方的空白也算进去。
 */
interface BoardMetrics {
  size: Size;
  content: { x: number; y: number; width: number; height: number };
}

function computeBoardMetrics(
  data: WorkspaceData,
  folder: string,
  children: string[],
  sizes: Record<string, Size>,
): BoardMetrics {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = 0;
  let maxY = 0;
  let any = false;
  const bump = (point: Point, size: Size) => {
    any = true;
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x + size.width);
    maxY = Math.max(maxY, point.y + size.height);
  };
  children.forEach((child, index) => {
    const point = data.folderBoards[folder]?.[child] ?? folderPoint(index);
    bump(point, sizes[child] ?? FOLDER_CARD_SIZE);
  });
  for (const [id, point] of Object.entries(data.boards[folder] ?? {})) {
    bump(point, sizes[id] ?? cardSizeFor(id, data));
  }
  if (!any) {
    return {
      size: { width: 0, height: 0 },
      content: { x: 0, y: 0, width: 0, height: 0 },
    };
  }
  return {
    size: { width: maxX + 24, height: maxY + 24 },
    content: { x: minX, y: minY, width: maxX - minX, height: maxY - minY },
  };
}

/** 拖拽是否来自侧栏的文件行（dragover 阶段只能读 types，不能读 data）。 */
function hasFilePayload(event: ReactDragEvent<HTMLElement>): boolean {
  return Array.from(event.dataTransfer.types).includes(FILE_DRAG_TYPE);
}

/** Esc 落在可编辑控件里：保持输入与草稿，不让画布/应用快捷键接手。 */
function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.matches("input, textarea, select") || target.isContentEditable;
}

/** Delete 的目标动作；App 的全局 matcher 把它转给画布的 run。 */
type CanvasShortcutAction = Parameters<CanvasShortcutController["run"]>[0];

/**
 * 对当前选中的关系发解除请求：只对可编辑关系（参考资料/便签关联）响应，
 * 版本连线只读。请求只让 RelationDetail 进入既有的确认流程，不直接解除；
 * store 会自行打开详情面板，无需这里关心详情可见性。
 */
function requestRelationUnlinkFor(state: {
  selectedRelation: RelationSelection | null;
  data: WorkspaceData;
  requestRelationUnlink: () => void;
}): boolean {
  const selection = state.selectedRelation;
  if (!selection) return false;
  const resolved = relationFor(state.data, selection);
  if (!resolved || !resolved.editable) return false;
  state.requestRelationUnlink();
  return true;
}

/** 压在卡片上的浮层：落点不能穿透它们。 */
const OVERLAY_SELECTOR =
  ".project-map-slot, .project-map, .project-map-toggle, .board-foot, .unplaced-bar, .link-menu, .canvas-menu";

/** 底栏的「适应内容」图标：四角收拢，与现有线性图标同一笔触。 */
function FitIcon() {
  return (
    <svg
      className="ic"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5" />
    </svg>
  );
}

/**
 * 指针落在哪个匹配元素上：先看命中元素，命中不到再按屏幕矩形兜底。
 *
 * 拖线期间指针被连接点捕获，某些内核下命中测试会绕过卡片，返回浮层或空；
 * 矩形判定不依赖绘制顺序，取 DOM 顺序最靠后（视觉最上层）的一个。
 */
function elementAtPoint(
  clientX: number,
  clientY: number,
  selector: string,
): HTMLElement | null {
  const under = document.elementFromPoint(clientX, clientY);
  if (under instanceof Element && under.closest(OVERLAY_SELECTOR)) return null;

  const direct =
    under instanceof Element
      ? under.closest<HTMLElement>(selector)
      : null;
  if (direct) return direct;

  const world = document.querySelector("[data-canvas-world]");
  if (!world) return null;
  let hit: HTMLElement | null = null;
  for (const element of Array.from(world.querySelectorAll<HTMLElement>(selector))) {
    const rect = element.getBoundingClientRect();
    if (
      clientX >= rect.left &&
      clientX <= rect.right &&
      clientY >= rect.top &&
      clientY <= rect.bottom
    ) {
      hit = element;
    }
  }
  return hit;
}

/** 右键文件卡：目前只有「创建新版本」，其他操作等界面收敛后再加。 */
const CARD_MENU_ITEMS = [{ key: "version", label: "创建新版本" }];

/** 右键空白：三个新建入口，顺序按使用频率排。 */
const BLANK_MENU_ITEMS = [
  { key: "note", label: "新建便签" },
  { key: "file", label: "新建文件" },
  { key: "folder", label: "新建文件夹" },
];

export function CanvasView({ ref }: { ref?: Ref<CanvasShortcutController> }) {
  const folder = useWorkspace((state) => state.folder);
  const data = useWorkspace((state) => state.data);
  const selected = useWorkspace((state) => state.selected);
  const selectedRelation = useWorkspace((state) => state.selectedRelation);
  const status = useWorkspace((state) => state.status);
  const returnFolder = useWorkspace((state) => state.returnFolder);
  const navigating = useWorkspace((state) => state.navigating);
  const revealRequest = useWorkspace((state) => state.revealRequest);
  const clearRevealRequest = useWorkspace((state) => state.clearRevealRequest);
  const openFolder = useWorkspace((state) => state.openFolder);
  const select = useWorkspace((state) => state.select);
  const selectRelation = useWorkspace((state) => state.selectRelation);
  const clearRelationSelection = useWorkspace(
    (state) => state.clearRelationSelection,
  );
  const setStatus = useWorkspace((state) => state.setStatus);
  const moveCard = useWorkspace((state) => state.moveCard);
  const moveFolderCard = useWorkspace((state) => state.moveFolderCard);
  const placeFile = useWorkspace((state) => state.placeFile);
  const openPreview = useWorkspace((state) => state.openPreview);
  const openVersionDialog = useWorkspace((state) => state.openVersionDialog);
  const openNoteDialog = useWorkspace((state) => state.openNoteDialog);
  const linkFileToNote = useWorkspace((state) => state.linkFileToNote);
  const openNewEntryDialog = useWorkspace((state) => state.openNewEntryDialog);
  const addReference = useWorkspace((state) => state.addReference);
  const layoutRequest = useWorkspace((state) => state.layoutRequest);
  const arrangeCurrentBoard = useWorkspace((state) => state.arrangeCurrentBoard);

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
  /** 拖线当前指向的合法落点类型，只用于底部短提示，变化时才更新。 */
  const [linkTargetKind, setLinkTargetKind] = useState<"file" | "note" | null>(null);
  /** 松手后弹出的关系菜单；打开期间指针手势已结束。 */
  const [linkMenu, setLinkMenu] = useState<LinkMenuState | null>(null);
  /** 右键弹出的小菜单：文件卡上只有「创建新版本」，空白处是三个新建入口。 */
  const [canvasMenu, setCanvasMenu] = useState<CanvasMenuState | null>(null);

  const gesture = useRef<Gesture | null>(null);
  const wheelGesture = useRef<WheelGesture | null>(null);
  const suppressClick = useRef<string | null>(null);
  /** 平移结束后补发的 click 不取消关系选中；同样在下一个任务清掉。 */
  const suppressBlankClick = useRef(false);
  /** 本次平移是否超过拖拽阈值：只写 ref，避免逐帧 setState。 */
  const panMoved = useRef(false);
  /** 拖线结束后补发的那次 click 不算选中；在 pointerup 之后的下一个任务清掉。 */
  const linkClickGuard = useRef<string | null>(null);
  /** 拖线时的高亮落点卡片：直接写 data-link-target，避免逐帧重渲染卡片。 */
  const linkTargetEl = useRef<HTMLElement | null>(null);
  /** 拖线来源卡片：直接写 data-linking-source，给来源一个明确的进行中状态。 */
  const linkSourceEl = useRef<HTMLElement | null>(null);
  const linkMenuRef = useRef<LinkMenuState | null>(null);
  linkMenuRef.current = linkMenu;
  /** 右键菜单镜像：快捷键的 isInteracting 在事件回调里读 ref，不依赖重渲染。 */
  const canvasMenuRef = useRef<CanvasMenuState | null>(null);
  canvasMenuRef.current = canvasMenu;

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
  /** fit 用的实际内容框；由下面的 boardMetrics 每次提交时更新。 */
  const boardContentRef = useRef<{ x: number; y: number; width: number; height: number }>({
    x: 0,
    y: 0,
    width: 0,
    height: 0,
  });

  /** 整块 world 尺寸与实际内容框：裁剪用前者，fit 居中用后者。 */
  const boardMetrics = useMemo(
    () => computeBoardMetrics(data, folder, children, sizes),
    [children, data, folder, sizes],
  );
  const boardSize = boardMetrics.size;
  boardContentRef.current = boardMetrics.content;

  // 连线端点用卡片中心与实测尺寸；拖动时把预览坐标代入，边跟着走。
  const boxes = useMemo<EdgeBox[]>(() => {
    const current = data.boards[folder] ?? {};
    return Object.entries(current).map(([id, point]) => {
      const placed = dragPreview?.id === id ? dragPreview.point : point;
      const size = sizes[id] ?? cardSizeFor(id, data);
      return {
        id,
        x: placed.x,
        y: placed.y,
        width: size.width,
        height: size.height,
      };
    });
  }, [data, folder, sizes, dragPreview]);

  /**
   * 连线避障：当前层的子文件夹卡片也参与绕行，id 加 `folder:` 前缀避免与
   * 文件 id 同名；端点仍只由 boxes 决定，这里纯粹是给绕行让路。
   * 拖动文件夹时用实时预览坐标；不含相机与选中状态，平移/点选不重建。
   */
  const folderObstacles = useMemo<EdgeBox[]>(() => {
    const placed = data.folderBoards[folder] ?? {};
    return children.map((child, index) => {
      const point =
        dragPreview?.id === child
          ? dragPreview.point
          : (placed[child] ?? folderPoint(index));
      const size = sizes[child] ?? FOLDER_CARD_SIZE;
      return {
        id: `folder:${child}`,
        x: point.x,
        y: point.y,
        width: size.width,
        height: size.height,
      };
    });
  }, [children, data.folderBoards, folder, sizes, dragPreview]);

  /**
   * fit 用的真实节点形状（文件/便签卡 + 子文件夹卡）。
   * 经 ref 供 fit 读取：自动 fit 的 effect 只依赖 boardSize，不因形状
   * 重建而循环。
   */
  const nodeShapes = useMemo<readonly EdgeBox[]>(
    () => [...boxes, ...folderObstacles],
    [boxes, folderObstacles],
  );
  const nodeShapesRef = useRef(nodeShapes);
  nodeShapesRef.current = nodeShapes;

  /**
   * 适应内容后检查当前选中卡：窄窗口下 fit 允许按最小可读倍率溢出，
   * 这时只用 revealBox 做一次最小平移，保证点击 fit 后选中的东西够得着。
   */
  const fitBoard = useCallback(() => {
    cam.fit(boardContentRef.current, nodeShapesRef.current);
    if (!selected) return;
    const current = latest.current;
    const point = current.data.boards[current.folder]?.[selected];
    if (!point) return;
    const size = sizesRef.current[selected] ?? cardSizeFor(selected, current.data);
    cam.revealBox({ x: point.x, y: point.y, ...size });
  }, [cam.fit, cam.revealBox, selected]);

  /**
   * 全局快捷键是否应当让位：指针手势（平移/拖卡/拖线）进行中、滚轮缩放串
   * 活跃（200ms 窗口，与滚轮语义缩放一致）、菜单打开或换层过渡期间。
   */
  const isInteracting = useCallback((): boolean => {
    if (gesture.current !== null) return true;
    const wheel = wheelGesture.current;
    if (wheel && performance.now() - wheel.time < 200) return true;
    return (
      linkMenuRef.current !== null ||
      canvasMenuRef.current !== null ||
      latest.current.navigating
    );
  }, []);

  /**
   * Delete 移出：只认画布内的焦点——视口本体、选中的卡片、选中的关系连线。
   * 菜单项、项目地图按钮、文件夹 tile 或未选中的卡片持有焦点时不动作，
   * 避免误删另一张卡；焦点在侧栏等画布外时事件根本不会进到这里。
   */
  const removeShortcutTarget = useCallback(
    (target: EventTarget | null): boolean => {
      const element = target instanceof Element ? target : null;
      const viewport = viewportRef.current;
      if (!element || !viewport || !viewport.contains(element)) return false;
      const state = useWorkspace.getState();

      // 焦点在关系连线（SVG g）上：只有当前选中的那条可解除，typed key 比对。
      const group = element.closest("g[data-relation-key]");
      if (group) {
        const selection = state.selectedRelation;
        if (
          !selection ||
          relationKey(selection) !== group.getAttribute("data-relation-key")
        ) {
          return false;
        }
        return requestRelationUnlinkFor(state);
      }

      // 焦点在某张卡片上：只有选中的那张接受移出，未选中的不连带。
      const card = element.closest<HTMLElement>(".node[data-id]");
      if (card) {
        const id = card.dataset.id;
        if (!id || id !== state.selected) return false;
        if (!state.data.boards[state.folder]?.[id]) return false;
        state.removeCard(id);
        return true;
      }

      // 焦点在视口本体（画布空白）：先移出选中卡片，其次对选中关系发解除请求。
      if (element !== viewport) return false;
      const selected = state.selected;
      if (selected && state.data.boards[state.folder]?.[selected]) {
        state.removeCard(selected);
        return true;
      }
      return requestRelationUnlinkFor(state);
    },
    [viewportRef],
  );

  /** 快捷键入口：缩放/适应与画布按钮同一套操作；动作被处理时才返回 true。 */
  const runShortcut = useCallback(
    (action: CanvasShortcutAction, target: EventTarget | null): boolean => {
      if (isInteracting()) return false;
      switch (action) {
        case "zoom-in": {
          // 到达画布缩放上限也消费按键，避免浏览器转而放大整个界面。
          if (cam.cameraRef.current.zoom < MAX_ZOOM) cam.zoomFromCenter(ZOOM_STEP);
          return true;
        }
        case "zoom-out": {
          if (cam.cameraRef.current.zoom > MIN_ZOOM) cam.zoomFromCenter(1 / ZOOM_STEP);
          return true;
        }
        case "fit": {
          fitBoard();
          return true;
        }
        case "remove":
          return removeShortcutTarget(target);
        default:
          return false;
      }
    },
    [cam.cameraRef, cam.zoomFromCenter, fitBoard, isInteracting, removeShortcutTarget],
  );

  useImperativeHandle(
    ref,
    () => ({ run: runShortcut, isInteracting }),
    [runShortcut, isInteracting],
  );

  // 内容变化：同步 world 尺寸；没有手动调过的层重新自适应。
  useLayoutEffect(() => {
    cam.setBoardSize(boardSize);
    if (cam.cameraRef.current.fitted) {
      cam.fit(boardContentRef.current, nodeShapesRef.current);
    }
  }, [boardSize, cam.setBoardSize, cam.cameraRef, cam.fit]);

  /** 现量已渲染卡片的真实尺寸（屏幕外的卡片拿不到，由缓存或共享兜底补）。 */
  const collectMeasuredSizes = useCallback((): Record<string, Size> => {
    const world = worldRef.current;
    if (!world) return {};
    const measured: Record<string, Size> = {};
    world.querySelectorAll<HTMLElement>(".folder-tiles .folder-card").forEach((card) => {
      const id = card.dataset.folder;
      if (id) measured[id] = { width: card.offsetWidth, height: card.offsetHeight };
    });
    world.querySelectorAll<HTMLElement>(".nodes .node").forEach((card) => {
      const id = card.dataset.id;
      if (id) measured[id] = { width: card.offsetWidth, height: card.offsetHeight };
    });
    return measured;
  }, []);

  /** 量已渲染卡片的真实尺寸并合并进缓存。 */
  const measureSizes = useCallback(() => {
    const measured = collectMeasuredSizes();
    if (Object.keys(measured).length === 0) return;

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
  }, [collectMeasuredSizes]);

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
      if (cam.cameraRef.current.fitted) {
        cam.fit(boardContentRef.current, nodeShapesRef.current);
      } else {
        cam.applyCamera({ ...cam.cameraRef.current });
      }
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
    // 所选关系的端点始终保留，避免裁剪后量不到尺寸、连线位置跳回兜底值。
    if (
      selectedRelation &&
      (id === selectedRelation.from || id === selectedRelation.to)
    ) {
      return true;
    }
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
      ...(sizesRef.current[returnFolder] ?? FOLDER_CARD_SIZE),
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
          cardSizeFor(revealRequest.id, current.data)),
      });
    }
    clearRevealRequest();
  }, [revealRequest, cam.revealBox, clearRevealRequest]);

  // 整理布局请求：缓存 + 现量合并出可见卡片尺寸，交给 store 统一摆放；
  // store 自己清请求并把相机标记为 fitted，下一次内容提交再全景 fit。
  useLayoutEffect(() => {
    if (!layoutRequest || layoutRequest.folder !== folder) return;
    arrangeCurrentBoard({ ...sizesRef.current, ...collectMeasuredSizes() });
  }, [layoutRequest, folder, arrangeCurrentBoard, collectMeasuredSizes]);

  /** 拖线落点：指针下的另一张文件卡。便签、文件夹、缺失文件与来源自己都不算。 */
  const fileCardAt = useCallback(
    (clientX: number, clientY: number, fromId: string): HTMLElement | null => {
      const card = elementAtPoint(clientX, clientY, ".node[data-id]");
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

  /** 拖线落点：指针下的便签卡。落到便签上表示「把这张文件关联给便签」。 */
  const noteCardAt = useCallback(
    (clientX: number, clientY: number): HTMLElement | null => {
      const card = elementAtPoint(clientX, clientY, ".note-card[data-id]");
      const id = card?.dataset.id;
      if (!card || !id) return null;
      if (!latest.current.data.notes[id]) return null;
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

  /** 来源卡状态同样直接写 DOM；结束/取消拖线时立刻摘掉。 */
  const markLinkSource = useCallback((card: HTMLElement | null) => {
    if (linkSourceEl.current === card) return;
    if (linkSourceEl.current) delete linkSourceEl.current.dataset.linkingSource;
    linkSourceEl.current = card;
    if (card) card.dataset.linkingSource = "";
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
    setLinkTargetKind(null);
    highlightLinkTarget(null);
    markLinkSource(null);
    linkClickGuard.current = null;
  }, [highlightLinkTarget, markLinkSource]);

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

  /** 菜单内容：卡片操作 / 新建入口 / 关联到便签，三者的标题与项都不同。 */
  const canvasMenuSpec = useMemo(() => {
    if (!canvasMenu) return null;
    if (canvasMenu.kind === "card") {
      return {
        title: `「${nameFor(data, canvasMenu.id)}」的操作`,
        items: CARD_MENU_ITEMS,
      };
    }
    if (canvasMenu.kind === "blank") {
      return { title: "新建", items: BLANK_MENU_ITEMS };
    }
    const file = fileFor(data, canvasMenu.fileId);
    const currentTarget = data.notes[canvasMenu.noteId]?.target ?? null;
    const previous = currentTarget ? fileFor(data, currentTarget) : null;
    const name = file?.name ?? "这份文件";
    return {
      title: "关联到便签",
      items: [
        {
          key: "noteLink",
          label: previous
            ? `改为关联「${name}」（现挂「${previous.name}」）`
            : `把「${name}」关联到这张便签`,
        },
        { key: "cancel", label: "取消" },
      ],
    };
  }, [canvasMenu, data]);

  const pickCanvasMenu = useCallback(
    (key: string) => {
      const menu = canvasMenu;
      if (!menu) return;
      setCanvasMenu(null);
      if (menu.kind === "card") {
        if (key === "version") openVersionDialog(menu.id);
        return;
      }
      if (menu.kind === "noteLink") {
        if (key === "noteLink") linkFileToNote(menu.noteId, menu.fileId);
        return;
      }
      if (key === "note") openNoteDialog();
      else if (key === "file") openNewEntryDialog("file");
      else if (key === "folder") openNewEntryDialog("folder");
    },
    [
      canvasMenu,
      linkFileToNote,
      openNewEntryDialog,
      openNoteDialog,
      openVersionDialog,
    ],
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
      // 输入法组合、已处理事件与原生 <dialog>（含快捷键说明）优先。
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) {
        return;
      }
      if (document.querySelector("dialog[open]")) return;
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

  // Esc 优先取消关系选中：捕获阶段拦截，避免同一次 Esc 又触发 App 关闭详情。
  // 弹窗/预览/搜索打开时让它们自己处理，保持既有 Esc 语义。
  const relationActive = selectedRelation !== null;
  useEffect(() => {
    if (!relationActive) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.repeat) return;
      // 输入法组合与已被上游处理的事件不接手。
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) {
        return;
      }
      // 原生 <dialog>（弹窗/预览/快捷键说明）打开时 Esc 归它：捕获阶段先让位，
      // 否则选中关系时第一下 Esc 会被画布抢走、关不掉弹窗。
      if (document.querySelector("dialog[open]")) return;
      // 菜单与拖线有自己的 Esc 优先级；关系详情让位给更内层的交互。
      if (linkingActive || linkMenuRef.current || canvasMenu) return;
      const state = useWorkspace.getState();
      if (state.dialog || state.preview || state.searchOpen) return;
      event.preventDefault();
      event.stopPropagation();
      // 输入框/文本域里 Esc 只保持输入，不让 App 的 bubble Esc 收起详情丢草稿。
      if (isEditableTarget(event.target)) return;
      state.clearRelationSelection();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [relationActive, linkingActive, canvasMenu]);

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
        const moved = panMoved.current;
        panMoved.current = false;
        setPanning(false);
        // 拖动平移不是空白点击：吞掉随后补发的 click，别把关系选中误清掉。
        if (moved && !cancel) {
          suppressBlankClick.current = true;
          window.setTimeout(() => {
            suppressBlankClick.current = false;
          }, 0);
        }
        return;
      }

      if (current.kind === "link") {
        setLinking(null);
        setLinkTargetKind(null);
        highlightLinkTarget(null);
        markLinkSource(null);
        if (cancel) return;
        const bounds = viewportRef.current?.getBoundingClientRect();
        const target = fileCardAt(event.clientX, event.clientY, current.fromId);
        const toId = target?.dataset.id;
        if (toId && bounds) {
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

        // 落到便签上：把这份文件关联给这张便签（改绑也算，菜单里会写明原来绑的是谁）。
        const note = noteCardAt(event.clientX, event.clientY);
        const noteId = note?.dataset.id;
        if (noteId && bounds) {
          window.getSelection()?.removeAllRanges();
          const already = latest.current.data.notes[noteId]?.target;
          if (already === current.fromId) {
            setStatus(
              `这张便签已经关联「${nameFor(latest.current.data, current.fromId)}」。`,
            );
            return;
          }
          setCanvasMenu({
            kind: "noteLink",
            noteId,
            fileId: current.fromId,
            x: event.clientX - bounds.left,
            y: event.clientY - bounds.top,
          });
          return;
        }

        // 其余位置：给一句话，别让手势静默失败。
        const under = document.elementFromPoint(event.clientX, event.clientY);
        setStatus(
          under instanceof Element && under.closest(".folder-card")
            ? "文件夹不参与连线：请把虚线拖到另一张文件卡或便签上。"
            : "没有连上：请把虚线拖到另一张文件卡或便签上（文件夹与卡片自身都不算）。",
        );
        return;
      }

      const { started, next } = current;
      setDragPreview(null);
      if (!started || !next) return;
      // 取消的拖动还原位置即可，不能吞掉随后的点击。
      if (cancel) return;
      // 拖过就不算点击：下一次 click 直接吞掉。
      suppressClick.current = current.id;
      // 拖到卡片外松手时浏览器也可能补发空白 click：别顺手清掉关系选中。
      suppressBlankClick.current = true;
      window.setTimeout(() => {
        suppressBlankClick.current = false;
      }, 0);
      if (current.folder !== latest.current.folder) return;
      if (next.x === current.point.x && next.y === current.point.y) return;

      if (current.cardKind === "folder") {
        moveFolderCard(current.folder, current.id, next);
      } else {
        moveCard(current.folder, current.id, next);
      }
    },
    [fileCardAt, noteCardAt, highlightLinkTarget, markLinkSource, moveCard, moveFolderCard, setStatus],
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
        setLinkTargetKind(null);
        highlightLinkTarget(null);
        markLinkSource(null);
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
        const fileTarget = fileCardAt(event.clientX, event.clientY, current.fromId);
        const noteTarget = fileTarget
          ? null
          : noteCardAt(event.clientX, event.clientY);
        highlightLinkTarget(fileTarget ?? noteTarget);
        const kind = fileTarget ? "file" : noteTarget ? "note" : null;
        setLinkTargetKind((prev) => (prev === kind ? prev : kind));
        return;
      }

      if (current.kind === "pan") {
        if (!panMoved.current) {
          const dx = event.clientX - current.startX;
          const dy = event.clientY - current.startY;
          if (Math.hypot(dx, dy) >= DRAG_THRESHOLD) panMoved.current = true;
        }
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
  }, [
    cam.applyCamera,
    cam.viewPosition,
    fileCardAt,
    finishGesture,
    highlightLinkTarget,
    markLinkSource,
  ]);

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
        sizesRef.current[fromId] ?? cardSizeFor(fromId, latest.current.data);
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
      markLinkSource(
        worldRef.current?.querySelector<HTMLElement>(
          `.node[data-id="${CSS.escape(fromId)}"]`,
        ) ?? null,
      );
      setLinking({
        from: fromPoint,
        to: bounds
          ? cam.viewPosition(event.clientX - bounds.left, event.clientY - bounds.top)
          : fromPoint,
      });
    },
    [cam.viewPosition, markLinkSource],
  );

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!event.isPrimary || event.button !== 0) return;
    const target = event.target as HTMLElement;
    const tile = target.closest<HTMLElement>(".folder-card[data-folder]");
    const card = target.closest<HTMLElement>(".node[data-id]");

    if (!tile && !card) {
      panMoved.current = false;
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
    if (!card) {
      // 原地点击空白才取消关系选中；刚刚拖动画布平移的 click 已被 guard 吞掉。
      if (suppressBlankClick.current) {
        suppressBlankClick.current = false;
        return;
      }
      if (selectedRelation) clearRelationSelection();
      return;
    }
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
    // 输入法组合键（keyCode 229）与已被上游处理的事件不参与画布键盘语义。
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (event.defaultPrevented) return;
    // 方向键只认裸按：带修饰的组合（如 Alt+↑ 返回上级）交给全局快捷键。
    const bare =
      !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
    const step = bare ? ARROWS[event.key] : undefined;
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
          sizesRef.current[id] ?? cardSizeFor(id, latest.current.data);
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
    const target = event.target;
    // 连线组的焦点是 SVGElement：只有卡片才参与 reveal，避免误把连线当卡片平移。
    if (!(target instanceof HTMLElement)) return;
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

  // boxes / folderObstacles / nodeShapes 已在上方 fit 之前定义（fit 与连线复用同一份）。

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
          <EdgeLayer
            boxes={boxes}
            data={data}
            selected={selected}
            selectedRelation={selectedRelation}
            onSelect={selectRelation}
            obstacles={folderObstacles}
          />

          <div className="folder-tiles">
            {children.map((child, index) => {
              const point = data.folderBoards[folder]?.[child] ?? folderPoint(index);
              const shown = dragPreview?.id === child ? dragPreview.point : point;
              const size = sizes[child] ?? FOLDER_CARD_SIZE;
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
              const size = sizes[id] ?? cardSizeFor(id, data);
              if (!nearViewport(id, shown, size)) return null;
              const note = data.notes[id];
              if (note) {
                return (
                  <NoteCard
                    key={id}
                    id={id}
                    point={shown}
                    text={note.text}
                    targetName={
                      note.target ? (fileFor(data, note.target)?.name ?? null) : null
                    }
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

        {linking && (
          <div className="link-hint" role="status" aria-live="polite">
            <span>
              {linkTargetKind ? "松开，选择关联方式" : "拖到文件或便签"}
            </span>
            <kbd>Esc</kbd>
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

        {canvasMenu && canvasMenuSpec && (
          <CanvasMenu
            x={canvasMenu.x}
            y={canvasMenu.y}
            title={canvasMenuSpec.title}
            items={canvasMenuSpec.items}
            onPick={pickCanvasMenu}
            onDismiss={closeCanvasMenu}
          />
        )}
      </div>

      <div className="board-foot">
        <p className="board-status" role="status" aria-live="polite" title={status}>
          {status}
        </p>
        <div className="zoom-tools" role="group" aria-label="画布缩放">
          <button
            type="button"
            className="icon-btn"
            disabled={cam.camera.zoom <= MIN_ZOOM}
            aria-label="缩小画布"
            title={shortcutTitle("zoom-out", "缩小画布")}
            aria-keyshortcuts={shortcutAria("zoom-out")}
            onClick={() => cam.zoomFromCenter(1 / ZOOM_STEP)}
          >
            <MinusIcon />
          </button>
          <button
            type="button"
            className="zoom-level"
            onClick={fitBoard}
            title={shortcutTitle("fit", "适应内容，并确保选中卡片可见")}
            aria-keyshortcuts={shortcutAria("fit")}
            aria-label={`适应内容，当前缩放 ${percent}%`}
          >
            {percent}%
          </button>
          <button
            type="button"
            className="icon-btn"
            disabled={cam.camera.zoom >= MAX_ZOOM}
            aria-label="放大画布"
            title={shortcutTitle("zoom-in", "放大画布")}
            aria-keyshortcuts={shortcutAria("zoom-in")}
            onClick={() => cam.zoomFromCenter(ZOOM_STEP)}
          >
            <PlusIcon />
          </button>
          <span className="zoom-divider" aria-hidden="true" />
          <button
            type="button"
            className="icon-btn fit-btn"
            aria-label="适应内容"
            title={shortcutTitle("fit", "适应内容，并确保选中卡片可见")}
            aria-keyshortcuts={shortcutAria("fit")}
            onClick={fitBoard}
          >
            <FitIcon />
          </button>
        </div>
      </div>
    </>
  );
}
