/**
 * 子文件夹卡片（原型 `renderFolderTiles`）。
 *
 * 只负责呈现：位置来自 `data.folderBoards[folder][id]`，返回父级时加
 * `return-point` 高亮。拖动、进入由 CanvasView 的事件委托处理。
 */
import { memo } from "react";
import { ChevronIcon, FolderIcon } from "@/components/icons";
import type { Point } from "@/lib/workspace";

export interface FolderTileProps {
  id: string;
  name: string;
  point: Point;
  /** 该文件夹里的文件数（决定预览纸张与 +N）。 */
  fileCount: number;
  /** 该文件夹的子文件夹数（用于摘要）。 */
  childCount: number;
  /** 是否是从这里返回父级后要强调的返回点。 */
  returning: boolean;
}

export const FolderTile = memo(function FolderTile({
  id,
  name,
  point,
  fileCount,
  childCount,
  returning,
}: FolderTileProps) {
  const papers = Math.min(3, fileCount);
  return (
    <button
      type="button"
      className={`folder-card${returning ? " return-point" : ""}`}
      data-folder={id}
      style={{ left: point.x, top: point.y }}
      title={`进入${name}，也可指向文件夹向上滚动`}
      aria-description={returning ? "刚离开的文件夹" : undefined}
    >
      <span className="folder-head">
        <span className="folder-icon">
          <FolderIcon />
        </span>
        <span className="tn" title={name}>
          {name}
        </span>
      </span>
      {fileCount > 0 ? (
        <span className="folder-preview" aria-hidden="true">
          {Array.from({ length: papers }, (_, index) => (
            <span className="paper" key={index} />
          ))}
          {fileCount > 3 && <span className="more">+{fileCount - 3}</span>}
        </span>
      ) : (
        <span className="folder-preview">
          <span className="empty">空文件夹</span>
        </span>
      )}
      <span className="folder-foot">
        <span>
          {childCount} 个文件夹 · {fileCount} 个文件
        </span>
        <ChevronIcon />
      </span>
    </button>
  );
});
