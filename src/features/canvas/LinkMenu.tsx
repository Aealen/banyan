/**
 * 拖线建关系后的轻量浮层菜单。
 *
 * 绝对定位在画布 viewport 内（父级 `.viewport` 是 position: relative）；
 * 松手点靠近右/下边缘时翻到指针另一侧，并再夹紧在视口内。
 * 打开时焦点进第一项；Esc、点击菜单外区域由这里监听后回调 `onDismiss`，
 * 具体的关闭/焦点归还由 CanvasView 处理。
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";

/** 菜单与视口边缘的最小间距。 */
const EDGE_GAP = 8;

export type LinkMenuChoice = "version" | "reference" | "cancel";

export interface LinkMenuProps {
  /** 松手位置：相对 viewport 左上角的坐标。 */
  x: number;
  y: number;
  fromName: string;
  toName: string;
  /** 落点文件已登记过版本：不能再挂到另一份文档下面，版本项置灰说明原因。 */
  toRegistered?: boolean;
  onPick: (choice: LinkMenuChoice) => void;
  onDismiss: () => void;
}

export function LinkMenu({
  x,
  y,
  fromName,
  toName,
  toRegistered = false,
  onPick,
  onDismiss,
}: LinkMenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const firstItem = useRef<HTMLButtonElement>(null);
  const [position, setPosition] = useState({ left: x, top: y });

  // 量出菜单尺寸后再决定朝向；layout 阶段完成，首帧不会先画错位置。
  useLayoutEffect(() => {
    const element = ref.current;
    const parent = element?.offsetParent as HTMLElement | null;
    if (!element || !parent) return;
    const menu = element.getBoundingClientRect();
    const width = menu.width;
    const height = menu.height;
    const boundsWidth = parent.clientWidth;
    const boundsHeight = parent.clientHeight;

    // 溢出右/下边缘时翻到指针另一侧，再夹紧进视口。
    let left = x;
    let top = y;
    if (left + width > boundsWidth - EDGE_GAP) left = x - width;
    if (top + height > boundsHeight - EDGE_GAP) top = y - height;
    left = Math.max(EDGE_GAP, Math.min(left, boundsWidth - width - EDGE_GAP));
    top = Math.max(EDGE_GAP, Math.min(top, boundsHeight - height - EDGE_GAP));
    setPosition((prev) =>
      prev.left === left && prev.top === top ? prev : { left, top },
    );
  }, [x, y]);

  useLayoutEffect(() => {
    firstItem.current?.focus({ preventScroll: true });
  }, []);

  // 点击菜单外关闭：capture 阶段先判断，不干扰菜单自身的点击。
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

  /** 菜单自身不把指针/点击事件交给画布：否则会开始平移或吞掉菜单点击。 */
  const stop = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.stopPropagation();
  };

  return (
    <div
      ref={ref}
      className="link-menu"
      role="menu"
      aria-label="建立关系"
      style={{ left: position.left, top: position.top }}
      onPointerDown={stop}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <button
        ref={toRegistered ? undefined : firstItem}
        type="button"
        role="menuitem"
        className="link-menu-item"
        disabled={toRegistered}
        onClick={() => onPick("version")}
      >
        <span className="link-menu-label">版本关联</span>
        <span className="link-menu-sub">
          「{toName}」作为「{fromName}」的下一版
        </span>
      </button>
      {toRegistered && (
        <p className="link-menu-note">
          「{toName}」已经登记过版本，不能再挂到另一份文档下面。
        </p>
      )}
      <button
        ref={toRegistered ? firstItem : undefined}
        type="button"
        role="menuitem"
        className="link-menu-item"
        onClick={() => onPick("reference")}
      >
        <span className="link-menu-label">参考资料</span>
        <span className="link-menu-sub">
          「{fromName}」记为「{toName}」的参考资料
        </span>
      </button>
      <button
        type="button"
        role="menuitem"
        className="link-menu-item cancel"
        onClick={() => onPick("cancel")}
      >
        取消
      </button>
    </div>
  );
}
