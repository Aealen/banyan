/**
 * 版本登记与画布摆放的纯逻辑。
 *
 * 规则照 `原型/版衍-工作台.html` 的 `openVersionDialog` / `copyFile` /
 * `freePosition`：
 * - 同一条方案（route）的版本线性编号，只有最新版可以继续修订；
 * - 另开方案从第 1 版开始，方案名在同一 family 内不可重名；
 * - 示例工作区的副本落在当前目录，文件名去非法字符并自动避让重名；
 *   真实工作区由 Rust `duplicate_file` 复制到源文件同目录，重名由磁盘检查；
 * - 新卡片优先放在来源卡片右侧（修订）或下方（另开方案），重叠时按原型
 *   的行列探测逻辑找空位。
 */
import {
  childrenOf,
  folderName,
  folderPoint,
  folderTrail,
} from "@/lib/sample";
import { cardSizeFor, FOLDER_CARD_SIZE } from "@/lib/cardGeometry";
import type { CardSize } from "@/lib/cardGeometry";
import {
  fileFor,
  latestVersionId,
  nameFor,
  routeFor,
  routeLabel,
  versionFor,
} from "@/lib/workspace";
import type { FileEntry, Point, WorkspaceData } from "@/lib/workspace";

export type Size = CardSize;

export type VersionMethod = "copy" | "existing";

export interface VersionDraft {
  /** 被修订/被分叉的文件 id。 */
  targetId: string;
  fork: boolean;
  /** 另开方案时的方案名；修订时忽略。 */
  routeName: string;
  method: VersionMethod;
  /** method === "existing" 时选中的文件 id。 */
  existingId: string;
  title: string;
  summary: string;
}

export type VersionResult =
  | { ok: true; data: WorkspaceData; targetId: string; status: string }
  | { ok: false; error: string };

let serial = 0;

/** 会话内唯一 id；带时间戳，避免 HMR 或恢复快照后与旧 id 撞车。 */
export function nextId(kind: string): string {
  serial += 1;
  return `${kind}-${Date.now().toString(36)}-${serial}`;
}

/** 目录的展示路径，与原型 `folderPath` 一致（根目录显示名称）。 */
export function folderPathLabel(dir: string): string {
  const trail = folderTrail(dir)
    .slice(1)
    .map((part) => folderName(part));
  return trail.join(" / ") || folderName("root");
}

/** 去掉扩展名；仅用于生成默认标题。 */
export function fileStem(file: FileEntry): string {
  const dot = file.name.lastIndexOf(".");
  return dot > 0 ? file.name.slice(0, dot) : file.name;
}

/** Windows 文件名去非法字符，并去掉结尾的点与空格。 */
function safeBase(title: string): string {
  const cleaned = title
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/[. ]+$/g, "");
  return cleaned || "新文档";
}

/** 同一目录内不重名（大小写不敏感），冲突时追加（2）（3）… */
function uniqueName(
  data: WorkspaceData,
  dir: string,
  base: string,
  ext: string | null,
): string {
  const tail = ext ? `.${ext}` : "";
  let name = `${base}${tail}`;
  let suffix = 2;
  while (
    data.files.some(
      (item) => item.dir === dir && item.name.toLowerCase() === name.toLowerCase(),
    )
  ) {
    name = `${base}（${suffix}）${tail}`;
    suffix += 1;
  }
  return name;
}

function exampleTimestamp(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(
    now.getDate(),
  )} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

/** 原型 `copyFile`：复制一份文件元数据到当前目录，不改磁盘。 */
export function copyFileEntry(
  data: WorkspaceData,
  source: FileEntry,
  title: string,
  dir: string,
): FileEntry {
  return {
    ...source,
    id: nextId("file"),
    dir,
    name: uniqueName(
      data,
      dir,
      safeBase(title),
      source.ext ?? (source.type === "other" ? null : source.type),
    ),
    modified: exampleTimestamp(),
  };
}

/** 没有测量到 DOM 时的卡片尺寸；估算规则统一在 `cardGeometry` 维护。 */
export function estimatedCardSize(id: string, data: WorkspaceData): Size {
  return cardSizeFor(id, data);
}

/** `freePosition` 的碰撞判定外扩边距：比卡片间距再收紧一圈。 */
const COLLIDE_MARGIN = 36;
/** 探测空位的横/纵步进。 */
const STEP_X = 72;
const STEP_Y = 80;

