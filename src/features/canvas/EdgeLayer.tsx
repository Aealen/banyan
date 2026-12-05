/**
 * 连线层（原型 `drawEdges` + `curve`）。
 *
 * - 版本边：`versions[id].source → id`；同一 route 内为实线，跨 route 分叉为暖色半透明；
 * - 参考资料边：仅当选中项参与时出现，虚线；
 * - 便签关联边：同样只在涉及选中项时出现，走虚线样式；
 * - 与选中项相关的边加 `hot` 高亮。
 *
 * 路径用卡片中心之间的三次贝塞尔；同一个 world 坐标系，不做屏幕换算。
 */
import { memo } from "react";
import type { WorkspaceData } from "@/lib/workspace";

export interface EdgeBox {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface EdgeLayerProps {
  boxes: EdgeBox[];
  data: WorkspaceData;
  selected: string | null;
}

type EdgeKind = "revision" | "fork" | "reference";

/** 原型 curve：水平方向距离更远时从左右边出发，否则从上下边出发。 */
function curve(a: EdgeBox, b: EdgeBox): string {
  const ax = a.x + a.width / 2;
  const ay = a.y + a.height / 2;
  const bx = b.x + b.width / 2;
  const by = b.y + b.height / 2;

  if (Math.abs(bx - ax) >= Math.abs(by - ay)) {
    const dir = bx >= ax ? 1 : -1;
    const start = ax + (dir * a.width) / 2;
    const end = bx - (dir * b.width) / 2;
    const bend = Math.max(12, Math.abs(end - start) * 0.54);
    return `M${start} ${ay} C${start + dir * bend} ${ay} ${end - dir * bend} ${by} ${end} ${by}`;
  }

  const dir = by >= ay ? 1 : -1;
  const start = ay + (dir * a.height) / 2;
  const end = by - (dir * b.height) / 2;
  const bend = Math.max(12, Math.abs(end - start) * 0.54);
  return `M${ax} ${start} C${ax} ${start + dir * bend} ${bx} ${end - dir * bend} ${bx} ${end}`;
}

export const EdgeLayer = memo(function EdgeLayer({
  boxes,
  data,
  selected,
}: EdgeLayerProps) {
  const byId = new Map(boxes.map((box) => [box.id, box]));
  const edges: { from: string; to: string; kind: EdgeKind }[] = [];
  // 便签目标与手工引用可能指向同一对节点：按 kind+端点去重，避免重复 key。
  const seen = new Set<string>();
  const pushEdge = (from: string, to: string, kind: EdgeKind) => {
    // 同一 route 内是修订（实线），跨 route 是分叉（暖色半透明）。
    const key = `${kind}:${from}:${to}`;
    if (seen.has(key)) return;
    seen.add(key);
    edges.push({ from, to, kind });
  };

  for (const [id, version] of Object.entries(data.versions)) {
    if (!version.source) continue;
    const source = data.versions[version.source];
    pushEdge(
      version.source,
      id,
      source && source.route === version.route ? "revision" : "fork",
    );
  }

  for (const reference of data.references) {
    if (reference.from === selected || reference.to === selected) {
      pushEdge(reference.from, reference.to, "reference");
    }
  }

  for (const [id, note] of Object.entries(data.notes)) {
    if (note.target && (id === selected || note.target === selected)) {
      pushEdge(id, note.target, "reference");
    }
  }

  return (
    <svg className="edges" aria-hidden="true">
      {edges.map(({ from, to, kind }) => {
        const a = byId.get(from);
        const b = byId.get(to);
        if (!a || !b) return null;
        const hot = selected === from || selected === to ? " hot" : "";
        return (
          <path
            key={`${kind}:${from}:${to}`}
            className={`ep ${kind}${hot}`}
            data-from={from}
            data-to={to}
            d={curve(a, b)}
          />
        );
      })}
    </svg>
  );
});
