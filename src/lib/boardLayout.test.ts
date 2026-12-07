/// <reference types="node" />
/**
 * 画布布局整理（arrangeBoard）的纯函数测试。
 *
 * 运行（需先用 esbuild 把测试与业务模块打包成临时 CJS，规避 Node 直接
 * 解析业务代码里的 extensionless import）：
 *   node <esbuild> src/lib/boardLayout.test.ts --bundle --platform=node \
 *     --format=cjs --outfile=<临时目录>/boardLayout.test.cjs
 *   node --test <临时目录>/boardLayout.test.cjs
 */
import assert from "node:assert/strict";
import test from "node:test";
import { arrangeBoard } from "./boardLayout.ts";
import { createSampleData } from "./sample.ts";
import {
  FOLDER_CARD_SIZE,
  VERSION_CARD_SIZE,
} from "./cardGeometry.ts";
import type { Point, WorkspaceData } from "./workspace.ts";

function emptyData(): WorkspaceData {
  return {
    files: [],
    boards: {},
    folderBoards: {},
    versions: {},
    routes: {},
    notes: {},
    marks: {},
    adopted: {},
    references: [],
    missing: [],
    dismissed: [],
  };
}

function versionData(
  versions: Record<string, { route: string; number: number; source: string | null }>,
  routes: Record<string, { name: string; family: string; fork?: boolean }>,
  board: Record<string, Point>,
): WorkspaceData {
  return {
    ...emptyData(),
    versions: Object.fromEntries(
      Object.entries(versions).map(([id, version]) => [
        id,
        { ...version, title: id, summary: "" },
      ]),
    ),
    routes,
    boards: { plans: board },
  };
}

/** 断言矩形集合两两之间至少留 gap 间距。 */
function assertNoOverlap(
  rects: Array<{ id: string } & { x: number; y: number; width: number; height: number }>,
  gap = 64,
): void {
  for (let i = 0; i < rects.length; i += 1) {
    for (let j = i + 1; j < rects.length; j += 1) {
      const a = rects[i];
      const b = rects[j];
      const overlaps =
        a.x < b.x + b.width + gap &&
        a.x + a.width + gap > b.x &&
        a.y < b.y + b.height + gap &&
        a.y + a.height + gap > b.y;
      assert.ok(
        !overlaps,
        `${a.id} 与 ${b.id} 重叠：${JSON.stringify(a)} / ${JSON.stringify(b)}`,
      );
    }
  }
}

function rect(
  id: string,
  point: Point,
  size: { width: number; height: number },
): { id: string } & { x: number; y: number; width: number; height: number } {
  return { id, x: point.x, y: point.y, width: size.width, height: size.height };
}

test("同方案版本按版次横排，间隔 100~112", () => {
  const data = versionData(
    {
      f3: { route: "main", number: 1, source: null },
      f4: { route: "main", number: 2, source: "f3" },
      f5: { route: "main", number: 3, source: "f4" },
      f6: { route: "main", number: 4, source: "f5" },
    },
    { main: { name: "主方案", family: "f3" } },
    { f3: { x: 500, y: 900 }, f4: { x: 60, y: 40 }, f5: { x: 900, y: 700 }, f6: { x: 200, y: 300 } },
  );
  const { board } = arrangeBoard(data, "plans", []);

  const order = [board.f3, board.f4, board.f5, board.f6];
  assert.ok(
    order.every((point, index) => index === 0 || point.x > order[index - 1].x),
    "版次应自左向右升序",
  );
  for (let i = 1; i < order.length; i += 1) {
    const gap = order[i].x - order[i - 1].x - VERSION_CARD_SIZE.width;
    assert.ok(gap >= 100 && gap <= 112, `间隔 ${gap} 应落在 100~112`);
    assert.equal(order[i].y, order[i - 1].y, "同链版本应在同一行");
  }
});

test("分支方案另起一行并对齐来源列", () => {
  const data = versionData(
    {
      f3: { route: "main", number: 1, source: null },
      f4: { route: "main", number: 2, source: "f3" },
      f7: { route: "phased", number: 1, source: "f4" },
    },
    {
      main: { name: "主方案", family: "f3" },
      phased: { name: "分期实施方案", family: "f3", fork: true },
    },
    { f3: { x: 26, y: 26 }, f4: { x: 344, y: 26 }, f7: { x: 60, y: 500 } },
  );
  const { board } = arrangeBoard(data, "plans", []);
  assert.ok(board.f7.y > board.f4.y + VERSION_CARD_SIZE.height, "分支应另起一行");
  assert.equal(board.f7.x, board.f4.x, "分支应尽量对齐来源列");
});

