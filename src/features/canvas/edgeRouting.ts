/**
 * 连线避障路由（纯几何，无 DOM、无外部依赖）。
 *
 * 目标：连线默认从卡片边缘端口出发走柔和贝塞尔；直连会穿第三方卡片时，
 * 改走圆角直角折线绕行——先试有限候选通道（阻挡卡片边缘 ± 外扩、中点、
 * 短偏移，横纵两个先后次序），再试固定外围 32px 的外环；安全间距逐级放宽
 * （16 → 8 → 2px），实在无解才回退旧的中心贝塞尔。fallback 是可解释的
 * 兜底：不保证避障，只保证输出有限、不崩。
 *
 * 确定性：所有候选排序带数值/关系键决胜规则；输出坐标全部 finite，
 * path 数值舍入到 0.01。预算：通道生成只用走廊附近的障碍子集（≤48），
 * 终验证对全量卡片逐段 bbox 过滤；同节点同侧多条线按稳定序把端口
 * 错开在 0.25~0.75 范围。
 */
import { relationKey } from "@/lib/relations";
import type { ResolvedRelation } from "@/lib/relations";

export interface RoutingBox {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface RoutePoint {
  x: number;
  y: number;
}

/** curve/elbow 为验证过的路径；ring 是固定外环；fallback 不保证避障。 */
export type RouteKind = "curve" | "elbow" | "ring" | "fallback";

export interface RouteGeometry {
  kind: RouteKind;
  /** 参与碰撞验证的折线（曲线为扁平化采样），首尾即两端端口。 */
  points: RoutePoint[];
  d: string;
}

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

type Side = "left" | "right" | "top" | "bottom";

/** 逐级放宽的安全间距（检查时再收 0.5 容差，允许通道贴边停留）。 */
const PADDING_TIERS = [15.5, 7.5, 1.5];
/** 端点自身盒的收缩量：端口/出口贴边不算穿自身。 */
const SELF_SHRINK = 1.5;
/** 通道生成用的障碍子集与范围预算。 */
const OBSTACLE_CANDIDATES = 48;
const BLOCKER_ZONE = 160;
const BLOCKER_LIMIT = 12;
const LANE_LIMIT = 12;
/** 外环固定外围间距；优先正空间（下、右），负方向最后。 */
const RING_MARGIN = 32;
const CORNER_RADIUS_MAX = 10;
const SAMPLES = 20;

/* ---------------- 基础几何 ---------------- */

function sanitizeBox(box: RoutingBox): RoutingBox | null {
  if (!box || typeof box.id !== "string" || !box.id) return null;
  const { x, y, width, height } = box;
  if (![x, y, width, height].every((value) => Number.isFinite(value))) return null;
  if (width < 0 || height < 0) return null;
  return { id: box.id, x, y, width, height };
}

function rectOf(box: RoutingBox): Rect {
  return { x: box.x, y: box.y, width: box.width, height: box.height };
}

function inflateRect(r: Rect, pad: number): Rect {
  return { x: r.x - pad, y: r.y - pad, width: r.width + pad * 2, height: r.height + pad * 2 };
}

function shrinkRect(r: Rect, pad: number): Rect {
  return {
    x: r.x + pad,
    y: r.y + pad,
    width: Math.max(0, r.width - pad * 2),
    height: Math.max(0, r.height - pad * 2),
  };
}

function rectOfUnion(a: Rect, b: Rect): Rect {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const right = Math.max(a.x + a.width, b.x + b.width);
  const bottom = Math.max(a.y + a.height, b.y + b.height);
  return { x, y, width: right - x, height: bottom - y };
}

/** 两矩形间距；相交或接触为 0。 */
function rectDistance(r: Rect, core: Rect): number {
  const dx = Math.max(core.x - (r.x + r.width), r.x - (core.x + core.width), 0);
  const dy = Math.max(core.y - (r.y + r.height), r.y - (core.y + core.height), 0);
  return Math.hypot(dx, dy);
}

function pointInRect(px: number, py: number, r: Rect): boolean {
  return px >= r.x && px <= r.x + r.width && py >= r.y && py <= r.y + r.height;
}

function segCrosses(
  ax: number, ay: number, bx: number, by: number,
  cx: number, cy: number, dx: number, dy: number,
): boolean {
  const d1 = (dx - cx) * (ay - cy) - (dy - cy) * (ax - cx);
  const d2 = (dx - cx) * (by - cy) - (dy - cy) * (bx - cx);
  const d3 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  const d4 = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax);
  return (
    ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) &&
    ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))
  );
}

