/// <reference types="node" />
/**
 * 浏览器缓存编排（persistenceCore）测试：订阅时序 / 每次变化同步写 /
 * flush / 目标切换。纯注入，不依赖 window 与真实 store。
 *
 * 运行：esbuild 按 tsconfig paths 打包后交给 node:test（同 browserPreview 测试）。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createSampleData } from "@/lib/sample";
import { browserCacheKey, type CacheStorage } from "@/store/browserPreview";
import {
  createBrowserCacheController,
  type BrowserCacheHost,
  type ControllerState,
} from "@/store/persistenceCore";

function memoryStorage(): CacheStorage {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

interface Fixture {
  state: ControllerState;
  storage: CacheStorage;
  statuses: string[];
  controller: ReturnType<typeof createBrowserCacheController>;
}

function fixture(): Fixture {
  const state: ControllerState = {
    projectId: null,
    rootPath: "D:/项目/南溪片区更新",
    mode: "organized",
    data: createSampleData(true),
    cameras: {},
    folder: "plans",
    selected: "f6",
    view: "graph",
    expanded: ["root", "plans"],
  };
  const storage = memoryStorage();
  const statuses: string[] = [];
  const host: BrowserCacheHost = {
    getState: () => state,
    isTauriRuntime: () => false,
    storage: () => storage,
    setStatus: (message) => {
      statuses.push(message);
    },
  };
  return { state, storage, statuses, controller: createBrowserCacheController(host) };
}

function moveCard(state: ControllerState, id: string, x: number, y: number): void {
  state.data = {
    ...state.data,
    boards: {
      ...state.data.boards,
      plans: { ...(state.data.boards.plans ?? {}), [id]: { x, y } },
    },
  };
}

/** envelope 里 snapshot 是转义内嵌字符串：先解析再查内容。 */
function savedSnapshot(storage: CacheStorage, key: string): string {
  const raw = storage.getItem(key);
  assert.ok(raw, "cache 应存在");
  return (JSON.parse(raw) as { snapshot: string }).snapshot;
}

const KEY = browserCacheKey("organized");

test("坐标变化同步写 cache：订阅回调内完成，不依赖防抖与 lifecycle 事件", () => {
  const f = fixture();
  assert.equal(f.controller.onStateChanged(f.state), "written");
  moveCard(f.state, "f3", 42, 146);
  // moveCard 的 set 之后订阅同步触发：此时 cache 必须已含 42，立即 reload 也保得住
  assert.equal(f.controller.onStateChanged(f.state), "written");
  assert.ok(
    savedSnapshot(f.storage, KEY).includes('"f3":{"x":42,'),
    "cache 应含移动后的坐标",
  );
});

test("相机变化同样同步写：CtrlR 确定恢复上次画面", () => {
  const f = fixture();
  f.controller.onStateChanged(f.state);
  const before = f.storage.getItem(KEY)!;
  f.state.cameras = { plans: { x: -80, y: 40, zoom: 0.66, fitted: true } };
  assert.equal(f.controller.onStateChanged(f.state), "written");
  assert.notEqual(f.storage.getItem(KEY), before);
  assert.ok(savedSnapshot(f.storage, KEY).includes('"zoom":0.66'));
});

test("无变化的 fire（如 status 提示）去重：不重写 storage", () => {
  const f = fixture();
  f.controller.onStateChanged(f.state);
  const before = f.storage.getItem(KEY);
  assert.equal(f.controller.onStateChanged(f.state), "unchanged");
  assert.equal(f.storage.getItem(KEY), before);
});

test("flushNow 手动兜底：读最新 state 写出", () => {
  const f = fixture();
  moveCard(f.state, "f3", 42, 146);
  assert.equal(f.controller.flushNow(), "written");
  assert.ok(savedSnapshot(f.storage, KEY).includes('"f3":{"x":42,'));
});

test("目标切到真实项目（projectId 设置）：立即停止写浏览器 cache", () => {
  const f = fixture();
  f.controller.onStateChanged(f.state);
  const before = f.storage.getItem(KEY);
  f.state.projectId = "d:/真实项目";
  f.state.data = { ...f.state.data, dismissed: ["f11"] };
  assert.equal(f.controller.onStateChanged(f.state), "offtarget");
  assert.equal(f.storage.getItem(KEY), before, "真实项目数据绝不进 localStorage");
});

test("真实项目切回示例：首次浏览器 fire 同步写", () => {
  const f = fixture();
  f.state.projectId = "d:/真实项目";
  assert.equal(f.controller.onStateChanged(f.state), "offtarget");
  f.state.projectId = null;
  assert.equal(f.controller.onStateChanged(f.state), "written");
  assert.ok(f.storage.getItem(KEY));
});

test("Tauri 里的示例工作区不是浏览器目标：绝不写 localStorage", () => {
  const state: ControllerState = {
    projectId: null,
    rootPath: "D:/项目/南溪片区更新",
    mode: "organized",
    data: createSampleData(true),
    cameras: {},
    folder: "plans",
    selected: null,
    view: "graph",
    expanded: ["root"],
  };
  const storage = memoryStorage();
  const controller = createBrowserCacheController({
    getState: () => state,
    isTauriRuntime: () => true,
    storage: () => storage,
    setStatus: () => {},
  });
  assert.equal(controller.onStateChanged(state), "offtarget");
  assert.equal(controller.flushNow(), "offtarget");
  assert.equal(storage.getItem(KEY), null);
});

test("写失败（配额/隐私异常）不假装成功：返回 failed、只提示一次、之后可恢复", () => {
  const failing: CacheStorage = {
    getItem: () => null,
    setItem: () => {
      throw new Error("quota");
    },
    removeItem: () => {},
  };
  const state: ControllerState = {
    projectId: null,
    rootPath: "D:/项目/南溪片区更新",
    mode: "organized",
    data: createSampleData(true),
    cameras: {},
    folder: "plans",
    selected: null,
    view: "graph",
    expanded: ["root"],
  };
  const statuses: string[] = [];
  const controller = createBrowserCacheController({
    getState: () => state,
    isTauriRuntime: () => false,
    storage: () => failing,
    setStatus: (m) => {
      statuses.push(m);
    },
  });
  assert.equal(controller.onStateChanged(state), "failed");
  assert.equal(statuses.length, 1);
  assert.equal(controller.onStateChanged(state), "failed");
  assert.equal(statuses.length, 1, "连续失败只提示一次");
});

test("storage 暂时不可用后恢复：后续变化继续成功写出", () => {
  const storage = memoryStorage();
  let available = false;
  const state: ControllerState = {
    projectId: null,
    rootPath: "D:/项目/南溪片区更新",
    mode: "organized",
    data: createSampleData(true),
    cameras: {},
    folder: "plans",
    selected: null,
    view: "graph",
    expanded: ["root"],
  };
  const controller = createBrowserCacheController({
    getState: () => state,
    isTauriRuntime: () => false,
    storage: () => (available ? storage : null),
    setStatus: () => {},
  });
  assert.equal(controller.onStateChanged(state), "failed");
  available = true;
  assert.equal(controller.onStateChanged(state), "written");
  assert.ok(storage.getItem(KEY));
});

test("mode 切换换键：新键独立建立基线，旧键内容不被删除", () => {
  const f = fixture();
  f.controller.onStateChanged(f.state);
  const organizedValue = f.storage.getItem(KEY);
  f.state.mode = "intake";
  assert.equal(f.controller.onStateChanged(f.state), "written");
  assert.ok(f.storage.getItem(browserCacheKey("intake")));
  assert.equal(f.storage.getItem(KEY), organizedValue, "模式键互不删除");
});
