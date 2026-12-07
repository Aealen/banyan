/**
 * 全局键盘快捷键 hook：window bubble 阶段统一分发。
 *
 * 环境守卫在本层完成（IME、输入控件、弹窗/预览/搜索/帮助、原生
 * dialog、菜单、拖拽与换层过渡），命中后经纯函数 `matchShortcut`
 * 归约为动作并复用现有 store；未命中的按键不 preventDefault，完整
 * 放行浏览器默认行为（如 Ctrl+R/C/V/X/A）。画布专属动作（缩放/
 * 适应/移出）只在画布视图且 CanvasView 的控制器就位时执行，控制器
 * 返回 false 时不消费事件。
 */
import { useEffect } from "react";
import type { RefObject } from "react";
import { flushWorkspacePersistence } from "@/store/persistence";
import { useWorkspace } from "@/store/workspace";
import {
  isCanvasAction,
  isRepeatableAction,
  matchShortcut,
  type CanvasShortcutAction,
  type CanvasShortcutController,
  type ShortcutAction,
} from "./shortcuts";

export interface WorkspaceShortcutsOptions {
  /** CanvasView 暴露的画布动作控制器（React 19 ref 即 prop）。 */
  canvasRef: RefObject<CanvasShortcutController | null>;
  /** 帮助面板（原生 dialog）打开时全部快捷键让路。 */
  helpOpen: boolean;
  /** 打开帮助面板（F1）。 */
  openHelp: () => void;
}

/** 可编辑控件：按键一律保持输入语义。 */
const EDITABLE_SELECTOR = "input, textarea, select";

/** 压着这些浮层时按键属于浮层本身：打开的原生 dialog 与菜单。 */
const BLOCKING_SELECTOR = 'dialog[open], [role="menu"]';

/**
 * 事件路径上是否压着可编辑控件 / 打开的原生弹窗 / 菜单。
 * 用 composedPath 兼容 shadow DOM；App 的 Esc 收面板复用同一判定。
 */
export function keyboardTargetBlocked(event: KeyboardEvent): boolean {
  const path =
    typeof event.composedPath === "function"
      ? event.composedPath()
      : [event.target];
  for (const node of path) {
    if (!(node instanceof HTMLElement)) continue;
    if (node.matches(EDITABLE_SELECTOR) || node.isContentEditable) return true;
    if (node.matches(BLOCKING_SELECTOR)) return true;
  }
  return false;
}

type WorkspaceSnapshot = ReturnType<typeof useWorkspace.getState>;

/** 执行非画布动作。调用方随后统一 preventDefault。 */
function runWorkspaceAction(
  action: Exclude<ShortcutAction, CanvasShortcutAction>,
  event: KeyboardEvent,
  state: WorkspaceSnapshot,
  openHelp: () => void,
): void {
  switch (action) {
    case "undo":
      if (state.undo.length) state.undoLast();
      else state.setStatus("没有可撤销的操作。");
      break;
    case "redo":
      if (state.redo.length) state.redoLast();
      else state.setStatus("没有可重做的操作。");
      break;
    case "open-directory":
      // 系统目录框等待中或按住连发时不重复打开；事件仍被消费。
      if (!state.busy && !event.repeat) void state.openDirectory();
      break;
    case "search":
      state.openSearch();
      break;
    case "new-file":
      state.openNewEntryDialog("file");
      break;
    case "new-folder":
      state.openNewEntryDialog("folder");
      break;
    case "new-note":
      state.openNoteDialog();
      break;
    case "go-up":
      state.goUp();
      break;
    case "show-graph":
      state.setView("graph");
      break;
    case "show-list":
      state.setView("list");
      break;
    case "save":
      // 手动保存：结果提示（成功/失败/示例不保存）由 persistence 负责。
      void flushWorkspacePersistence({ report: true });
      break;
    case "help":
      openHelp();
      break;
  }
}

export function useWorkspaceShortcuts({
  canvasRef,
  helpOpen,
  openHelp,
}: WorkspaceShortcutsOptions): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const action = matchShortcut(event);
      if (!action || helpOpen) return;

      const state = useWorkspace.getState();
      // 弹窗 / 预览 / 搜索打开时按键属于它们自己，不做全局分发。
      if (state.dialog || state.preview || state.searchOpen || keyboardTargetBlocked(event)) return;
      // 换层过渡与画布拖拽手势期间不穿透。
      const canvas = canvasRef.current;
      if (state.navigating || canvas?.isInteracting()) return;
      if (isCanvasAction(action) && (state.view !== "graph" || !canvas)) return;

      if (state.busy && (action === "undo" || action === "redo" || action === "remove" ||
          action === "new-file" || action === "new-folder" || action === "new-note")) {
        event.preventDefault();
        return;
      }

      // 只允许缩放连发；其余命中重复时只拦下，不放给系统默认。
      if (event.repeat && !isRepeatableAction(action)) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }

      if (isCanvasAction(action)) {
        // 画布专属命令只在画布视图且有控制器时生效；run 返回 false
        // 表示本次不消费（如焦点不在画布卡片上）。
        if (!canvas?.run(action, event.target)) return;
        event.preventDefault();
        event.stopPropagation();
        return;
      }

      runWorkspaceAction(action, event, state, openHelp);
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [canvasRef, helpOpen, openHelp]);
}