test("多个独立方案各占一行，不横向拼宽", () => {
  const data = versionData(
    {
      a1: { route: "ra", number: 1, source: null },
      a2: { route: "ra", number: 2, source: "a1" },
      b1: { route: "rb", number: 1, source: null },
      b2: { route: "rb", number: 2, source: "b1" },
    },
    {
      ra: { name: "方案A", family: "a1" },
      rb: { name: "方案B", family: "b1" },
    },
    { a1: { x: 26, y: 26 }, a2: { x: 344, y: 26 }, b1: { x: 26, y: 300 }, b2: { x: 344, y: 300 } },
  );
  const { board } = arrangeBoard(data, "plans", []);
  assert.ok(board.b1.y > board.a1.y + VERSION_CARD_SIZE.height, "第二个方案应另起一行");
  const maxX = Math.max(
    board.a1.x,
    board.a2.x,
    board.b1.x,
    board.b2.x,
  );
  assert.ok(maxX < 1200, `右边界 ${maxX} 不应横向拼成数千`);
});

test("参考资料贴目标下方、便签贴目标右侧，横/纵间隔至少 96", () => {
  const data = versionData(
    {
      f3: { route: "main", number: 1, source: null },
      f4: { route: "main", number: 2, source: "f3" },
    },
    { main: { name: "主方案", family: "f3" } },
    { f3: { x: 26, y: 26 }, f4: { x: 344, y: 26 }, f1: { x: 900, y: 900 }, n1: { x: 1000, y: 1000 } },
  );
  data.references = [{ from: "f1", to: "f4" }];
  data.notes = { n1: { text: "检查一下口径", target: "f4", dir: "plans" } };
  const { board } = arrangeBoard(data, "plans", []);

  // 便签优先目标右侧同排：横向间隔 = 96，纵向与目标同排。
  assert.equal(board.n1.y, board.f4.y, "便签应与目标同排");
  const noteGap = board.n1.x - (board.f4.x + VERSION_CARD_SIZE.width);
  assert.ok(noteGap >= 96, `便签与目标横向间隔 ${noteGap} 应 >= 96`);
  // 参考文件仍在目标下方：纵向间隔 = 96。
  assert.equal(
    board.f1.y,
    board.f4.y + VERSION_CARD_SIZE.height + 96,
    "参考文件应贴目标下方 96 通道",
  );
});

test("目标右侧被占用时便签退到下方，纵向间隔仍 >= 96", () => {
  const data = versionData(
    {
      f3: { route: "main", number: 1, source: null },
      f4: { route: "main", number: 2, source: "f3" },
      f5: { route: "main", number: 3, source: "f4" },
    },
    { main: { name: "主方案", family: "f3" } },
    { f3: { x: 26, y: 26 }, f4: { x: 344, y: 26 }, f5: { x: 662, y: 26 }, n1: { x: 900, y: 900 } },
  );
  // 链内 f5 恰好占住 f4 右侧 96 的期望位，便签只能退到下方候选。
  data.notes = { n1: { text: "检查一下口径", target: "f4", dir: "plans" } };
  const { board } = arrangeBoard(data, "plans", []);

  assert.notEqual(board.n1.y, board.f4.y, "右侧被占时不应与目标同排");
  const belowGap = board.n1.y - (board.f4.y + VERSION_CARD_SIZE.height);
  assert.ok(belowGap >= 96, `便签与目标纵向间隔 ${belowGap} 应 >= 96`);
});

test("布局无重叠（含实测大尺寸便签）", () => {
  const data = versionData(
    {
      f3: { route: "main", number: 1, source: null },
      f4: { route: "main", number: 2, source: "f3" },
      f7: { route: "phased", number: 1, source: "f4" },
    },
    {
      main: { name: "主方案", family: "f3" },
      phased: { name: "分期实施方案", family: "f3", fork: true },
    },
    { f3: { x: 26, y: 26 }, f4: { x: 344, y: 26 }, f7: { x: 60, y: 500 }, n1: { x: 900, y: 900 } },
  );
  data.notes = { n1: { text: "很长的便签".repeat(20), target: "f7", dir: "plans" } };
  data.references = [{ from: "f3", to: "f4" }];
  const sizes = {
    f3: { width: 208, height: 190 },
    f4: { width: 208, height: 190 },
    f7: { width: 208, height: 190 },
    n1: { width: 220, height: 420 },
  };
  const { board } = arrangeBoard(data, "plans", [], sizes);
  assertNoOverlap([
    rect("f3", board.f3, sizes.f3),
    rect("f4", board.f4, sizes.f4),
    rect("f7", board.f7, sizes.f7),
    rect("n1", board.n1, sizes.n1),
  ]);
});

