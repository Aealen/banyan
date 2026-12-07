/// <reference types="node" />
/**
 * 连线避障路由的纯几何回归测试。
 *
 * 覆盖：横/纵直达曲线、单/多障碍绕行、起点出口被贴住、负相对位置、
 * fork 端口上下倾向、同节点同侧多线端口分流、接触/重叠稳健性、
 * 端点缺失、大画布预算与确定性。只断言几何事实（不穿卡、端口在
 * 边缘、坐标有限），不做易 flaky 的耗时断言。
 *
 * 运行（先打包成临时 CommonJS，见 EdgeLayer.test.tsx 同款流程）：
 *   esbuild src/features/canvas/edgeRouting.test.ts --bundle --platform=node \
 *     --format=cjs --alias:@=src --outfile=<临时目录>/edgeRouting.test.cjs
 *   node --test <临时目录>/edgeRouting.test.cjs
 */
import assert from "node:assert/strict";
import test from "node:test";
import { relationKey } from "@/lib/relations";
import type { ResolvedRelation } from "@/lib/relations";
import {
  routeRelationGeometry,
  routeRelations,
  type RouteGeometry,
  type RoutePoint,
  type RoutingBox,
} from "./edgeRouting.ts";

function box(
  id: string,
  x: number,
  y: number,
  width: number,
  height: number,
): RoutingBox {
  return { id, x, y, width, height };
}

function reference(from: string, to: string): ResolvedRelation {
  return {
    kind: "reference",
    from,
    to,
    type: "reference",
    description: "",
    editable: false,
  };
}

function versionRel(
  from: string,
  to: string,
  type: "revision" | "fork" = "revision",
): ResolvedRelation {
  return {
    kind: "version",
    from,
    to,
    type,
    description: "",
    editable: false,
  };
}

/* ---------- 独立实现的判定工具（不复用实现内部逻辑） ---------- */

/** 线段是否与矩形（可外扩 pad）相交；端点落在矩形内也算相交。 */
function segHitsRect(p1: RoutePoint, p2: RoutePoint, r: RoutingBox, pad = 0): boolean {
  const x1 = r.x - pad;
  const y1 = r.y - pad;
  const x2 = r.x + r.width + pad;
  const y2 = r.y + r.height + pad;
  const inside = (x: number, y: number) =>
    x >= x1 && x <= x2 && y >= y1 && y <= y2;
  if (inside(p1.x, p1.y) || inside(p2.x, p2.y)) return true;
  const cross = (ox: number, oy: number, ax: number, ay: number, bx: number, by: number) =>
    (ax - ox) * (by - oy) - (ay - oy) * (bx - ox);
  const edges: Array<[number, number, number, number]> = [
    [x1, y1, x2, y1],
    [x2, y1, x2, y2],
    [x2, y2, x1, y2],
    [x1, y2, x1, y1],
  ];
  for (const [cx, cy, dx, dy] of edges) {
    const d1 = cross(cx, cy, dx, dy, p1.x, p1.y);
    const d2 = cross(cx, cy, dx, dy, p2.x, p2.y);
    const d3 = cross(p1.x, p1.y, p2.x, p2.y, cx, cy);
    const d4 = cross(p1.x, p1.y, p2.x, p2.y, dx, dy);
    if (
      ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) &&
      ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))
    ) {
      return true;
    }
  }
  return false;
}

/** 折线整体是否与矩形保持 pad 间距。 */
function polylineHitsBox(points: readonly RoutePoint[], r: RoutingBox, pad = 0): boolean {
  for (let i = 1; i < points.length; i++) {
    if (segHitsRect(points[i - 1], points[i], r, pad)) return true;
  }
  return false;
}

/** 路径上不允许出现 NaN / Infinity。 */
function assertFiniteGeometry(g: RouteGeometry, label: string): void {
  assert.equal(/NaN|Infinity/.test(g.d), false, `${label} 的 d 含非有限值：${g.d}`);
  for (const p of g.points) {
    assert.equal(Number.isFinite(p.x), true, `${label} 点 x 非 finite`);
    assert.equal(Number.isFinite(p.y), true, `${label} 点 y 非 finite`);
  }
}

