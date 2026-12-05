/**
 * 中栏头部：面包屑、当前目录标题与统计、返回上一级、画布/列表切换。
 */
import { Fragment } from "react";
import { ChevronIcon } from "@/components/icons";
import { folderName, folderSummary, folderTrail, folders } from "@/lib/sample";
import { useWorkspace } from "@/store/workspace";

export function CenterHead() {
  const data = useWorkspace((state) => state.data);
  const folder = useWorkspace((state) => state.folder);
  const view = useWorkspace((state) => state.view);
  const openFolder = useWorkspace((state) => state.openFolder);
  const goUp = useWorkspace((state) => state.goUp);
  const setView = useWorkspace((state) => state.setView);
  const refreshWorkspace = useWorkspace((state) => state.refreshWorkspace);
  const busy = useWorkspace((state) => state.busy);

  const trail = folderTrail(folder);
  const hasParent = Boolean(folders[folder]?.parent);
  const summary = folderSummary(folder, data.files);

  return (
    <div className="c-head">
      <nav className="crumb" aria-label="目录路径">
        {trail.slice(0, -1).map((part) => (
          <Fragment key={part}>
            <button type="button" onClick={() => openFolder(part)}>
              {folderName(part)}
            </button>
            <ChevronIcon />
          </Fragment>
        ))}
        <span aria-current="location">
          {folder === "root" ? "工作区" : folderName(folder)}
        </span>
      </nav>

      <div className="c-row">
        <div>
          <h1 className="page-title" tabIndex={-1}>
            {folderName(folder)}
          </h1>
          <p className="page-sub">{summary}</p>
        </div>

        <div className="c-actions">
          {hasParent && (
            <button type="button" className="tool-btn" onClick={goUp}>
              上一级
            </button>
          )}
          {view === "list" && (
            <button
              type="button"
              className="tool-btn"
              disabled={busy}
              onClick={() => void refreshWorkspace()}
              title="重新扫描项目目录，校正新增与删除的文件"
            >
              {busy ? "刷新中…" : "刷新"}
            </button>
          )}
          <div className="seg" role="group" aria-label="工作区视图">
            <button
              type="button"
              className="seg-btn"
              aria-pressed={view === "graph"}
              onClick={() => setView("graph")}
            >
              项目画布
            </button>
            <button
              type="button"
              className="seg-btn"
              aria-pressed={view === "list"}
              onClick={() => setView("list")}
            >
              文件列表
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
