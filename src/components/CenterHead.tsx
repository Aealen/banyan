/**
 * 中栏头部：面包屑、当前目录标题与统计、返回上一级、画布/列表切换。
 * 画布视图下再挂一行工具操作（放入文件、便签、撤销、刷新）；
 * 列表视图只保留顶部刷新，不渲染画布专属按钮。
 */
import { Fragment } from "react";
import { ChevronLeft, List, Map, RefreshCw } from "lucide-react";
import { ChevronIcon } from "@/components/icons";
import { Toolbar } from "@/components/Toolbar";
import { folderName, folderSummary, folderTrail, folders } from "@/lib/sample";
import { shortcutAria, shortcutTitle } from "@/features/shortcuts/shortcuts";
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
      <div className="c-row">
        <div className="c-copy">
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

          <div className="c-titleline">
            <h1 className="page-title" tabIndex={-1}>
              {folderName(folder)}
            </h1>
            <p className="page-sub">{summary}</p>
          </div>
        </div>

        <div className="c-actions">
          {hasParent && (
            <button
              type="button"
              className="tool-btn"
              title={shortcutTitle("go-up", "返回上一级目录")}
              aria-keyshortcuts={shortcutAria("go-up")}
              onClick={goUp}
            >
              <ChevronLeft size={15} strokeWidth={1.8} aria-hidden="true" />
              上一级
            </button>
          )}
          {view === "list" && (
            <button
              type="button"
              className="icon-btn"
              disabled={busy}
              aria-label={busy ? "正在刷新目录" : "刷新目录"}
              title="重新扫描项目目录，校正新增与删除的文件"
              onClick={() => void refreshWorkspace()}
            >
              <RefreshCw
                size={15}
                strokeWidth={1.8}
                aria-hidden="true"
                className={busy ? "is-spinning" : undefined}
              />
            </button>
          )}
          <div className="seg" role="group" aria-label="工作区视图">
            <button
              type="button"
              className="seg-btn"
              aria-pressed={view === "graph"}
              title={shortcutTitle("show-graph", "切换到画布视图")}
              aria-keyshortcuts={shortcutAria("show-graph")}
              onClick={() => setView("graph")}
            >
              <Map size={14} strokeWidth={1.7} aria-hidden="true" />
              画布
            </button>
            <button
              type="button"
              className="seg-btn"
              aria-pressed={view === "list"}
              title={shortcutTitle("show-list", "切换到列表视图")}
              aria-keyshortcuts={shortcutAria("show-list")}
              onClick={() => setView("list")}
            >
              <List size={14} strokeWidth={1.7} aria-hidden="true" />
              列表
            </button>
          </div>
        </div>
      </div>

      {view === "graph" && <Toolbar />}
    </div>
  );
}
