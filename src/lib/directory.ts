/**
 * 真实目录接入：扫描结果 → 前端目录树 / 文件清单，以及状态的序列化与恢复。
 *
 * 设计约定（见 docs/mvp.md）：
 * - 目录结构来自磁盘扫描，不落库；文件 id 就是相对根目录的路径
 *   （如 `02 业务方案/业务方案_初稿.docx`），持久化后可按路径重新对上卡片；
 * - 版本关系、方案、标记等全部由用户显式建立，接入时一律为空，不做任何推断；
 * - 只有 boards / folderBoards / versions / routes / notes / marks / adopted /
 *   references / missing / dismissed / cameras / folder / selected 进库，
 *   files 每次启动重新扫描。
 */
import type { FolderMeta } from "./sample";
import { MAX_RELATION_DESCRIPTION } from "./relations";
import type {
  Camera,
  FileEntry,
  FileType,
  Note,
  Point,
  Reference,
  Route,
  Version,
  WorkspaceData,
} from "./workspace";

/** Rust `scan_directory` 返回的单个条目（serde 默认 snake_case）。 */
export interface ScanEntry {
  rel_path: string;
  name: string;
  kind: "dir" | "file";
  ext: string | null;
  size: number;
  modified: string | null;
}

/** Rust `scan_directory` 的完整返回。 */
export interface ScanResult {
  root: string;
  entries: ScanEntry[];
  truncated: boolean;
  /** 本次扫描耗时（毫秒）；旧版后端没有该字段时为 undefined。 */
  elapsed_ms?: number;
}

/** Rust `reconcile_directory` 的返回：扫描结果 + 与已知文件清单的差异。 */
export interface ReconcileResult {
  root: string;
  entries: ScanEntry[];
  added: string[];
  removed: string[];
  truncated: boolean;
  /** 本次扫描耗时（毫秒）；旧版后端没有该字段时为 undefined。 */
  elapsed_ms?: number;
}

/** `load_state` 返回的项目记录（serde 默认 snake_case）。 */
export interface ProjectRecord {
  id: string;
  root_path: string;
  name: string;
  state_json: string;
  updated_at: string;
}

export interface DirectoryTree {
  folders: Record<string, FolderMeta>;
  files: FileEntry[];
  /** 没有任何文件（可能只有空目录）。 */
  empty: boolean;
  /** 扫描结果里一条条目也没有（根目录完全为空）。 */
  bare: boolean;
}

export const LAST_ROOT_KEY = "banyan.lastRoot";
export const BROWSER_NOTICE = "请在桌面应用中打开本地文件夹（浏览器预览无法读取磁盘）。";

/** 是否运行在 Tauri 壳里；浏览器预览时所有 invoke 都会失败。 */
export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/**
 * 规范化根路径，作为 project_id 与比较键使用。
 *
 * 反斜杠转正斜杠、合并重复分隔符、去掉结尾分隔符、盘符统一小写。
 * UNC 路径的 `//server/share` 前缀保持不变。
 *
 * 注意：规范化结果**不用于展示**。侧栏显示与持久化的 `root_path` 一律使用
 * 用户选择的原始字符串（保留大小写与分隔符），见 `openDirectory`。
 */
export function normalizeRootPath(input: string): string {
  let path = input.trim().replace(/\\/g, "/");
  // Windows 上 \\?\ 前缀（Rust 侧已 simplified，这里再兜一层）。
  path = path.replace(/^\/\/\?\//, "");
  const unc = path.startsWith("//");
  const body = unc ? path.slice(2) : path;
  const collapsed = body.replace(/\/{2,}/g, "/").replace(/\/+$/, "");
  path = unc ? `//${collapsed}` : collapsed;
  if (/^[A-Za-z]:/.test(path)) {
    path = path[0].toLowerCase() + path.slice(1);
  }
  return path;
}

/** 目录名作为项目名；盘符根目录回退成整条路径。 */
export function displayNameOf(root: string): string {
  const trimmed = root.replace(/[\\/]+$/, "");
  const parts = trimmed.split(/[\\/]/).filter(Boolean);
  const last = parts.at(-1) ?? trimmed;
  return /^[A-Za-z]:$/.test(last) ? trimmed : last;
}

export function readRememberedRoot(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(LAST_ROOT_KEY);
  } catch {
    return null;
  }
}

export function rememberRoot(root: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LAST_ROOT_KEY, root);
  } catch {
    // 隐私模式 / 配额不足时不影响主流程。
  }
}

export function detectType(ext: string | null): FileType {
  switch (ext) {
    case "doc":
    case "docx":
      return "docx";
    case "xls":
    case "xlsx":
    case "csv":
      return "xlsx";
    case "pdf":
      return "pdf";
    default:
      return "other";
  }
}