/** 首尾点必须落在端点卡边缘上（2 位小数舍入容差）。 */
function assertPortsOnEdges(g: RouteGeometry, a: RoutingBox, b: RoutingBox): void {
  const eps = 0.02;
  const onEdge = (p: RoutePoint, r: RoutingBox) => {
    const inSpan =
      p.x >= r.x - eps && p.x <= r.x + r.width + eps &&
      p.y >= r.y - eps && p.y <= r.y + r.height + eps;
    const onBorder =
      Math.abs(p.x - r.x) < eps || Math.abs(p.x - (r.x + r.width)) < eps ||
      Math.abs(p.y - r.y) < eps || Math.abs(p.y - (r.y + r.height)) < eps;
    return inSpan && onBorder;
  };
  assert.equal(onEdge(g.points[0], a), true, `起点 ${g.points[0].x},${g.points[0].y} 不在 ${a.id} 边缘`);
  const last = g.points[g.points.length - 1];
  assert.equal(onEdge(last, b), true, `终点 ${last.x},${last.y} 不在 ${b.id} 边缘`);
}

/** 中间点不得进入端点卡内部（留 0.5 余量容错舍入）。 */
function assertInteriorClearOfEndpoints(
  g: RouteGeometry,
  a: RoutingBox,
  b: RoutingBox,
): void {
  for (const p of g.points.slice(1, -1)) {
    for (const r of [a, b]) {
      const inside =
        p.x > r.x + 0.5 && p.x < r.x + r.width - 0.5 &&
        p.y > r.y + 0.5 && p.y < r.y + r.height - 0.5;
      assert.equal(inside, false, `中间点 ${p.x},${p.y} 进入端点 ${r.id} 内部`);
    }
  }
}

/** 折线（含圆角近似）不得以 pad 间距逼近无关卡片。 */
function assertClearOf(
  g: RouteGeometry,
  boxes: readonly RoutingBox[],
  pad: number,
  label: string,
): void {
  for (const r of boxes) {
    assert.equal(
      polylineHitsBox(g.points, r, pad),
      false,
      `${label} 的路径穿过了 ${r.id}（pad=${pad}）`,
    );
  }
}

/* ---------- 用例 ---------- */

test("空间充足时横向保留柔和曲线，端口在左右边缘", () => {
  const a = box("a", 0, 0, 120, 40);
  const b = box("b", 320, 0, 140, 60);
  const g = routeRelationGeometry([reference("a", "b")], [a, b]).get(
    relationKey(reference("a", "b")),
  );
  assert.ok(g, "应产出路径");
  assert.equal(g.kind, "curve");
  assertFiniteGeometry(g, "横向直达");
  assertPortsOnEdges(g, a, b);
  assertInteriorClearOfEndpoints(g, a, b);
});

test("空间充足时纵向走上下边", () => {
  const a = box("a", 0, 0, 120, 80);
  const b = box("b", 20, 300, 140, 60);
  const g = routeRelationGeometry([reference("a", "b")], [a, b]).get(
    relationKey(reference("a", "b")),
  );
  assert.ok(g);
  assert.equal(g.kind, "curve");
  assertFiniteGeometry(g, "纵向直达");
  assertPortsOnEdges(g, a, b);
  assertInteriorClearOfEndpoints(g, a, b);
});

test("中间单张卡片遮挡时绕行且不穿卡", () => {
  const a = box("a", 0, 0, 120, 40);
  const b = box("b", 420, 0, 120, 40);
  const c = box("c", 180, -60, 120, 160);
  const g = routeRelationGeometry([reference("a", "b")], [a, b, c]).get(
    relationKey(reference("a", "b")),
  );
  assert.ok(g);
  assert.notEqual(g.kind, "curve", "直连被挡时应绕行");
  assert.notEqual(g.kind, "fallback", "单障碍应能绕出有效路径");
  assertFiniteGeometry(g, "单障碍绕行");
  assertPortsOnEdges(g, a, b);
  assertInteriorClearOfEndpoints(g, a, b);
  assertClearOf(g, [c], 4, "单障碍绕行");
});

test("多张卡片形成的墙留缺口时穿缺口或绕行", () => {
  const a = box("a", 0, 0, 120, 40);
  const b = box("b", 560, 0, 120, 40);
  const wall = [box("w1", 180, -80, 120, 120), box("w2", 180, 80, 120, 120)];
  const g = routeRelationGeometry([reference("a", "b")], [a, b, ...wall]).get(
    relationKey(reference("a", "b")),
  );
  assert.ok(g);
  assert.notEqual(g.kind, "fallback", "有缺口时应能穿过或绕过");
  assertFiniteGeometry(g, "穿墙");
  assertPortsOnEdges(g, a, b);
  assertInteriorClearOfEndpoints(g, a, b);
  assertClearOf(g, wall, 4, "穿墙");
});

