/// <reference types="node" />
/**
 * 浏览器示例工作区缓存的纯逻辑测试。
 *
 * 不依赖 DOM 与 React；storage 用内存桩注入。运行方式（不加测试框架）：
 * esbuild 以 tsconfig 的 paths 打包后交给 node:test：
 *   node node_modules 里的 esbuild bin \
 *     src/store/browserPreview.test.ts --bundle --platform=node \
 *     --format=cjs --tsconfig=tsconfig.json --outfile=<tmp>/browserPreview.test.cjs
 *   node --test <tmp>/browserPreview.test.cjs
 */
import assert from "node:assert/strict";
import test from "node:test";
import { snapshotWorkspace } from "@/lib/directory";
import { createSampleData, folders } from "@/lib/sample";
import type { Camera, FileEntry, WorkspaceData } from "@/lib/workspace";
import {
  BROWSER_CACHE_VERSION,
  browserCacheKey,
  buildBrowserRestore,
  isSampleWorkspaceState,
  parseBrowserCache,
  readBrowserCache,
  sampleSeedOf,
  serializeBrowserCache,
  writeBrowserCache,
  type CacheStorage,
} from "./browserPreview";

type SampleMode = "organized" | "intake";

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

/** 组装一份缓存原文；不传 snapshot 时按真实 snapshotWorkspace 产物生成。 */
function buildCacheRaw(overrides?: {
  mode?: SampleMode;
  data?: WorkspaceData;
  cameras?: Record<string, Camera>;
  folder?: string;
  selected?: string | null;
  view?: "graph" | "list";
  expanded?: string[];
  version?: number;
  snapshot?: string;
  baseSeed?: string;
  files?: FileEntry[];
}): string {
  const mode = overrides?.mode ?? "organized";
  const data = overrides?.data ?? createSampleData(mode === "organized");
  const envelope: Record<string, unknown> = {
    version: overrides?.version ?? BROWSER_CACHE_VERSION,
    mode,
    baseSeed: overrides?.baseSeed ?? sampleSeedOf(mode),
    files: overrides?.files ?? data.files,
    snapshot:
      overrides?.snapshot ??
      snapshotWorkspace({
        data,
        cameras: overrides?.cameras ?? {},
        folder: overrides?.folder ?? "plans",
        selected: overrides?.selected ?? "f6",
        view: overrides?.view ?? "graph",
        expanded: overrides?.expanded ?? ["root", "plans"],
      }),
  };
  return JSON.stringify(envelope);
}

test("缓存键按模式分键且带独立版本号", () => {
  assert.equal(
    browserCacheKey("organized"),
    `banyan:sample-workspace:v${BROWSER_CACHE_VERSION}:organized`,
  );
  assert.notEqual(browserCacheKey("organized"), browserCacheKey("intake"));
});

test("isSampleWorkspaceState 只认 projectId 为 null 且根路径为示例根", () => {
  assert.equal(isSampleWorkspaceState(null, "D:/项目/南溪片区更新"), true);
  assert.equal(isSampleWorkspaceState(null, "d:/其他目录"), false);
  assert.equal(isSampleWorkspaceState("d:/真实项目", "D:/项目/南溪片区更新"), false);
});

test("serialize → parse 完整往返：boards/folderBoards/关系/便签/相机/文件本体", () => {
  const data = createSampleData(true);
  const moved: WorkspaceData = {
    ...data,
    boards: {
      ...data.boards,
      plans: { ...data.boards.plans!, f6: { x: 512, y: 384 } },
    },
    folderBoards: {
      ...data.folderBoards,
      plans: { ...data.folderBoards.plans!, reviews: { x: 300, y: 30 } },
    },
    references: [
      ...data.references,
      { from: "f9", to: "f3", description: "报审说明引用主方案" },
    ],
    notes: {
      ...data.notes,
      "note-extra": {
        text: "待办：核对分期范围",
        target: "f3",
        dir: "plans",
        relationDescription: "与主方案的关系说明",
      },
    },
    dismissed: ["f11"],
    missing: ["f12"],
  };
  const cameras: Record<string, Camera> = {
    plans: { x: -120, y: 40, zoom: 0.7, fitted: true },
    root: { x: 10, y: 10, zoom: 1 },
  };
  const raw = serializeBrowserCache(
    "organized",
    snapshotWorkspace({
      data: moved,
      cameras,
      folder: "plans",
      selected: "f6",
      view: "graph",
      expanded: ["root", "plans"],
    }),
    moved.files,
  );

  const parsed = parseBrowserCache(raw);
  assert.ok(parsed);
  assert.equal(parsed.mode, "organized");
  assert.equal(parsed.snapshot.boards.plans?.f6?.x, 512);
  assert.equal(parsed.snapshot.folderBoards.plans?.reviews?.x, 300);
  assert.deepEqual(parsed.snapshot.references.at(-1), {
    from: "f9",
    to: "f3",
    description: "报审说明引用主方案",
  });
  assert.deepEqual(parsed.snapshot.notes["note-extra"], {
    text: "待办：核对分期范围",
    target: "f3",
    dir: "plans",
    relationDescription: "与主方案的关系说明",
  });
  assert.deepEqual(parsed.snapshot.cameras.plans, {
    x: -120,
    y: 40,
    zoom: 0.7,
    fitted: true,
  });
  assert.deepEqual(parsed.snapshot.cameras.root, { x: 10, y: 10, zoom: 1 });
  assert.equal(parsed.snapshot.view, "graph");
  assert.deepEqual(parsed.snapshot.dismissed, ["f11"]);
  assert.deepEqual(parsed.snapshot.missing, ["f12"]);
  // files 存的是本体：用户在示例里创建的版本文件（仅存在于 data.files）不丢
  assert.deepEqual(parsed.files, moved.files);
});