export function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const rounded =
    unit === 0 ? String(Math.round(value)) : value >= 100 ? value.toFixed(0) : value.toFixed(1);
  return `${rounded} ${units[unit]}`;
}

/** ISO（UTC）→ 本地 `YYYY-MM-DD HH:mm`，与原型示例数据格式一致。 */
export function formatModified(iso: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

/** 绝对路径相对 root 的部分（`/` 分隔）；不在 root 下时返回 null。 */
export function relativePathOf(root: string, absolute: string): string | null {
  const normalize = (value: string) =>
    value
      .trim()
      .replace(/\\/g, "/")
      .replace(/^\/\/\?\//, "")
      .replace(/\/+$/, "");
  const base = normalize(root);
  const target = normalize(absolute);
  if (!base || !target) return null;
  const prefix = `${base}/`;
  if (!target.toLowerCase().startsWith(prefix.toLowerCase())) return null;
  return target.slice(prefix.length);
}

function fileNameOf(path: string): string {
  const normalized = path.replace(/\\/g, "/").replace(/\/+$/, "");
  return normalized.slice(normalized.lastIndexOf("/") + 1);
}

/** 相对路径所在目录 id；根目录固定为 `root`。 */
export function dirOfRelPath(rel: string): string {
  const normalized = rel.replace(/\\/g, "/");
  const slash = normalized.lastIndexOf("/");
  return slash > 0 ? normalized.slice(0, slash) : "root";
}

/** 由 rel_path 取文件名（已去掉目录部分）。 */
export function fileNameOfRelPath(rel: string): string {
  const normalized = rel.replace(/\\/g, "/");
  return normalized.slice(normalized.lastIndexOf("/") + 1);
}

/** 扫描/stat 条目 → 前端文件条目。 */
export function fileEntryFromScanEntry(entry: ScanEntry): FileEntry {
  const id = entry.rel_path.replace(/\\/g, "/").replace(/^\/+/, "");
  return {
    id,
    dir: dirOfRelPath(id),
    name: entry.name || fileNameOfRelPath(id),
    type: detectType(entry.ext),
    ext: entry.ext ?? undefined,
    size: formatSize(entry.size),
    bytes: entry.size,
    modified: formatModified(entry.modified),
  };
}

/**
 * 由 `duplicate_file` 返回的绝对路径生成文件条目。
 *
 * 复制件与源文件字节一致，大小沿用源文件的展示值；修改时间取当前时间。
 * 相对路径作为 id；万一根路径前缀对不上（大小写/分隔符差异），退回
 * 「源目录 + 新文件名」，因为 Rust 保证复制到源文件同目录。
 */
export function fileEntryFromCopiedPath(
  root: string,
  absolutePath: string,
  source: FileEntry,
): FileEntry {
  const name = fileNameOf(absolutePath);
  const rel =
    relativePathOf(root, absolutePath) ??
    (source.dir === "root" ? name : `${source.dir}/${name}`);
  const slash = rel.lastIndexOf("/");
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : null;

  return {
    id: rel,
    dir: slash >= 0 ? rel.slice(0, slash) : "root",
    name,
    type: detectType(ext),
    ext: ext ?? undefined,
    size: source.size,
    bytes: source.bytes,
    modified: formatModified(new Date().toISOString()),
  };
}

/**
 * 把扫描结果转成目录树与文件清单。
 *
 * 目录 id / 文件 id 都是相对路径；根目录 id 固定为 `root`。
 * 文件顺序沿用 Rust 侧按 rel_path 排序的结果，保证每次一致。
 */
export function buildDirectoryTree(root: string, entries: ScanEntry[]): DirectoryTree {
  const tree: Record<string, FolderMeta> = {
    root: { name: displayNameOf(root), parent: null },
  };
  const files: FileEntry[] = [];

  for (const entry of entries) {
    const rel = entry.rel_path.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    if (!rel) continue;
    const slash = rel.lastIndexOf("/");
    const name = entry.name || rel.slice(slash + 1);

    if (entry.kind === "dir") {
      tree[rel] = {
        name,
        parent: slash >= 0 ? rel.slice(0, slash) : "root",
      };
      continue;
    }

    files.push({
      id: rel,
      dir: slash >= 0 ? rel.slice(0, slash) : "root",
      name,
      type: detectType(entry.ext),
      ext: entry.ext ?? undefined,
      size: formatSize(entry.size),
      bytes: entry.size,
      modified: formatModified(entry.modified),
    });
  }

  return { folders: tree, files, empty: files.length === 0, bare: entries.length === 0 };
}

/** 接入目录时的就地提示；没有问题返回 null。 */
export function describeScan(tree: DirectoryTree, scan: ScanResult): string | null {
  if (scan.truncated) {
    return "这个目录文件太多，只载入了前 2000 项，更深或更后的内容没有显示。";
  }
  if (tree.bare) {
    return "这个文件夹是空的：没有任何子文件夹或文件。";
  }
  if (tree.empty) {
    return "这个文件夹及子目录里没有可显示的文件。";
  }
  return null;
}

/** 扫描耗时超过这个毫秒数才算「明显变慢」。 */
export const SLOW_SCAN_MS = 800;
/** 「2000 文件量级」：扫描条目数（目录 + 文件）达到这个量级才提示。 */
export const LARGE_SCAN_ENTRIES = 1500;

/**
 * 大目录慢扫描提示。
 *
 * 只在「条目规模接近 2000 量级」且「本次扫描确实超过 800ms」时返回文案；
 * 本地 SSD 上 2000 项通常几十毫秒，不会打扰用户。截断时已有专门提示，
 * 这里不重复。
 */
export function describeSlowScan(
  entryCount: number,
  elapsedMs: number | undefined,
  truncated: boolean,
): string | null {
  if (truncated) return null;
  if (entryCount < LARGE_SCAN_ENTRIES) return null;
  if (!elapsedMs || elapsedMs < SLOW_SCAN_MS) return null;
  return `大目录扫描较慢：${entryCount} 项耗时 ${elapsedMs} ms。列表已按页渲染、画布只渲染视口附近卡片，可先按需查看。`;
}

/** 新建真实目录工作区的空状态（不推断任何版本关系）。 */
export function emptyWorkspaceData(files: FileEntry[]): WorkspaceData {
  return {
    files,
    boards: {},
    folderBoards: {},
    versions: {},
    routes: {},
    notes: {},
    marks: {},
    adopted: {},
    references: [],
    missing: [],
    dismissed: [],
  };
}

// ---------------------------------------------------------------- 持久化

/** 工作区视图（画布 / 列表）；与 store 的 WorkspaceView 结构一致。 */
export type PersistedView = "graph" | "list";

export interface PersistedWorkspace {
  version: 1;
  boards: Record<string, Record<string, Point>>;
  folderBoards: Record<string, Record<string, Point>>;
  versions: Record<string, Version>;
  routes: Record<string, Route>;
  notes: Record<string, Note>;
  marks: Record<string, string>;
  adopted: Record<string, string>;
  references: Reference[];
  /** 磁盘上缺失、但画布仍然引用的文件 id；文件回来后自动复原。 */
  missing: string[];
  /**
   * 用户主动移出画布的文件 id；旧快照没有该字段时按空数组处理。
   * 自动放入会跳过这些文件，显式放入后从名单移除。
   */
  dismissed: string[];
  cameras: Record<string, Camera>;
  folder: string;
  selected: string | null;
  /** 上次使用的视图；旧状态没有这个字段时按列表恢复。 */
  view: PersistedView;
  /** 目录树展开的目录 id；恢复时只保留仍然存在的目录。 */
  expanded: string[];
}

export interface SnapshotSource {
  data: WorkspaceData;
  cameras: Record<string, Camera>;
  folder: string;
  selected: string | null;
  view: PersistedView;
  expanded: string[];
}

/** 只序列化需要落库的部分；files 每次启动由扫描重建。 */
export function snapshotWorkspace(source: SnapshotSource): string {
  const payload: PersistedWorkspace = {
    version: 1,
    boards: source.data.boards,
    folderBoards: source.data.folderBoards,
    versions: source.data.versions,
    routes: source.data.routes,
    notes: source.data.notes,
    marks: source.data.marks,
    adopted: source.data.adopted,
    references: source.data.references,
    missing: source.data.missing,
    dismissed: source.data.dismissed,
    cameras: source.cameras,
    folder: source.folder,
    selected: source.selected,
    view: source.view,
    expanded: source.expanded,
  };
  return JSON.stringify(payload);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asRecord<T>(value: unknown): Record<string, T> {
  return isRecord(value) ? (value as Record<string, T>) : {};
}

function asBoards(value: unknown): Record<string, Record<string, Point>> {
  const result: Record<string, Record<string, Point>> = {};
  for (const [dir, rawEntries] of Object.entries(asRecord<unknown>(value))) {
    const entries: Record<string, Point> = {};
    for (const [id, raw] of Object.entries(asRecord<unknown>(rawEntries))) {
      if (
        isRecord(raw) &&
        typeof raw.x === "number" &&
        Number.isFinite(raw.x) &&
        typeof raw.y === "number" &&
        Number.isFinite(raw.y)
      ) {
        entries[id] = { x: raw.x, y: raw.y };
      }
    }
    result[dir] = entries;
  }
  return result;
}

function asCameras(value: unknown): Record<string, Camera> {
  const result: Record<string, Camera> = {};
  for (const [dir, raw] of Object.entries(asRecord<unknown>(value))) {
    if (
      isRecord(raw) &&
      typeof raw.x === "number" &&
      typeof raw.y === "number" &&
      typeof raw.zoom === "number" &&
      Number.isFinite(raw.zoom)
    ) {
      result[dir] = {
        x: raw.x,
        y: raw.y,
        zoom: raw.zoom,
        ...(raw.fitted === true ? { fitted: true } : {}),
      };
    }
  }
  return result;
}

function asNotes(value: unknown): Record<string, Note> {
  const result: Record<string, Note> = {};
  for (const [id, raw] of Object.entries(asRecord<unknown>(value))) {
    if (!isRecord(raw) || typeof raw.text !== "string") continue;
    const relationDescription = asRelationDescription(raw.relationDescription);
    result[id] = {
      text: raw.text,
      target: typeof raw.target === "string" ? raw.target : null,
      dir: typeof raw.dir === "string" ? raw.dir : "root",
      ...(relationDescription === undefined ? {} : { relationDescription }),
    };
  }
  return result;
}

function asStringMap(value: unknown): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, raw] of Object.entries(asRecord<unknown>(value))) {
    if (typeof raw === "string") result[key] = raw;
  }
  return result;
}

function asStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

/** 关系说明：只接受非空 string，超长内容截到上限；旧数据缺失时保持 undefined。 */
function asRelationDescription(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, MAX_RELATION_DESCRIPTION);
}

function asReferences(value: unknown): Reference[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((raw) => {
    if (!isRecord(raw) || typeof raw.from !== "string" || typeof raw.to !== "string") {
      return [];
    }
    const description = asRelationDescription(raw.description);
    return [
      {
        from: raw.from,
        to: raw.to,
        ...(description === undefined ? {} : { description }),
      },
    ];
  });
}

/** 解析库里的 state_json；结构不可用时返回 null（保留示例工作区）。 */
export function parseWorkspaceState(json: string): PersistedWorkspace | null {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  if (!isRecord(raw)) return null;
  return {
    version: 1,
    boards: asBoards(raw.boards),
    folderBoards: asBoards(raw.folderBoards),
    versions: asRecord<Version>(raw.versions),
    routes: asRecord<Route>(raw.routes),
    notes: asNotes(raw.notes),
    marks: asStringMap(raw.marks),
    adopted: asStringMap(raw.adopted),
    references: asReferences(raw.references),
    missing: asStringList(raw.missing),
    dismissed: asStringList(raw.dismissed),
    cameras: asCameras(raw.cameras),
    folder: typeof raw.folder === "string" ? raw.folder : "root",
    selected: typeof raw.selected === "string" ? raw.selected : null,
    view: raw.view === "graph" ? "graph" : "list",
    expanded: asStringList(raw.expanded),
  };
}

