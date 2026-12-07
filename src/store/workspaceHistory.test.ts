/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import type { ReconcileResult, ScanEntry } from "@/lib/directory";
import { createSampleData, folders, resetFolderTree } from "@/lib/sample";
import type { FsBatch } from "@/lib/fsEvents";
import { useWorkspace } from "./workspace";

type Store = ReturnType<typeof useWorkspace.getState>;

/** 模块加载后的完整初始状态（含 actions），每个用例开头整体还原。 */
const pristine = useWorkspace.getState();

function resetWorkspace(): void {
  useWorkspace.setState(pristine, true);
}

function state(): Store {
  return useWorkspace.getState();
}

function act(action: () => void): Store {
  action();
  return useWorkspace.getState();
}

function jsonOf(value: unknown): string {
  return JSON.stringify(value);
}

const REF_F1_F4 = { kind: "reference" as const, from: "f1", to: "f4" };
const REF_F8_F5 = { kind: "reference" as const, from: "f8", to: "f5" };

function emptyBatch(): FsBatch {
  return { created: [], removed: [], modified: [], renames: [], entries: [] };
}

test("同层多步操作：撤销逐步回退，重做按原顺序逐步前进", () => {
  resetWorkspace();
  const before = jsonOf(state().data);

  state().moveCard("plans", "f3", { x: 100, y: 100 });
  const afterMove = jsonOf(state().data);
  state().addReference("f1", "f5");
  state().saveMark("f6", "已定稿");
  let now = state();
  assert.equal(now.undo.length, 3);
  assert.equal(now.redo.length, 0);
  const afterAll = jsonOf(now.data);
  assert.equal(now.selected, "f6", "新操作不清除当前选中");

  now = act(() => state().undoLast());
  assert.equal(jsonOf(now.data.marks), jsonOf({ f5: "已评审" }), "撤销标记");
  assert.equal(now.redo.length, 1);
  assert.equal(now.selected, "f6", "撤销恢复操作时的合法选中");

  now = act(() => state().undoLast());
  assert.equal(now.data.references.length, 2, "撤销引用关系");
  assert.ok(!now.data.references.some((r) => r.from === "f1" && r.to === "f5"));

  now = act(() => state().undoLast());
  assert.equal(jsonOf(now.data), before, "三次撤销回到初始数据");
  assert.equal(now.undo.length, 0);
  assert.equal(now.redo.length, 3);

  now = act(() => state().redoLast());
  assert.equal(now.undo.length, 1);
  assert.equal(jsonOf(now.data), afterMove, "重做第一步：卡片移动");
  assert.equal(jsonOf(now.data.boards.plans.f3), jsonOf({ x: 100, y: 100 }));

  now = act(() => state().redoLast());
  assert.ok(now.data.references.some((r) => r.from === "f1" && r.to === "f5"));

  now = act(() => state().redoLast());
  assert.equal(jsonOf(now.data), afterAll, "重做回到三步操作后的数据");
  assert.equal(now.redo.length, 0);
  assert.equal(now.undo.length, 3);
});

test("空栈撤销/重做是无害 no-op", () => {
  resetWorkspace();
  const before = state();
  before.undoLast();
  before.redoLast();
  const after = state();
  assert.equal(after.data, before.data, "数据引用不变");
  assert.equal(after.status, before.status, "状态文案不变");
  assert.equal(after.undo.length, 0);
  assert.equal(after.redo.length, 0);
});

test("撤销栈保持 30 上限，新操作写入后清空重做栈", () => {
  resetWorkspace();
  for (let i = 0; i < 31; i += 1) {
    state().moveCard("plans", "f3", { x: 10 + i, y: 20 });
  }
  let now = state();
  assert.equal(now.undo.length, 30, "撤销栈截断在 30 条");
  assert.equal(now.redo.length, 0);

  now = act(() => state().undoLast());
  assert.equal(now.undo.length, 29);
  assert.equal(now.redo.length, 1);

  state().moveCard("plans", "f3", { x: 999, y: 20 });
  now = state();
  assert.equal(now.redo.length, 0, "真正的新操作清空重做栈");
  assert.equal(now.undo.length, 30);
});

