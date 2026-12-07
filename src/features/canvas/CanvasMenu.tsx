/**
 * 画布内的右键菜单（轻量浮层，非模态）。
 *
 * 两种场景共用一份定位与关闭规则：文件卡上是卡片操作，空白处是新建入口。
 * 绝对定位在画布 viewport 内，靠近右/下边缘时翻到指针另一侧并夹紧。
 * 键盘规则（方向键/Home/End/Enter/Space/Esc/Tab、禁用项跳过）由
 * useMenuKeyboard 统一处理。
 */
import { FilePlus2, FolderPlus, GitBranchPlus, Link2, StickyNote, X } from "lucide-react";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent, ReactNode } from "react";
import "@/features/overlays.css";
import { useMenuKeyboard } from "@/features/overlays/useMenuKeyboard";
import type { MenuDismissReason } from "@/features/overlays/useMenuKeyboard";

/** 菜单与视口边缘的最小间距（与 LinkMenu 保持一致）。 */
const EDGE_GAP = 8;

export interface CanvasMenuItem {
  key: string;
  label: string;
  /** 可选的第二行说明；不传时按 key 使用默认文案。 */
  description?: string;
  /** 可选图标；不传时按 key 映射。 */
  icon?: ReactNode;
  disabled?: boolean;
}

export interface CanvasMenuProps {
  /** 右键位置：相对 viewport 左上角的坐标。 */
  x: number;
  y: number;
  /** 读给屏幕阅读器：例如「「需求调研纪要.pdf」的操作」。 */
  title: string;
  items: CanvasMenuItem[];
  onPick: (key: string) => void;
  onDismiss: () => void;
}

const MENU_ICONS: Record<string, ReactNode> = {
  version: <GitBranchPlus />,
  note: <StickyNote />,
  file: <FilePlus2 />,
  folder: <FolderPlus />,
  noteLink: <Link2 />,
  cancel: <X />,
};

const MENU_HINTS: Record<string, string> = {
  version: "基于这份文件创建一份修订版",
  note: "在画布空白处添加一张便签",
  file: "在当前目录新建空文件",
  folder: "在当前目录新建文件夹",
  noteLink: "把拖过来的文件挂到这张便签上",
  cancel: "关闭菜单，不做修改",
};

export function CanvasMenu({
  x,
  y,
  title,
  items,
  onPick,
  onDismiss,
}: CanvasMenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const [position, setPosition] = useState({ left: x, top: y });

  // 先记下菜单打开前的焦点，Esc 关闭时尽量还给原触发点。
  // StrictMode 下 effect 会再跑一次，此时焦点已在菜单内，不能覆盖原值。
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement)) return;
    if (ref.current?.contains(active)) return;
    previousFocus.current = active;
  }, []);

  useLayoutEffect(() => {
    const element = ref.current;
    const parent = element?.offsetParent as HTMLElement | null;
    if (!element || !parent) return;
    const menu = element.getBoundingClientRect();
    const boundsWidth = parent.clientWidth;
    const boundsHeight = parent.clientHeight;

    let left = x;
    let top = y;
    if (left + menu.width > boundsWidth - EDGE_GAP) left = x - menu.width;
    if (top + menu.height > boundsHeight - EDGE_GAP) top = y - menu.height;
    left = Math.max(EDGE_GAP, Math.min(left, boundsWidth - menu.width - EDGE_GAP));
    top = Math.max(EDGE_GAP, Math.min(top, boundsHeight - menu.height - EDGE_GAP));
    setPosition((prev) =>
      prev.left === left && prev.top === top ? prev : { left, top },
    );
  }, [x, y]);

  /**
   * Esc / 选择后的稳定落点：优先菜单打开前就在画布里的焦点（卡片、画布），
   * 否则退回画布 viewport。菜单项本身会随关闭消失，不能作为弹窗的 trigger。
   */
  const focusReturnTarget = useCallback(() => {
    const viewport =
      ref.current?.closest<HTMLElement>("[data-canvas-viewport]") ?? null;
    const previous = previousFocus.current;
    if (previous?.isConnected && (!viewport || viewport.contains(previous))) {
      return previous;
    }
    return viewport;
  }, []);

  const dismiss = useCallback(
    (reason: MenuDismissReason) => {
      onDismiss();
      if (reason === "pointer") return;
      const target = focusReturnTarget();
      if (!target) return;
      // 等菜单从 DOM 移除后再还焦点；用户已把焦点移到别处时不抢。
      requestAnimationFrame(() => {
        const active = document.activeElement;
        const insideMenu = Boolean(
          active && ref.current?.contains(active as Node),
        );
        if (
          active &&
          !insideMenu &&
          active !== document.body &&
          active !== document.documentElement &&
          active.isConnected
        ) {
          return;
        }
        target.focus({ preventScroll: true });
      });
    },
    [focusReturnTarget, onDismiss],
  );

  const pick = (key: string) => {
    // 先把焦点交给稳定落点，弹窗记录 trigger 时不会记成即将卸载的菜单项。
    focusReturnTarget()?.focus({ preventScroll: true });
    onPick(key);
  };

  const { onKeyDown } = useMenuKeyboard({ menuRef: ref, onDismiss: dismiss });

  const stop = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.stopPropagation();
  };

  return (
    <div
      ref={ref}
      className="link-menu canvas-menu"
      role="menu"
      aria-label={title}
      tabIndex={-1}
      style={{ left: position.left, top: position.top }}
      onPointerDown={stop}
      onKeyDown={onKeyDown}
      onContextMenu={(event) => event.preventDefault()}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <p className="overlay-menu-head" aria-hidden="true">
        {title}
      </p>
      {items.map((item) => (
        <button
          key={item.key}
          type="button"
          role="menuitem"
          tabIndex={-1}
          className="link-menu-item"
          disabled={item.disabled}
          onClick={() => pick(item.key)}
        >
          <span className="link-menu-icon" aria-hidden="true">
            {item.icon ?? MENU_ICONS[item.key]}
          </span>
          <span className="link-menu-copy">
            <span className="link-menu-label">{item.label}</span>
            {(item.description ?? MENU_HINTS[item.key]) && (
              <span className="link-menu-sub">
                {item.description ?? MENU_HINTS[item.key]}
              </span>
            )}
          </span>
        </button>
      ))}
    </div>
  );
}
