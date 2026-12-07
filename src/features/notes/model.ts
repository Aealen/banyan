/**
 * 便签的文案与摆放逻辑。
 *
 * 便签是独立节点：可关联一份文件（画布上出现虚线关联边），也可独立摆放。
 * 位置规则与版本卡片共用 `freePosition`；新增便签优先放在关联文件右侧，
 * 编辑时保持原位。
 */
import { fileFor } from "@/lib/workspace";
import type { WorkspaceData } from "@/lib/workspace";
import {
  estimatedCardSize,
  freePosition,
  nextId,
} from "@/features/versions/model";

export interface NoteDraft {
  /** 编辑时传原便签 id；新增为 null。 */
  noteId: string | null;
  text: string;
  /** 关联文件 id；空字符串表示独立摆放。 */
  target: string;
}

export type NoteResult =
  | { ok: true; data: WorkspaceData; noteId: string; status: string }
  | { ok: false; error: string };

export function buildNote(
  data: WorkspaceData,
  folder: string,
  draft: NoteDraft,
): NoteResult {
  const text = draft.text.trim();
  if (!text) return { ok: false, error: "请输入便签内容。" };

  if (draft.noteId && !data.notes[draft.noteId]) {
    return { ok: false, error: "这张便签已不存在。" };
  }

  const target = draft.target || null;
  if (target && !fileFor(data, target)) {
    return { ok: false, error: "关联的文件已不存在。" };
  }

  const id = draft.noteId ?? nextId("note");
  const note = { text, target, dir: folder };
  // 先把便签写进下一份数据再探测位置：freePosition 需要按便签自身的
  // 尺寸（含长正文）避让，而不是当成普通文件卡片。
  const withNote: WorkspaceData = {
    ...data,
    notes: { ...data.notes, [id]: note },
  };
  const positions = { ...(data.boards[folder] ?? {}) };
  if (!positions[id]) {
    const anchor = target ? positions[target] : undefined;
    const targetSize = target ? estimatedCardSize(target, data) : null;
    // 新增便签优先放在关联文件右侧，留 96 的关系连线通道。
    positions[id] = freePosition(
      withNote,
      folder,
      id,
      anchor && targetSize
        ? { x: anchor.x + targetSize.width + 96, y: anchor.y + 24 }
        : undefined,
    );
  }

  return {
    ok: true,
    noteId: id,
    status: draft.noteId ? "已更新便签。" : "已添加便签。",
    data: {
      ...withNote,
      boards: { ...withNote.boards, [folder]: positions },
    },
  };
}