test("跨层撤销/重做回到操作所在层，重做不跟随用户当前层", () => {
  resetWorkspace();
  assert.equal(state().folder, "plans");
  const originalPos = jsonOf(state().data.boards.plans.f3);
  state().moveCard("plans", "f3", { x: 100, y: 100 });

  let now = act(() => state().openFolder("research"));
  assert.equal(now.folder, "research");
  assert.equal(now.selected, null);

  now = act(() => state().undoLast());
  assert.equal(now.folder, "plans", "撤销回到操作所在层");
  assert.equal(jsonOf(now.data.boards.plans.f3), originalPos);
  assert.equal(now.selected, "f6", "恢复该层的合法选中");
  assert.equal(now.redo.length, 1);
  assert.equal(now.returnFolder, null);
  assert.equal(now.revealRequest, null);
  assert.equal(now.layoutRequest, null);

  now = act(() => state().openFolder("costs"));
  assert.equal(now.folder, "costs", "撤销后用户又切走");

  now = act(() => state().redoLast());
  assert.equal(now.folder, "plans", "重做回到操作所在层，而不是用户切到的层");
  assert.equal(jsonOf(now.data.boards.plans.f3), jsonOf({ x: 100, y: 100 }));
  assert.equal(now.redo.length, 0);
  assert.equal(now.undo.length, 1);
});

test("布局整理、卡片移动、关系变更都进历史且可重做", () => {
  resetWorkspace();
  // 卡片：移出再撤销/重做。
  state().moveCard("plans", "f6", { x: 500, y: 500 });
  let now = state();
  assert.equal(now.undo.length, 1);

  // 布局：请求整理后坐标有变化才入栈，重做能回到整理结果。
  now = act(() => state().requestBoardLayout());
  assert.ok(now.layoutRequest, "画布视图下能发出整理请求");
  now = act(() => state().arrangeCurrentBoard({}));
  assert.equal(now.layoutRequest, null);
  assert.equal(now.undo.length, 2, "坐标有变化，整次入撤销栈");
  assert.notEqual(now.data.boards.plans.f6.x, 500);
  const arranged = jsonOf(now.data.boards.plans.f6);

  now = act(() => state().undoLast());
  assert.equal(jsonOf(now.data.boards.plans.f6), jsonOf({ x: 500, y: 500 }));
  now = act(() => state().redoLast());
  assert.equal(jsonOf(now.data.boards.plans.f6), arranged);

  // 关系：新增引用 → 解除 → 撤销 → 重做。
  state().addReference("f1", "f8");
  now = act(() =>
    state().unlinkRelation({ kind: "reference", from: "f1", to: "f4" }),
  );
  assert.equal(now.data.references.length, 2, "f1→f4 已解除");
  assert.ok(!now.data.references.some((r) => r.from === "f1" && r.to === "f4"));

  now = act(() => state().undoLast());
  assert.equal(now.data.references.length, 3, "撤销解除，关系恢复");
  now = act(() => state().redoLast());
  assert.equal(now.data.references.length, 2, "重做解除");
});

test("磁盘实质变更作废历史，noop 事件保留历史", () => {
  resetWorkspace();
  useWorkspace.setState({ projectId: "C:/proj/demo" });
  state().moveCard("plans", "f3", { x: 100, y: 100 });
  assert.equal(state().undo.length, 1);

  // noop 批次（touched === 0）直接返回，历史保留。
  state().applyFsBatch(emptyBatch());
  assert.equal(state().undo.length, 1, "noop watch 不清历史");

  // 元数据变化也算实质变更：撤销栈里的全量快照已过时。
  state().undoLast();
  assert.equal(state().redo.length, 1);
  state().applyFsBatch({ ...emptyBatch(), modified: ["f3"] });
  assert.equal(state().undo.length, 0, "modified 实质变更清空撤销栈");
  assert.equal(state().redo.length, 0, "modified 实质变更清空重做栈");

  // 新增文件同样作废双侧历史。
  state().addReference("f1", "f8");
  state().undoLast();
  state().applyFsBatch({ ...emptyBatch(), created: ["costs/新增测算.xlsx"] });
  assert.equal(state().undo.length, 0);
  assert.equal(state().redo.length, 0);

  // 改名：历史作废且数据跟随迁移。
  state().addReference("f1", "f8");
  state().applyFsBatch({
    ...emptyBatch(),
    renames: [{ from: "f8", to: "f8x" }],
  });
  assert.equal(state().undo.length, 0);
  assert.ok(
    state().data.references.some((r) => r.from === "f8x" && r.to === "f5"),
    "引用关系跟随改名",
  );
});

