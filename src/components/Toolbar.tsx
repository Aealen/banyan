/**
 * 画布工具行：放入文件、添加便签、撤销与刷新。
 * 与 CenterHead 合并为一个头部，不再单独占一条分割横线。
 */
import { FilePlus2, LayoutDashboard, Redo2, RefreshCw, StickyNote, Undo2 } from "lucide-react";
import { childrenOf, folders } from "@/lib/sample";
import { shortcutAria, shortcutTitle } from "@/features/shortcuts/shortcuts";
import { useWorkspace } from "@/store/workspace";

export function Toolbar() {
  const undoStack = useWorkspace((state) => state.undo);
  const undoLast = useWorkspace((state) => state.undoLast);
  const redoStack = useWorkspace((state) => state.redo);
  const redoLast = useWorkspace((state) => state.redoLast);
  const openNoteDialog = useWorkspace((state) => state.openNoteDialog);
  const openPlaceDialog = useWorkspace((state) => state.openPlaceDialog);
  const requestBoardLayout = useWorkspace((state) => state.requestBoardLayout);
  const refreshWorkspace = useWorkspace((state) => state.refreshWorkspace);
  const busy = useWorkspace((state) => state.busy);

  // 目录树是模块级可变对象，接入真实目录后要随 data 变化重新计算提示。
  const hints = useWorkspace((state) => {
    const parts: string[] = [];
    if (folders[state.folder]?.parent) parts.push("滚轮缩小可返回上一级");
    if (childrenOf(state.folder).length) parts.push("指向文件夹，向上滚动可进入");
    return parts.join(" · ");
  });

  return (
    <div
      className="board-tools"
      role="group"
      aria-label="画布操作"
      aria-describedby={hints ? "board-gesture-hint" : undefined}
    >
      <div className="board-tools-main">
        <button
          type="button"
          className="tool-btn primary"
          onClick={() => openPlaceDialog()}
        >
          <FilePlus2 size={15} strokeWidth={1.8} aria-hidden="true" />
          放入文件
        </button>
        <button
          type="button"
          className="tool-btn"
          aria-label="添加便签"
          title={shortcutTitle("new-note", "添加便签")}
          aria-keyshortcuts={shortcutAria("new-note")}
          onClick={() => openNoteDialog()}
        >
          <StickyNote size={15} strokeWidth={1.8} aria-hidden="true" />
          添加便签
        </button>
        <button
          type="button"
          className="tool-btn"
          aria-label="整理本层布局"
          title="按版本方案与关系重新排布本层卡片，可撤销"
          onClick={requestBoardLayout}
        >
          <LayoutDashboard size={15} strokeWidth={1.8} aria-hidden="true" />
          整理布局
        </button>
      </div>

      <div className="board-tools-end">
        {hints && (
          <span id="board-gesture-hint" className="board-hint sr-only">
            {hints}
          </span>
        )}
        <button
          type="button"
          className="icon-btn"
          aria-label="撤销上一步"
          title={shortcutTitle("undo", "撤销上一步")}
          aria-keyshortcuts={shortcutAria("undo")}
          disabled={undoStack.length === 0 || busy}
          onClick={undoLast}
        >
          <Undo2 size={15} strokeWidth={1.8} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label="重做"
          title={shortcutTitle("redo", "重做")}
          aria-keyshortcuts={shortcutAria("redo")}
          disabled={redoStack.length === 0 || busy}
          onClick={redoLast}
        >
          <Redo2 size={15} strokeWidth={1.8} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label={busy ? "正在刷新目录" : "刷新目录"}
          title="重新扫描项目目录，校正新增与删除的文件"
          disabled={busy}
          onClick={() => void refreshWorkspace()}
        >
          <RefreshCw
            size={15}
            strokeWidth={1.8}
            aria-hidden="true"
            className={busy ? "is-spinning" : undefined}
          />
        </button>
      </div>
    </div>
  );
}