test("起点出口被卡片贴住时先绕开再前进", () => {
  const a = box("a", 0, 0, 120, 40);
  const b = box("b", 420, 0, 120, 40);
  const c = box("c", 152, -40, 96, 120);
  const g = routeRelationGeometry([reference("a", "b")], [a, b, c]).get(
    relationKey(reference("a", "b")),
  );
  assert.ok(g);
  assert.notEqual(g.kind, "fallback", "贴住出口的卡片应能绕开");
  assertFiniteGeometry(g, "起点绕行");
  assertPortsOnEdges(g, a, b);
  assertInteriorClearOfEndpoints(g, a, b);
  assertClearOf(g, [c], 4, "起点绕行");
});

test("负相对位置（目标在左上）仍产生有效路径", () => {
  const a = box("a", 400, 300, 120, 40);
  const b = box("b", 0, 0, 120, 40);
  const g = routeRelationGeometry([reference("a", "b")], [a, b]).get(
    relationKey(reference("a", "b")),
  );
  assert.ok(g);
  assert.equal(g.kind, "curve");
  assertFiniteGeometry(g, "负相对位置");
  assertPortsOnEdges(g, a, b);
  assertInteriorClearOfEndpoints(g, a, b);
});

test("fork 关系在尺寸相近时倾向上下端口", () => {
  const a = box("a", 0, 0, 120, 80);
  const b = box("b", 160, 120, 120, 80);
  const fork = routeRelationGeometry([versionRel("a", "b", "fork")], [a, b]).get(
    relationKey(versionRel("a", "b", "fork")),
  );
  const revision = routeRelationGeometry([versionRel("a", "b")], [a, b]).get(
    relationKey(versionRel("a", "b")),
  );
  assert.ok(fork && revision);
  // fork：起点从 a 的下边出发；revision：同布局走左右。
  assert.equal(Math.abs(fork.points[0].y - (a.y + a.height)) < 0.02, true);
  assert.equal(Math.abs(revision.points[0].x - (a.x + a.width)) < 0.02, true);
  assertFiniteGeometry(fork, "fork 端口");
  assertFiniteGeometry(revision, "revision 端口");
});

test("同节点同侧多条连线端口错开且都在边缘范围内", () => {
  const a = box("a", 0, 0, 120, 80);
  const targets = [
    box("b1", 400, 0, 120, 40),
    box("b2", 400, 80, 120, 40),
    box("b3", 400, 160, 120, 40),
  ];
  const relations = targets.map((t) => reference("a", t.id));
  const routes = routeRelationGeometry(relations, [a, ...targets]);
  const starts = relations.map((rel) => {
    const g = routes.get(relationKey(rel));
    assert.ok(g, `${rel.to} 应有路径`);
    assertFiniteGeometry(g, rel.to);
    assertPortsOnEdges(g, a, targets.find((t) => t.id === rel.to)!);
    return g.points[0];
  });
  assert.equal(starts[0].x, a.x + a.width);
  const ys = new Set(starts.map((p) => Math.round(p.y * 10) / 10));
  assert.equal(ys.size, 3, "同侧三条线的端口 y 应彼此错开");
  for (const p of starts) {
    assert.equal(p.y >= a.y + 0.2 * a.height, true, "端口应落在 0.25~0.75 范围附近");
    assert.equal(p.y <= a.y + 0.8 * a.height, true, "端口应落在 0.25~0.75 范围附近");
  }
});

test("障碍与端点重叠或相接时仍返回有限路径", () => {
  // c 压住 a 的右半边；d 与 b 左边缘相接；a、b 彼此重叠。
  const a = box("a", 0, 0, 120, 40);
  const b = box("b", 60, 20, 120, 40);
  const c = box("c", 60, 10, 80, 20);
  const d = box("d", 180, 20, 120, 40);
  const routes = routeRelationGeometry(
    [reference("a", "b"), reference("a", "d")],
    [a, b, c, d],
  );
  assert.equal(routes.size, 2);
  for (const [, g] of routes) {
    assertFiniteGeometry(g, "重叠场景");
    assert.ok(g.points.length >= 2);
  }
});

test("端点缺失或空关系不产生路径", () => {
  const a = box("a", 0, 0, 120, 40);
  const b = box("b", 320, 0, 120, 40);
  assert.equal(routeRelations([], [a, b]).size, 0);
  const routes = routeRelations([reference("a", "ghost")], [a, b]);
  assert.equal(routes.size, 0);
  assert.equal(routes.has(relationKey(reference("a", "ghost"))), false);
});