/** 线段是否撞上矩形（端点入内或与边 proper 相交；共线贴边不算）。 */
function segmentHitsRect(x1: number, y1: number, x2: number, y2: number, r: Rect): boolean {
  const minX = Math.min(x1, x2);
  const maxX = Math.max(x1, x2);
  const minY = Math.min(y1, y2);
  const maxY = Math.max(y1, y2);
  if (maxX < r.x || minX > r.x + r.width || maxY < r.y || minY > r.y + r.height) return false;
  if (pointInRect(x1, y1, r) || pointInRect(x2, y2, r)) return true;
  return (
    segCrosses(x1, y1, x2, y2, r.x, r.y, r.x + r.width, r.y) ||
    segCrosses(x1, y1, x2, y2, r.x + r.width, r.y, r.x + r.width, r.y + r.height) ||
    segCrosses(x1, y1, x2, y2, r.x + r.width, r.y + r.height, r.x, r.y + r.height) ||
    segCrosses(x1, y1, x2, y2, r.x, r.y + r.height, r.x, r.y)
  );
}

/** 折线是否完全避开矩形集合（含 finite 守卫）。 */
function polylineClear(points: readonly RoutePoint[], rects: readonly Rect[]): boolean {
  if (points.length < 2) return false;
  for (let i = 1; i < points.length; i++) {
    const p1 = points[i - 1];
    const p2 = points[i];
    if (![p1.x, p1.y, p2.x, p2.y].every((v) => Number.isFinite(v))) return false;
    for (const r of rects) {
      if (segmentHitsRect(p1.x, p1.y, p2.x, p2.y, r)) return false;
    }
  }
  return true;
}

/* ---------------- 路径描述 ---------------- */

function num(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return Number.isFinite(rounded) ? String(rounded) : "0";
}

/** 去重、去共线点后生成带圆角 Q 的 path d。 */
function roundedPath(points: readonly RoutePoint[], radius: number): string {
  const rounded = points.map((p) => ({
    x: Math.round(p.x * 100) / 100,
    y: Math.round(p.y * 100) / 100,
  }));
  const simplified: RoutePoint[] = [];
  for (const p of rounded) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    const prev = simplified[simplified.length - 1];
    if (prev && Math.abs(prev.x - p.x) < 0.005 && Math.abs(prev.y - p.y) < 0.005) continue;
    simplified.push(p);
  }
  const kept: RoutePoint[] = [];
  for (let i = 0; i < simplified.length; i++) {
    const prev = kept[kept.length - 1];
    const next = simplified[i + 1];
    const cur = simplified[i];
    if (prev && next) {
      const inLen = Math.hypot(cur.x - prev.x, cur.y - prev.y);
      const outLen = Math.hypot(next.x - cur.x, next.y - cur.y);
      if (inLen > 0 && outLen > 0) {
        const cross = (cur.x - prev.x) * (next.y - cur.y) - (cur.y - prev.y) * (next.x - cur.x);
        const dot = (cur.x - prev.x) * (next.x - cur.x) + (cur.y - prev.y) * (next.y - cur.y);
        if (dot > 0 && Math.abs(cross) < 0.05 * Math.max(inLen, outLen)) continue;
      }
    }
    kept.push(cur);
  }
  if (kept.length === 0) return "";
  let d = `M${num(kept[0].x)} ${num(kept[0].y)}`;
  for (let i = 1; i < kept.length - 1; i++) {
    const prev = kept[i - 1];
    const cur = kept[i];
    const next = kept[i + 1];
    const inLen = Math.hypot(cur.x - prev.x, cur.y - prev.y);
    const outLen = Math.hypot(next.x - cur.x, next.y - cur.y);
    const r = Math.min(radius, inLen / 2, outLen / 2);
    if (r < 0.5) {
      d += ` L${num(cur.x)} ${num(cur.y)}`;
      continue;
    }
    const e1 = {
      x: cur.x - ((cur.x - prev.x) / inLen) * r,
      y: cur.y - ((cur.y - prev.y) / inLen) * r,
    };
    const e2 = {
      x: cur.x + ((next.x - cur.x) / outLen) * r,
      y: cur.y + ((next.y - cur.y) / outLen) * r,
    };
    d += ` L${num(e1.x)} ${num(e1.y)} Q${num(cur.x)} ${num(cur.y)} ${num(e2.x)} ${num(e2.y)}`;
  }
  const last = kept[kept.length - 1];
  if (kept.length >= 2) d += ` L${num(last.x)} ${num(last.y)}`;
  return d;
}

