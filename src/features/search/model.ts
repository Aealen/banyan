/**
 * 跨目录文件搜索的纯逻辑（M1 · T1.6）。
 *
 * 只做文件名与相对路径（所在目录）的内存过滤，不读磁盘、不做全文检索：
 * - 忽略大小写；
 * - 优先级：名称完全相同 → 名称前缀 → 名称包含 → 目录路径前缀 →
 *   目录路径包含 → 名称模糊（子序列）→ 目录模糊；
 * - 同一档内短名称优先，再按目录名排序，保证结果稳定。
 */
import { folderPathLabel } from "@/features/versions/model";
import type { FileEntry, WorkspaceData } from "@/lib/workspace";

/** 面板一次最多展示的条数。 */
export const SEARCH_LIMIT = 10;

export interface TextRange {
  start: number;
  end: number;
}

export interface SearchHit {
  file: FileEntry;
  /** 文件所在目录的展示路径，如「02 业务方案 / 评审资料」。 */
  dirLabel: string;
  score: number;
  /** 文件名中命中的字符区间，用于高亮。 */
  nameRanges: TextRange[];
  /** 目录路径中命中的字符区间，用于高亮。 */
  pathRanges: TextRange[];
}

export interface SearchOutcome {
  /** 已按得分排好序、截断到 limit 的结果。 */
  hits: SearchHit[];
  /** 命中总数，可能大于 hits.length。 */
  total: number;
}

interface MatchInfo {
  score: number;
  nameRanges: TextRange[];
  pathRanges: TextRange[];
}

/** 按顺序逐个找字符；找不到返回 null。返回的是 UTF-16 下标（可直接 slice）。 */
function subsequenceIndices(text: string, query: string): number[] | null {
  let cursor = 0;
  const positions: number[] = [];
  for (const char of query) {
    const found = text.indexOf(char, cursor);
    if (found < 0) return null;
    positions.push(found);
    cursor = found + char.length;
  }
  return positions;
}

/** 相邻字符合并成区间，供高亮渲染。 */
function mergeIndices(indices: number[]): TextRange[] {
  const ranges: TextRange[] = [];
  for (const index of indices) {
    const last = ranges.at(-1);
    if (last && last.end === index) last.end += 1;
    else ranges.push({ start: index, end: index + 1 });
  }
  return ranges;
}

function contiguous(start: number, length: number): TextRange[] {
  return [{ start, end: start + length }];
}

/** 单份文件的匹配打分；不命中返回 null。query 已是小写。 */
function matchFile(name: string, dirLabel: string, query: string): MatchInfo | null {
  const lowerName = name.toLocaleLowerCase();
  const lowerDir = dirLabel.toLocaleLowerCase();
  const nameIndex = lowerName.indexOf(query);
  const dirIndex = lowerDir.indexOf(query);

  if (lowerName === query) {
    return {
      score: 1200,
      nameRanges: [{ start: 0, end: name.length }],
      pathRanges: [],
    };
  }
  if (nameIndex === 0) {
    return {
      // 短名称更接近用户输入，同档内排前。
      score: 1000 - Math.min(name.length, 100) * 0.01,
      nameRanges: contiguous(0, query.length),
      pathRanges: [],
    };
  }
  if (nameIndex > 0) {
    return {
      score: 800 - Math.min(nameIndex, 60) * 0.5,
      nameRanges: contiguous(nameIndex, query.length),
      pathRanges: [],
    };
  }
  if (dirIndex === 0) {
    return {
      score: 700,
      nameRanges: [],
      pathRanges: contiguous(0, query.length),
    };
  }
  if (dirIndex > 0) {
    return {
      score: 600 - Math.min(dirIndex, 60) * 0.5,
      nameRanges: [],
      pathRanges: contiguous(dirIndex, query.length),
    };
  }

  const nameSub = subsequenceIndices(lowerName, query);
  if (nameSub) {
    return {
      score: 400 - Math.min(name.length, 100) * 0.01,
      nameRanges: mergeIndices(nameSub),
      pathRanges: [],
    };
  }

  const dirSub = subsequenceIndices(lowerDir, query);
  if (dirSub) {
    return {
      score: 200,
      nameRanges: [],
      pathRanges: mergeIndices(dirSub),
    };
  }
  return null;
}

/**
 * 在工作区文件清单里搜索。
 *
 * @param rawQuery 用户输入，首尾空白会被忽略；空串直接返回空结果。
 * @param limit 最多返回多少条，默认 {@link SEARCH_LIMIT}。
 */
export function searchWorkspace(
  data: WorkspaceData,
  rawQuery: string,
  limit: number = SEARCH_LIMIT,
): SearchOutcome {
  const query = rawQuery.trim().toLocaleLowerCase();
  if (!query) return { hits: [], total: 0 };

  const found: SearchHit[] = [];
  for (const file of data.files) {
    const dirLabel = folderPathLabel(file.dir);
    const match = matchFile(file.name, dirLabel, query);
    if (!match) continue;
    found.push({ file, dirLabel, ...match });
  }

  found.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.file.name.length !== b.file.name.length) {
      return a.file.name.length - b.file.name.length;
    }
    return a.dirLabel.localeCompare(b.dirLabel, "zh-Hans-CN");
  });

  return { hits: found.slice(0, Math.max(0, limit)), total: found.length };
}
