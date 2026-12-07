/// <reference types="node" />
/**
 * 关系领域解析、说明保存/解除、持久化恢复与重命名迁移的纯函数测试。
 *
 * 运行（需要先把测试与业务模块打包成临时 CommonJS，避免 Node 直接解析
 * 业务代码里的 extensionless import）：
 *   node node_modules/.pnpm/esbuild@<version>/node_modules/esbuild/bin/esbuild \
 *     src/lib/relations.test.ts --bundle --platform=node --format=cjs \
 *     --outfile=<临时目录>/relations.test.cjs
 *   node --test <临时目录>/relations.test.cjs
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_RELATION_DESCRIPTION,
  allRelations,
  getRelations,
  relationFor,
  relationKey,
  sameRelation,
  withRelationDescription,
  withoutRelation,
} from "./relations.ts";
import { migrateWorkspacePaths } from "./fsEvents.ts";
import { parseWorkspaceState } from "./directory.ts";
import type { WorkspaceData } from "./workspace.ts";

function baseData(): WorkspaceData {
  return {
    files: [
      { id: "a.docx", dir: "root", name: "a.docx", type: "docx", size: "1 KB", modified: "—" },
      { id: "b.docx", dir: "root", name: "b.docx", type: "docx", size: "1 KB", modified: "—" },
    ],
    boards: {
      root: {
        "a.docx": { x: 0, y: 0 },
        "b.docx": { x: 120, y: 0 },
        n1: { x: 240, y: 0 },
        n2: { x: 360, y: 0 },
      },
    },
    folderBoards: {},
    versions: {
      v1: { route: "r1", number: 1, source: null, title: "初稿", summary: "初始版本" },
      v2: { route: "r1", number: 2, source: "v1", title: "修订版", summary: "补充了测算" },
      v3: { route: "r2", number: 1, source: "v1", title: "备选首版", summary: "另开方案" },
    },
    routes: {
      r1: { name: "主方案", family: "a.docx" },
      r2: { name: "备选方案", family: "a.docx", fork: true },
    },
    notes: {
      n1: {
        text: "便签",
        target: "b.docx",
        dir: "root",
        relationDescription: "关联说明",
      },
      n2: { text: "独立便签", target: null, dir: "root" },
    },
    marks: {},
    adopted: {},
    references: [
      { from: "a.docx", to: "b.docx", description: "参考说明" },
      { from: "b.docx", to: "a.docx" },
    ],
    missing: [],
    dismissed: [],
  };
}

test("关系身份键区分 kind/from/to，sameRelation 对 null 宽容", () => {
  // 同 from/to、不同 kind 不是同一条关系。
  assert.notEqual(
    relationKey({ kind: "reference", from: "a.docx", to: "b.docx" }),
    relationKey({ kind: "note", from: "a.docx", to: "b.docx" }),
  );
  assert.equal(
    relationKey({ kind: "reference", from: "a.docx", to: "b.docx" }),
    relationKey({ kind: "reference", from: "a.docx", to: "b.docx" }),
  );
  // 路径里的冒号/反斜杠与数组拼接不冲突。
  assert.notEqual(
    relationKey({ kind: "reference", from: "C:/资料:a.docx", to: "b" }),
    relationKey({ kind: "reference", from: "C:\\资料", to: "a.docx:b" }),
  );
  assert.notEqual(
    relationKey({ kind: "version", from: "a:b", to: "c" }),
    relationKey({ kind: "version", from: "a", to: "b:c" }),
  );
  assert.equal(sameRelation(null, null), true);
  assert.equal(
    sameRelation(null, { kind: "note", from: "n1", to: "b.docx" }),
    false,
  );
  assert.equal(
    sameRelation(
      { kind: "note", from: "n1", to: "b.docx" },
      { kind: "note", from: "n1", to: "b.docx" },
    ),
    true,
  );
});

test("version 关系：同方案识别为 revision，跨方案识别为 fork", () => {
  const data = baseData();
  const revision = relationFor(data, { kind: "version", from: "v1", to: "v2" });
  assert.ok(revision);
  assert.equal(revision.type, "revision");
  assert.equal(revision.description, "补充了测算");
  assert.equal(revision.editable, false);

  const fork = relationFor(data, { kind: "version", from: "v1", to: "v3" });
  assert.ok(fork);
  assert.equal(fork.type, "fork");
  assert.equal(fork.editable, false);

  // source 对不上就不是这条关系。
  assert.equal(
    relationFor(data, { kind: "version", from: "v2", to: "v3" }),
    null,
  );
  assert.equal(
    relationFor(data, { kind: "version", from: "v1", to: "missing" }),
    null,
  );

  // 上游版本自身不在 versions 里，但目标版本的 source 仍指向它：关系存在，
  // 只是无法比较方案，按分叉处理。
  const orphan = {
    ...data,
    versions: {
      ...data.versions,
      v4: { route: "r9", number: 1, source: "ghost", title: "孤儿", summary: "上游缺失" },
    },
  } as WorkspaceData;
  const orphaned = relationFor(orphan, {
    kind: "version",
    from: "ghost",
    to: "v4",
  });
  assert.ok(orphaned);
  assert.equal(orphaned.type, "fork");
  assert.equal(orphaned.description, "上游缺失");
});

test("reference 与 note 不混：依赖各自的数据来源", () => {
  const data = baseData();
  const reference = relationFor(data, {
    kind: "reference",
    from: "a.docx",
    to: "b.docx",
  });
  assert.ok(reference);
  assert.equal(reference.type, "reference");
  assert.equal(reference.description, "参考说明");
  assert.equal(reference.editable, true);

  const note = relationFor(data, { kind: "note", from: "n1", to: "b.docx" });
  assert.ok(note);
  assert.equal(note.type, "note");
  assert.equal(note.description, "关联说明");
  assert.equal(note.editable, true);

  // 同一对 id 换个 kind 不应命中另一类关系。
  assert.equal(
    relationFor(data, { kind: "note", from: "a.docx", to: "b.docx" }),
    null,
  );
  assert.equal(
    relationFor(data, { kind: "reference", from: "n1", to: "b.docx" }),
    null,
  );
});

test("缺失关系无效：反向引用、空 target、未知端点都返回 null", () => {
  const data = baseData();
  assert.equal(
    relationFor(data, { kind: "reference", from: "b.docx", to: "a.docx" }) !==
      null,
    true,
  );
  assert.equal(
    relationFor(data, { kind: "reference", from: "a.docx", to: "n1" }),
    null,
  );
  assert.equal(relationFor(data, { kind: "note", from: "n2", to: "b.docx" }), null);
  assert.equal(relationFor(data, null), null);
});

test("getRelations/allRelations 统一枚举且过滤无效项", () => {
  const data = baseData();
  const relations = getRelations(data);
  // v2/v3 两条版本关系 + 两条引用 + n1 一条便签关联。
  assert.equal(relations.length, 5);
  const resolved = allRelations(data);
  assert.equal(resolved.length, 5);
  assert.deepEqual(
    new Set(resolved.map((item) => item.type)),
    new Set(["revision", "fork", "reference", "note"]),
  );

  // 重复的引用记录只枚举一次，避免 EdgeLayer 画出重复 SVG 线。
  const duplicated: WorkspaceData = {
    ...data,
    references: [...data.references, { from: "a.docx", to: "b.docx" }],
  };
  assert.equal(getRelations(duplicated).length, 5);
  assert.equal(allRelations(duplicated).length, 5);
  assert.equal(
    relationKey(getRelations(duplicated)[0]) !==
      relationKey(getRelations(duplicated)[1]),
    true,
  );

  // 脏数据：引用列表里混入非对象也不会抛错。
  const dirty = {
    ...data,
    references: [...data.references, null, 42, { from: "x" }],
  } as unknown as WorkspaceData;
  assert.equal(getRelations(dirty).length, 5);
});

test("关系说明保存：引用与便签可写，版本只读，未变化返回 null", () => {
  const data = baseData();
  const refSelection = { kind: "reference" as const, from: "a.docx", to: "b.docx" };
  const next = withRelationDescription(data, refSelection, "新的参考说明");
  assert.ok(next);
  assert.equal(next.references[0].description, "新的参考说明");
  // 原数据不被就地修改。
  assert.equal(data.references[0].description, "参考说明");
  // 无关引用保持原样。
  assert.equal(next.references[1].description, undefined);
  // 说明未变化不进变更。
  assert.equal(withRelationDescription(next, refSelection, "新的参考说明"), null);

  const noteSelection = { kind: "note" as const, from: "n1", to: "b.docx" };
  const nextNote = withRelationDescription(data, noteSelection, "新的便签说明");
  assert.ok(nextNote);
  assert.equal(nextNote.notes.n1.relationDescription, "新的便签说明");

  // 恰好达到上限的说明正常保存，不在写入路径悄悄截断。
  const exact = "y".repeat(MAX_RELATION_DESCRIPTION);
  const exactSaved = withRelationDescription(data, refSelection, exact);
  assert.ok(exactSaved);
  assert.equal(exactSaved.references[0].description, exact);
  assert.equal(exactSaved.references[0].description?.length, MAX_RELATION_DESCRIPTION);

  // 清空说明：字段回落为 undefined。
  const cleared = withRelationDescription(nextNote, noteSelection, "");
  assert.ok(cleared);
  assert.equal(cleared.notes.n1.relationDescription, undefined);

  assert.equal(
    withRelationDescription(data, { kind: "version", from: "v1", to: "v2" }, "x"),
    null,
  );
  assert.equal(
    withRelationDescription(data, { kind: "reference", from: "x", to: "y" }, "x"),
    null,
  );
});

test("解除关系：引用移除对应记录，便签清 target 与说明，版本拒绝", () => {
  const data = baseData();
  const withoutRef = withoutRelation(data, {
    kind: "reference",
    from: "a.docx",
    to: "b.docx",
  });
  assert.ok(withoutRef);
  assert.equal(withoutRef.references.length, 1);
  assert.equal(withoutRef.references[0].from, "b.docx");
  assert.equal(data.references.length, 2);

  const withoutNote = withoutRelation(data, {
    kind: "note",
    from: "n1",
    to: "b.docx",
  });
  assert.ok(withoutNote);
  assert.equal(withoutNote.notes.n1.target, null);
  assert.equal(withoutNote.notes.n1.relationDescription, undefined);
  assert.equal(withoutNote.notes.n1.text, "便签");
  // 便签节点本身保留。
  assert.ok(Object.hasOwn(withoutNote.notes, "n1"));

  assert.equal(
    withoutRelation(data, { kind: "version", from: "v1", to: "v2" }),
    null,
  );
});

test("重命名迁移保留关系说明并同步两端路径", () => {
  const data = baseData();
  const moved = migrateWorkspacePaths(data, "a.docx", "资料/a.docx");
  const reference = moved.references.find((item) => item.to === "b.docx");
  assert.ok(reference);
  assert.equal(reference.from, "资料/a.docx");
  assert.equal(reference.description, "参考说明");
  // 反向引用里的旧端点同样迁移，且未填写说明的仍是 undefined。
  const reverse = moved.references.find((item) => item.from === "b.docx");
  assert.ok(reverse);
  assert.equal(reverse.to, "资料/a.docx");
  assert.equal(reverse.description, undefined);

  const movedNote = migrateWorkspacePaths(data, "b.docx", "备选/b.docx");
  assert.equal(movedNote.notes.n1.target, "备选/b.docx");
  assert.equal(movedNote.notes.n1.relationDescription, "关联说明");
});

test("旧/新 JSON 恢复：新字段可选、白名单透传、超长截断、脏数据不崩", () => {
  // 旧快照没有关系说明字段：恢复后保持 undefined。
  const old = parseWorkspaceState(
    JSON.stringify({
      references: [{ from: "a", to: "b" }],
      notes: { n: { text: "旧便签", target: "a", dir: "root" } },
    }),
  );
  assert.ok(old);
  assert.equal(old.references[0].description, undefined);
  assert.equal(old.notes.n.relationDescription, undefined);

  const long = "x".repeat(MAX_RELATION_DESCRIPTION + 40);
  const dirty = parseWorkspaceState(
    JSON.stringify({
      references: [
        { from: "a", to: "b", description: "  参考  " },
        { from: "c", to: "d", description: long },
        { from: 1, to: "d" },
        null,
        "bad",
      ],
      notes: {
        n1: { text: "便签", target: "a", dir: "root", relationDescription: " 便签说明 " },
        n2: { text: "无说明", target: "a", dir: "root", relationDescription: 42 },
        n3: "bad",
      },
    }),
  );
  assert.ok(dirty);
  assert.equal(dirty.references.length, 2);
  assert.equal(dirty.references[0].description, "参考");
  assert.equal(dirty.references[1].description?.length, MAX_RELATION_DESCRIPTION);
  assert.equal(dirty.notes.n1.relationDescription, "便签说明");
  assert.equal(dirty.notes.n2.relationDescription, undefined);
  assert.equal(Object.hasOwn(dirty.notes, "n3"), false);

  assert.equal(parseWorkspaceState("{not json"), null);

  // 解析后的数据仍可用于关系解析。
  const relation = relationFor(
    {
      ...baseData(),
      references: dirty.references,
      notes: dirty.notes,
    },
    { kind: "reference", from: "a", to: "b" },
  );
  assert.ok(relation);
  assert.equal(relation.description, "参考");
});