/**
 * 原型 `freePosition`：从期望位置出发，按列偏移 0/1/-1、逐行向下探测，
 * 避开同层其他卡片与子文件夹卡片。
 */
export function freePosition(
  data: WorkspaceData,
  folder: string,
  id: string,
  preferred?: Point,
): Point {
  const board = data.boards[folder] ?? {};
  const origin = preferred ?? { x: 26, y: 30 };
  const size = estimatedCardSize(id, data);

  const used = Object.entries(board)
    .filter(([other]) => other !== id)
    .map(([other, point]) => ({
      ...point,
      ...estimatedCardSize(other, data),
    }));
  childrenOf(folder).forEach((child, index) => {
    const point = data.folderBoards[folder]?.[child] ?? folderPoint(index);
    used.push({ ...point, ...FOLDER_CARD_SIZE });
  });

  for (let row = 0; row <= used.length; row += 1) {
    for (const offset of [0, 1, -1]) {
      const x = origin.x + offset * (size.width + STEP_X);
      const y = origin.y + row * (size.height + STEP_Y);
      if (x < 12) continue;
      const overlaps = used.some(
        (card) =>
          x < card.x + card.width + COLLIDE_MARGIN &&
          x + size.width + COLLIDE_MARGIN > card.x &&
          y < card.y + card.height + COLLIDE_MARGIN &&
          y + size.height + COLLIDE_MARGIN > card.y,
      );
      if (!overlaps) return { x, y };
    }
  }

  return {
    x: origin.x,
    y: Math.max(origin.y, ...used.map((card) => card.y + card.height + COLLIDE_MARGIN)),
  };
}

/** 可登记为新版的文件：不是来源文件，且尚未登记为任何版本。 */
export function versionCandidates(
  data: WorkspaceData,
  targetId: string,
): FileEntry[] {
  return data.files.filter(
    (file) => file.id !== targetId && !data.versions[file.id],
  );
}

/** 弹窗里的「来源 · …」说明。 */
export function versionSourceLabel(data: WorkspaceData, id: string): string {
  const file = fileFor(data, id);
  if (!file) return "";
  if (versionFor(data, id)) {
    return `${routeLabel(data, id)} · ${nameFor(data, id)}`;
  }
  return `${file.name}（将登记为这一方案的第 1 版）`;
}

/** 校验版本登记参数；返回错误文案，null 表示可以提交。 */
export function validateVersionDraft(
  data: WorkspaceData,
  draft: VersionDraft,
): string | null {
  const file = fileFor(data, draft.targetId);
  if (!file) return "找不到这份文件。";

  const version = versionFor(data, draft.targetId);
  const route = routeFor(data, draft.targetId);
  const routeName = draft.routeName.trim();

  if (draft.fork && !routeName) return "请输入方案名称。";

  if (
    !draft.fork &&
    version &&
    latestVersionId(data, draft.targetId) !== draft.targetId
  ) {
    return "只有最新版可以继续修订，旧版请另开方案。";
  }

  const family = route?.family ?? draft.targetId;
  if (
    draft.fork &&
    Object.values(data.routes).some(
      (item) => item.family === family && item.name === routeName,
    )
  ) {
    return "这份文档已有同名方案，请换一个名称。";
  }

  if (draft.method === "existing") {
    const candidates = versionCandidates(data, draft.targetId);
    if (!candidates.some((item) => item.id === draft.existingId)) {
      return "请选择一份已有文件。";
    }
  }

  return null;
}

/**
 * 复制方式创建的新文件名（真实工作区传给 Rust `duplicate_file`）。
 *
 * 与示例副本的命名规则一致：`方案名_版次名称.扩展名`。重名避让由 Rust
 * 在磁盘上检查并追加（2）（3）…，前端不再自行拼接序号。
 */
export function versionCopyName(
  data: WorkspaceData,
  draft: VersionDraft,
): string | null {
  const file = fileFor(data, draft.targetId);
  if (!file) return null;
  const version = versionFor(data, draft.targetId);
  const route = routeFor(data, draft.targetId);
  const routeName = draft.routeName.trim();
  const number = draft.fork ? 1 : (version?.number ?? 1) + 1;
  const title =
    draft.title.trim() || (draft.fork ? "初稿" : `第 ${number} 版修订稿`);
  const ext = file.ext ?? (file.type === "other" ? null : file.type);
  const base = safeBase(`${routeName || route?.name || fileStem(file)}_${title}`);
  return ext ? `${base}.${ext}` : base;
}

