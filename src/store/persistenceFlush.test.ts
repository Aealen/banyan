/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { createSampleData, PROJECT_NAME, PROJECT_ROOT } from "@/lib/sample";
import { browserCacheKey } from "./browserPreview";
import { flushWorkspacePersistence, startWorkspacePersistence } from "./persistence";
import { useWorkspace } from "./workspace";

function withWindow(value: object): () => void {
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value });
  return () => {
    if (original) Object.defineProperty(globalThis, "window", original);
    else Reflect.deleteProperty(globalThis, "window");
  };
}

test("手动保存会写出示例画布，仅在写成功时提示已保存", async (t) => {
  const cache = new Map<string, string>();
  let fails = false;
  const initial = useWorkspace.getState();
  const restore = withWindow({
    localStorage: {
      getItem: (key: string) => cache.get(key) ?? null,
      setItem(key: string, value: string) {
        if (fails) throw new Error("quota");
        cache.set(key, value);
      },
    },
  });
  t.after(() => {
    restore();
    useWorkspace.setState(initial, true);
  });
  useWorkspace.setState({
    projectId: null,
    rootPath: PROJECT_ROOT,
    mode: "organized",
    data: createSampleData(true),
  });

  await flushWorkspacePersistence({ report: true });
  const key = browserCacheKey("organized");
  const saved = cache.get(key);
  assert.ok(saved);
  assert.equal(useWorkspace.getState().status, "已保存示例画布。");

  cache.delete(key);
  await flushWorkspacePersistence({ report: true });
  assert.equal(cache.get(key), saved, "手动保存不依赖内存中的写入去重记录");

  fails = true;
  await flushWorkspacePersistence({ report: true });
  assert.match(useWorkspace.getState().status, /保存.*失败/);
});

test("桌面手动保存等待 SQLite 响应，撤销后不会写回排队的旧坐标", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const initial = useWorkspace.getState();
  const data = createSampleData(true);
  const writes: string[] = [];
  let acknowledge: (() => void) | undefined;
  const restore = withWindow({
    __TAURI_INTERNALS__: {
      invoke(command: string, args: { stateJson: string }) {
        assert.equal(command, "save_state");
        writes.push(args.stateJson);
        if (writes.length !== 1) return Promise.resolve();
        return new Promise<void>((resolve) => { acknowledge = resolve; });
      },
    },
  });
  t.after(() => {
    restore();
    useWorkspace.setState(initial, true);
  });
  useWorkspace.setState({
    projectId: "d:/测试目录",
    projectName: PROJECT_NAME,
    rootPath: "D:/测试目录",
    data,
    folder: "plans",
    status: "待保存",
  });
  startWorkspacePersistence();

  const save = flushWorkspacePersistence({ report: true });
  await Promise.resolve();
  assert.equal(writes.length, 1);
  assert.equal(useWorkspace.getState().status, "待保存");
  assert.ok(acknowledge);
  acknowledge();
  await save;
  assert.equal(useWorkspace.getState().status, "已保存工作区。");

  useWorkspace.setState({
    data: { ...data, boards: { ...data.boards, plans: { ...data.boards.plans, f3: { x: 240, y: 300 } } } },
  });
  useWorkspace.setState({ data });
  t.mock.timers.tick(600);
  await flushWorkspacePersistence();
  assert.equal(writes.length, 1, "不能把已经撤销的位置保存到磁盘");
});
