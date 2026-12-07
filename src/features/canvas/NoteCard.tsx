/**
 * 便签卡片。便签是独立节点，可以关联一份文件；
 * 关联边只在选中便签或其目标文件时出现（见 EdgeLayer）。
 */
import { memo } from "react";
import { Link2 } from "lucide-react";
import { NoteIcon } from "@/components/icons";
import type { Point } from "@/lib/workspace";

export interface NoteCardProps {
  id: string;
  point: Point;
  text: string;
  /** 关联的文件名；没有关联时为 null，卡片上不显示这一行。 */
  targetName?: string | null;
  selected: boolean;
}

export const NoteCard = memo(function NoteCard({
  id,
  point,
  text,
  targetName,
  selected,
}: NoteCardProps) {
  return (
    <button
      type="button"
      className={`node note-card${selected ? " sel" : ""}`}
      data-id={id}
      aria-pressed={selected}
      aria-label={
        targetName ? `便签：${text}（关联 ${targetName}）` : `便签：${text}`
      }
      style={{ left: point.x, top: point.y }}
    >
      <span className="note-label">
        <NoteIcon />
        便签
      </span>
      <span className="note-text">{text}</span>
      {targetName && (
        <span className="note-target" title={targetName}>
          <Link2 size={12} strokeWidth={1.8} aria-hidden="true" />
          <span className="note-target-name">{targetName}</span>
        </span>
      )}
    </button>
  );
});
