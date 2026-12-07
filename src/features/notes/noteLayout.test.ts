/// <reference types="node" />
/**
 * 便签摆放（buildNote 与 freePosition 协作）的纯逻辑测试。
 *
 * 运行（依赖 @/ 别名，需经 esbuild 打包）：
 *   node <esbuild> src/features/notes/noteLayout.test.ts --bundle \
 *     --platform=node --format=cjs --alias:@=./src \
 *     --outfile=<临时目录>/noteLayout.test.cjs
 *   node --test <临时目录>/noteLayout.test.cjs
 */
import assert from "node:assert/strict";
import test from "node:test";
import { buildNote } from "@/features/notes/model.ts";
import { estimatedCardSize } from "@/features/versions/model.ts";
import { NOTE_CARD_SIZE, REFERENCE_CARD_SIZE } from "@/lib/cardGeometry.ts";
import { resetFolderTree, setFolderTree } from "@/lib/sample.ts";
import type { FolderMeta } from "@/lib/sample.ts";
import type { WorkspaceData } from "@/lib/workspace.ts";

function dataWith(targetFile = true): WorkspaceData {
  const data: WorkspaceData = {
    files: targetFile
      ? [
          {
            id: "f1",
            dir: "plans",
            name: "a.docx",
            type: "docx",
            size: "1 KB",
            modified: "—",
          },
        ]
      : [],
    boards: { plans: { f1: { x: 100, y: 100 } } },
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
  return data;
}

test("新增便签按便签尺寸避让，且在目标右侧留 96 通道", () => {
  // 隔离全局目录树：避免示例子文件夹参与碰撞探测影响断言。
  const saved: Record<string, FolderMeta> = {};
  setFolderTree(saved);
  try {
    const data = dataWith();
    const result = buildNote(data, "plans", { noteId: null, text: "确认口径", target: "f1" });
    assert.ok(result.ok);
    if (!result.ok) return;

    const notePoint = result.data.boards.plans[result.noteId];
    // 期望位 = 目标右侧 96（无其他占用时应恰好落在 preferred）。
    const preferredX = 100 + REFERENCE_CARD_SIZE.width + 96;
    assert.equal(notePoint.x, preferredX, "新便签应在目标右侧留 96");
    assert.ok(result.data.notes[result.noteId]);
    assert.deepEqual(estimatedCardSize(result.noteId, result.data), NOTE_CARD_SIZE);
  } finally {
    resetFolderTree();
  }
});

test("紧邻位置被占用时新便签按便签尺寸让位，不与已有卡片重叠", () => {
  const data = dataWith();
  // 预先占住目标右侧 96 的期望位。
  data.boards.plans.blocker = { x: 100 + 256 + 96, y: 100 };
  const result = buildNote(data, "plans", { noteId: null, text: "第二条", target: "f1" });
  assert.ok(result.ok);
  if (!result.ok) return;

  const notePoint = result.data.boards.plans[result.noteId];
  const noteSize = estimatedCardSize(result.noteId, result.data);
  const blocker = { ...data.boards.plans.blocker, ...REFERENCE_CARD_SIZE };
  const overlaps =
    notePoint.x < blocker.x + blocker.width + 32 &&
    notePoint.x + noteSize.width + 32 > blocker.x &&
    notePoint.y < blocker.y + blocker.height + 32 &&
    notePoint.y + noteSize.height + 32 > blocker.y;
  assert.ok(!overlaps, "便签应避让已占用的期望位");
});

test("编辑已有便签保持原位", () => {
  const data = dataWith();
  data.notes.n1 = { text: "旧内容", target: "f1", dir: "plans" };
  data.boards.plans.n1 = { x: 600, y: 400 };
  const result = buildNote(data, "plans", { noteId: "n1", text: "新内容", target: "f1" });
  assert.ok(result.ok);
  if (!result.ok) return;
  assert.deepEqual(result.data.boards.plans.n1, { x: 600, y: 400 });
  assert.equal(result.data.notes.n1.text, "新内容");
});