test("restore：files 用缓存本体（用户创建的示例版本文件保留），用户布局与相机保留", () => {
  const base = createSampleData(true);
  const userCopy: FileEntry = {
    id: "plans/业务方案_定稿_副本2.docx",
    dir: "plans",
    name: "业务方案_定稿_副本2.docx",
    type: "docx",
    size: "905 KB",
    bytes: 927,
    modified: "2026-12-07 10:00",
    ext: "docx",
  };
  const moved: WorkspaceData = {
    ...base,
    files: [...base.files, userCopy],
    boards: {
      ...base.boards,
      plans: { ...base.boards.plans!, f6: { x: 512, y: 384 }, [userCopy.id]: { x: 692, y: 470 } },
    },
    versions: {
      ...base.versions,
      [userCopy.id]: { route: "main", number: 5, source: "f6", title: "定稿副本", summary: "用户另存的副本" },
    },
  };
  const raw = serializeBrowserCache(
    "organized",
    snapshotWorkspace({
      data: moved,
      cameras: { plans: { x: -120, y: 40, zoom: 0.7, fitted: true } },
      folder: "plans",
      selected: userCopy.id,
      view: "graph",
      expanded: ["root", "plans"],
    }),
    moved.files,
  );
  const parsed = parseBrowserCache(raw);
  assert.ok(parsed);

  const plan = buildBrowserRestore(parsed, "organized", { ...folders });
  assert.ok(plan);
  // 用户创建的示例版本文件 metadata 原样回来，boards/versions 不悬空。
  assert.ok(plan.data.files.some((file) => file.id === userCopy.id));
  assert.deepEqual(
    plan.data.files.find((file) => file.id === userCopy.id),
    userCopy,
  );
  assert.equal(plan.data.boards.plans?.[userCopy.id]?.x, 692);
  assert.equal(plan.data.versions[userCopy.id]?.number, 5);
  assert.equal(plan.data.boards.plans?.f6?.x, 512);
  assert.equal(plan.folder, "plans");
  assert.equal(plan.selected, userCopy.id);
  assert.deepEqual(plan.expanded, ["root", "plans"]);
  assert.equal(plan.view, "graph");
  // 保存的是真实相机坐标：恢复后不再触发自动 fit（fitted 置 false）。
  assert.deepEqual(plan.cameras.plans, { x: -120, y: 40, zoom: 0.7, fitted: false });
  assert.deepEqual(plan.cameras.root, undefined);
});

test("样例基线更新（baseSeed 不符）时不丢用户缓存：只增补当前样例新增的文件", () => {
  const base = createSampleData(true);
  const moved: WorkspaceData = {
    ...base,
    boards: { ...base.boards, plans: { ...base.boards.plans!, f6: { x: 512, y: 384 } } },
  };
  const raw = serializeBrowserCache(
    "organized",
    snapshotWorkspace({
      data: moved,
      cameras: {},
      folder: "plans",
      selected: "f6",
      view: "graph",
      expanded: ["root", "plans"],
    }),
    moved.files,
  );
  // 模拟：缓存比当前样例基线旧，且当时还没有 f14。
  const envelope = JSON.parse(raw) as Record<string, unknown>;
  envelope.baseSeed = "00000000";
  envelope.files = (envelope.files as FileEntry[]).filter((file) => file.id !== "f14");
  const parsed = parseBrowserCache(JSON.stringify(envelope));
  assert.ok(parsed);

  const plan = buildBrowserRestore(parsed, "organized", { ...folders });
  assert.ok(plan);
  // 用户布局保留。
  assert.equal(plan.data.boards.plans?.f6?.x, 512);
  // 当前样例定义里的 f14 被增补回来，缓存里已有的文件不动。
  assert.ok(plan.data.files.some((file) => file.id === "f14"));
  assert.ok(plan.data.files.some((file) => file.id === "f1"));
});