function flattenCurve(
  p0: RoutePoint, c1: RoutePoint, c2: RoutePoint, p3: RoutePoint, samples: number,
): RoutePoint[] {
  const points: RoutePoint[] = [];
  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    const u = 1 - t;
    points.push({
      x: u * u * u * p0.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * p3.x,
      y: u * u * u * p0.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * p3.y,
    });
  }
  return points;
}

function curvePath(p0: RoutePoint, c1: RoutePoint, c2: RoutePoint, p3: RoutePoint): string {
  return `M${num(p0.x)} ${num(p0.y)} C${num(c1.x)} ${num(c1.y)} ${num(c2.x)} ${num(c2.y)} ${num(p3.x)} ${num(p3.y)}`;
}

/* ---------------- 端口与方案 ---------------- */

function outward(side: Side): RoutePoint {
  if (side === "left") return { x: -1, y: 0 };
  if (side === "right") return { x: 1, y: 0 };
  if (side === "top") return { x: 0, y: -1 };
  return { x: 0, y: 1 };
}

/** 端口：横边按高度比例、竖边按宽度比例取点。 */
function portAt(box: RoutingBox, side: Side, fraction: number): RoutePoint {
  if (side === "left") return { x: box.x, y: box.y + box.height * fraction };
  if (side === "right") return { x: box.x + box.width, y: box.y + box.height * fraction };
  if (side === "top") return { x: box.x + box.width * fraction, y: box.y };
  return { x: box.x + box.width * fraction, y: box.y + box.height };
}

function sidePairs(rel: ResolvedRelation, a: RoutingBox, b: RoutingBox): Array<[Side, Side]> {
  const dx = b.x + b.width / 2 - (a.x + a.width / 2);
  const dy = b.y + b.height / 2 - (a.y + a.height / 2);
  // fork 在尺寸相近时倾向上下；其余按相对位置横竖判断。
  const horizontal =
    rel.type === "fork" ? Math.abs(dx) >= Math.abs(dy) * 1.8 : Math.abs(dx) >= Math.abs(dy);
  const hPair: [Side, Side] = dx >= 0 ? ["right", "left"] : ["left", "right"];
  const hRev: [Side, Side] = dx >= 0 ? ["left", "right"] : ["right", "left"];
  const vPair: [Side, Side] = dy >= 0 ? ["bottom", "top"] : ["top", "bottom"];
  const vRev: [Side, Side] = dy >= 0 ? ["top", "bottom"] : ["bottom", "top"];
  return horizontal ? [hPair, hRev, vPair, vRev] : [vPair, vRev, hPair, hRev];
}

interface PortPlan {
  aFraction: number;
  bFraction: number;
  aStub: number;
  bStub: number;
}

interface RouteItem {
  rel: ResolvedRelation;
  key: string;
  a: RoutingBox;
  b: RoutingBox;
  pair: [Side, Side];
}

/** 同节点同侧的组内稳定序：关系键排序后均分 0.25~0.75。 */
function buildPlans(items: readonly RouteItem[]): Map<string, PortPlan> {
  const groups = new Map<string, string[]>();
  const addGroup = (groupKey: string, key: string) => {
    const list = groups.get(groupKey);
    if (list) list.push(key);
    else groups.set(groupKey, [key]);
  };
  for (const item of items) {
    addGroup(`${item.rel.from}|${item.pair[0]}`, item.key);
    addGroup(`${item.rel.to}|${item.pair[1]}`, item.key);
  }
  for (const list of groups.values()) list.sort();
  const plans = new Map<string, PortPlan>();
  for (const item of items) {
    const [sa, sb] = item.pair;
    const aGroup = `${item.rel.from}|${sa}`;
    const bGroup = `${item.rel.to}|${sb}`;
    const plan = (groupKey: string, base: number) => {
      const list = groups.get(groupKey) ?? [item.key];
      const index = Math.max(0, list.indexOf(item.key));
      const count = Math.max(1, list.length);
      return {
        fraction: 0.25 + (0.5 * (index + 0.5)) / count,
        stub: Math.min(base + index * 6, 40),
      };
    };
    const aPort = plan(aGroup, 16);
    const bPort = plan(bGroup, 16);
    plans.set(item.key, {
      aFraction: aPort.fraction,
      bFraction: bPort.fraction,
      aStub: aPort.stub,
      bStub: bPort.stub,
    });
  }
  return plans;
}

