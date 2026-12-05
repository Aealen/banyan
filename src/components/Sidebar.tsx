/**
 * 左侧目录树。
 * - 递归渲染到任意层级；
 * - 文件夹行负责进入目录，箭头只负责展开/收起；
 * - 文件行可拖拽（dataTransfer 类型与原型一致），已在当前画布的文件带圆点。
 */
import { ChevronIcon, FileIcon, FolderIcon } from "@/components/icons";
import { childrenOf, folderName, folders } from "@/lib/sample";
import { FILE_DRAG_TYPE, filesOf } from "@/lib/workspace";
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

  return (
    <nav className="sidebar" id="sidebar" aria-label="工作区文件夹">
      <div className="side-head">
        <h2>工作区文件夹</h2>
        <p className="side-path" title={rootPath}>
          {rootPath}
        </p>
        <div className="side-actions">
          <button
            type="button"
            className="tool-btn"
            onClick={() => void openDirectory()}
            disabled={busy}
            title="选择一个本地项目文件夹"
          >
            <FolderIcon />
            {busy ? "读取中…" : "打开文件夹"}
          </button>
          <button
            type="button"
            className="tool-btn"
            onClick={openSampleWorkspace}
            disabled={projectId === null}
            aria-pressed={projectId === null}
            title={
              projectId === null ? "当前已是示例工作区" : "切回原型示例数据"
            }
          >
            示例工作区
          </button>
        </div>
      </div>

      <div className="tree">
        <ul className="tree-root">
          <FolderBranch id="root" />
        </ul>
      </div>

      <div className="side-status">
        {fileCount} 个文件 · {Object.keys(folders).length - 1} 个文件夹
        {missingCount > 0 && (
          <span className="side-missing"> · {missingCount} 个缺失</span>
        )}
        {(watchStatus === "unavailable" || watchStatus === "error") && (
          <p className="side-watch" role="status" title={watchMessage ?? undefined}>
            {watchStatus === "error"
              ? watchMessage ?? "文件监听不可用"
              : "文件监听不可用：浏览器预览请手动刷新"}
          </p>
        )}
        {watchStatus === "active" && (
          <p className="side-watch ok" role="status">
            正在监听磁盘变化
          </p>
        )}
      </div>
    </nav>
  );
}
