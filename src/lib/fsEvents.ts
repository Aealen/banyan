/**
 * 文件监听事件的增量更新逻辑。
 *
 * 与磁盘交互（invoke / listen）在 `store/fsWatch.ts`；这里只放可单独推演的
 * 纯函数：路径迁移、缺失标记推导、扫描条目 → 文件条目。
 *
 * 约定：文件 id 就是相对根目录的路径（`/` 分隔）；目录 id 同理，根目录固定
 * 为 `root`。重命名时所有以「旧路径」或「旧路径/」开头的键都要跟着迁移。
 */
import {
  detectType,
  dirOfRelPath,
  fileNameOfRelPath,
  formatModified,
  formatSize,
  type ScanEntry,
} from "./directory";
import type { FileEntry, WorkspaceData } from "./workspace";

/** 一次重命名：旧 rel_path → 新 rel_path。 */
export interface PathRename {
  from: string;
  to: string;
}

/** Rust `fs-changed` 事件负载。 */
export interface FsChangedEvent {
  kind: "create" | "remove" | "modify" | "rename";
  /** rename 时为 `[旧, 新, 旧, 新, …]`。 */
  paths: string[];
}

/** 合并后交给 store 的一批磁盘变化（含 stat 到的条目）。 */
export interface FsBatch {
  created: string[];
  removed: string[];
  modified: string[];
  renames: PathRename[];
  /** `stat_paths` 对 created + modified + rename 目标取回的元数据。 */
  entries: ScanEntry[];
}

/** 把以 `from` 为前缀的路径替换成 `to`；其他路径原样返回。 */
export function remapRelPath(value: string, from: string, to: string): string {
  if (value === from) return to;
  const prefix = `${from}/`;
  if (value.startsWith(prefix)) return `${to}${value.slice(from.length)}`;
  return value;
}

/** 缺失文件没有 FileEntry 时用于画布/详情的占位信息。 */
export function placeholderFile(id: string): FileEntry {
  const name = fileNameOfRelPath(id);
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : null;
  return {
    id,
    dir: dirOfRelPath(id),
    name,
    type: detectType(ext),
    ext: ext ?? undefined,
    size: "",
    modified: "—",
  };
}

function remapKeyMap<T>(
  map: Record<string, T>,
  from: string,
  to: string,
  remapValue?: (value: T) => T,
): Record<string, T> {
  const result: Record<string, T> = {};
  for (const [key, value] of Object.entries(map)) {
    const nextKey = remapRelPath(key, from, to);
    result[nextKey] = remapValue ? remapValue(value) : value;
  }
  return result;
}

function remapBoards(
  boards: Record<string, Record<string, { x: number; y: number }>>,
  from: string,
  to: string,
): Record<string, Record<string, { x: number; y: number }>> {
  const result: Record<string, Record<string, { x: number; y: number }>> = {};
  for (const [dir, entries] of Object.entries(boards)) {
    const nextDir = remapRelPath(dir, from, to);
    const nextEntries = { ...(result[nextDir] ?? {}) };
    for (const [id, point] of Object.entries(entries)) {
      nextEntries[remapRelPath(id, from, to)] = point;
    }
    result[nextDir] = nextEntries;
  }
  return result;
}

/**
 * 重命名跟随：把工作区里所有引用旧路径的键/值迁到新路径。
 *
 * 覆盖 boards、folderBoards、versions（含 source）、routes（family）、notes
 * （target / dir）、references、marks、adopted、missing 与 dismissed；文件清单
 * 本身由随后的 stat 结果更新，这里只改 id 与所在目录。
 */