/** 出口被贴住时逐级缩短 stub，换取从缝隙逃出的机会。 */
function stubCandidates(base: number): number[] {
  return [...new Set([base, 8, 2])];
}

/* ---------------- 候选路径 ---------------- */

function tryCurve(
  aPort: RoutePoint, bPort: RoutePoint, sa: Side, sb: Side, rects: readonly Rect[],
): RouteGeometry | null {
  const dirA = outward(sa);
  const dirB = outward(sb);
  const dist = Math.hypot(bPort.x - aPort.x, bPort.y - aPort.y);
  if (!Number.isFinite(dist)) return null;
  const bend = Math.max(12, dist * 0.54);
  const c1 = { x: aPort.x + dirA.x * bend, y: aPort.y + dirA.y * bend };
  const c2 = { x: bPort.x + dirB.x * bend, y: bPort.y + dirB.y * bend };
  const points = flattenCurve(aPort, c1, c2, bPort, SAMPLES);
  if (!polylineClear(points, rects)) return null;
  return { kind: "curve", points, d: curvePath(aPort, c1, c2, bPort) };
}

/** 通道候选：中点、短偏移、阻挡卡片边缘 ± 间距（小绕行优先，确定性排序）。 */
function travelLanes(S: RoutePoint, T: RoutePoint, along: boolean, blockers: readonly RoutingBox[], pad: number): number[] {
  const s = along ? S.x : S.y;
  const t = along ? T.x : T.y;
  const lo = Math.min(s, t);
  const hi = Math.max(s, t);
  const mid = (lo + hi) / 2;
  const values = new Set<number>();
  const add = (v: number) => {
    if (Number.isFinite(v)) values.add(Math.round(v * 10) / 10);
  };
  add(mid);
  add(lo + 24);
  add(hi - 24);
  add(lo + 48);
  add(hi - 48);
  for (const o of blockers) {
    const edgeLo = along ? o.x : o.y;
    const edgeHi = edgeLo + (along ? o.width : o.height);
    add(edgeLo - pad);
    add(edgeHi + pad);
    add(edgeLo - pad - 24);
    add(edgeHi + pad + 24);
  }
  return [...values]
    .sort((p, q) => Math.abs(p - mid) - Math.abs(q - mid) || p - q)
    .slice(0, LANE_LIMIT);
}

function tryElbow(
  aPort: RoutePoint, bPort: RoutePoint, sa: Side, sb: Side,
  stubA: number, stubB: number,
  blockers: readonly RoutingBox[], rects: readonly Rect[], pad: number, radius: number,
): RouteGeometry | null {
  const dirA = outward(sa);
  const dirB = outward(sb);
  const S = { x: aPort.x + dirA.x * stubA, y: aPort.y + dirA.y * stubA };
  const T = { x: bPort.x + dirB.x * stubB, y: bPort.y + dirB.y * stubB };
  const along = sa === "left" || sa === "right";
  const candidates: RoutePoint[][] = [];
  // 单拐角 L。
  candidates.push([
    aPort, S,
    along ? { x: T.x, y: S.y } : { x: S.x, y: T.y },
    T, bPort,
  ]);
  // 出发轴优先的 H-V-H / V-H-V。
  for (const lane of travelLanes(S, T, along, blockers, pad)) {
    candidates.push(
      along
        ? [aPort, S, { x: lane, y: S.y }, { x: lane, y: T.y }, T, bPort]
        : [aPort, S, { x: S.x, y: lane }, { x: T.x, y: lane }, T, bPort],
    );
  }
  // 先横向让开再折回：出口正前方被贴住时从纵缝逃出。
  for (const lane of travelLanes(S, T, !along, blockers, pad)) {
    candidates.push(
      along
        ? [aPort, S, { x: S.x, y: lane }, { x: T.x, y: lane }, T, bPort]
        : [aPort, S, { x: lane, y: S.y }, { x: lane, y: T.y }, T, bPort],
    );
  }
  for (const points of candidates) {
    if (!polylineClear(points, rects)) continue;
    return { kind: "elbow", points, d: roundedPath(points, radius) };
  }
  return null;
}