test("实测尺寸优先：文件夹高度与网格步进随之变化", () => {
  const data = emptyData();
  data.boards.plans = { a: { x: 0, y: 0 }, b: { x: 500, y: 500 } };
  const sizes = {
    child1: { width: 300, height: 200 },
  };
  const { folders, board } = arrangeBoard(data, "plans", ["child1", "child2"], sizes);
  assert.equal(folders.child1.x, 26);
  assert.equal(folders.child1.y, 26);
  // 第二列起点 = 第一列实际宽 300 + 80。
  assert.equal(folders.child2.x, 26 + 300 + 80);
  // 文件区顶部 = 文件夹行实际高 200 + 目录/文件区留白 88。
  assert.equal(board.a.y, 26 + 200 + 88);
});

test("版本 source 成环时稳定终止，全部节点有坐标", () => {
  const data = versionData(
    {
      f1: { route: "main", number: 1, source: "f2" },
      f2: { route: "main", number: 2, source: "f1" },
    },
    { main: { name: "环", family: "f1" } },
    { f1: { x: 26, y: 26 }, f2: { x: 344, y: 26 } },
  );
  const { board } = arrangeBoard(data, "plans", []);
  assert.equal(Object.keys(board).length, 2);
  for (const point of Object.values(board)) {
    assert.ok(point.x >= 26 && point.y >= 26);
  }
});

test("空画布 / 缺失层返回空输出，未知 id 按文件兜底", () => {
  const data = emptyData();
  assert.deepEqual(arrangeBoard(data, "plans", []), { board: {}, folders: {} });

  const withUnknown = emptyData();
  withUnknown.boards.plans = { ghost: { x: 0, y: 0 } };
  const { board } = arrangeBoard(withUnknown, "plans", []);
  assert.ok(board.ghost.x >= 26 && board.ghost.y >= 26);
});

test("输入顺序固定则输出固定，且不修改 data", () => {
  const data = createSampleData(true);
  const snapshot = JSON.parse(JSON.stringify(data)) as WorkspaceData;
  const first = arrangeBoard(data, "plans", ["reviews", "submissions"]);
  const second = arrangeBoard(data, "plans", ["reviews", "submissions"]);
  assert.deepEqual(first, second);
  assert.deepEqual(data, snapshot);
});

test("sample plans 层：版本横间隙 >= 96，画布宽度可控", () => {
  const data = createSampleData(true);
  const board = data.boards.plans;
  const chain = Object.keys(data.versions)
    .filter((id) => data.versions[id].route === "main")
    .sort((a, b) => data.versions[a].number - data.versions[b].number);
  for (let i = 1; i < chain.length; i += 1) {
    const gap = board[chain[i]].x - board[chain[i - 1]].x - VERSION_CARD_SIZE.width;
    assert.ok(gap >= 96, `示例版本横间隙 ${gap} 应 >= 96`);
  }
  const maxX = Math.max(...Object.values(board).map((point) => point.x));
  // 右缘锁死在主链右 + 64 内（约 1258），不再把 ref 甩到最右。
  assert.ok(maxX + 256 <= 1300, `示例 plans 层右缘 ${maxX + 256} 应 <= 1300`);
  // 子文件夹在顶部格列，文件区与目录区分离。
  assert.ok(board.f3.y > data.folderBoards.plans.reviews.y + FOLDER_CARD_SIZE.height);
  // 便签优先贴目标 f7 右侧同排，不再把画布整体拉高。
  const notePoint = board["note-demo"];
  assert.equal(notePoint.y, board.f7.y, "便签应与目标 f7 同排");
  const noteGap = notePoint.x - (board.f7.x + VERSION_CARD_SIZE.width);
  assert.ok(noteGap >= 96, `示例便签与目标横向间隔 ${noteGap} 应 >= 96`);
  // refs：正下/左下被 fork/便签占用时允许错行，但右缘不得越过主链右+64。
  const chainRight = Math.max(
    ...Object.keys(data.versions)
      .filter((id) => data.versions[id].route === "main")
      .map((id) => board[id].x + VERSION_CARD_SIZE.width),
  );
  for (const refId of ["f1", "f8"] as const) {
    assert.ok(
      board[refId].x + 256 <= chainRight + 64,
      `${refId} 右缘 ${board[refId].x + 256} 应 <= 主链右 ${chainRight} + 64`,
    );
  }
  // f1 正下/左下被 fork 占用，允许错行落到 f4 列下方的更深处。
  assert.equal(board.f1.x, board.f4.x, "f1 错行后仍在 f4 列");
  assert.ok(board.f1.y > board.f7.y + VERSION_CARD_SIZE.height, "f1 落在 fork 行下方");
});

