/**
 * 画布内的右键菜单（轻量浮层，非模态）。
 *
 * 两种场景共用一份定位与关闭规则：文件卡上是卡片操作，空白处是新建入口。
 * 绝对定位在画布 viewport 内，靠近右/下边缘时翻到指针另一侧并夹紧。
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";

/** 菜单与视口边缘的最小间距（与 LinkMenu 保持一致）。 */
const EDGE_GAP = 8;

export interface CanvasMenuItem {
  key: string;
  label: string;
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

export function CanvasMenu({
  x,
  y,
  title,
  items,
  onPick,
  onDismiss,
}: CanvasMenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const firstItem = useRef<HTMLButtonElement>(null);
  const [position, setPosition] = useState({ left: x, top: y });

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

  useLayoutEffect(() => {
    firstItem.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (ref.current?.contains(event.target as Node)) return;
      onDismiss();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onDismiss();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [onDismiss]);

  const stop = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.stopPropagation();
  };

  return (
    <div
      ref={ref}
      className="link-menu canvas-menu"
      role="menu"
      aria-label={title}
      style={{ left: position.left, top: position.top }}
      onPointerDown={stop}
      onContextMenu={(event) => event.preventDefault()}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      {items.map((item, index) => (
        <button
          key={item.key}
          ref={index === 0 ? firstItem : undefined}
          type="button"
          role="menuitem"
          className="link-menu-item"
          onClick={() => onPick(item.key)}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}
