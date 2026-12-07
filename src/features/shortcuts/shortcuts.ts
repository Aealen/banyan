/**
 * 应用快捷键：清单（帮助面板的唯一事实源）与按键匹配。
 *
 * 本模块保持纯函数、不感知 DOM 与 store：`matchShortcut` 只把结构化的
 * 按键探针归约为动作；输入框、弹窗、IME、拖拽等环境守卫在
 * `useWorkspaceShortcuts` 里做，画布动作经 CanvasView 暴露的
 * `CanvasShortcutController` 执行。
 *
 * 测试：node --experimental-strip-types --test src/features/shortcuts/shortcuts.test.ts
 */

export type CanvasShortcutAction = "zoom-in" | "zoom-out" | "fit" | "remove";

/** 画布暴露给全局快捷键的控制器；CanvasView 通过 ref 提供。 */
export interface CanvasShortcutController {
  /**
   * 执行画布动作；`target` 是触发按键事件的原始目标（供焦点检查）。
   * 返回是否消费：false 时调用方不 preventDefault，事件继续走默认行为。
   */
  run(action: CanvasShortcutAction, target: EventTarget | null): boolean;
  /** 拖拽、平移等画布手势进行中：全局快捷键一律让路。 */
  isInteracting(): boolean;
}

export type ShortcutAction =
  | CanvasShortcutAction
  | "undo"
  | "redo"
  | "open-directory"
  | "search"
  | "new-file"
  | "new-folder"
  | "new-note"
  | "go-up"
  | "show-graph"
  | "show-list"
  | "save"
  | "help";

export type ShortcutGroup = "编辑" | "文件与导航" | "画布" | "帮助";

export interface ShortcutSpec {
  action: ShortcutAction;
  label: string;
  /** 面向展示的按键组合，如 "Ctrl+K"。 */
  keys: string;
  /** 供 aria-keyshortcuts 使用的键位描述。 */
  aria: string;
  group: ShortcutGroup;
}

function modKeys(...keys: string[]): string {
  return keys.flatMap((key) => [`Control+${key}`, `Meta+${key}`]).join(" ");
}

/** 快捷键清单：帮助面板按 group 渲染，顺序即展示顺序。 */
export const SHORTCUTS: readonly ShortcutSpec[] = [
  { action: "undo", label: "撤销", keys: "Ctrl+Z", aria: modKeys("Z"), group: "编辑" },
  { action: "redo", label: "重做", keys: "Ctrl+Shift+Z / Ctrl+Y", aria: modKeys("Shift+Z", "Y"), group: "编辑" },
  { action: "open-directory", label: "打开项目目录", keys: "Ctrl+O", aria: modKeys("O"), group: "文件与导航" },
  { action: "search", label: "搜索文件", keys: "Ctrl+K / Ctrl+F", aria: modKeys("K", "F"), group: "文件与导航" },
  { action: "new-file", label: "新建文件", keys: "Ctrl+N", aria: modKeys("N"), group: "文件与导航" },
  { action: "new-folder", label: "新建文件夹", keys: "Ctrl+Shift+N", aria: modKeys("Shift+N"), group: "文件与导航" },
  { action: "new-note", label: "添加便签", keys: "Ctrl+Alt+N", aria: modKeys("Alt+N"), group: "文件与导航" },
  { action: "go-up", label: "返回上一级", keys: "Alt+↑", aria: "Alt+ArrowUp", group: "文件与导航" },
  { action: "show-graph", label: "画布视图", keys: "Ctrl+1", aria: modKeys("1"), group: "文件与导航" },
  { action: "show-list", label: "文件列表", keys: "Ctrl+2", aria: modKeys("2"), group: "文件与导航" },
  { action: "save", label: "保存工作区", keys: "Ctrl+S", aria: modKeys("S"), group: "文件与导航" },
  { action: "zoom-in", label: "放大画布", keys: "Ctrl+= / Ctrl++", aria: modKeys("=", "plus", "Shift+plus"), group: "画布" },
  { action: "zoom-out", label: "缩小画布", keys: "Ctrl+-", aria: modKeys("-"), group: "画布" },
  { action: "fit", label: "适应内容", keys: "Ctrl+0", aria: modKeys("0"), group: "画布" },
  { action: "remove", label: "移出卡片 / 确认解除关系", keys: "Delete", aria: "Delete", group: "画布" },
  { action: "help", label: "快捷键说明", keys: "F1", aria: "F1", group: "帮助" },
];

