/// <reference types="node" />
/**
 * 连线层关系可见性回归测试。
 *
 * 规则：当前画布 boxes 两端都存在的所有关系都持续渲染；选中节点只影响 hot
 * 高亮，选中关系只影响 picked（selected/aria-pressed）状态，都不影响可见性。
 *
 * 组件为纯展示，用 ReactDOMServer.renderToStaticMarkup 做静态渲染，不依赖
 * jsdom，也不触发 effect。运行方式（先把测试与业务模块打包成临时 CommonJS）：
 *   esbuild src/features/canvas/EdgeLayer.test.tsx --bundle --platform=node \
 *     --format=cjs --jsx=automatic --alias:@=src --outfile=<临时目录>/EdgeLayer.test.cjs
 *   node --test <临时目录>/EdgeLayer.test.cjs
 */
import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { EdgeLayer, type EdgeBox } from "./EdgeLayer.tsx";
import type { RelationSelection } from "@/lib/relations";
import type { WorkspaceData } from "@/lib/workspace";

const BOXES: EdgeBox[] = [
  { id: "v1", x: 0, y: 0, width: 120, height: 40 },
  { id: "v2", x: 200, y: 0, width: 120, height: 40 },
  { id: "v3", x: 0, y: 120, width: 120, height: 40 },
  { id: "a.docx", x: 400, y: 0, width: 120, height: 40 },
  { id: "b.docx", x: 600, y: 0, width: 120, height: 40 },
  { id: "n1", x: 400, y: 120, width: 120, height: 40 },
];

const NOTE: RelationSelection = { kind: "note", from: "n1", to: "b.docx" };
const REFERENCE: RelationSelection = {
  kind: "reference",
  from: "a.docx",
  to: "b.docx",
};

/** 最小工作区：版本修订（v1→v2）、分叉（v1→v3）、参考资料、便签关联各一条。 */
function fixture(): WorkspaceData {
  return {
    files: [
      { id: "a.docx", dir: "root", name: "a.docx", type: "docx", size: "1 KB", modified: "—" },
      { id: "b.docx", dir: "root", name: "b.docx", type: "docx", size: "1 KB", modified: "—" },
    ],
    boards: {},
    folderBoards: {},
    versions: {
      v1: { route: "r1", number: 1, source: null, title: "初稿", summary: "初始版本" },
      v2: { route: "r1", number: 2, source: "v1", title: "修订版", summary: "补充了测算" },
      v3: { route: "r2", number: 1, source: "v1", title: "备选首版", summary: "另开方案" },
    },
    routes: {
      r1: { name: "主方案", family: "a.docx" },
      r2: { name: "备选方案", family: "a.docx", fork: true },
    },
    notes: {
      n1: {
        text: "便签",
        target: "b.docx",
        dir: "root",
        relationDescription: "关联说明",
      },
    },
    marks: {},
    adopted: {},
    references: [
      { from: "a.docx", to: "b.docx", description: "参考说明" },
      // 端点 ghost 不在 boxes 上：不应画线。
      { from: "ghost", to: "a.docx" },
    ],
    missing: [],
    dismissed: [],
  };
}

interface RenderedGroup {
  key: string;
  kind: string;
  from: string;
  to: string;
  selected: boolean;
  pressed: boolean;
}

function render(
  selected: string | null,
  selectedRelation: RelationSelection | null,
): string {
  return renderToStaticMarkup(
    <EdgeLayer
      boxes={BOXES}
      data={fixture()}
      selected={selected}
      selectedRelation={selectedRelation}
      onSelect={() => {}}
    />,
  );
}

/** 从静态标记中取出所有关系组（edge-group）及其选中态。 */
function groupsOf(markup: string): RenderedGroup[] {
  const tags = markup.match(/<g [^>]*class="edge-group [^"]*"[^>]*>/g) ?? [];
  return tags.map((tag) => {
    const attribute = (name: string) =>
      new RegExp(`${name}="([^"]*)"`).exec(tag)?.[1] ?? "";
    const className = attribute("class");
    const tokens = className.split(" ");
    return {
      key: attribute("data-relation-key"),
      kind:
        tokens.find(
          (token) => token !== "edge-group" && token !== "selected",
        ) ?? "",
      from: attribute("data-from"),
      to: attribute("data-to"),
      selected: tokens.includes("selected"),
      pressed: attribute("aria-pressed") === "true",
    };
  });
}

