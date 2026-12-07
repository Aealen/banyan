/**
 * 卡片几何尺寸的单一来源（纯常量与查表，不含 DOM）。
 *
 * 画布上有四类卡片：文件夹、版本、普通文件（含参考资料/缺失文件）、便签。
 * 布局、自动摆放与画布实测尺寸都引用这里，避免各处硬编码互相漂移；
 * 实测尺寸（`sizes`）缺某一项时以这里的估算值兜底。
 */
import type { WorkspaceData } from "./workspace";

export interface CardSize {
  width: number;
  height: number;
}

/** 文件夹卡片。 */
export const FOLDER_CARD_SIZE: CardSize = { width: 190, height: 112 };
/** 版本卡片（含方案名与摘要行）。 */
export const VERSION_CARD_SIZE: CardSize = { width: 214, height: 180 };
/** 普通文件卡片（文件名 + 元信息一行）。 */
export const REFERENCE_CARD_SIZE: CardSize = { width: 256, height: 76 };
/** 便签卡片（可换行的正文块）。 */
export const NOTE_CARD_SIZE: CardSize = { width: 220, height: 136 };

/** 按 id 查卡片尺寸：便签 > 版本 > 文件；未知 id 按文件兜底。 */
export function cardSizeFor(id: string, data: WorkspaceData): CardSize {
  const note = data.notes?.[id];
  if (note) {
    // 便签高度随正文增长：没有实测时按字数粗算保守上限（约 12 字/行、
    // 行高 22，正文区之外留 84 的卡片框架）；实测 sizes 优先于本估算。
    const units = Array.from(note.text ?? "").reduce(
      (sum, ch) => sum + (ch.charCodeAt(0) > 0x2e80 ? 1 : 0.55),
      0,
    );
    const lines = Math.max(1, Math.ceil(units / 12));
    return {
      width: NOTE_CARD_SIZE.width,
      height: Math.max(NOTE_CARD_SIZE.height, 84 + lines * 22),
    };
  }
  if (data.versions?.[id]) return VERSION_CARD_SIZE;
  return REFERENCE_CARD_SIZE;
}
