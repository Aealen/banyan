/**
 * 当前层内容表格：目录在前、文件在后，列与原型的文件列表一致。
 * 点击文件夹进入，点击文件在右侧详情中查看。
 *
 * 大目录按页渲染：一次提交最多挂 200 行，滚到接近底部再追加一页；
 * 搜索/详情定位到第 N 行时会按页补齐到目标行，保证选中项有 DOM 可高亮。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { UIEvent } from "react";
import { FileIcon, FolderIcon } from "@/components/icons";
import {
  FILE_TYPE_NAMES,
  childrenOf,
  folderName,
  folderSummaryText,
  folders,
} from "@/lib/sample";
import { filesOf } from "@/lib/workspace";
import { useWorkspace } from "@/store/workspace";

/** 单页行数：一次提交最多渲染这么多行。 */
export const FILE_LIST_PAGE_SIZE = 200;
/** 距离底部多少像素时预取下一页。 */
const LOAD_MORE_PX = 160;

export function FileList() {
  const data = useWorkspace((state) => state.data);
  const folder = useWorkspace((state) => state.folder);
  const selected = useWorkspace((state) => state.selected);
  const openFolder = useWorkspace((state) => state.openFolder);
  const showItem = useWorkspace((state) => state.showItem);

  const subfolders = childrenOf(folder);
  const files = filesOf(data, folder);
  const total = subfolders.length + files.length;
  const isEmpty = total === 0;
  const filesStart = subfolders.length;

  // 行数按「目录在前、文件在后」的合并顺序分页。
  // 切换目录时在渲染阶段直接退回第一页，避免先按旧行数整表刷一遍。
  const [paging, setPaging] = useState({ folder, visible: FILE_LIST_PAGE_SIZE });
  let visible = paging.folder === folder ? paging.visible : FILE_LIST_PAGE_SIZE;
  if (paging.folder !== folder) {
    setPaging({ folder, visible: FILE_LIST_PAGE_SIZE });
    visible = FILE_LIST_PAGE_SIZE;
  }

  const selectedIndex = useMemo(() => {
    if (!selected) return -1;
    const index = files.findIndex((file) => file.id === selected);
    return index < 0 ? -1 : filesStart + index;
  }, [selected, files, filesStart]);

  // 选中项落在窗口外（跨目录搜索定位）：每次提交补一页，直到它进 DOM。
  useEffect(() => {
    if (selectedIndex < 0 || selectedIndex < visible || visible >= total) return;
    setPaging((prev) =>
      prev.folder === folder
        ? { folder, visible: Math.min(total, prev.visible + FILE_LIST_PAGE_SIZE) }
        : prev,
    );
  }, [selectedIndex, visible, total, folder]);

  const selectedRow = useRef<HTMLTableRowElement | null>(null);
  useEffect(() => {
    if (selectedIndex < 0 || selectedIndex >= visible) return;
    selectedRow.current?.scrollIntoView({ block: "nearest" });
  }, [selectedIndex, visible]);

  // 一次滚动可能连发多个事件（原生 + 合成），只允许其中一个追加一页。
  const loadingMore = useRef(false);
  useEffect(() => {
    loadingMore.current = false;
  }, [visible, folder]);

  const onScroll = (event: UIEvent<HTMLElement>) => {
    if (loadingMore.current || visible >= total) return;
    const element = event.currentTarget;
    const remaining =
      element.scrollHeight - element.scrollTop - element.clientHeight;
    if (remaining > LOAD_MORE_PX) return;
    loadingMore.current = true;
    setPaging((prev) =>
      prev.folder === folder
        ? { folder, visible: Math.min(total, prev.visible + FILE_LIST_PAGE_SIZE) }
        : prev,
    );
  };

  // 摘要按目录预聚合一次，避免每个文件夹行都扫一遍全量文件。
  const counts = useMemo(() => {
    const fileCounts = new Map<string, number>();
    for (const file of data.files) {
      fileCounts.set(file.dir, (fileCounts.get(file.dir) ?? 0) + 1);
    }
    const childCounts = new Map<string, number>();
    for (const meta of Object.values(folders)) {
      if (!meta.parent) continue;
      childCounts.set(meta.parent, (childCounts.get(meta.parent) ?? 0) + 1);
    }
    return { fileCounts, childCounts };
  }, [data]);

  const shownFolders = subfolders.slice(0, Math.min(visible, subfolders.length));
  const shownFiles = files.slice(0, Math.max(0, visible - filesStart));
  const shownTotal = Math.min(visible, total);

  return (
    <section className="list-wrap" aria-label="当前目录内容" onScroll={onScroll}>
      <table className="file-table">
        <caption className="sr-only">当前目录的子文件夹和文件</caption>
        <thead>
          <tr>
            <th scope="col">名称</th>
            <th scope="col">内容／大小</th>
            <th scope="col">类型</th>
            <th scope="col">修改时间</th>
          </tr>
        </thead>
        <tbody>
          {shownFolders.map((child) => (
            <tr key={child} data-folder={child}>
              <td>
                <button
                  type="button"
                  className="lb"
                  title={folderName(child)}
                  onClick={() => openFolder(child)}
                >
                  <FolderIcon />
                  <span className="file-name">{folderName(child)}</span>
                </button>
              </td>
              <td>
                {folderSummaryText(
                  counts.childCounts.get(child) ?? 0,
                  counts.fileCounts.get(child) ?? 0,
                )}
              </td>
              <td>文件夹</td>
              <td className="date-cell">—</td>
            </tr>
          ))}
          {shownFiles.map((file) => {
            const isSelected = selected === file.id;
            return (
              <tr
                key={file.id}
                ref={isSelected ? selectedRow : undefined}
                data-file={file.id}
                className={isSelected ? "sel" : undefined}
                aria-current={isSelected ? "true" : undefined}
              >
                <td>
                  <button
                    type="button"
                    className="lb"
                    title={file.name}
                    onClick={() => showItem(file.id)}
                  >
                    <FileIcon type={file.type} />
                    <span className="file-name">{file.name}</span>
                  </button>
                </td>
                <td>{file.size || "—"}</td>
                <td>
                  {file.type === "other"
                    ? file.ext
                      ? file.ext.toUpperCase()
                      : FILE_TYPE_NAMES.other
                    : FILE_TYPE_NAMES[file.type]}
                </td>
                <td className="date-cell">{file.modified}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {isEmpty && <p className="list-empty">这个文件夹是空的。</p>}
      {shownTotal < total && (
        <p className="list-more" role="status">
          已显示 {shownTotal} / {total} 项，继续滚动加载更多。
        </p>
      )}
    </section>
  );
}