function keys(groups: RenderedGroup[]): string[] {
  return groups.map((group) => group.key).sort();
}

function countByKind(groups: RenderedGroup[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const group of groups) {
    counts[group.kind] = (counts[group.kind] ?? 0) + 1;
  }
  return counts;
}

test("未选中任何节点或关系时，四类关系全部持续渲染", () => {
  const groups = groupsOf(render(null, null));
  assert.equal(groups.length, 4);
  assert.deepEqual(countByKind(groups), {
    revision: 1,
    fork: 1,
    reference: 1,
    note: 1,
  });
  assert.deepEqual(
    new Set(groups.map((group) => group.kind)),
    new Set(["revision", "fork", "reference", "note"]),
  );
});

test("选中关系前后身份集合不变，只有对应一条的选中态改变", () => {
  const baseline = groupsOf(render(null, null));

  for (const selection of [NOTE, REFERENCE]) {
    const active = groupsOf(render(null, selection));
    assert.deepEqual(keys(active), keys(baseline));
    assert.equal(active.length, 4);

    const picked = active.filter((group) => group.selected);
    assert.equal(picked.length, 1);
    assert.equal(picked[0].kind, selection.kind);
    assert.equal(picked[0].from, selection.from);
    assert.equal(picked[0].to, selection.to);
    assert.equal(picked[0].pressed, true);

    for (const group of active) {
      if (group === picked[0]) continue;
      assert.equal(group.selected, false);
      assert.equal(group.pressed, false);
    }

    // 取消关系选择后回到基线，仅选中态恢复。
    const cleared = groupsOf(render(null, null));
    assert.deepEqual(keys(cleared), keys(baseline));
    assert.equal(cleared.some((group) => group.selected || group.pressed), false);
  }
});

test("选中节点只改变 hot 高亮，不改变关系可见性", () => {
  const baseline = groupsOf(render(null, null));

  for (const node of ["a.docx", "b.docx", "n1", "v1", "v2"]) {
    const groups = groupsOf(render(node, null));
    assert.deepEqual(keys(groups), keys(baseline));
    assert.equal(groups.length, 4);
  }
});

test("端点不在当前画布 boxes 上的关系不画", () => {
  const groups = groupsOf(render(null, null));
  assert.equal(groups.length, 4);
  assert.equal(groups.some((group) => group.from === "ghost"), false);
  assert.equal(groups.some((group) => group.key.includes("ghost")), false);
});

test("版本关系计数不受选中状态影响", () => {
  const states: Array<[string | null, RelationSelection | null]> = [
    [null, null],
    [null, NOTE],
    [null, REFERENCE],
    ["v1", null],
  ];
  for (const [selected, selectedRelation] of states) {
    const counts = countByKind(groupsOf(render(selected, selectedRelation)));
    assert.equal(counts.revision, 1);
    assert.equal(counts.fork, 1);
  }
});

test("传入 obstacles 避障全集时四类关系仍全部渲染，路径避开文件夹", () => {
  // 文件夹放在 n1→b.docx 的直连走廊上（不与任何卡片重叠）。
  const folderObstacles: EdgeBox[] = [
    { id: "folder:x", x: 544, y: 48, width: 190, height: 112 },
  ];
  const withObstacles = renderToStaticMarkup(
    <EdgeLayer
      boxes={BOXES}
      obstacles={[...BOXES, ...folderObstacles]}
      data={fixture()}
      selected={null}
      selectedRelation={null}
      onSelect={() => {}}
    />,
  );
  const groups = groupsOf(withObstacles);
  assert.equal(groups.length, 4);

  const ds = (markup: string) =>
    (markup.match(/ d="([^"]*)"/g) ?? []).map((attr) => attr.slice(3, -1));
  for (const d of ds(withObstacles)) {
    assert.equal(/NaN|Infinity/.test(d), false, `路径含非有限值：${d}`);
  }
  // 同一几何在无 obstacles 时直连；传入后至少一条路径改道。
  const before = ds(render(null, null));
  const after = ds(withObstacles);
  assert.equal(after.length, before.length);
  assert.equal(
    after.some((d, i) => d !== before[i]),
    true,
    "obstacles 应影响至少一条路径",
  );
});