test("实测尺寸 fixture：refs 右缘不越过主链+64，右缘 <= 1300", () => {
  // 与真实画布一致：版本实测 208×180、ref 256×76、note 220×140。
  const version = { width: 208, height: 180 };
  const ref = { width: 256, height: 76 };
  const note = { width: 220, height: 140 };
  const data = versionData(
    {
      f3: { route: "main", number: 1, source: null },
      f4: { route: "main", number: 2, source: "f3" },
      f5: { route: "main", number: 3, source: "f4" },
      f6: { route: "main", number: 4, source: "f5" },
      f7: { route: "phased", number: 1, source: "f4" },
    },
    {
      main: { name: "主方案", family: "f3" },
      phased: { name: "分期实施方案", family: "f3", fork: true },
    },
    {
      f3: { x: 26, y: 226 },
      f4: { x: 338, y: 226 },
      f5: { x: 650, y: 226 },
      f6: { x: 962, y: 226 },
      f7: { x: 338, y: 494 },
      f1: { x: 994, y: 502 },
      f8: { x: 1634, y: 502 },
      "note-demo": { x: 338, y: 770 },
    },
  );
  data.references = [
    { from: "f1", to: "f4" },
    { from: "f8", to: "f5" },
  ];
  data.notes = { "note-demo": { text: "下次评审前确认出入口", target: "f7", dir: "plans" } };
  const sizes = { f3: version, f4: version, f5: version, f6: version, f7: version, f1: ref, f8: ref, "note-demo": note };

  const { board } = arrangeBoard(data, "plans", ["reviews", "submissions"], sizes);

  // 便签贴 fork 右侧同排。
  assert.equal(board["note-demo"].y, board.f7.y);
  assert.equal(board["note-demo"].x, board.f7.x + version.width + 96);
  // refs 右缘不越过主链右 + 64；整层右缘 <= 1300。
  const chainRight = Math.max(
    board.f3.x,
    board.f4.x,
    board.f5.x,
    board.f6.x,
  ) + version.width;
  for (const refId of ["f1", "f8"] as const) {
    assert.ok(
      board[refId].x + ref.width <= chainRight + 64,
      `${refId} 右缘 ${board[refId].x + ref.width} 应 <= 主链右 ${chainRight} + 64`,
    );
  }
  const rightEdge = Math.max(
    ...Object.keys(board).map((id) =>
      board[id].x + ((sizes as Record<string, { width: number; height: number }>)[id]?.width ?? ref.width),
    ),
  );
  assert.ok(rightEdge <= 1300, `整层右缘 ${rightEdge} 应 <= 1300`);
  assertNoOverlap([
    rect("f3", board.f3, version),
    rect("f4", board.f4, version),
    rect("f5", board.f5, version),
    rect("f6", board.f6, version),
    rect("f7", board.f7, version),
    rect("f1", board.f1, ref),
    rect("f8", board.f8, ref),
    rect("note", board["note-demo"], note),
  ]);
});

test("sample 非整理模式各层无重叠", () => {
  const data = createSampleData(false);
  for (const [dir, board] of Object.entries(data.boards)) {
    const entries = Object.entries(board).map(([id, point]) => ({
      id,
      x: point.x,
      y: point.y,
      width: 256,
      height: 76,
    }));
    assertNoOverlap(entries, 60);
    assert.ok(entries.length > 0 || Object.keys(data.folderBoards[dir] ?? {}).length > 0);
  }
});
