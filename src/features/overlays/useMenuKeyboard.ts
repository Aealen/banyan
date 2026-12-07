/**
 * 浮层菜单的焦点与键盘规则（画布右键菜单、拖线关系菜单共用）。
 *
 * - 打开后焦点落在第一个可用菜单项；没有可用项时落在菜单容器；
 * - ↑↓ 循环、Home/End 到首尾、Enter/Space 触发、Esc 关闭、Tab 退出；
 * - disabled / aria-disabled 的项不进入焦点循环；
 * - 菜单内的按键一律截断冒泡，避免画布的 Delete/Enter/方向键与 App 的
 *   Esc「关面板」同时生效；
 * - 点击菜单外关闭，但不阻止默认行为，外部控件的焦点照常落下。
 */
import { useCallback, useEffect, useLayoutEffect } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, RefObject } from "react";

export type MenuDismissReason = "pointer" | "escape" | "tab";

const ITEM_SELECTOR =
  '[role="menuitem"]:not([disabled]):not([aria-disabled="true"])';

export interface UseMenuKeyboardOptions {
  menuRef: RefObject<HTMLElement | null>;
  onDismiss: (reason: MenuDismissReason, event?: PointerEvent) => void;
}

export interface MenuKeyboard {
  /** 挂在 role="menu" 容器上，统一处理菜单内按键。 */
  onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => void;
}

function availableItems(menu: HTMLElement | null): HTMLElement[] {
  if (!menu) return [];
  return Array.from(menu.querySelectorAll<HTMLElement>(ITEM_SELECTOR));
}

export function useMenuKeyboard({
  menuRef,
  onDismiss,
}: UseMenuKeyboardOptions): MenuKeyboard {
  const focusFirst = useCallback(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const first = availableItems(menu)[0];
    (first ?? menu).focus({ preventScroll: true });
  }, [menuRef]);

  // 菜单挂载即把焦点交给首个可用项（菜单容器自身 tabIndex=-1 兜底）。
  useLayoutEffect(() => {
    focusFirst();
  }, [focusFirst]);

  // 外部 pointerdown 关闭；不 preventDefault，避免抢走用户这次点击的焦点。
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (menuRef.current?.contains(event.target as Node)) return;
      onDismiss("pointer", event);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [menuRef, onDismiss]);

  // Esc 在捕获阶段先于 App/画布处理，保证只关菜单、不连带收起面板。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onDismiss("escape");
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [onDismiss]);

  const onKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLElement>) => {
      // 菜单打开期间按键不再下发给画布或应用快捷键。
      event.stopPropagation();

      const menu = menuRef.current;
      if (!menu) return;
      const items = availableItems(menu);
      const target = (event.target as HTMLElement | null)?.closest<HTMLElement>(
        '[role="menuitem"]',
      );
      const index = target ? items.indexOf(target) : -1;

      const move = (next: number) => {
        if (!items.length) return;
        event.preventDefault();
        const wrapped = ((next % items.length) + items.length) % items.length;
        items[wrapped]?.focus({ preventScroll: true });
      };

      switch (event.key) {
        case "ArrowDown":
          move(index < 0 ? 0 : index + 1);
          return;
        case "ArrowUp":
          move(index < 0 ? items.length - 1 : index - 1);
          return;
        case "Home":
          move(0);
          return;
        case "End":
          move(items.length - 1);
          return;
        case "Enter":
        case " ":
          if (target && !target.hasAttribute("disabled")) {
            event.preventDefault();
            target.click();
          }
          return;
        case "Escape":
          event.preventDefault();
          onDismiss("escape");
          return;
        case "Tab":
          // Tab 不停留在菜单里，也不把焦点丢给 body：关掉菜单并交还稳定落点。
          event.preventDefault();
          onDismiss("tab");
          return;
        default:
          return;
      }
    },
    [menuRef, onDismiss],
  );

  return { onKeyDown };
}
