/// <reference types="node" />
/**
 * 快捷键按键匹配与清单的纯函数测试。
 *
 * 运行：node --experimental-strip-types --test src/features/shortcuts/shortcuts.test.ts
 * 不依赖测试框架与 jsdom：matcher 只吃结构化按键探针。
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  SHORTCUTS,
  isCanvasAction,
  isRepeatableAction,
  matchShortcut,
  shortcutAria,
  shortcutTitle,
  type ShortcutAction,
  type ShortcutKeyEvent,
} from "./shortcuts.ts";

/** 构造按键探针：未给出的修饰键一律为 false。 */
function keys(key: string, overrides: Partial<ShortcutKeyEvent> = {}): ShortcutKeyEvent {
  return {
    code: "",
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    ...overrides,
    key,
  };
}

test("Mod+Z 撤销，Mod+Shift+Z 与 Mod+Y 重做", () => {
  assert.equal(matchShortcut(keys("z", { ctrlKey: true })), "undo");
  assert.equal(matchShortcut(keys("Z", { ctrlKey: true, shiftKey: true })), "redo");
  assert.equal(matchShortcut(keys("z", { metaKey: true })), "undo");
  assert.equal(matchShortcut(keys("y", { ctrlKey: true })), "redo");
  // 未定义的 Mod+Shift+Y 不匹配，放给系统。
  assert.equal(matchShortcut(keys("y", { ctrlKey: true, shiftKey: true })), null);
  // Ctrl 与 Cmd 同时按住视为修饰冲突。
  assert.equal(matchShortcut(keys("z", { ctrlKey: true, metaKey: true })), null);
});

test("Mod+O 打开目录；带 Shift 不匹配", () => {
  assert.equal(matchShortcut(keys("o", { ctrlKey: true })), "open-directory");
  assert.equal(matchShortcut(keys("O", { metaKey: true })), "open-directory");
  assert.equal(matchShortcut(keys("o", { ctrlKey: true, shiftKey: true })), null);
});

test("Mod+K 与 Mod+F 都是搜索", () => {
  assert.equal(matchShortcut(keys("k", { ctrlKey: true })), "search");
  assert.equal(matchShortcut(keys("f", { ctrlKey: true })), "search");
  assert.equal(matchShortcut(keys("K", { metaKey: true })), "search");
  assert.equal(matchShortcut(keys("k", { ctrlKey: true, shiftKey: true })), null);
});

test("Mod+N 新建文件 / Mod+Shift+N 文件夹 / Mod+Alt+N 便签", () => {
  assert.equal(matchShortcut(keys("n", { ctrlKey: true })), "new-file");
  assert.equal(matchShortcut(keys("N", { ctrlKey: true, shiftKey: true })), "new-folder");
  assert.equal(matchShortcut(keys("n", { ctrlKey: true, altKey: true })), "new-note");
  // Shift+Alt 组合未定义。
  assert.equal(matchShortcut(keys("n", { ctrlKey: true, altKey: true, shiftKey: true })), null);
});

test("macOS Option+N 改写 key 时按 code KeyN 兜底（仅该组合）", () => {
  assert.equal(
    matchShortcut(keys("Dead", { code: "KeyN", metaKey: true, altKey: true })),
    "new-note",
  );
  assert.equal(
    matchShortcut(keys("ñ", { code: "KeyN", ctrlKey: true, altKey: true })),
    "new-note",
  );
  // code 兜底不外溢到其他字母。
  assert.equal(
    matchShortcut(keys("Dead", { code: "KeyF", metaKey: true, altKey: true })),
    null,
  );
});

test("裸 Alt+ArrowUp 返回上级，其他修饰组合不匹配", () => {
  assert.equal(matchShortcut(keys("ArrowUp", { altKey: true })), "go-up");
  assert.equal(matchShortcut(keys("ArrowUp", { altKey: true, shiftKey: true })), null);
  assert.equal(matchShortcut(keys("ArrowUp", { ctrlKey: true })), null);
  assert.equal(matchShortcut(keys("ArrowUp", { ctrlKey: true, altKey: true })), null);
  assert.equal(matchShortcut(keys("ArrowUp")), null);
});

test("Mod+1 / Mod+2 切换画布与列表视图（含小键盘）", () => {
  assert.equal(matchShortcut(keys("1", { ctrlKey: true })), "show-graph");
  assert.equal(matchShortcut(keys("2", { ctrlKey: true })), "show-list");
  assert.equal(
    matchShortcut(keys("1", { code: "Numpad1", ctrlKey: true })),
    "show-graph",
  );
  assert.equal(matchShortcut(keys("1", { ctrlKey: true, shiftKey: true })), null);
});

test("缩放：Mod+=、Shift+Equal 的 + 、小键盘加号都是放大", () => {
  assert.equal(matchShortcut(keys("=", { ctrlKey: true })), "zoom-in");
  assert.equal(matchShortcut(keys("+", { ctrlKey: true, shiftKey: true })), "zoom-in");
  assert.equal(
    matchShortcut(keys("+", { code: "NumpadAdd", ctrlKey: true })),
    "zoom-in",
  );
  assert.equal(matchShortcut(keys("=", { metaKey: true })), "zoom-in");
});