/** 固定外围 32px 外环；优先正空间（下、右），负方向最后。 */
function tryRing(
  aPort: RoutePoint, bPort: RoutePoint, sa: Side, sb: Side,
  stubA: number, stubB: number,
  ringBox: Rect, radius: number, rects: readonly Rect[],
): RouteGeometry | null {
  const dirA = outward(sa);
  const dirB = outward(sb);
  const S = { x: aPort.x + dirA.x * stubA, y: aPort.y + dirA.y * stubA };
  const T = { x: bPort.x + dirB.x * stubB, y: bPort.y + dirB.y * stubB };
  const bottom = ringBox.y + ringBox.height + RING_MARGIN;
  const right = ringBox.x + ringBox.width + RING_MARGIN;
  const top = ringBox.y - RING_MARGIN;
  const left = ringBox.x - RING_MARGIN;
  const sides: RoutePoint[][] = [
    [aPort, S, { x: S.x, y: bottom }, { x: T.x, y: bottom }, T, bPort],
    [aPort, S, { x: right, y: S.y }, { x: right, y: T.y }, T, bPort],
    [aPort, S, { x: S.x, y: top }, { x: T.x, y: top }, T, bPort],
    [aPort, S, { x: left, y: S.y }, { x: left, y: T.y }, T, bPort],
  ];
  for (const points of sides) {
    if (!polylineClear(points, rects)) continue;
    return { kind: "ring", points, d: roundedPath(points, radius) };
  }
  return null;
}

/** 旧的中心贝塞尔：完全无解时的安全兜底（不保证避障）。 */
function fallbackCurve(a: RoutingBox, b: RoutingBox): RouteGeometry {
  const ax = a.x + a.width / 2;
  const ay = a.y + a.height / 2;
  const bx = b.x + b.width / 2;
  const by = b.y + b.height / 2;
  if (Math.abs(bx - ax) >= Math.abs(by - ay)) {
    const dir = bx >= ax ? 1 : -1;
    const start = { x: ax + (dir * a.width) / 2, y: ay };
    const end = { x: bx - (dir * b.width) / 2, y: by };
    const bend = Math.max(12, Math.abs(end.x - start.x) * 0.54);
    const c1 = { x: start.x + dir * bend, y: ay };
    const c2 = { x: end.x - dir * bend, y: by };
    return {
      kind: "fallback",
      points: flattenCurve(start, c1, c2, end, SAMPLES),
      d: curvePath(start, c1, c2, end),
    };
  }
  const dir = by >= ay ? 1 : -1;
  const start = { x: ax, y: ay + (dir * a.height) / 2 };
  const end = { x: bx, y: by - (dir * b.height) / 2 };
  const bend = Math.max(12, Math.abs(end.y - start.y) * 0.54);
  const c1 = { x: ax, y: start.y + dir * bend };
  const c2 = { x: bx, y: end.y - dir * bend };
  return {
    kind: "fallback",
    points: flattenCurve(start, c1, c2, end, SAMPLES),
    d: curvePath(start, c1, c2, end),
  };
}

/* ---------------- 主流程 ---------------- */

