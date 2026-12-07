/**
 * 画布布局整理的纯函数。
 *
 * `arrangeBoard` 只重排「当前层画布上已有的节点」与「本层子文件夹」，不新增
 * /删除节点、不改关系数据、不变更传入的 `data`。规则：
 * - 同一方案（route）的版本按版次横排成一条链，间隔 100~112；
 * - 分支方案（fork）另起一行，尽量对齐其来源版本所在列；
 * - 参考资料贴近目标卡片下方/下方错行（同一目标的多张卡片左右错开）；
 *   便签优先贴目标右侧同排、放不下再退到下方；均与目标保留 96 的关系
 *   连线通道，且右缘不超过版本主链最右 + 64，不向右甩出主链范围；
 * - 与任何关系无关的文件落入宽松网格（256+80 / 76+64）；
 * - 任意两张卡片之间至少留 64 间距，输出坐标 ≥ 26；
 * - 输入顺序固定则输出固定；脏数据（缺失端点、版本环）下稳定可终止。
 *
 * 布局尺寸优先用调用方传入的实测 `sizes`，缺项回退 `cardSizeFor` 估算；
 * 不引入任何图布局库。
 */
import { allRelations } from "./relations";
import { cardSizeFor, FOLDER_CARD_SIZE } from "./cardGeometry";
import type { CardSize } from "./cardGeometry";
import type { Point, WorkspaceData } from "./workspace";

/** 画布内容最小坐标。 */
const ORIGIN = 26;
/** 文件夹网格：每行 4 个，横向 190+80、纵向 112+80。 */
const FOLDER_COLS = 4;
/** 目录区与文件区之间的留白（64~96 取中）。 */
const ZONE_GAP = 88;
/** 同一方案版本链的横向间隔（100~112）。 */
const VERSION_GAP = 104;
/** 方案行与行之间的间隔。 */
const ROW_GAP = 88;
/** 有关系的卡片与目标之间预留的连线通道。 */
const RELATION_MARGIN = 96;
/** 任意两张卡片的最小间距。 */
const MIN_GAP = 64;
/** 无关系文件的宽松网格：256+80 / 76+64，每行 3 个。 */
const GRID_STEP_X = 336;
const GRID_STEP_Y = 140;
const GRID_COLS = 3;

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 两个矩形按 `gap` 外扩后是否相交。 */
function collides(a: Rect, b: Rect, gap: number): boolean {
  return (
    a.x < b.x + b.width + gap &&
    a.x + a.width + gap > b.x &&
    a.y < b.y + b.height + gap &&
    a.y + a.height + gap > b.y
  );
}

export interface BoardLayout {
  /** 本层画布节点的整理后坐标。 */
  board: Record<string, Point>;
  /** 本层子文件夹的整理后坐标。 */
  folders: Record<string, Point>;
}

/**
 * 整理一层画布。
 *
 * @param data 工作区数据（只读，不修改）
 * @param folder 当前层目录 id
 * @param childIds 本层子文件夹 id（调用方按 `childrenOf(folder)` 传入）
 * @param sizes 实测卡片尺寸（缺项回退估算）
 */
