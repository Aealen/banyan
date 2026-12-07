/**
 * 工作区领域类型与只读派生查询。
 *
 * 规则集中在这里，组件只负责呈现：
 * - 版本以文件 id 为锚，`source` 指向上游版本；
 * - 方案（route）以 family 归组，同一 family 只有一个“当前采用”；
 * - 便签是独立节点，可以关联一份文件。
 */
import { folderName, folderTrail } from "./sample";

/** 文件类型只影响图标与展示文案；真实目录里其余扩展名统一归为 "other"。 */
export type FileType = "docx" | "xlsx" | "pdf" | "other";

export interface FileEntry {
  id: string;
  dir: string;
  name: string;
  type: FileType;
  size: string;
  /** 原始字节数；示例数据没有。预览据此判断是否超过读取上限。 */
  bytes?: number;
  modified: string;
  /** 真实目录扫描得到的原始扩展名（小写，不含点）；示例数据没有。 */
  ext?: string;
}

export interface Version {
  route: string;
  number: number;
  source: string | null;
  title: string;
  summary: string;
}

export interface Route {
  name: string;
  family: string;
  fork?: boolean;
}

export interface Note {
  text: string;
  target: string | null;
  dir: string;
  /** 便签与关联文件之间关系的说明；无关系或未填写时不存。 */
  relationDescription?: string;
}

export interface Point {
  x: number;
  y: number;
}

export interface Camera {
  x: number;
  y: number;
  zoom: number;
  fitted?: boolean;
}

export interface Reference {
  from: string;
  to: string;
  /** 参考资料关系的说明；未填写时不存。 */
  description?: string;
}

export interface WorkspaceData {
  files: FileEntry[];
  /** 每层画布上的文件/便签坐标，键为目录 id。 */
  boards: Record<string, Record<string, Point>>;
  /** 每层画布上的子文件夹坐标。 */
  folderBoards: Record<string, Record<string, Point>>;
  versions: Record<string, Version>;
  routes: Record<string, Route>;
  notes: Record<string, Note>;
  marks: Record<string, string>;
  /** family → 当前采用的文件 id。 */
  adopted: Record<string, string>;
  references: Reference[];
  /**
   * 磁盘上已不存在、但画布/版本关系仍然引用的文件 id。
   * 卡片灰显提示「文件已缺失」，文件回来后自动移出；随状态持久化。
   */
  missing: string[];
  /**
   * 用户主动「移出画布」过的文件 id。
   * 进入目录时自动放入直属文件，但这份名单里的文件不再自动回到画布；
   * 显式放入或「全部放入」时从名单中移除；随状态持久化。
   */
  dismissed: string[];
}

export function fileFor(data: WorkspaceData, id: string | null | undefined): FileEntry | null {
  if (!id) return null;
  return data.files.find((file) => file.id === id) ?? null;
}

export function filesOf(data: WorkspaceData, dir: string): FileEntry[] {
  return data.files.filter((file) => file.dir === dir);
}

export function versionFor(
  data: WorkspaceData,
  id: string | null | undefined,
): Version | undefined {
  return id ? data.versions[id] : undefined;
}

export function routeFor(
  data: WorkspaceData,
  id: string | null | undefined,
): Route | undefined {
  const version = versionFor(data, id);
  return version ? data.routes[version.route] : undefined;
}

export function isAdopted(data: WorkspaceData, id: string): boolean {
  const route = routeFor(data, id);
  return Boolean(route && data.adopted[route.family] === id);
}

/** 同一方案下的版本，按版次升序。 */
export function routeVersions(data: WorkspaceData, route: string): string[] {
  return Object.keys(data.versions)
    .filter((id) => data.versions[id].route === route)
    .sort((a, b) => data.versions[a].number - data.versions[b].number);
}

export function latestVersionId(data: WorkspaceData, id: string): string | null {
  const version = versionFor(data, id);
  if (!version) return null;
  return routeVersions(data, version.route).at(-1) ?? null;
}

export function nameFor(data: WorkspaceData, id: string): string {
  const version = versionFor(data, id);
  if (version) return version.title;
  const file = fileFor(data, id);
  if (file) return file.name;
  if (data.missing.includes(id)) {
    // 文件已缺失：用相对路径的文件名兜底，避免显示成「便签」。
    const normalized = id.replace(/\\/g, "/");
    return normalized.slice(normalized.lastIndexOf("/") + 1) || id;
  }
  return "便签";
}

export function edition(data: WorkspaceData, id: string): string {
  const version = versionFor(data, id);
  return version ? `第 ${version.number} 版` : "";
}

export function routeLabel(data: WorkspaceData, id: string): string {
  const route = routeFor(data, id);
  return route ? `${route.name} · ${edition(data, id)}` : "";
}

/** 文件在磁盘上的展示路径（只用于详情，不参与存取）。 */
export function pathFor(file: FileEntry, root: string): string {
  const trail = folderTrail(file.dir)
    .slice(1)
    .map((dir) => folderName(dir));
  return [root.replace(/[\\/]+$/, ""), ...trail, file.name].join("/");
}

/** 文件是否已经放在当前层的画布上。 */
export function hasCard(data: WorkspaceData, folder: string, id: string): boolean {
  return Boolean(data.boards[folder]?.[id]);
}

/**
 * 单层直属文件超过这个数量时不再自动放入画布，改为在画布上提示用户。
 * 避免一次铺开几十张卡片把相机视野塞满。
 */
export const AUTO_PLACE_LIMIT = 30;

/**
 * 当前层尚未放入画布、且不是用户主动移出的直属文件。
 * 卡片是否已在画布上复用 `hasCard` 判断。
 */
export function unplacedFiles(data: WorkspaceData, dir: string): FileEntry[] {
  return filesOf(data, dir).filter(
    (file) => !hasCard(data, dir, file.id) && !data.dismissed.includes(file.id),
  );
}

/** 侧栏 → 画布拖拽时携带的文件 id（与原型一致）。 */
export const FILE_DRAG_TYPE = "application/x-banyan-file";