test("模式不符 / 文件清单全非法 / 未知版本 / 脏 JSON 一律安全回退为 null", () => {
  assert.equal(parseBrowserCache(null), null);
  assert.equal(parseBrowserCache(""), null);
  assert.equal(parseBrowserCache("not json{{"), null);
  assert.equal(parseBrowserCache(buildCacheRaw({ version: 99 })), null);
  assert.equal(parseBrowserCache(buildCacheRaw({ snapshot: "garbage" })), null);
  // "{}" 经共享解析器是合法的空快照（与 SQLite 路径同一套校验），按有效缓存处理
  assert.ok(parseBrowserCache(buildCacheRaw({ snapshot: "{}" })));

  const intake = parseBrowserCache(buildCacheRaw({ mode: "intake" }));
  assert.ok(intake);
  assert.equal(buildBrowserRestore(intake, "organized", { ...folders }), null);

  const noFiles = JSON.parse(buildCacheRaw()) as Record<string, unknown>;
  noFiles.files = ["junk", { id: "", name: "缺 id" }];
  assert.equal(parseBrowserCache(JSON.stringify(noFiles)), null);
});

test("文件清单 schema 校验：非法条目被过滤，合法条目保留", () => {
  const envelope = JSON.parse(buildCacheRaw()) as Record<string, unknown>;
  envelope.files = [
    {
      id: "f1",
      dir: "research",
      name: "需求调研纪要.pdf",
      type: "pdf",
      size: "1.2 MB",
      modified: "2026-11-05 14:20",
    },
    { id: "", dir: "research", name: "缺 id", type: "pdf", size: "1", modified: "x" },
    { id: "bad", dir: "research", name: "坏类型", type: "exe", size: "1", modified: "x" },
    {
      id: "nofloat",
      dir: "research",
      name: "字节非法",
      type: "pdf",
      size: "1",
      modified: "x",
      bytes: "12",
    },
    "junk",
  ];
  const parsed = parseBrowserCache(JSON.stringify(envelope));
  assert.ok(parsed);
  assert.equal(parsed.files.length, 1);
  assert.equal(parsed.files[0]?.id, "f1");
});

test("restore 重算缺失：画布仍引用但清单里没有的文件进 missing", () => {
  const data = createSampleData(true);
  const moved: WorkspaceData = {
    ...data,
    files: data.files.filter((file) => file.id !== "f12"),
    boards: {
      ...data.boards,
      plans: { ...data.boards.plans!, "ghost-file": { x: 900, y: 200 } },
    },
    references: [...data.references, { from: "ghost-file", to: "f3" }],
  };
  const parsed = parseBrowserCache(buildCacheRaw({ data: moved }));
  assert.ok(parsed);
  const plan = buildBrowserRestore(parsed, "organized", { ...folders });
  assert.ok(plan);
  assert.ok(plan.data.missing.includes("ghost-file"));
});

test("保存的 folder / selected 已失效时回退 root / 清空", () => {
  const parsed = parseBrowserCache(buildCacheRaw({ folder: "ghost-dir", selected: "f999" }));
  assert.ok(parsed);
  const plan = buildBrowserRestore(parsed, "organized", { ...folders });
  assert.ok(plan);
  assert.equal(plan.folder, "root");
  assert.equal(plan.selected, null);
});

test("storage 读写：各模式隔离，互不删除；异常不抛出且不假装成功", () => {
  const storage = memoryStorage();
  const raw = buildCacheRaw();
  assert.equal(writeBrowserCache(storage, "organized", raw), true);
  assert.equal(readBrowserCache(storage, "organized"), raw);
  assert.equal(readBrowserCache(storage, "intake"), null);

  // 另一模式的键各自独立存在：显式切模式只换目标，不互删缓存。
  assert.equal(writeBrowserCache(storage, "intake", raw), true);
  assert.equal(readBrowserCache(storage, "organized"), raw);
  assert.equal(readBrowserCache(storage, "intake"), raw);

  const throwing: CacheStorage = {
    getItem: () => {
      throw new Error("security");
    },
    setItem: () => {
      throw new Error("quota");
    },
    removeItem: () => {
      throw new Error("gone");
    },
  };
  assert.equal(writeBrowserCache(throwing, "organized", raw), false);
  assert.equal(readBrowserCache(throwing, "organized"), null);
});

