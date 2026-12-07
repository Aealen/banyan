/**
 * 拖线建关系后的轻量浮层菜单。
 *
 * 绝对定位在画布 viewport 内（父级 `.viewport` 是 position: relative）；
 * 松手点靠近右/下边缘时翻到指针另一侧，并再夹紧在视口内。
 * 打开时焦点进第一项；方向键/Home/End/Enter/Space/Esc/Tab 由
 * useMenuKeyboard 统一处理，Esc 关闭后由 CanvasView 把焦点还给来源卡。
 */
import { GitBranchPlus, Link2, X } from "lucide-react";
import { useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import "@/features/overlays.css";
import { useMenuKeyboard } from "@/features/overlays/useMenuKeyboard";
import type { MenuDismissReason } from "@/features/overlays/useMenuKeyboard";

/** 菜单与视口边缘的最小间距。 */
const EDGE_GAP = 8;

/** 菜单外点击后，尽量把焦点留在用户真正点到的可聚焦元素上。 */
const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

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
  const [position, setPosition] = useState({ left: x, top: y });
  const reasonId = useId();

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

  const dismiss = useCallback(
    (reason: MenuDismissReason, event?: PointerEvent) => {
      if (reason !== "pointer") {
        onDismiss();
        return;
      }
      // CanvasView 的关闭回调会把焦点还给来源卡；外部点击时再落回用户点到的
      // 控件，避免菜单的焦点归还在 pointerdown 之后抢走外部焦点。
      const target = event?.target;
      onDismiss();
      if (!(target instanceof HTMLElement)) return;
      const focusable = target.closest<HTMLElement>(FOCUSABLE_SELECTOR);
      if (!focusable) return;
      requestAnimationFrame(() => {
        const active = document.activeElement;
        const insideMenu = Boolean(
          active && ref.current?.contains(active as Node),
        );
        // 用户已经把焦点放到真实控件上时不抢回外部点击目标。
        if (
          active &&
          !insideMenu &&
          active !== document.body &&
          active !== document.documentElement &&
          active.isConnected
        ) {
          return;
        }
        if (focusable.isConnected) focusable.focus({ preventScroll: true });
      });
    },
    [onDismiss],
  );

  const { onKeyDown } = useMenuKeyboard({ menuRef: ref, onDismiss: dismiss });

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
      tabIndex={-1}
      style={{ left: position.left, top: position.top }}
      onPointerDown={stop}
      onKeyDown={onKeyDown}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <p className="overlay-menu-head" aria-hidden="true">
        建立关系
      </p>
      <button
        type="button"
        role="menuitem"
        tabIndex={-1}
        className="link-menu-item"
        disabled={toRegistered}
        aria-describedby={toRegistered ? reasonId : undefined}
        onClick={() => onPick("version")}
      >
        <span className="link-menu-icon" aria-hidden="true">
          <GitBranchPlus />
        </span>
        <span className="link-menu-copy">
          <span className="link-menu-label">版本关联</span>
          <span className="link-menu-sub">
            「{toName}」作为「{fromName}」的下一版
          </span>
        </span>
      </button>
      {toRegistered && (
        <p id={reasonId} className="link-menu-note" role="note">
          「{toName}」已经登记过版本，不能再挂到另一份文档下面。
        </p>
      )}
      <button
        type="button"
        role="menuitem"
        tabIndex={-1}
        className="link-menu-item"
        onClick={() => onPick("reference")}
      >
        <span className="link-menu-icon" aria-hidden="true">
          <Link2 />
        </span>
        <span className="link-menu-copy">
          <span className="link-menu-label">参考资料</span>
          <span className="link-menu-sub">
            「{fromName}」记为「{toName}」的参考资料
          </span>
        </span>
      </button>
      <button
        type="button"
        role="menuitem"
        tabIndex={-1}
        className="link-menu-item cancel"
        onClick={() => onPick("cancel")}
      >
        <span className="link-menu-icon" aria-hidden="true">
          <X />
        </span>
        <span className="link-menu-copy">
          <span className="link-menu-label">取消</span>
        </span>
      </button>
    </div>
  );
}
