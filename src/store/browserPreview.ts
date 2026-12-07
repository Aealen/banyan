/**
 * 浏览器预览的示例工作区本地缓存（localStorage）。
 *
 * 纯逻辑模块：序列化 / 校验 / 恢复计划，不含 DOM 与 React；storage 由调用方
 * 注入，便于 node:test 直接测。只在「非 Tauri 运行时 + 示例工作区」下使用：
 * - 真实项目数据绝不写 localStorage，Tauri 里的示例工作区也不落缓存；
 * - 缓存按演示模式（organized / intake）分键，键里带独立版本号，未知版本
 *   一律忽略；
 * - envelope 里 files 存的是保存时 data.files 的本体（用户在示例里登记的
 *   新版本文件只存在于内存，必须原样恢复，否则 boards/versions 会悬空）；
 * - baseSeed 是保存时样例基线（createSampleData 产物）的指纹：样例定义
 *   升级后不丢用户缓存，只把当前样例里新增的文件增补进恢复清单；
 * - localStorage 写失败（配额 / 隐私模式的安全异常）不抛错，也绝不假装
 *   成功：写入失败返回 false，调用方据此提示。
 */
import {
  mergeRestoredData,
  parseWorkspaceState,
  resolveExpanded,
  resolveFolder,
  resolveSelected,
} from "@/lib/directory";
import type { DirectoryTree, PersistedView, PersistedWorkspace } from "@/lib/directory";
import { computeMissing } from "@/lib/fsEvents";
import { createSampleData, PROJECT_ROOT } from "@/lib/sample";
import type { FolderMeta } from "@/lib/sample";
import { clampZoom } from "@/features/canvas/zoom";
import type { Camera, FileEntry, WorkspaceData } from "@/lib/workspace";

/** 缓存键版本；与 SQLite 快照的 version:1 互不相干，结构不兼容时递增。 */
export const BROWSER_CACHE_VERSION = 2;

/** 示例工作区的演示模式，与 store 的 WorkspaceMode 结构一致。 */
export type SampleMode = "organized" | "intake";

const CACHE_KEY_PREFIX = "banyan:sample-workspace";

/** 每个演示模式一个独立键；模式之间互不读写、互不删除。 */
export function browserCacheKey(mode: SampleMode): string {
  return `${CACHE_KEY_PREFIX}:v${BROWSER_CACHE_VERSION}:${mode}`;
}

/** 是否为「浏览器示例工作区」：projectId 为 null 且根路径仍是示例根。 */
export function isSampleWorkspaceState(
  projectId: string | null,
  rootPath: string,
): boolean {
  return projectId === null && rootPath === PROJECT_ROOT;
}

/** localStorage 的最小接口，测试用内存桩替代。 */
export interface CacheStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** envelope 里 files 条目的 schema 校验；非法条目直接丢弃。 */
function isFileEntry(value: unknown): value is FileEntry {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const raw = value as Record<string, unknown>;
  if (typeof raw.id !== "string" || !raw.id) return false;
  if (typeof raw.dir !== "string") return false;
  if (typeof raw.name !== "string") return false;
  if (raw.type !== "docx" && raw.type !== "xlsx" && raw.type !== "pdf" && raw.type !== "other") {
    return false;
  }
  if (typeof raw.size !== "string" || typeof raw.modified !== "string") return false;
  if (raw.bytes !== undefined && (typeof raw.bytes !== "number" || !Number.isFinite(raw.bytes))) {
    return false;
  }
  if (raw.ext !== undefined && typeof raw.ext !== "string") return false;
  return true;
}

// ---------------------------------------------------------------- 指纹

/** FNV-1a 32 位；只用于判断「样例基线是否变过」，不承担安全职责。 */
function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/** 样例定义在会话内是静态的：每个模式只算一次，相机高频订阅不去重采样例布局。 */
const seedCache = new Map<SampleMode, string>();

/** 当前代码里样例基线的指纹；保存与恢复各取一次，不一致说明样例定义升级了。 */
export function sampleSeedOf(mode: SampleMode): string {
  const cached = seedCache.get(mode);
  if (cached !== undefined) return cached;
  const seed = fnv1a(JSON.stringify(createSampleData(mode === "organized")));
  seedCache.set(mode, seed);
  return seed;
}

// ---------------------------------------------------------------- 序列化

export interface BrowserCacheEnvelope {
  version: number;
  mode: SampleMode;
  /** 保存时的样例基线指纹（见 sampleSeedOf）。 */
  baseSeed: string;
  /** 保存时的完整文件清单本体（含用户在示例里登记的版本文件）。 */
  files: FileEntry[];
  /** `snapshotWorkspace` 的产物，交 parseWorkspaceState 校验。 */
  snapshot: string;
}

/** 组装缓存原文；snapshot 由调用方用 snapshotWorkspace 生成。 */
export function serializeBrowserCache(
  mode: SampleMode,
  snapshotJson: string,
  files: FileEntry[],
): string {
  const envelope: BrowserCacheEnvelope = {
    version: BROWSER_CACHE_VERSION,
    mode,
    baseSeed: sampleSeedOf(mode),
    files,
    snapshot: snapshotJson,
  };
  return JSON.stringify(envelope);
}