export function migrateWorkspacePaths(
  data: WorkspaceData,
  from: string,
  to: string,
): WorkspaceData {
  if (!from || !to || from === to) return data;

  const files = data.files.map((file) => {
    const id = remapRelPath(file.id, from, to);
    const dir = remapRelPath(file.dir, from, to);
    if (id === file.id && dir === file.dir) return file;
    return { ...file, id, dir, name: fileNameOfRelPath(id) };
  });

  return {
    ...data,
    files,
    boards: remapBoards(data.boards, from, to),
    folderBoards: remapBoards(data.folderBoards, from, to),
    versions: remapKeyMap(data.versions, from, to, (version) => ({
      ...version,
      source: version.source ? remapRelPath(version.source, from, to) : version.source,
    })),
    // routes 的键是方案 id（不是路径），只迁移 family 里的文件 id。
    routes: Object.fromEntries(
      Object.entries(data.routes).map(([id, route]) => [
        id,
        { ...route, family: remapRelPath(route.family, from, to) },
      ]),
    ),
    // notes 的键是便签 id，只迁移 target / dir 里的路径。
    notes: Object.fromEntries(
      Object.entries(data.notes).map(([id, note]) => [
        id,
        {
          ...note,
          dir: remapRelPath(note.dir, from, to),
          target: note.target ? remapRelPath(note.target, from, to) : note.target,
        },
      ]),
    ),
    marks: remapKeyMap(data.marks, from, to),
    adopted: remapKeyMap(data.adopted, from, to, (id) => remapRelPath(id, from, to)),
    references: data.references.map((reference) => ({
      ...reference,
      from: remapRelPath(reference.from, from, to),
      to: remapRelPath(reference.to, from, to),
    })),
    missing: Array.from(
      new Set(data.missing.map((id) => remapRelPath(id, from, to))),
    ),
    dismissed: Array.from(
      new Set(data.dismissed.map((id) => remapRelPath(id, from, to))),
    ),
  };
}

/** 画布/版本/引用关系里出现过的全部 id（便签除外，便签不是文件）。 */
export function referencedIds(data: WorkspaceData): Set<string> {
  const ids = new Set<string>();
  for (const entries of Object.values(data.boards)) {
    for (const id of Object.keys(entries)) ids.add(id);
  }
  for (const id of Object.keys(data.versions)) ids.add(id);
  for (const id of Object.values(data.adopted)) ids.add(id);
  for (const reference of data.references) {
    ids.add(reference.from);
    ids.add(reference.to);
  }
  for (const note of Object.values(data.notes)) {
    if (note.target) ids.add(note.target);
  }
  return ids;
}

/**
 * 推导缺失文件：仍被画布/版本/引用关系引用，但不在文件清单里。
 *
 * 便签不是文件，永远不算缺失；文件回来后自然从结果中消失。
 */
export function computeMissing(data: WorkspaceData): string[] {
  const present = new Set(data.files.map((file) => file.id));
  const notes = new Set(Object.keys(data.notes));
  const missing = new Set<string>();
  for (const id of referencedIds(data)) {
    if (!present.has(id) && !notes.has(id)) missing.add(id);
  }
  return [...missing].sort();
}

/**
 * 用一批扫描条目更新文件清单：同 id 覆盖，其余保留顺序追加。
 *
 * 只处理文件条目；目录由调用方维护目录树。
 */
export function upsertFiles(
  files: FileEntry[],
  entries: ScanEntry[],
): FileEntry[] {
  const incoming = new Map(
    entries
      .filter((entry) => entry.kind === "file")
      .map((entry) => {
        const id = entry.rel_path.replace(/\\/g, "/");
        return [id, entry] as const;
      }),
  );
  if (incoming.size === 0) return files;

  const next = files.map((file) => {
    const entry = incoming.get(file.id);
    if (!entry) return file;
    incoming.delete(file.id);
    return {
      id: file.id,
      dir: file.dir,
      name: entry.name || fileNameOfRelPath(file.id),
      type: detectType(entry.ext),
      ext: entry.ext ?? undefined,
      size: formatSize(entry.size),
      modified: formatModified(entry.modified),
    };
  });

  for (const [id, entry] of incoming) {
    next.push({
      id,
      dir: dirOfRelPath(id),
      name: entry.name || fileNameOfRelPath(id),
      type: detectType(entry.ext),
      ext: entry.ext ?? undefined,
      size: formatSize(entry.size),
      modified: formatModified(entry.modified),
    });
  }
  return next;
}