/**
 * 结构化按键探针：真实 `KeyboardEvent` 天然满足该形状，纯函数测试
 * 可以直接构造字面量，不需要 jsdom。
 */
export interface ShortcutKeyEvent {
  key: string;
  code: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  repeat: boolean;
  defaultPrevented?: boolean;
  /** IME 组合输入中。 */
  isComposing?: boolean;
  /** 旧版 IME 信号（229 = Process）。 */
  keyCode?: number;
  getModifierState?: (key: string) => boolean;
}

/** 是否画布专属动作：只在画布视图且控制器就位时执行。 */
export function isCanvasAction(
  action: ShortcutAction,
): action is CanvasShortcutAction {
  return (
    action === "zoom-in" ||
    action === "zoom-out" ||
    action === "fit" ||
    action === "remove"
  );
}

/** 允许按住连发的动作：只有缩放；其余命中一次只执行一次。 */
export function isRepeatableAction(action: ShortcutAction): boolean {
  return action === "zoom-in" || action === "zoom-out";
}

/**
 * 把按键事件归约为应用动作；不匹配返回 null，调用方放行系统默认行为。
 *
 * 约定：Ctrl 与 Cmd 必须恰按其一，同时按住视为修饰冲突；AltGraph 组合
 * 不处理；带 Shift/Alt 的未定义组合一律不匹配（Ctrl+R/C/V/X/A 等系统
 * 编辑组合因此天然放行）。
 */
export function matchShortcut(event: ShortcutKeyEvent): ShortcutAction | null {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.key === "Process") return null;
  if (event.ctrlKey && event.metaKey) return null;
  if (event.getModifierState?.("AltGraph")) return null;

  const mod = event.ctrlKey || event.metaKey;
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;

  if (mod) {
    if (event.altKey) {
      // Mod+Alt+N 新建便签。macOS Option 会改写 key（Dead/ñ 等），
      // 只对该明确组合按 code KeyN 兜底。
      if (!event.shiftKey && (key === "n" || event.code === "KeyN")) {
        return "new-note";
      }
      return null;
    }
    switch (key) {
      case "z":
        return event.shiftKey ? "redo" : "undo";
      case "y":
        return event.shiftKey ? null : "redo";
      case "o":
        return event.shiftKey ? null : "open-directory";
      case "k":
      case "f":
        return event.shiftKey ? null : "search";
      case "s":
        return event.shiftKey ? null : "save";
      case "n":
        return event.shiftKey ? "new-folder" : "new-file";
      case "1":
        return event.shiftKey ? null : "show-graph";
      case "2":
        return event.shiftKey ? null : "show-list";
      case "0":
        return event.shiftKey ? null : "fit";
      // 主键盘 Shift+Equal 产生 "+"，Mod+Equal 亦可；小键盘加号兜 code。
      case "=":
      case "+":
        return "zoom-in";
      case "-":
        return event.shiftKey ? null : "zoom-out";
      default:
        // 小键盘 +/- 的 key 已在上方覆盖，这里兜特殊布局下的 code。
        if (event.code === "NumpadAdd") return "zoom-in";
        if (!event.shiftKey && event.code === "NumpadSubtract") return "zoom-out";
        return null;
    }
  }

  // 无 Ctrl/Cmd：只认应用明确的裸组合。
  if (event.altKey) {
    if (!event.shiftKey && key === "ArrowUp") return "go-up";
    return null;
  }
  if (event.shiftKey) return null;
  if (key === "Delete") return "remove";
  if (key === "F1") return "help";
  return null;
}

function specFor(action: ShortcutAction): ShortcutSpec | undefined {
  return SHORTCUTS.find((item) => item.action === action);
}

/** 供 aria-keyshortcuts 使用的实际键位组合。 */
export function shortcutAria(action: ShortcutAction): string {
  return specFor(action)?.aria ?? "";
}

/** 标签 + 按键：按钮 title / 帮助面板共用；`label` 可覆写默认标签。 */
export function shortcutTitle(action: ShortcutAction, label?: string): string {
  const spec = specFor(action);
  if (!spec) return label ?? "";
  return `${label ?? spec.label}（${spec.keys}）`;
}