test("无缓存的首次启动：读不到缓存 → 无恢复计划，应用用当前样例初始布局", () => {
  assert.equal(readBrowserCache(memoryStorage(), "organized"), null);
  assert.equal(parseBrowserCache(readBrowserCache(memoryStorage(), "organized")), null);
});

test("restore 防脏 cache：dir 不在目录树里的文件被剔除，重复 id 只保留首个", () => {
  const base = createSampleData(true);
  const dirtyFiles: FileEntry[] = [
    ...base.files,
    { id: "dup", dir: "ghost-dir", name: "目录非法", type: "other", size: "1 KB", modified: "x" },
    { id: "f1", dir: "research", name: "重复 id", type: "pdf", size: "1 KB", modified: "x" },
    { id: "dup", dir: "plans", name: "首个有效者胜出", type: "other", size: "2 KB", modified: "x" },
  ];
  const parsed = parseBrowserCache(buildCacheRaw({ data: base, files: dirtyFiles }));
  assert.ok(parsed);
  const plan = buildBrowserRestore(parsed, "organized", { ...folders });
  assert.ok(plan);
  assert.ok(!plan.data.files.some((file) => file.id === "f1" && file.name === "重复 id"));
  const dup = plan.data.files.filter((file) => file.id === "dup");
  assert.equal(dup.length, 1);
  assert.equal(dup[0]?.dir, "plans");
});

test("恢复相机 guard：非有限平移丢弃，zoom 夹回 [MIN_ZOOM, MAX_ZOOM]", () => {
  // 快照解析对 x/y 只查 typeof，1e999 这类超大数会变成 Infinity 透传到这里。
  const snapshotJson = [
    '{"version":1,"boards":{},"folderBoards":{},"versions":{},"routes":{},"notes":{},"marks":{},"adopted":{},',
    '"references":[],"missing":[],"dismissed":[],',
    '"cameras":{"plans":{"x":10,"y":10,"zoom":999},"root":{"x":-5,"y":-6,"zoom":0},"ghost":{"x":1e999,"y":4,"zoom":1}},',
    '"folder":"plans","selected":null,"view":"graph","expanded":["root"]}',
  ].join("");
  const raw = serializeBrowserCache(
    "organized",
    snapshotJson,
    createSampleData(true).files,
  );
  const parsed = parseBrowserCache(raw);
  assert.ok(parsed);
  const plan = buildBrowserRestore(parsed, "organized", { ...folders });
  assert.ok(plan);
  assert.equal(plan.cameras.plans.zoom, 2.2);
  assert.equal(plan.cameras.root.zoom, 0.5);
  assert.equal(plan.cameras.ghost, undefined);
});

test("空层的默认相机（0,0,1,fitted:true）保持 fitted，首次进层仍自动 fit", () => {
  const raw = serializeBrowserCache(
    "organized",
    snapshotWorkspace({
      data: createSampleData(true),
      cameras: {
        empty: { x: 0, y: 0, zoom: 1, fitted: true },
        plans: { x: -80, y: 40, zoom: 0.66, fitted: true },
      },
      folder: "plans",
      selected: "f6",
      view: "graph",
      expanded: ["root", "plans"],
    }),
    createSampleData(true).files,
  );
  const parsed = parseBrowserCache(raw);
  assert.ok(parsed);
  const plan = buildBrowserRestore(parsed, "organized", { ...folders });
  assert.ok(plan);
  // 默认相机：保住 fitted（zoom 已 clamp 但值不变）
  assert.deepEqual(plan.cameras.empty, { x: 0, y: 0, zoom: 1, fitted: true });
  // 真实取景坐标：fitted 落 false
  assert.deepEqual(plan.cameras.plans, { x: -80, y: 40, zoom: 0.66, fitted: false });
});

test("快照校验沿用 parseWorkspaceState：非法坐标/相机会被过滤", () => {
  const data = createSampleData(true);
  const dirty: WorkspaceData = {
    ...data,
    boards: {
      ...data.boards,
      plans: {
        ...data.boards.plans!,
        f6: { x: Number.POSITIVE_INFINITY, y: 384 },
        f4: { x: 248, y: Number.NaN },
      },
    },
  };
  const raw = buildCacheRaw({ data: dirty });
  const parsed = parseBrowserCache(raw);
  assert.ok(parsed);
  // Infinity / NaN 不落进恢复计划
  assert.equal(parsed.snapshot.boards.plans?.f6, undefined);
  assert.equal(parsed.snapshot.boards.plans?.f4, undefined);
});