export function arrangeBoard(
  data: WorkspaceData,
  folder: string,
  childIds: readonly string[],
  sizes: Record<string, CardSize> = {},
): BoardLayout {
  const boardInput = data.boards?.[folder] ?? {};
  const ids = Object.keys(boardInput);
  const sizeOf = (id: string): CardSize => sizes[id] ?? cardSizeFor(id, data);

  // ---------------------------------------------------------- 子文件夹网格
  // 逐行分组：每行的格宽/行高取该行文件夹实测尺寸的最大值，避免长名
  // 文件夹按固定步进互相压叠；缺实测时回退共享常量。
  const folders: Record<string, Point> = {};
  let folderBottom = ORIGIN;
  for (let start = 0; start < childIds.length; start += FOLDER_COLS) {
    const rowIds = childIds.slice(start, start + FOLDER_COLS);
    const rowSizes = rowIds.map((child) => sizes[child] ?? FOLDER_CARD_SIZE);
    const rowHeight = Math.max(...rowSizes.map((size) => size.height));
    let x = ORIGIN;
    rowIds.forEach((child, index) => {
      folders[child] = { x, y: folderBottom };
      x += rowSizes[index].width + 80;
    });
    folderBottom += rowHeight + 80;
  }
  folderBottom -= 80; // 去掉最后一行多加的行距
  const zoneTop = childIds.length > 0 ? folderBottom + ZONE_GAP : ORIGIN;

  const isNote = (id: string) => Boolean(data.notes?.[id]);
  const isVersion = (id: string) => Boolean(data.versions?.[id]);
  const boardSet = new Set(ids);

  // 本层两端都在画布上的关系；缺失端点自然被过滤。
  const relations = allRelations(data).filter(
    (relation) => boardSet.has(relation.from) && boardSet.has(relation.to),
  );

  // ---------------------------------------------------------- 已放置登记
  const placed = new Map<string, Rect>();
  const rects: Rect[] = [];
  const put = (id: string, rect: Rect): void => {
    placed.set(id, rect);
    rects.push(rect);
  };

  /** 宽松网格：从文件区顶部起 3 列逐行下移，找到第一个不冲突的格子。 */
  const loosePut = (id: string): void => {
    const size = sizeOf(id);
    for (let row = 0; ; row += 1) {
      for (let col = 0; col < GRID_COLS; col += 1) {
        const rect: Rect = {
          x: ORIGIN + col * GRID_STEP_X,
          y: zoneTop + row * GRID_STEP_Y,
          width: size.width,
          height: size.height,
        };
        if (!rects.some((other) => collides(rect, other, MIN_GAP))) {
          put(id, rect);
          return;
        }
      }
    }
  };

  // ---------------------------------------------------------- 方案链
  // route 首次出现顺序即处理顺序；链内版本按版次升序（同版次按 id 稳定）。
  const routeOrder: string[] = [];
  const versionsByRoute = new Map<string, string[]>();
  for (const id of ids) {
    const version = data.versions?.[id];
    if (!version) continue;
    let list = versionsByRoute.get(version.route);
    if (!list) {
      list = [];
      versionsByRoute.set(version.route, list);
      routeOrder.push(version.route);
    }
    list.push(id);
  }
  for (const list of versionsByRoute.values()) {
    list.sort((a, b) => {
      const diff = data.versions[a].number - data.versions[b].number;
      if (diff !== 0) return diff;
      return a < b ? -1 : a > b ? 1 : 0;
    });
  }

  /** 已占用的方案行：起点 y、行底、横向区段（用于同侧行内右移）。 */
  const rows: Array<{ y: number; bottom: number; spans: Array<{ x: number; width: number }> }> = [];
  const rowAt = (index: number) => {
    if (!rows[index]) {
      rows[index] = {
        y: index === 0 ? zoneTop : rows[index - 1].bottom + ROW_GAP,
        bottom: 0,
        spans: [],
      };
      rows[index].bottom = rows[index].y;
    }
    return rows[index];
  };

  /**
   * 放置一条方案链：从期望列开始占一行；行内与已有链碰撞则右移，
   * 整条链与其他卡片碰撞则整行下移，直到放得下（guard 保证终止）。
   */
  const placeChain = (list: string[], preferredX: number, startRow: number): void => {
    const totalWidth = list.reduce(
      (sum, id) => sum + sizeOf(id).width + VERSION_GAP,
      -VERSION_GAP,
    );
    // 上界用进入时的快照：rowAt 会增长 rows.length，直接拿活的长度作
    // 条件会让 guard 永远前进，fallback 不可达。
    const maxRow = rows.length + list.length;
    for (let row = startRow; row <= maxRow; row += 1) {
      const line = rowAt(row);
      let x = Math.max(ORIGIN, preferredX);
      for (const span of line.spans) {
        if (
          x < span.x + span.width + RELATION_MARGIN &&
          x + totalWidth + RELATION_MARGIN > span.x
        ) {
          x = span.x + span.width + RELATION_MARGIN;
        }
      }
      const chain: Rect[] = [];
      let cursor = x;
      for (const id of list) {
        const size = sizeOf(id);
        chain.push({ x: cursor, y: line.y, width: size.width, height: size.height });
        cursor += size.width + VERSION_GAP;
      }
      const overlaps = chain.some((rect) =>
        rects.some((other) => collides(rect, other, MIN_GAP)),
      );
      if (overlaps) continue;
      list.forEach((id, index) => put(id, chain[index]));
      line.spans.push({ x, width: totalWidth });
      line.bottom = Math.max(line.bottom, ...chain.map((rect) => rect.y + rect.height));
      return;
    }
    for (const id of list) loosePut(id);
  };

  // 基础链（非 fork）：每个独立方案占一行，从左往右排，避免多个方案
  // 横向拼成超宽画布。
  let nextBaseRow = 0;
  for (const route of routeOrder) {
    if (data.routes?.[route]?.fork) continue;
    placeChain(versionsByRoute.get(route)!, ORIGIN, nextBaseRow);
    nextBaseRow += 1;
  }
  // fork 链对齐来源版本所在列、另起一行；来源不在本层/成环时按基础链兜底。
  const pendingForks = new Set(routeOrder.filter((route) => data.routes?.[route]?.fork));
  while (pendingForks.size > 0) {
    let progressed = false;
    for (const route of [...pendingForks]) {
      const list = versionsByRoute.get(route)!;
      const sourceId = list.find(
        (id) => typeof data.versions[id].source === "string",
      );
      const source =
        sourceId != null ? placed.get(data.versions[sourceId].source!) : undefined;
      if (!source) continue;
      const rowIndex = rows.findIndex(
        (line) => source.y >= line.y && source.y < line.bottom + ROW_GAP,
      );
      // 至少放到所有基础链的下一行，不与别的方案挤同一行。
      placeChain(list, source.x, Math.max(rowIndex + 1, nextBaseRow));
      pendingForks.delete(route);
      progressed = true;
    }
    if (!progressed) {
      // 来源链彼此成环或全部缺失：按基础链从左往右兜底，保证终止。
      for (const route of pendingForks) placeChain(versionsByRoute.get(route)!, ORIGIN, 0);
      break;
    }
  }

  // ---------------------------------------------------------- 参考资料与便签
  /** 同一目标下方已占用的挂靠槽位：多张卡片左右错开。 */
  const anchorSlots = new Map<string, number>();
  // 非版本挂靠卡（refs/便签）的右边界：主链最右 + 64（至少放宽到宽松
  // 网格右缘），防止下方被占时一路向右甩出主链范围、把画布横向撑爆。
  let versionRight = 0;
  for (const [anchorId, rect] of placed) {
    if (isVersion(anchorId)) {
      versionRight = Math.max(versionRight, rect.x + rect.width);
    }
  }
  const rightLimit = Math.max(
    versionRight + 64,
    ORIGIN + (GRID_COLS - 1) * GRID_STEP_X + 256,
  );
  /**
   * 挂靠到目标附近。便签优先「目标右侧同排」（x+width+96、y 同目标）；
   * 候选顺序：正下 slot → 左下 → 下一行/再下一行（同列、左列）→ 右下；
   * 越过 rightLimit 或碰撞即跳过，最终 loosePut 兜底。
   */
  const anchorNear = (id: string, targetId: string, preferBeside: boolean): void => {
    const target = placed.get(targetId)!;
    const size = sizeOf(id);
    const slot = anchorSlots.get(targetId) ?? 0;
    anchorSlots.set(targetId, slot + 1);
    const belowY = target.y + target.height + RELATION_MARGIN;
    const step = size.width + 72;
    const bandStep = size.height + 64;
    const candidates: Array<{ x: number; y: number }> = [];
    if (preferBeside) {
      candidates.push({ x: target.x + target.width + RELATION_MARGIN, y: target.y });
    }
    candidates.push(
      { x: target.x + slot * step, y: belowY },
      { x: target.x - step, y: belowY },
      { x: target.x, y: belowY + bandStep },
      { x: target.x - step, y: belowY + bandStep },
      { x: target.x, y: belowY + 2 * bandStep },
      { x: target.x - step, y: belowY + 2 * bandStep },
      { x: target.x + target.width + 72, y: belowY },
    );
    for (const candidate of candidates) {
      const rect: Rect = {
        x: Math.max(ORIGIN, candidate.x),
        y: candidate.y,
        width: size.width,
        height: size.height,
      };
      if (rect.x + rect.width > rightLimit) continue;
      if (!rects.some((other) => collides(rect, other, MIN_GAP))) {
        put(id, rect);
        return;
      }
    }
    loosePut(id);
  };

  // 便签先于参考资料落位：优先贴近关联目标右侧同排（放不下再退下方），
  // 避免下方候选被 ref 占掉；无目标或目标不在本层时宽松网格。
  for (const id of ids) {
    if (placed.has(id) || !isNote(id)) continue;
    const target = data.notes[id].target;
    if (target && boardSet.has(target) && placed.has(target)) {
      anchorNear(id, target, true);
    } else {
      loosePut(id);
    }
  }
  // 参考资料文件：非版本、参与 reference 关系，贴近目标下方；目标可能
  // 也是普通文件，按画布顺序两轮扫描保证后出现的目标先落位。
  const refBound = new Set<string>();
  for (const relation of relations) {
    if (relation.kind === "reference") {
      refBound.add(relation.from);
      refBound.add(relation.to);
    }
  }
  for (let pass = 0; pass < 2; pass += 1) {
    for (const id of ids) {
      if (placed.has(id) || isNote(id) || isVersion(id) || !refBound.has(id)) continue;
      const anchor = relations.find(
        (relation) =>
          relation.kind === "reference" &&
          (relation.from === id || relation.to === id) &&
          placed.has(relation.from === id ? relation.to : relation.from),
      );
      if (anchor) anchorNear(id, anchor.from === id ? anchor.to : anchor.from, false);
    }
  }
  // 其余无关系节点（含未知类型）宽松网格。
  for (const id of ids) {
    if (!placed.has(id)) loosePut(id);
  }

  // ---------------------------------------------------------- 输出（坐标 ≥ 26）
  const board: Record<string, Point> = {};
  for (const id of ids) {
    const rect = placed.get(id)!;
    board[id] = {
      x: Math.max(ORIGIN, Math.round(rect.x)),
      y: Math.max(ORIGIN, Math.round(rect.y)),
    };
  }
  return { board, folders };
}
