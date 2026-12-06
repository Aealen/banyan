/**
 * 未放入画布文件的提示条。
 *
 * 进入目录时 store 会自动铺开直属文件；单层超过 AUTO_PLACE_LIMIT 时不自动放入，
 * 而是浮在画布底部提示用户。用户移出过的不计入（`unplacedFiles` 已排除）。
 * 窄屏只保留短文案与「全部放入」，样式见 canvas.css。
 */
import { AUTO_PLACE_LIMIT, filesOf, unplacedFiles } from "@/lib/workspace";
import { useWorkspace } from "@/store/workspace";

export function UnplacedBar() {
  const folder = useWorkspace((state) => state.folder);
  const data = useWorkspace((state) => state.data);
  const view = useWorkspace((state) => state.view);
  const placeAll = useWorkspace((state) => state.placeAllInFolder);
  const openPlaceDialog = useWorkspace((state) => state.openPlaceDialog);

  if (view !== "graph") return null;

  const count = unplacedFiles(data, folder).length;
  if (count === 0) return null;

  // 超过上限时不自动放入，文案说明原因；N 取直属文件数，与「超过 30 个」的口径一致。
  const direct = filesOf(data, folder).length;
  const text =
    direct > AUTO_PLACE_LIMIT
      ? `本层有 ${direct} 个文件，超过 ${AUTO_PLACE_LIMIT} 个未自动放入画布`
      : `本层还有 ${count} 个文件未放入画布`;

  return (
    <div
      className="unplaced-bar"
      role="status"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <span className="unplaced-text">{text}</span>
      <span className="unplaced-short">{count} 个文件未放入</span>
      <span className="unplaced-actions">
        <button type="button" className="action-btn primary" onClick={placeAll}>
          全部放入
        </button>
        <button type="button" className="action-btn" onClick={openPlaceDialog}>
          挑选…
        </button>
      </span>
    </div>
  );
}