test("大量盒子与关系在预算内给出完整结果", () => {
  const obstacles: RoutingBox[] = [];
  for (let row = 0; row < 10; row++) {
    for (let col = 0; col < 20; col++) {
      obstacles.push(box(`g${row}-${col}`, 100 + col * 100, row * 100, 40, 20));
    }
  }
  const sources = Array.from({ length: 20 }, (_, i) =>
    box(`s${i}`, 0, 45 + i * 100, 60, 30),
  );
  const targets = Array.from({ length: 20 }, (_, i) =>
    box(`t${i}`, 2300, 45 + i * 100, 60, 30),
  );
  const relations = sources.map((s, i) => reference(s.id, targets[i].id));
  const routes = routeRelations(relations, [...sources, ...targets], obstacles);
  assert.equal(routes.size, relations.length);
  for (const [, d] of routes) {
    assert.equal(/NaN|Infinity/.test(d), false, `大画布路径含非有限值：${d}`);
  }
});

test("同一输入两次计算结果一致（确定性）", () => {
  const a = box("a", 0, 0, 120, 40);
  const b = box("b", 420, 0, 120, 40);
  const c = box("c", 180, -60, 120, 160);
  const relations = [reference("a", "b"), reference("b", "a")];
  const boxes = [a, b, c];
  const first = routeRelationGeometry(relations, boxes);
  const second = routeRelationGeometry(relations, boxes);
  assert.deepEqual([...first], [...second]);
});

test("routeRelations 返回的 d 与 geometry 一一对应", () => {
  const a = box("a", 0, 0, 120, 40);
  const b = box("b", 420, 0, 120, 40);
  const c = box("c", 180, -60, 120, 160);
  const relations = [reference("a", "b")];
  const boxes = [a, b, c];
  const paths = routeRelations(relations, boxes);
  const geometry = routeRelationGeometry(relations, boxes);
  assert.equal(paths.size, geometry.size);
  const d = paths.get(relationKey(relations[0]));
  assert.equal(d, geometry.get(relationKey(relations[0]))?.d);
});

test("sample plans 画布：f8→f5 绕开 f7/f4，其余关系不穿第三方卡", () => {
  // 坐标取自 src/lib/sample.ts 的「整理之后」plans 画布；尺寸取自
  // CanvasView 的兜底值（版本卡 214×180、文件卡 256×76、便签 220×136）。
  const f3 = box("f3", 26, 146, 214, 180);
  const f4 = box("f4", 248, 158, 214, 180);
  const f5 = box("f5", 470, 146, 214, 180);
  const f6 = box("f6", 692, 158, 214, 180);
  const f7 = box("f7", 326, 396, 214, 180);
  const f1 = box("f1", 31, 390, 256, 76);
  const f8 = box("f8", 62, 479, 256, 76);
  const note = box("note-demo", 592, 382, 220, 136);
  const noteRelation: ResolvedRelation = {
    kind: "note",
    from: "note-demo",
    to: "f7",
    type: "note",
    description: "",
    editable: false,
  };
  const relations = [
    reference("f8", "f5"),
    reference("f1", "f4"),
    noteRelation,
    versionRel("f4", "f7", "fork"),
  ];
  const routes = routeRelationGeometry(relations, [
    f3, f4, f5, f6, f7, f1, f8, note,
  ]);

  // f8→f5：直连会斜穿 f7 与 f4，必须绕出有效路径。
  const f8f5 = routes.get(relationKey(relations[0]));
  assert.ok(f8f5, "f8→f5 应有路径");
  assert.notEqual(f8f5.kind, "fallback", "f8→f5 不应退回穿卡兜底");
  assertPortsOnEdges(f8f5, f8, f5);
  assertInteriorClearOfEndpoints(f8f5, f8, f5);
  assertClearOf(f8f5, [f7, f4, note], 0, "f8→f5");

  // f1→f4：斜穿 f8/f7 之间的旧直连应保持不穿第三方卡。
  const f1f4 = routes.get(relationKey(relations[1]));
  assert.ok(f1f4);
  assert.notEqual(f1f4.kind, "fallback");
  assertPortsOnEdges(f1f4, f1, f4);
  assertClearOf(f1f4, [f7, f8, f3, f5], 0, "f1→f4");

  // note-demo→f7 与 fork f4→f7：不穿 f1/f8 等无关卡。
  const notePath = routes.get(relationKey(noteRelation));
  assert.ok(notePath);
  assert.notEqual(notePath.kind, "fallback");
  assertPortsOnEdges(notePath, note, f7);
  assertClearOf(notePath, [f1, f8, f5, f6], 0, "note→f7");

  const fork = routes.get(relationKey(relations[3]));
  assert.ok(fork);
  assertPortsOnEdges(fork, f4, f7);
  assertClearOf(fork, [f1, f8, f3, f5, f6], 0, "f4→f7");
});