test("缩放：Mod+- 与小键盘减号是缩小；错修饰不匹配", () => {
  assert.equal(matchShortcut(keys("-", { ctrlKey: true })), "zoom-out");
  assert.equal(
    matchShortcut(keys("-", { code: "NumpadSubtract", ctrlKey: true })),
    "zoom-out",
  );
  assert.equal(matchShortcut(keys("-", { ctrlKey: true, shiftKey: true })), null);
  assert.equal(matchShortcut(keys("=", { ctrlKey: true, altKey: true })), null);
});

test("Mod+0 画布适应内容", () => {
  assert.equal(matchShortcut(keys("0", { ctrlKey: true })), "fit");
  assert.equal(matchShortcut(keys("0", { code: "Numpad0", ctrlKey: true })), "fit");
  assert.equal(matchShortcut(keys("0", { ctrlKey: true, shiftKey: true })), null);
});

test("裸 Delete 移出画布，带修饰的 Delete 不匹配", () => {
  assert.equal(matchShortcut(keys("Delete")), "remove");
  assert.equal(matchShortcut(keys("Delete", { ctrlKey: true })), null);
  assert.equal(matchShortcut(keys("Delete", { shiftKey: true })), null);
});

test("裸 F1 打开帮助，带修饰的 F1 不匹配", () => {
  assert.equal(matchShortcut(keys("F1")), "help");
  assert.equal(matchShortcut(keys("F1", { ctrlKey: true })), null);
});

test("输入法组合与已消费事件不匹配应用快捷键", () => {
  for (const flags of [{ isComposing: true }, { keyCode: 229 }, { defaultPrevented: true }]) {
    assert.equal(matchShortcut(keys("z", { ctrlKey: true, ...flags })), null);
    assert.equal(matchShortcut(keys("Delete", flags)), null);
  }
  assert.equal(
    matchShortcut(keys("Process", { code: "KeyN", ctrlKey: true, altKey: true })),
    null,
  );
});

test("无障碍提示声明的是键位组合，而不是动作名称", () => {
  assert.equal(shortcutAria("undo"), "Control+Z Meta+Z");
  assert.equal(shortcutAria("redo"), "Control+Shift+Z Meta+Shift+Z Control+Y Meta+Y");
  assert.equal(shortcutAria("search"), "Control+K Meta+K Control+F Meta+F");
  assert.equal(shortcutAria("go-up"), "Alt+ArrowUp");
  assert.equal(shortcutAria("remove"), "Delete");
});

test("系统编辑与浏览器组合不抢：Ctrl+R/C/V/X/A/P 一律放行", () => {
  for (const key of ["r", "c", "v", "x", "a", "p"]) {
    assert.equal(matchShortcut(keys(key, { ctrlKey: true })), null, `Ctrl+${key}`);
  }
  assert.equal(matchShortcut(keys("F5")), null);
  assert.equal(matchShortcut(keys("Escape")), null);
  assert.equal(matchShortcut(keys("+")), null);
});

test("AltGraph 组合不处理", () => {
  const event = keys("z", { ctrlKey: true, getModifierState: () => true });
  assert.equal(matchShortcut(event), null);
  // getModifierState 缺失时（旧环境）不影响正常匹配。
  assert.equal(matchShortcut(keys("z", { ctrlKey: true })), "undo");
});

test("画布动作与可连发动作的归类", () => {
  assert.ok(isCanvasAction("zoom-in"));
  assert.ok(isCanvasAction("remove"));
  assert.ok(!isCanvasAction("undo"));
  assert.ok(isRepeatableAction("zoom-in"));
  assert.ok(isRepeatableAction("zoom-out"));
  assert.ok(!isRepeatableAction("fit"));
  assert.ok(!isRepeatableAction("remove"));
});

test("清单覆盖全部动作且各字段完整", () => {
  const all: ShortcutAction[] = [
    "zoom-in",
    "zoom-out",
    "fit",
    "remove",
    "undo",
    "redo",
    "open-directory",
    "search",
    "new-file",
    "new-folder",
    "new-note",
    "go-up",
    "show-graph",
    "show-list",
    "save",
    "help",
  ];
  const listed = SHORTCUTS.map((item) => item.action).sort();
  assert.deepEqual(listed, [...all].sort());
  for (const item of SHORTCUTS) {
    assert.ok(item.label.length > 0, `${item.action} 缺 label`);
    assert.ok(item.keys.length > 0, `${item.action} 缺 keys`);
    assert.equal(shortcutAria(item.action), item.aria);
    assert.ok(shortcutAria(item.action).length > 0);
  }
});

test("shortcutTitle 返回标签 + 按键；可覆写标签", () => {
  const spec = SHORTCUTS.find((item) => item.action === "undo");
  assert.ok(spec);
  assert.equal(shortcutTitle("undo"), `${spec.label}（${spec.keys}）`);
  assert.equal(shortcutTitle("undo", "撤销上一步"), `撤销上一步（${spec.keys}）`);
});