test("解除关系请求：登记、消费、清除与各路径失效", () => {
  resetWorkspace();
  const store = state();
  store.selectRelation(REF_F1_F4);
  let now = state();
  assert.equal(jsonOf(now.selectedRelation), jsonOf(REF_F1_F4), "前置：选边成功");

  now = act(() => state().requestRelationUnlink());
  assert.equal(jsonOf(now.relationUnlinkRequest), jsonOf(REF_F1_F4));
  assert.equal(jsonOf(now.selectedRelation), jsonOf(REF_F1_F4), "保持选边");
  assert.equal(now.detailOpen, true);
  assert.equal(now.sidebarOpen, false);
  assert.equal(now.data.references.length, 2, "只登记请求，不删数据");

  now = act(() => state().clearRelationUnlinkRequest());
  assert.equal(now.relationUnlinkRequest, null);
  now = act(() => state().clearRelationUnlinkRequest());
  assert.equal(now.relationUnlinkRequest, null, "空请求重复清除是 no-op");

  // 选另一条线使请求失效。
  state().selectRelation(REF_F1_F4);
  state().requestRelationUnlink();
  assert.ok(state().relationUnlinkRequest);
  let next = act(() => state().selectRelation(REF_F8_F5));
  assert.equal(next.relationUnlinkRequest, null, "选线失效");

  // 选节点使请求失效。
  state().selectRelation(REF_F1_F4);
  state().requestRelationUnlink();
  next = act(() => state().select("f6"));
  assert.equal(next.selectedRelation, null);
  assert.equal(next.relationUnlinkRequest, null, "选节点失效");

  // 取消选择使请求失效。
  state().selectRelation(REF_F1_F4);
  state().requestRelationUnlink();
  next = act(() => state().clearRelationSelection());
  assert.equal(next.relationUnlinkRequest, null, "取消选择失效");

  // 切层使请求失效。
  state().selectRelation(REF_F1_F4);
  state().requestRelationUnlink();
  next = act(() => state().openFolder("research"));
  assert.equal(next.relationUnlinkRequest, null, "切层失效");

  // 换视图使请求失效。
  state().openFolder("plans");
  state().selectRelation(REF_F1_F4);
  state().requestRelationUnlink();
  next = act(() => state().setView("list"));
  assert.equal(next.relationUnlinkRequest, null, "换视图失效");
  next = act(() => state().setView("graph"));
  assert.equal(next.relationUnlinkRequest, null);

  // 撤销/重做使请求失效。
  state().addReference("f1", "f8");
  state().selectRelation(REF_F1_F4);
  state().requestRelationUnlink();
  next = act(() => state().undoLast());
  assert.equal(next.relationUnlinkRequest, null, "撤销失效");
  next = act(() => state().redoLast());
  assert.equal(next.relationUnlinkRequest, null, "重做失效");
});

test("版本关系不能登记解除请求；确认解除后请求被消费", () => {
  resetWorkspace();
  // 版本关系（f6 的 source 是 f5）：只读，不进入解除流程。
  state().selectRelation({ kind: "version", from: "f5", to: "f6" });
  assert.ok(state().selectedRelation);
  let now = act(() => state().requestRelationUnlink());
  assert.equal(now.relationUnlinkRequest, null, "版本关系不登记解除请求");
  assert.match(now.status, /版本修订|不能|只读/);
  assert.equal(now.data.versions.f6.source, "f5", "不改动数据");

  // 参考资料关系确认解除：数据变更、选中与请求一并清掉。
  state().selectRelation(REF_F1_F4);
  state().requestRelationUnlink();
  assert.ok(state().relationUnlinkRequest);
  now = act(() => state().unlinkRelation(REF_F1_F4));
  assert.equal(now.data.references.length, 1);
  assert.equal(now.selectedRelation, null);
  assert.equal(now.relationUnlinkRequest, null, "解除后请求消费完毕");
});

test("切换项目与切回示例会清空撤销/重做与解除请求", () => {
  resetWorkspace();
  useWorkspace.setState({ projectId: "C:/proj/demo" });
  state().moveCard("plans", "f3", { x: 100, y: 100 });
  state().undoLast();
  state().selectRelation(REF_F1_F4);
  state().requestRelationUnlink();
  assert.equal(state().redo.length, 1);

  let now = act(() => state().openSampleWorkspace());
  assert.equal(now.projectId, null);
  assert.equal(now.undo.length, 0);
  assert.equal(now.redo.length, 0, "示例重置清空重做栈");
  assert.equal(now.relationUnlinkRequest, null);
  assert.equal(jsonOf(now.data), jsonOf(createSampleData(true)));
});

// ------------------------------------------------------ refresh 对账失效防护

/** 与 persistenceFlush.test.ts 同形的 window mock：最小 Tauri invoke + localStorage。 */
function withTauriInvoke(
  invokeImpl: (command: string, args?: unknown) => unknown,
): () => void {
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  const cache = new Map<string, string>();
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      __TAURI_INTERNALS__: { invoke: invokeImpl },
      localStorage: {
        getItem: (key: string) => cache.get(key) ?? null,
        setItem: (key: string, value: string) => void cache.set(key, value),
        removeItem: (key: string) => void cache.delete(key),
      },
    },
  });
  return () => {
    if (original) Object.defineProperty(globalThis, "window", original);
    else Reflect.deleteProperty(globalThis, "window");
  };
}