/** 扫描结果 + 持久化状态合成工作区数据；files 永远用最新扫描结果。 */
export function mergeRestoredData(
  tree: DirectoryTree,
  saved: PersistedWorkspace,
): WorkspaceData {
  return {
    files: tree.files,
    boards: saved.boards,
    folderBoards: saved.folderBoards,
    versions: saved.versions,
    routes: saved.routes,
    notes: saved.notes,
    marks: saved.marks,
    adopted: saved.adopted,
    references: saved.references,
    missing: saved.missing,
    dismissed: saved.dismissed,
  };
}

/** 目录被删掉/改名后，把保存的当前目录回退到根目录。 */
export function resolveFolder(tree: DirectoryTree, saved: string): string {
  return tree.folders[saved] ? saved : "root";
}

/** 选中的文件/便签必须仍然存在，否则清空，避免详情栏指向幻觉节点。 */
export function resolveSelected(data: WorkspaceData, saved: string | null): string | null {
  if (!saved) return null;
  if (Object.hasOwn(data.notes, saved)) return saved;
  if (data.files.some((file) => file.id === saved)) return saved;
  // 缺失文件仍保留卡片与详情，允许继续选中查看「文件已缺失」。
  return data.missing.includes(saved) ? saved : null;
}

/**
 * 恢复目录树展开状态：丢弃已经不存在的目录，并保证根目录与当前目录的
 * 祖先链始终展开（否则当前层在侧栏里看不见）。
 */
export function resolveExpanded(
  tree: DirectoryTree,
  saved: string[],
  folder: string,
): string[] {
  const result = new Set<string>(["root"]);
  for (const id of saved) {
    if (tree.folders[id]) result.add(id);
  }
  let next: string | null = folder;
  while (next && tree.folders[next]) {
    result.add(next);
    next = tree.folders[next].parent;
  }
  return [...result];
}
