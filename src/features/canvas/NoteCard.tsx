/**
 * 便签卡片（原型 `.note-card`）。便签是独立节点，可以关联一份文件；
 * 关联边只在选中便签或其目标文件时出现（见 EdgeLayer）。
 */
import { memo } from "react";
import { NoteIcon } from "@/components/icons";
import type { Point } from "@/lib/workspace";

export interface NoteCardProps {
  id: string;
  point: Point;
  text: string;
  selected: boolean;
}

export const NoteCard = memo(function NoteCard({
  id,
  point,
  text,
  selected,
}: NoteCardProps) {
  return (
    <button
      type="button"
      className={`node note-card${selected ? " sel" : ""}`}
      data-id={id}
      aria-pressed={selected}
      aria-label={`便签：${text}`}
      style={{ left: point.x, top: point.y }}
    >
      <span className="note-label">
        <NoteIcon />
        便签
      </span>
      <span className="note-text">{text}</span>
    </button>
  );
});
