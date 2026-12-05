/**
 * 画布工具条。
 * 「放入文件」「添加便签」与撤销栈均已接入。
 */
import { childrenOf, folders } from "@/lib/sample";
import { useWorkspace } from "@/store/workspace";

export function Toolbar() {
  const undoStack = useWorkspace((state) => state.undo);
  const undoLast = useWorkspace((state) => state.undoLast);
  const openNoteDialog = useWorkspace((state) => state.openNoteDialog);
  const openPlaceDialog = useWorkspace((state) => state.openPlaceDialog);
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
    <div className="board-tools" role="group" aria-label="画布操作">
      <button
        type="button"
        className="tool-btn primary"
        onClick={() => openPlaceDialog()}
      >
        放入文件
      </button>
      <button
        type="button"
        className="tool-btn"
        onClick={() => openNoteDialog()}
      >
        添加便签
      </button>
      <button
        type="button"
        className="tool-btn"
        disabled={undoStack.length === 0}
        onClick={undoLast}
      >
        撤销
      </button>
      <button
        type="button"
        className="tool-btn"
        disabled={busy}
        onClick={() => void refreshWorkspace()}
        title="重新扫描项目目录，校正新增与删除的文件"
      >
        {busy ? "刷新中…" : "刷新"}
      </button>
      <span className="board-hint">{hints}</span>
    </div>
  );
}