export interface ParsedBrowserCache {
  mode: SampleMode;
  /** 保存时的样例基线指纹（见 sampleSeedOf）。 */
  baseSeed: string;
  /** 校验过的文件清单本体。 */
  files: FileEntry[];
  snapshot: PersistedWorkspace;
}

/**
 * 解析缓存原文；任何一步不合法都返回 null（调用方按无缓存处理）。
 * 坐标 / 相机等快照字段沿用 parseWorkspaceState 的既有校验。
 */
export function parseBrowserCache(raw: string | null | undefined): ParsedBrowserCache | null {
  if (typeof raw !== "string" || !raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const envelope = parsed as Record<string, unknown>;
  if (envelope.version !== BROWSER_CACHE_VERSION) return null;
  if (envelope.mode !== "organized" && envelope.mode !== "intake") return null;
  if (typeof envelope.baseSeed !== "string" || !envelope.baseSeed) return null;
  if (typeof envelope.snapshot !== "string") return null;

  const snapshot = parseWorkspaceState(envelope.snapshot);
  if (!snapshot) return null;

  const files = Array.isArray(envelope.files)
    ? envelope.files.filter((file): file is FileEntry => isFileEntry(file))
    : [];
  // 清单全非法时恢复会得到空工作区，宁可按无缓存处理。
  if (files.length === 0) return null;

  return { mode: envelope.mode, baseSeed: envelope.baseSeed, files, snapshot };
}

// ---------------------------------------------------------------- 恢复计划

export interface BrowserRestorePlan {
  data: WorkspaceData;
  folder: string;
  selected: string | null;
  /** 已过滤非法坐标、zoom 夹回可缩放区间，并把 fitted: true 落成 false：恢复的是真实相机坐标，不再触发自动 fit。 */
  cameras: Record<string, Camera>;
  expanded: string[];
  view: PersistedView;
}

/**
 * 由缓存生成恢复计划；模式不符或基线不兼容到无法恢复时返回 null。
 *
 * files 一律用缓存本体（用户创建的示例版本文件只存在这里）；样例基线升级
 * （baseSeed 不符）时把当前样例里新增的文件按 id 增补进来，已有条目不动，
 * 绝不整体丢弃用户缓存。
 */
export function buildBrowserRestore(
  cache: ParsedBrowserCache,
  expectedMode: SampleMode,
  folderTree: Record<string, FolderMeta>,
): BrowserRestorePlan | null {
  if (cache.mode !== expectedMode) return null;

  // 脏 cache 防护：dir 必须是目录树里真实存在的目录 id，id 去重（首个有效者胜出）。
  const seenIds = new Set<string>();
  let files: FileEntry[] = [];
  for (const file of cache.files) {
    if (!folderTree[file.dir] || seenIds.has(file.id)) continue;
    seenIds.add(file.id);
    files.push(file);
  }
  if (files.length === 0) return null;
  if (cache.baseSeed !== sampleSeedOf(cache.mode)) {
    const known = new Set(files.map((file) => file.id));
    const additions = createSampleData(cache.mode === "organized").files.filter(
      (file) => !known.has(file.id),
    );
    files = [...files, ...additions];
  }

  const tree: DirectoryTree = {
    folders: folderTree,
    files,
    empty: files.length === 0,
    bare: false,
  };
  const data = mergeRestoredData(tree, cache.snapshot);
  // 启动对账：画布仍引用但清单里已经没有的文件标记为缺失。
  data.missing = computeMissing(data);
  const folder = resolveFolder(tree, cache.snapshot.folder);

  const cameras: Record<string, Camera> = {};
  for (const [dir, camera] of Object.entries(cache.snapshot.cameras)) {
    // 快照解析只校验 zoom 的有限性；这里补上平移坐标与缩放区间，
    // 脏缓存不会恢复出飞出屏幕或缩没的相机。
    if (!Number.isFinite(camera.x) || !Number.isFinite(camera.y)) continue;
    const zoom = clampZoom(camera.zoom);
    // 空层会存进 {0,0,1,fitted:true} 的默认相机：保住 fitted，首次进层仍自动 fit；
    // 其余 fitted:true 是真实取景坐标，刷新恢复不再重新 fit，尊重上次的画面。
    const pristine =
      camera.x === 0 && camera.y === 0 && camera.zoom === 1;
    cameras[dir] =
      camera.fitted === true && !pristine
        ? { ...camera, zoom, fitted: false }
        : { ...camera, zoom };
  }

  return {
    data,
    folder,
    selected: resolveSelected(data, cache.snapshot.selected),
    cameras,
    expanded: resolveExpanded(tree, cache.snapshot.expanded, folder),
    view: cache.snapshot.view,
  };
}

// ---------------------------------------------------------------- storage

/** 读缓存；storage 抛异常（隐私模式等）按读不到处理。 */
export function readBrowserCache(storage: CacheStorage, mode: SampleMode): string | null {
  try {
    return storage.getItem(browserCacheKey(mode));
  } catch {
    return null;
  }
}

/** 写缓存；成功返回 true，失败（配额 / 安全异常）返回 false，不抛错。 */
export function writeBrowserCache(
  storage: CacheStorage,
  mode: SampleMode,
  raw: string,
): boolean {
  try {
    storage.setItem(browserCacheKey(mode), raw);
    return true;
  } catch {
    return false;
  }
}