function routeOne(item: RouteItem, others: readonly RoutingBox[], plan: PortPlan): RouteGeometry {
  const { rel, a, b } = item;
  // 端点自身由收缩盒单独校验（允许贴边进港），避障只看第三方卡片。
  const thirdParty = others.filter((o) => o.id !== a.id && o.id !== b.id);
  const core = rectOfUnion(rectOf(a), rectOf(b));
  // 通道生成只看走廊附近的子集；终验证用全量第三方。
  const near = thirdParty
    .map((o) => ({ o, rank: rectDistance(rectOf(o), core), id: o.id }))
    .sort((p, q) => p.rank - q.rank || (p.id < q.id ? -1 : p.id > q.id ? 1 : 0))
    .slice(0, OBSTACLE_CANDIDATES)
    .map((entry) => entry.o);
  const zone = inflateRect(core, BLOCKER_ZONE);
  const blockers = near
    .filter((o) => rectDistance(rectOf(o), zone) === 0)
    .slice(0, BLOCKER_LIMIT);
  let ringBox = core;
  for (const o of blockers) ringBox = rectOfUnion(ringBox, rectOf(o));
  const aSelf = shrinkRect(rectOf(a), SELF_SHRINK);
  const bSelf = shrinkRect(rectOf(b), SELF_SHRINK);
  const pairs = sidePairs(rel, a, b);
  const [primaryA, primaryB] = pairs[0];
  const primaryAPort = portAt(a, primaryA, plan.aFraction);
  const primaryBPort = portAt(b, primaryB, plan.bFraction);
  const stubAs = stubCandidates(plan.aStub);
  const stubBs = stubCandidates(plan.bStub);

  for (const pad of PADDING_TIERS) {
    const radius = Math.min(CORNER_RADIUS_MAX, Math.max(2, pad));
    const allRects = [aSelf, bSelf, ...thirdParty.map((o) => inflateRect(rectOf(o), pad))];
    for (let pi = 0; pi < pairs.length; pi++) {
      const [sa, sb] = pairs[pi];
      const useFan = pi === 0;
      const aPort = useFan ? primaryAPort : portAt(a, sa, 0.5);
      const bPort = useFan ? primaryBPort : portAt(b, sb, 0.5);
      const stubList = useFan ? stubAs : stubCandidates(16);
      const stubBList = useFan ? stubBs : stubCandidates(16);
      for (let si = 0; si < stubList.length; si++) {
        const stubA = stubList[si];
        const stubB = stubBList[Math.min(si, stubBList.length - 1)];
        const curve = tryCurve(aPort, bPort, sa, sb, allRects);
        if (curve) return curve;
        const elbow = tryElbow(
          aPort, bPort, sa, sb, stubA, stubB, blockers, allRects, pad, radius,
        );
        if (elbow) return elbow;
      }
    }
    const ring = tryRing(
      primaryAPort, primaryBPort, primaryA, primaryB,
      plan.aStub, plan.bStub, ringBox, radius, allRects,
    );
    if (ring) return ring;
  }
  return fallbackCurve(a, b);
}

/**
 * 关系 → 路径几何。boxes 是关系端点全集；obstacles 是避障全集（可与
 * boxes 有重叠，内部合并去重，端点自身按 id 排除后用收缩盒校验贴边）。
 * 端点缺失或坐标非法的关系不产出条目。
 */
export function routeRelationGeometry(
  relations: readonly ResolvedRelation[],
  boxes: readonly RoutingBox[],
  obstacles: readonly RoutingBox[] = boxes,
): Map<string, RouteGeometry> {
  const merged = new Map<string, RoutingBox>();
  for (const box of [...boxes, ...obstacles]) {
    const safe = sanitizeBox(box);
    if (safe && !merged.has(safe.id)) merged.set(safe.id, safe);
  }
  const others = [...merged.values()];

  const items: RouteItem[] = [];
  for (const rel of relations) {
    if (!rel || typeof rel.from !== "string" || typeof rel.to !== "string") continue;
    const a = merged.get(rel.from);
    const b = merged.get(rel.to);
    if (!a || !b) continue;
    items.push({ rel, key: relationKey(rel), a, b, pair: sidePairs(rel, a, b)[0] });
  }
  const plans = buildPlans(items);

  const result = new Map<string, RouteGeometry>();
  for (const item of items) {
    const plan = plans.get(item.key);
    if (!plan) continue;
    result.set(item.key, routeOne(item, others, plan));
  }
  return result;
}

/** 关系 → SVG path d，key 为 relationKey。 */
export function routeRelations(
  relations: readonly ResolvedRelation[],
  boxes: readonly RoutingBox[],
  obstacles: readonly RoutingBox[] = boxes,
): Map<string, string> {
  const geometry = routeRelationGeometry(relations, boxes, obstacles);
  const paths = new Map<string, string>();
  for (const [key, route] of geometry) paths.set(key, route.d);
  return paths;
}