export interface BuildVersionOptions {
  /** 真实工作区已通过 `duplicate_file` 复制到磁盘的文件；提供时不再生成示例副本。 */
  copiedFile?: FileEntry;
}

/**
 * 构建一次版本登记后的完整数据。
 *
 * 修订：沿用来源方案，版次 +1，来源指向所选版本；
 * 另开方案：新建 route，版次从 1 开始，来源指向所选版本。
 * 真实工作区通过 `options.copiedFile` 传入磁盘上已复制好的文件；
 * 示例工作区仍由 `copyFileEntry` 生成演示副本。
 */
export function buildVersion(
  data: WorkspaceData,
  folder: string,
  draft: VersionDraft,
  options?: BuildVersionOptions,
): VersionResult {
  const invalid = validateVersionDraft(data, draft);
  if (invalid) return { ok: false, error: invalid };

  const file = fileFor(data, draft.targetId);
  if (!file) return { ok: false, error: "找不到这份文件。" };

  const version = versionFor(data, draft.targetId);
  const route = routeFor(data, draft.targetId);
  const routeName = draft.routeName.trim();
  const family = route?.family ?? draft.targetId;

  const candidates = versionCandidates(data, draft.targetId);
  const existing =
    draft.method === "existing"
      ? candidates.find((item) => item.id === draft.existingId) ?? null
      : null;

  const number = draft.fork ? 1 : (version?.number ?? 1) + 1;
  const title =
    draft.title.trim() ||
    (existing
      ? fileStem(existing)
      : draft.fork
        ? "初稿"
        : `第 ${number} 版修订稿`);
  const summary = draft.summary.trim();

  const sourceRouteId = version?.route ?? nextId("route");
  const newRouteId = draft.fork ? nextId("route") : sourceRouteId;
  const target =
    existing ??
    options?.copiedFile ??
    copyFileEntry(
      data,
      file,
      `${routeName || route?.name || fileStem(file)}_${title}`,
      folder,
    );

  const positions = { ...(data.boards[folder] ?? {}) };
  // 来源文件还没在本层画布上时，先按原型给它找位置。
  if (!version || !positions[draft.targetId]) {
    positions[draft.targetId] = freePosition(
      data,
      folder,
      draft.targetId,
      positions[draft.targetId],
    );
  }
  const sourcePoint = positions[draft.targetId];
  const sourceSize = estimatedCardSize(draft.targetId, data);
  // 期望点与 `arrangeBoard` 的链内间隔一致：修订在来源右侧留 104，
  // 另开方案在来源下方留 88 起一行；重叠时由 freePosition 探测让位。
  const nextPoint: Point = draft.fork
    ? { x: sourcePoint.x, y: sourcePoint.y + sourceSize.height + 88 }
    : { x: sourcePoint.x + sourceSize.width + 104, y: sourcePoint.y };
  positions[target.id] = freePosition(
    data,
    folder,
    target.id,
    positions[target.id] ?? nextPoint,
  );

  const routes = { ...data.routes };
  if (!version) {
    routes[sourceRouteId] = { name: fileStem(file), family };
  }
  if (draft.fork) {
    routes[newRouteId] = { name: routeName, family, fork: true };
  }

  const versions = { ...data.versions };
  if (!version) {
    versions[draft.targetId] = {
      route: sourceRouteId,
      number: 1,
      source: null,
      title: fileStem(file),
      summary: "",
    };
  }
  versions[target.id] = {
    route: newRouteId,
    number,
    source: draft.targetId,
    title,
    summary,
  };

  const label = routeName || route?.name || fileStem(file);
  const verb = existing ? "登记" : options?.copiedFile ? "复制并登记" : "创建示例";
  return {
    ok: true,
    targetId: target.id,
    status: `已${verb}「${label}」的第 ${number} 版。`,
    data: {
      ...data,
      files: existing
        ? data.files
        : [...data.files.filter((item) => item.id !== target.id), target],
      routes,
      versions,
      boards: { ...data.boards, [folder]: positions },
    },
  };
}
