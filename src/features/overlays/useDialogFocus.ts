/**
 * 原生 <dialog> 的打开与焦点约定。
 *
 * 模态焦点陷阱由 showModal() 原生提供，这里只统一三件事：
 * - 首次挂载时 showModal()，并把焦点交给 [data-autofocus]，
 *   没有标记时退到关闭按钮；
 * - 写操作进行中（locked）拦截 cancel 事件，Esc 不能绕过真实写操作；
 * - 关闭后的焦点归还仍由 store 的 trigger 负责，不在弹窗里重复接管。
 */
import { useEffect, useRef } from "react";
import type { RefObject, SyntheticEvent } from "react";

export interface DialogFocusOptions {
  /** 写入进行中：阻止 Esc 关闭弹窗。 */
  locked?: boolean;
}

export interface DialogFocus<T extends HTMLDialogElement> {
  ref: RefObject<T | null>;
  /** 挂到 <dialog onCancel>，负责 locked 时的 Esc 拦截。 */
  onCancel: (event: SyntheticEvent<HTMLDialogElement>) => void;
}

export function useDialogFocus<
  T extends HTMLDialogElement = HTMLDialogElement,
>({ locked = false }: DialogFocusOptions = {}): DialogFocus<T> {
  const ref = useRef<T>(null);

  useEffect(() => {
    const element = ref.current;
    if (!element || element.open) return;
    element.showModal();
    const initial =
      element.querySelector<HTMLElement>("[data-autofocus]") ??
      element.querySelector<HTMLElement>(".dialog-close");
    initial?.focus({ preventScroll: true });
  }, []);

  const onCancel = (event: SyntheticEvent<HTMLDialogElement>) => {
    if (locked) event.preventDefault();
  };

  return { ref, onCancel };
}
