/**
 * 项目层级地图 —— 画布左下角的浮动小面板。
 *
 * 显示从工作区根目录到当前目录的纵向路径链：
 * - 每行一个目录，左侧竖向连接线 + 圆点标出层深；
 * - 当前目录绿色实心点 + 加粗，并带 aria-current="location"；
 * - 行尾绿色小圆点表示该层画布上已经放入了卡片；
 * - 点击任意祖先行调用 store.openFolder，沿用现有的层级过渡动画；
 *   当前行不重复跳转。
 *
 * 只在两层及以上时显示（根目录隐藏）；窄屏（≤900px）自动收成图标。
 * 面板挂在画布视口内，但会拦截自身的指针与滚轮事件，因此不影响画布的
 * 平移、缩放、拖动，也不会把滚轮事件让给画布缩放。
 */
import { useEffect, useRef, useState } from "react";
import type {
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
} from "react";
import { MinusIcon } from "@/components/icons";
import { childrenOf, folderName, folderTrail } from "@/lib/sample";
import { useWorkspace } from "@/store/workspace";
import "./project-map.css";

/** localStorage 只存折叠状态；隐私模式下读写失败时安静回退。 */
const COLLAPSE_KEY = "banyan.project-map.collapsed";
/** 与 styles.css 的侧栏/详情断点保持一致。 */
const NARROW_QUERY = "(max-width: 900px)";
const LIST_ID = "project-map-list";

/** 地图图标：三条层级 + 右侧节点，与现有线性图标同一笔触。 */
function MapIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className ? `ic ${className}` : "ic"}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 6h7M4 12h10M4 18h7" />
      <circle cx="16.5" cy="6" r="1.5" fill="currentColor" stroke="none" />
      <circle cx="19" cy="12" r="1.5" fill="currentColor" stroke="none" />
      <circle cx="16.5" cy="18" r="1.5" fill="currentColor" stroke="none" />
    </svg>
  );
}

function readCollapsed(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(COLLAPSE_KEY) === "1";
  } catch {
    return false;
  }
}

function writeCollapsed(collapsed: boolean): void {
  try {
    window.localStorage.setItem(COLLAPSE_KEY, collapsed ? "1" : "0");
  } catch {
    // 隐私模式/存储被禁用：只影响记忆，不影响本次交互。
  }
}

/** 窄屏时强制收起，和侧栏/详情抽屉的断点一致。 */
function useNarrowScreen(): boolean {
  const [narrow, setNarrow] = useState(
    () =>
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia(NARROW_QUERY).matches,
  );

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const media = window.matchMedia(NARROW_QUERY);
    const update = () => setNarrow(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  return narrow;
}

export function ProjectMap() {
  const folder = useWorkspace((state) => state.folder);
  const data = useWorkspace((state) => state.data);
  const openFolder = useWorkspace((state) => state.openFolder);

  const narrow = useNarrowScreen();
  const [storedCollapsed, setStoredCollapsed] = useState(readCollapsed);
  /** 窄屏下的临时展开：不改写用户的桌面端折叠偏好。 */
  const [narrowOpen, setNarrowOpen] = useState(false);
  const collapsed = narrow ? !narrowOpen : storedCollapsed;

  const slotRef = useRef<HTMLDivElement>(null);
  const focusAfterToggle = useRef(false);

  const trail = folderTrail(folder);
  const visible = trail.length >= 2;

  const toggle = () => {
    focusAfterToggle.current = true;
    if (narrow) {
      setNarrowOpen((prev) => !prev);
      return;
    }
    setStoredCollapsed((prev) => {
      const next = !prev;
      writeCollapsed(next);
      return next;
    });
  };

  // 折叠/展开后把焦点交给新出现的控件，键盘操作不丢焦点。
  useEffect(() => {
    if (!focusAfterToggle.current) return;
    focusAfterToggle.current = false;
    const selector = collapsed ? ".project-map-toggle" : ".pm-collapse";
    slotRef.current
      ?.querySelector<HTMLButtonElement>(selector)
      ?.focus({ preventScroll: true });
  }, [collapsed]);

  // 滚轮只作用于面板（路径过长时滚动列表），不触发画布缩放。
  // 画布把 wheel 监听在 viewport 上，这里必须在冒泡阶段之前拦下。
  useEffect(() => {
    if (!visible) return;
    const node = slotRef.current;
    if (!node) return;
    const onWheel = (event: WheelEvent) => event.stopPropagation();
    node.addEventListener("wheel", onWheel, { passive: false });
    return () => node.removeEventListener("wheel", onWheel);
  }, [visible]);

  if (!visible) return null;

  const onRowClick = (
    event: ReactMouseEvent<HTMLButtonElement>,
    dir: string,
  ) => {
    if (dir === folder) return;
    openFolder(dir, { origin: { x: event.clientX, y: event.clientY } });
  };

  /** 列表内的 ↑/↓/Home/End 在行间移动焦点，并把事件从画布键盘处理里隔离。 */
  const onListKeyDown = (event: ReactKeyboardEvent<HTMLOListElement>) => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const buttons = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>(".pm-row"),
    );
    if (!buttons.length) return;
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (index < 0) return;
    event.preventDefault();
    event.stopPropagation();
    let next = index;
    if (event.key === "ArrowDown") next = Math.min(buttons.length - 1, index + 1);
    else if (event.key === "ArrowUp") next = Math.max(0, index - 1);
    else if (event.key === "Home") next = 0;
    else next = buttons.length - 1;
    buttons[next]?.focus({ preventScroll: true });
  };

  return (
    <div
      className="project-map-slot"
      ref={slotRef}
      data-project-map=""
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onDragOver={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onDrop={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      {collapsed ? (
        <button
          type="button"
          className="project-map-toggle"
          aria-label="展开项目地图"
          aria-expanded={false}
          title="展开项目地图"
          onClick={toggle}
        >
          <MapIcon />
        </button>
      ) : (
        <nav className="project-map" aria-label="项目地图">
          <div className="pm-head">
            <span className="pm-title">项目地图</span>
            <button
              type="button"
              className="pm-collapse"
              aria-label="收起项目地图"
              aria-expanded={true}
              aria-controls={LIST_ID}
              title="收起项目地图"
              onClick={toggle}
            >
              <MinusIcon />
            </button>
          </div>

          <ol className="pm-list" id={LIST_ID} onKeyDown={onListKeyDown}>
            {trail.map((dir, index) => {
              const level = index + 1;
              const name = folderName(dir);
              const isCurrent = dir === folder;
              const childCount = childrenOf(dir).length;
              const board = data.boards[dir];
              const hasCards = Boolean(board && Object.keys(board).length);
              return (
                <li className="pm-item" key={dir}>
                  <button
                    type="button"
                    className="pm-row"
                    data-folder={dir}
                    data-level={level}
                    aria-current={isCurrent ? "location" : undefined}
                    title={`第 ${level} 层 · ${name}`}
                    onClick={(event) => onRowClick(event, dir)}
                  >
                    <span className="pm-rail" aria-hidden="true">
                      <span className="pm-dot" />
                    </span>
                    <span className="pm-name">{name}</span>
                    <span className="pm-count">{childCount} 个目录</span>
                    {hasCards && (
                      <span
                        className="pm-card"
                        aria-hidden="true"
                        title="已有卡片放入画布"
                      />
                    )}
                    <span className="pm-sr">
                      第 {level} 层
                      {isCurrent ? "，当前目录" : ""}
                      {hasCards ? "，已有卡片放入画布" : ""}
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </nav>
      )}
    </div>
  );
}
