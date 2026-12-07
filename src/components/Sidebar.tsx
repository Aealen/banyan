/**
 * 左侧目录树。
 * - 顶部展示当前工作区、路径与打开入口；
 * - 递归渲染到任意层级，文件夹行进入目录，箭头只负责展开/收起；
 * - 文件行可拖拽（dataTransfer 类型与原型一致），已在当前画布的文件带圆点；
 * - 底部用状态点与短文案说明文件数与磁盘监听。
 */
import { FolderOpen } from "lucide-react";
import { ChevronIcon, FileIcon, FolderIcon } from "@/components/icons";
import { childrenOf, folderName, folders } from "@/lib/sample";
import { FILE_DRAG_TYPE, filesOf } from "@/lib/workspace";
import { shortcutAria, shortcutTitle } from "@/features/shortcuts/shortcuts";
import { useWorkspace } from "@/store/workspace";

function FolderBranch({ id }: { id: string }) {
  const data = useWorkspace((state) => state.data);
  const current = useWorkspace((state) => state.folder);
  const selected = useWorkspace((state) => state.selected);
  const expanded = useWorkspace((state) => state.expanded.includes(id));
  const toggleExpanded = useWorkspace((state) => state.toggleExpanded);
  const openFolder = useWorkspace((state) => state.openFolder);
  const showItem = useWorkspace((state) => state.showItem);
  const setView = useWorkspace((state) => state.setView);

  const name = folderName(id);
  const children = childrenOf(id);
  const files = filesOf(data, id);
  const hasEntries = children.length + files.length > 0;
  const onBoard = (fileId: string) => Boolean(data.boards[current]?.[fileId]);

  return (
    <li>
      <div className="tree-row">
        {hasEntries ? (
          <button
            type="button"
            className="tree-toggle"
            aria-controls={`tree-${id}`}
            aria-expanded={expanded}
            aria-label={`${expanded ? "收起" : "展开"}${name}`}
            onClick={() => toggleExpanded(id)}
          >
            <ChevronIcon />
          </button>
        ) : (
          <span className="tree-toggle" aria-hidden="true" />
        )}
        <button
          type="button"
          className="tree-folder"
          data-folder={id}
          title={name}
          aria-current={id === current ? "location" : undefined}
          onClick={() => openFolder(id)}
        >
          <FolderIcon />
          <span className="tn">{name}</span>
        </button>
      </div>

      {hasEntries && (
        <ul id={`tree-${id}`} hidden={!expanded}>
          {children.map((child) => (
            <FolderBranch key={child} id={child} />
          ))}
          {files.map((file) => {
            const isSelected = selected === file.id;
            const isOnBoard = onBoard(file.id);
            return (
              <li key={file.id}>
                <button
                  type="button"
                  className={`tr${isSelected ? " sel" : ""}`}
                  draggable
                  data-file={file.id}
                  title={`${file.name}${isOnBoard ? " · 已在当前画布" : ""}`}
                  aria-current={isSelected ? "true" : undefined}
                  onClick={() => showItem(file.id)}
                  onDragStart={(event) => {
                    event.dataTransfer.setData(FILE_DRAG_TYPE, file.id);
                    event.dataTransfer.effectAllowed = "copy";
                    // 列表视图下拖文件：先切到画布，才有的放（原型同款行为）。
                    if (useWorkspace.getState().view !== "graph") setView("graph");
                  }}
                >
                  <FileIcon type={file.type} />
                  <span className="tn">{file.name}</span>
                  {isOnBoard && (
                    <span className="on-board" role="img" aria-label="已在当前画布" />
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </li>
  );
}

export function Sidebar() {
  const projectName = useWorkspace((state) => state.projectName);
  const rootPath = useWorkspace((state) => state.rootPath);
  // 订阅 data 本体：接入目录后文件数可能恰好相同，只看长度会漏掉重渲染。
  const data = useWorkspace((state) => state.data);
  const fileCount = data.files.length;
  const missingCount = data.missing.length;
  const projectId = useWorkspace((state) => state.projectId);
  const busy = useWorkspace((state) => state.busy);
  const watchStatus = useWorkspace((state) => state.watchStatus);
  const watchMessage = useWorkspace((state) => state.watchMessage);
  const openDirectory = useWorkspace((state) => state.openDirectory);
  const openSampleWorkspace = useWorkspace((state) => state.openSampleWorkspace);

  const watching = watchStatus === "active";
  const watchTrouble = watchStatus === "unavailable" || watchStatus === "error";

  return (
    <nav className="sidebar" id="sidebar" aria-label="工作区文件夹">
      <div className="side-head">
        <h2>工作区</h2>
        <p className="side-project" title={projectName}>
          {projectName}
        </p>
        <p className="side-path" title={rootPath}>
          {rootPath}
        </p>
        <div className="side-actions">
          <button
            type="button"
            className="tool-btn"
            onClick={() => void openDirectory()}
            disabled={busy}
            title={shortcutTitle("open-directory", "选择一个本地项目文件夹")}
            aria-keyshortcuts={shortcutAria("open-directory")}
          >
            <FolderOpen size={14} strokeWidth={1.8} aria-hidden="true" />
            {busy ? "读取中…" : "打开目录"}
          </button>
          <button
            type="button"
            className="side-sample"
            onClick={openSampleWorkspace}
            disabled={projectId === null}
            aria-pressed={projectId === null}
            title={
              projectId === null ? "当前已是示例工作区" : "切回示例数据查看布局"
            }
          >
            示例
          </button>
        </div>
      </div>

      <div className="tree">
        <ul className="tree-root">
          <FolderBranch id="root" />
        </ul>
      </div>

      <div className="side-status">
        <p className="side-count">
          {fileCount} 个文件 · {Object.keys(folders).length - 1} 个文件夹
          {missingCount > 0 && (
            <span className="side-missing"> · {missingCount} 个缺失</span>
          )}
        </p>
        <p
          className={`side-watch ${watchTrouble ? "warn" : watching ? "ok" : ""}`}
          role="status"
          title={watchTrouble ? watchMessage ?? undefined : undefined}
        >
          <span className="watch-dot" aria-hidden="true" />
          <span className="watch-text">
            {watching
              ? "正在监听磁盘"
              : watchTrouble
                ? "文件监听不可用"
                : "磁盘监听未开启"}
          </span>
        </p>
      </div>
    </nav>
  );
}
