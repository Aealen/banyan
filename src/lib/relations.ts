/**
 * 关系（连线）的领域解析与纯数据变更。
 *
 * 画布上的关系有三种来源，统一成 `RelationSelection`：
 * - version：版本之间（`to` 的 `source` 指向 `from`），按方案异同细分为
 *   修订（同一 route）或分叉（不同 route），说明只读（沿用目标版本摘要）；
 * - reference：文件之间的参考资料，说明可编辑；
 * - note：便签关联到文件（`from` 是便签 id，`to` 是当前 target），说明可编辑。
 *
 * 关系本身没有独立存储：解析结果完全由 `WorkspaceData` 派生；说明写在
 * `Reference.description` / `Note.relationDescription` 上，避免再维护一张表。
 */
import type { WorkspaceData } from "./workspace";

export type RelationKind = "revision" | "fork" | "reference" | "note";

export type RelationSelection = {
  kind: "version" | "reference" | "note";
  from: string;
  to: string;
};

export interface ResolvedRelation extends RelationSelection {
  type: RelationKind;
  description: string;
  editable: boolean;
}

/** 关系说明的最大长度；store 保存与持久化恢复都按此上限保护。 */
export const MAX_RELATION_DESCRIPTION = 500;

function textOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/**
 * 解析一条关系；不存在（版本 source 对不上、引用/便签关联缺失）时返回 null。
 *
 * 对脏数据保持宽容：versions / notes 的条目不是对象、references 里混入
 * 非对象时都只是解析失败，不抛错。
 */
export function relationFor(
  data: WorkspaceData,
  selection: RelationSelection | null,
): ResolvedRelation | null {
  if (!selection) return null;

  if (selection.kind === "version") {
    const target = data.versions?.[selection.to];
    if (!target || target.source !== selection.from) return null;
    const source = data.versions?.[selection.from];
    const type: RelationKind =
      source && source.route === target.route ? "revision" : "fork";
    return {
      ...selection,
      type,
      description: textOf(target.summary),
      editable: false,
    };
  }

  if (selection.kind === "reference") {
    const references = Array.isArray(data.references) ? data.references : [];
    const match = references.find(
      (reference) =>
        reference &&
        reference.from === selection.from &&
        reference.to === selection.to,
    );
    if (!match) return null;
    return {
      ...selection,
      type: "reference",
      description: textOf(match.description),
      editable: true,
    };
  }

  if (selection.kind === "note") {
    const note = data.notes?.[selection.from];
    if (!note || note.target !== selection.to) return null;
    return {
      ...selection,
      type: "note",
      description: textOf(note.relationDescription),
      editable: true,
    };
  }

  return null;
}

/** 关系身份键；用数组序列化避免路径分隔符与 kind 拼接产生歧义。 */
export function relationKey(selection: RelationSelection): string {
  return JSON.stringify([selection.kind, selection.from, selection.to]);
}

/** 两条关系是否指向同一个端点；两个 null 视为相同。 */
export function sameRelation(
  a: RelationSelection | null,
  b: RelationSelection | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return relationKey(a) === relationKey(b);
}

/** 工作区里所有关系的原始选择项（去重，供画布统一枚举）。 */
export function getRelations(data: WorkspaceData): RelationSelection[] {
  const result: RelationSelection[] = [];
  const seen = new Set<string>();
  const push = (selection: RelationSelection) => {
    const key = relationKey(selection);
    if (seen.has(key)) return;
    seen.add(key);
    result.push(selection);
  };

  for (const [to, version] of Object.entries(data.versions ?? {})) {
    if (version && typeof version.source === "string" && version.source) {
      push({ kind: "version", from: version.source, to });
    }
  }

  for (const reference of Array.isArray(data.references) ? data.references : []) {
    if (
      reference &&
      typeof reference.from === "string" &&
      typeof reference.to === "string"
    ) {
      push({ kind: "reference", from: reference.from, to: reference.to });
    }
  }

  for (const [from, note] of Object.entries(data.notes ?? {})) {
    if (note && typeof note.target === "string" && note.target) {
      push({ kind: "note", from, to: note.target });
    }
  }

  return result;
}

/**
 * 所有关系及其解析结果；缺失端点的关系会被过滤掉。
 * 画布连线直接消费这个列表，避免各自重复推导版本/引用/便签。
 */
export function allRelations(data: WorkspaceData): ResolvedRelation[] {
  const result: ResolvedRelation[] = [];
  for (const selection of getRelations(data)) {
    const resolved = relationFor(data, selection);
    if (resolved) result.push(resolved);
  }
  return result;
}

/**
 * 写入关系说明（说明已由调用方 trim 到上限内）。
 *
 * 关系不存在或不可编辑时返回 null；说明与现值相同也返回 null，便于 store
 * 跳过撤销栈。返回新数据，调用方负责合入与撤销。
 */
export function withRelationDescription(
  data: WorkspaceData,
  selection: RelationSelection,
  description: string,
): WorkspaceData | null {
  const relation = relationFor(data, selection);
  if (!relation || !relation.editable) return null;
  if (description === relation.description) return null;

  if (selection.kind === "reference") {
    const references = data.references.map((reference) =>
      reference.from === selection.from && reference.to === selection.to
        ? { ...reference, description: description || undefined }
        : reference,
    );
    return { ...data, references };
  }

  if (selection.kind === "note") {
    const note = data.notes[selection.from];
    if (!note) return null;
    return {
      ...data,
      notes: {
        ...data.notes,
        [selection.from]: { ...note, relationDescription: description || undefined },
      },
    };
  }

  return null;
}

/**
 * 解除一条可编辑关系：移除引用记录，或把便签目标置空并清掉关系说明。
 *
 * 不删除任何节点/版本；关系不存在或不可编辑时返回 null。
 */
export function withoutRelation(
  data: WorkspaceData,
  selection: RelationSelection,
): WorkspaceData | null {
  const relation = relationFor(data, selection);
  if (!relation || !relation.editable) return null;

  if (selection.kind === "reference") {
    return {
      ...data,
      references: data.references.filter(
        (reference) =>
          !(
            reference.from === selection.from && reference.to === selection.to
          ),
      ),
    };
  }

  if (selection.kind === "note") {
    const note = data.notes[selection.from];
    if (!note) return null;
    return {
      ...data,
      notes: {
        ...data.notes,
        [selection.from]: { text: note.text, target: null, dir: note.dir },
      },
    };
  }

  return null;
}