function reconcileOf(entries: ScanEntry[]): ReconcileResult {
  return {
    root: "C:/proj/demo",
    entries,
    added: [],
    removed: [],
    truncated: false,
    elapsed_ms: 1,
  };
}

/** 与示例目录树同形的最小清单（root + plans，2 个文件），可按用例局部修改。 */
const baseEntries: ScanEntry[] = [
  { rel_path: "plans", name: "plans", kind: "dir", ext: null, size: 0, modified: null },
  {
    rel_path: "plans/a.txt",
    name: "a.txt",
    kind: "file",
    ext: "txt",
    size: 100,
    modified: "2026-12-01T10:00:00Z",
  },
  {
    rel_path: "plans/b.md",
    name: "b.md",
    kind: "file",
    ext: "md",
    size: 200,
    modified: "2026-12-02T11:00:00Z",
  },
];

test("refreshWorkspace：同 id 文件元数据变化作废撤销/重做，新值落状态", async (t) => {
  let entries = baseEntries;
  const restore = withTauriInvoke((command) =>
    command === "reconcile_directory" ? reconcileOf(entries) : undefined,
  );
  t.after(() => {
    restore();
    resetFolderTree();
    resetWorkspace();
  });
  resetWorkspace();
  useWorkspace.setState({ projectId: "c:/proj/demo" });

  await state().refreshWorkspace();
  assert.equal(state().data.files.length, 2, "前置：清单已换成扫描结果");

  state().moveCard("plans", "f3", { x: 100, y: 100 });
  state().undoLast();
  assert.equal(state().undo.length, 0);
  assert.equal(state().redo.length, 1);

  entries = baseEntries.map((entry) =>
    entry.rel_path === "plans/a.txt"
      ? { ...entry, size: 999, modified: "2026-12-06T09:00:00Z" }
      : entry,
  );
  await state().refreshWorkspace();

  const now = state();
  assert.equal(now.undo.length, 0, "同 id 元数据变化清空撤销栈");
  assert.equal(now.redo.length, 0, "同 id 元数据变化清空重做栈");
  assert.equal(
    now.data.files.find((file) => file.id === "plans/a.txt")?.bytes,
    999,
    "扫描新值已写入当前数据",
  );
});

test("refreshWorkspace：目录树新增/改名/父级变化作废撤销/重做", async (t) => {
  let entries = baseEntries;
  const restore = withTauriInvoke((command) =>
    command === "reconcile_directory" ? reconcileOf(entries) : undefined,
  );
  t.after(() => {
    restore();
    resetFolderTree();
    resetWorkspace();
  });
  resetWorkspace();
  useWorkspace.setState({ projectId: "c:/proj/demo" });

  await state().refreshWorkspace();
  state().moveCard("plans", "f3", { x: 100, y: 100 });
  state().undoLast();
  assert.equal(state().redo.length, 1);

  // 空目录的新增不会出现在 added/removed（没有文件增删），靠树比对兜底。
  entries = [
    ...baseEntries,
    { rel_path: "extra", name: "extra", kind: "dir", ext: null, size: 0, modified: null },
  ];
  await state().refreshWorkspace();

  const now = state();
  assert.ok(Object.hasOwn(folders, "extra"), "新目录已进目录树");
  assert.equal(now.undo.length, 0, "目录树变化清空撤销栈");
  assert.equal(now.redo.length, 0, "目录树变化清空重做栈");
});

test("refreshWorkspace：清单与目录树都没变时保留撤销/重做", async (t) => {
  const restore = withTauriInvoke((command) =>
    command === "reconcile_directory" ? reconcileOf(baseEntries) : undefined,
  );
  t.after(() => {
    restore();
    resetFolderTree();
    resetWorkspace();
  });
  resetWorkspace();
  useWorkspace.setState({ projectId: "c:/proj/demo" });

  // 第一次刷新把内存清单换成扫描结果（此时与示例快照不同，清栈合理）。
  // 刷新后 files 里已无示例短 id，后续操作全部用卡片坐标（不依赖清单内容）。
  await state().refreshWorkspace();
  state().moveCard("plans", "f3", { x: 100, y: 100 });
  state().moveCard("plans", "f3", { x: 200, y: 200 });
  state().undoLast();
  assert.equal(state().undo.length, 1);
  assert.equal(state().redo.length, 1);

  // 第二次扫描结果与当前内存完全一致：两栈必须原样保留。
  await state().refreshWorkspace();
  const now = state();
  assert.equal(now.undo.length, 1, "相同清单不清撤销栈");
  assert.equal(now.redo.length, 1, "相同清单不清重做栈");
  assert.equal(now.status, "已刷新，文件清单没有变化。");
});
