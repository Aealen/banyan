/**
 * 连线层（原型 `drawEdges` + `curve`）。
 *
 * - 关系统一取自 `allRelations(data)`：两端节点都在当前画布上的关系始终渲染；
 *   选中节点只决定 hot 高亮，选中关系只决定 picked（selected/aria-pressed）；
 * - 版本边：同一 route 内为实线，跨 route 分叉为暖色半透明；
 * - 每条边由一条不可见的宽命中路径承接指针，交互组可 Tab 聚焦，
 *   Enter/Space 选中关系；视觉路径本身不接收指针。
 *
 * 路径由 `edgeRouting` 计算：默认从卡片边缘端口出发的柔和贝塞尔，会穿
 * 第三方卡片（含文件夹）时改走圆角折线绕行；同一个 world 坐标系，不做
 * 屏幕换算。路径只随几何（relations/boxes/obstacles）重算，选中态只影响
 * 样式。
 */
import { memo, useMemo } from "react";
import { allRelations, relationKey, sameRelation } from "@/lib/relations";
import type { RelationSelection, ResolvedRelation } from "@/lib/relations";
import { routeRelations } from "./edgeRouting";
import { nameFor } from "@/lib/workspace";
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
  selectedRelation: RelationSelection | null;
  onSelect: (selection: RelationSelection) => void;
  /** 避障全集（含文件夹卡片）；缺省时按 boxes 自身避障。 */
  obstacles?: EdgeBox[];
}

type RelationType = ResolvedRelation["type"];

const RELATION_TYPE_LABEL: Record<RelationType, string> = {
  revision: "修订关系",
  fork: "分叉关系",
  reference: "参考资料关系",
  note: "便签关联",
};

/** 关系可见性只由端点是否在当前画布决定；选中态只影响样式。 */
export const EdgeLayer = memo(function EdgeLayer({
  boxes,
  data,
  selected,
  selectedRelation,
  onSelect,
  obstacles,
}: EdgeLayerProps) {
  const relations = useMemo(() => allRelations(data), [data]);

  // 路径只随几何变化重算：selected/selectedRelation 不在依赖里。
  const paths = useMemo(
    () => routeRelations(relations, boxes, obstacles),
    [relations, boxes, obstacles],
  );

  const byId = new Map(boxes.map((box) => [box.id, box]));

  return (
    <svg className="edges" role="group" aria-label="关系连线">
      {relations.map((relation) => {
        const a = byId.get(relation.from);
        const b = byId.get(relation.to);
        if (!a || !b) return null;

        const key = relationKey(relation);
        const d = paths.get(key);
        if (!d) return null;
        const picked = selectedRelation
          ? sameRelation(relation, selectedRelation)
          : false;
        const hot = selected === relation.from || selected === relation.to;
        const selection: RelationSelection = {
          kind: relation.kind,
          from: relation.from,
          to: relation.to,
        };
        const fromName = nameFor(data, relation.from);
        const toName = nameFor(data, relation.to);

        return (
          <g
            key={key}
            className={`edge-group ${relation.type}${picked ? " selected" : ""}`}
            role="button"
            tabIndex={0}
            aria-label={`${RELATION_TYPE_LABEL[relation.type]}：${fromName} → ${toName}`}
            aria-pressed={picked}
            data-from={relation.from}
            data-to={relation.to}
            data-relation-kind={relation.type}
            data-relation-key={key}
            onPointerDown={(event) => {
              if (!event.isPrimary || event.button !== 0) return;
              event.stopPropagation();
            }}
            onClick={(event) => {
              event.stopPropagation();
              onSelect(selection);
            }}
            onDoubleClick={(event) => {
              event.stopPropagation();
            }}
            onKeyDown={(event) => {
              if (event.key !== "Enter" && event.key !== " ") return;
              event.preventDefault();
              event.stopPropagation();
              onSelect(selection);
            }}
          >
            {/* 宽命中层：只让这条 stroke 接收指针，不铺满 world。 */}
            <path className="ep-hit" d={d} aria-hidden="true" />
            <path className={`ep-halo ${relation.type}`} d={d} aria-hidden="true" />
            <path
              className={`ep ${relation.type}${hot ? " hot" : ""}`}
              data-from={relation.from}
              data-to={relation.to}
              data-relation-kind={relation.type}
              data-relation-key={key}
              d={d}
              aria-hidden="true"
            />
          </g>
        );
      })}
    </svg>
  );
});
