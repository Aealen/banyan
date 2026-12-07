/// <reference types="node" />
/**
 * 相机可用区域 / fit / 遮挡避让的纯几何测试。
 *
 * 运行：node --experimental-strip-types --test src/features/canvas/cameraLayout.test.ts
 * 不依赖测试框架，也不需要 jsdom；这里只有矩形运算。
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  fitView,
  freeAreas,
  localRect,
  overlaps,
  revealOffset,
  usableViewRect,
  type Rect,
} from "./cameraLayout.ts";

const VIEWPORT = { width: 1420, height: 800 };
const MAP: Rect = { x: 1180, y: 620, width: 216, height: 166 };

test("localRect 把 DOMRect 换算成视口坐标", () => {
  const rect = localRect(
    { left: 100, top: 50, width: 800, height: 600 },
    { left: 160, top: 90, width: 40, height: 30 },
  );
  assert.deepEqual(rect, { x: 60, y: 40, width: 40, height: 30 });
});

test("没有浮层时可用区就是去掉 padding 的视口", () => {
  assert.deepEqual(usableViewRect(VIEWPORT, [], { padding: 24 }), {
    x: 24,
    y: 24,
    width: 1372,
    height: 752,
  });
});

test("右下角浮层只吃掉右侧一列，不会扣掉整条底边", () => {
  const area = usableViewRect(VIEWPORT, [MAP], { padding: 24, gap: 8 });
  assert.ok(area.width > 1100, `可用宽度应保留大部分，实际 ${area.width}`);
  assert.ok(area.height > 700, `可用高度应保留大部分，实际 ${area.height}`);
  assert.equal(overlaps(area, MAP), false);
  assert.equal(area.x, 24);
  assert.ok(area.x + area.width <= MAP.x - 8 + 0.01);
});

test("地图收起成 40px 图标后可用区明显变大", () => {
  const expanded = usableViewRect(VIEWPORT, [MAP], { padding: 24, gap: 8 });
  const collapsed = usableViewRect(
    VIEWPORT,
    [{ x: 1356, y: 736, width: 40, height: 40 }],
    { padding: 24, gap: 8 },
  );
  assert.ok(collapsed.width > expanded.width);
  assert.ok(collapsed.height >= expanded.height);
  assert.ok(
    collapsed.width * collapsed.height > expanded.width * expanded.height,
    "收起后的可用面积应明显变大",
  );
  assert.ok(collapsed.width >= 1300, `收起后宽度应接近整块视口，实际 ${collapsed.width}`);
});

test("freeAreas 返回的候选都避开全部浮层", () => {
  const bar: Rect = { x: 360, y: 730, width: 460, height: 44 };
  const areas = freeAreas(VIEWPORT, [MAP, bar], { padding: 24, gap: 8 });
  assert.ok(areas.length > 0);
  for (const area of areas) {
    assert.equal(overlaps(area, MAP), false);
    assert.equal(overlaps(area, bar), false);
  }
  assert.ok(areas[0].width > 0 && areas[0].height > 0);
});

test("fitView 把能装下的内容居中放进可用区", () => {
  const result = fitView(
    VIEWPORT,
    { width: 800, height: 400 },
    [MAP],
    { padding: 24, gap: 8, minZoom: 0.85, maxZoom: 1 },
  );
  assert.equal(result.zoom, 1);
  const placed = {
    x: result.x,
    y: result.y,
    width: 800 * result.zoom,
    height: 400 * result.zoom,
  };
  assert.equal(overlaps(placed, MAP), false);
  assert.ok(
    Math.abs(result.x + placed.width / 2 - (result.area.x + result.area.width / 2)) < 0.01,
  );
  assert.ok(
    Math.abs(result.y + placed.height / 2 - (result.area.y + result.area.height / 2)) < 0.01,
  );
});

test("内容装不下时保留 0.85 可读倍率，不把视口缩成窄条", () => {
  const result = fitView(
    VIEWPORT,
    { width: 3000, height: 2000 },
    [MAP],
    { padding: 24, gap: 8, minZoom: 0.85, maxZoom: 1 },
  );
  assert.equal(result.zoom, 0.85);
  assert.notDeepEqual(result.area, { x: 24, y: 24, width: 1372, height: 752 });
  assert.equal(overlaps(result.area, MAP), false);
});

test("928 宽画布下也优先保证 0.85 可读倍率", () => {
  const result = fitView(
    { width: 928, height: 700 },
    { width: 1500, height: 900 },
    [{ x: 688, y: 520, width: 216, height: 166 }],
    { padding: 24, gap: 8, minZoom: 0.85, maxZoom: 1 },
  );
  assert.equal(result.zoom, 0.85);
  assert.deepEqual(result.area, { x: 24, y: 24, width: 880, height: 488 });
});

test("916x681 画布上把便签放到地图上方，而不是整块视口居中", () => {
  const map = { x: 678, y: 462, width: 215, height: 200 };
  const result = fitView(
    { width: 916, height: 681 },
    { width: 930, height: 579 },
    [map],
    { padding: 24, gap: 8, minZoom: 0.85, maxZoom: 1 },
  );
  assert.equal(result.zoom, 0.85);
  assert.equal(overlaps(result.area, map), false);
  // 便签的世界矩形（220 宽、约 113 高）在 fit 后应整体位于地图上方。
  const note = {
    x: result.x + 592 * result.zoom,
    y: result.y + 382 * result.zoom,
    width: 220 * result.zoom,
    height: 113 * result.zoom,
  };
  assert.ok(note.y + note.height <= map.y - 8 + 0.01, `便签底部 ${note.y + note.height} 应在 ${map.y - 8} 上方`);
});

test("内容不从原点开始时按实际内容框居中，不把画布上方的空白算进去", () => {
  const map = { x: 678, y: 462, width: 215, height: 200 };
  const result = fitView(
    { width: 916, height: 681 },
    // 示例画布：子文件夹在 y=26，文件最低到 y=555；实际内容框高 529。
    { x: 26, y: 26, width: 880, height: 529 },
    [map],
    { padding: 24, gap: 8, minZoom: 0.85, maxZoom: 1 },
  );
  assert.equal(result.zoom, 0.85);
  const top = result.y + 26 * result.zoom;
  assert.ok(top > 0, `内容顶部不能跑出视口，实际 ${top}`);
  assert.ok(top < 30, `内容顶部应贴近上边距，实际 ${top}`);
  const noteBottom = result.y + (382 + 113) * result.zoom;
  assert.ok(noteBottom <= map.y - 8 + 0.01, `便签底部 ${noteBottom} 应在 ${map.y - 8} 上方`);
});

test("revealOffset 对已可见且未被遮挡的目标不产生位移", () => {
  assert.deepEqual(
    revealOffset(
      { x: 100, y: 100, width: 200, height: 100 },
      VIEWPORT,
      [MAP],
      { padding: 18, gap: 8 },
    ),
    { dx: 0, dy: 0 },
  );
});

test("revealOffset 对被地图遮住的目标做最小上移", () => {
  const box = { x: 1200, y: 650, width: 200, height: 120 };
  const offset = revealOffset(box, VIEWPORT, [MAP], { padding: 18, gap: 8 });
  assert.equal(offset.dx, 0);
  assert.ok(offset.dy < 0, `应该向上让开，实际 dy=${offset.dy}`);
  const moved = { ...box, y: box.y + offset.dy };
  assert.ok(moved.y + moved.height <= MAP.y - 8 + 0.01);
});

test("目标越出视口时只夹回 padding 内", () => {
  const offset = revealOffset(
    { x: -50, y: 700, width: 100, height: 50 },
    VIEWPORT,
    [],
    { padding: 18, gap: 8 },
  );
  assert.equal(offset.dx, 68);
  assert.equal(offset.dy, 0);
});

test("空内容仍返回稳定相机，不产生 NaN", () => {
  const result = fitView(VIEWPORT, { width: 0, height: 0 }, [MAP]);
  assert.deepEqual(
    { x: result.x, y: result.y, zoom: result.zoom },
    { x: 0, y: 0, zoom: 1 },
  );
});

test("默认可读下限是 0.5：装不下时按最小倍率溢出，不把内容缩成窄条", () => {
  const result = fitView(
    VIEWPORT,
    { width: 3000, height: 2000 },
    [MAP],
    { padding: 24, gap: 8, maxZoom: 1 },
  );
  assert.equal(result.zoom, 0.5);
});

test("宽松四版本横排（1500x900）在留白 48 的取景里按不低于 0.5 的倍率整体装下", () => {
  const result = fitView(
    VIEWPORT,
    { x: 26, y: 26, width: 1500, height: 900 },
    [MAP],
    { padding: 48, gap: 10, minZoom: 0.5, maxZoom: 1 },
  );
  assert.ok(result.zoom >= 0.5, `倍率 ${result.zoom} 不应低于 0.5`);
  assert.ok(result.zoom <= 1, `倍率 ${result.zoom} 不应超过 1`);
  const placed = {
    x: result.x + 26 * result.zoom,
    y: result.y + 26 * result.zoom,
    width: 1500 * result.zoom,
    height: 900 * result.zoom,
  };
  assert.ok(
    placed.width <= result.area.width + 0.01,
    `内容宽 ${placed.width} 应装进可用区 ${result.area.width}`,
  );
  assert.ok(
    placed.height <= result.area.height + 0.01,
    `内容高 ${placed.height} 应装进可用区 ${result.area.height}`,
  );
});

test("L 形内容用整视口 fit：右下空角没有节点时不为地图牺牲倍率", () => {
  const bbox = { x: 26, y: 26, width: 1344, height: 752 };
  // 实际节点是 L 形：左列 + 顶部横条，右下角（地图处）没有节点。
  const shapes = [
    { x: 26, y: 26, width: 600, height: 752 },
    { x: 26, y: 26, width: 1344, height: 300 },
  ];
  const result = fitView(VIEWPORT, bbox, [MAP], {
    padding: 48,
    gap: 10,
    minZoom: 0.5,
    maxZoom: 1,
    shapes,
  });
  // 整视口候选 ≈ min(1324/1344, 704/752) ≈ 0.936，明显好于按 bbox 避让的保守值。
  assert.ok(result.zoom > 0.9, `L 形应拿到接近全视口的倍率，实际 ${result.zoom}`);
  assert.deepEqual(result.area, { x: 48, y: 48, width: 1324, height: 704 });
  for (const shape of shapes) {
    const rect = {
      x: result.x + shape.x * result.zoom,
      y: result.y + shape.y * result.zoom,
      width: shape.width * result.zoom,
      height: shape.height * result.zoom,
    };
    assert.equal(overlaps(rect, MAP), false, "任何节点形状都不得压到地图");
  }
});

test("形状真的盖住地图时回退自由区路径，与无 shapes 结果一致", () => {
  const bbox = { x: 26, y: 26, width: 1344, height: 752 };
  const covering = [
    { x: 26, y: 26, width: 600, height: 752 },
    { x: 26, y: 26, width: 1344, height: 300 },
    { x: 1150, y: 600, width: 240, height: 170 },
  ];
  const options = { padding: 48, gap: 10, minZoom: 0.5, maxZoom: 1 };
  const withShapes = fitView(VIEWPORT, bbox, [MAP], { ...options, shapes: covering });
  const fallback = fitView(VIEWPORT, bbox, [MAP], options);
  assert.equal(withShapes.zoom, fallback.zoom);
  assert.deepEqual(withShapes.area, fallback.area);
});
