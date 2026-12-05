/**
 * 预览的加载 / 错误 / 占位状态。
 *
 * 浏览器模式与示例工作区没有磁盘文件：用占位骨架 + 明确说明代替空白，
 * 让用户知道「不是坏了，是这里读不到文件」。
 */
import type { PreviewKind } from "@/lib/preview";

export function PreviewLoading({ label = "正在读取文件…" }: { label?: string }) {
  return (
    <div className="pv-state" role="status" aria-live="polite">
      <span className="pv-spinner" aria-hidden="true" />
      <p>{label}</p>
    </div>
  );
}

export function PreviewError({ detail }: { detail: string }) {
  return (
    <div className="pv-state pv-state-error" role="alert">
      <strong>无法预览</strong>
      <p>{detail}</p>
    </div>
  );
}

const KIND_LABELS: Record<PreviewKind, string> = {
  image: "图片",
  pdf: "PDF",
  text: "文本",
  docx: "Word 文档",
  xlsx: "表格",
  unsupported: "文件",
};

function Skeleton({ kind }: { kind: PreviewKind }) {
  if (kind === "xlsx") {
    return (
      <div className="pv-skel pv-skel-sheet" aria-hidden="true">
        {Array.from({ length: 5 }, (_, row) => (
          <span key={row} className="pv-skel-row">
            {Array.from({ length: 4 }, (_, cell) => (
              <i key={cell} />
            ))}
          </span>
        ))}
      </div>
    );
  }
  if (kind === "pdf") {
    return (
      <div className="pv-skel pv-skel-pdf" aria-hidden="true">
        <span />
        <span />
        <span />
      </div>
    );
  }
  if (kind === "image") {
    return (
      <div className="pv-skel pv-skel-image" aria-hidden="true">
        <span className="pv-skel-sun" />
        <span className="pv-skel-hill" />
      </div>
    );
  }
  return (
    <div className="pv-skel pv-skel-lines" aria-hidden="true">
      {Array.from({ length: 8 }, (_, line) => (
        <i key={line} style={{ width: `${[88, 74, 92, 61, 80, 70, 85, 46][line]}%` }} />
      ))}
    </div>
  );
}

/** 没有真实文件可读时的类型占位（浏览器模式 / 示例工作区）。 */
export function PreviewPlaceholder({
  kind,
  note,
}: {
  kind: PreviewKind;
  note: string;
}) {
  return (
    <div className="pv-placeholder">
      <div className="pv-placeholder-frame">
        <span className="pv-placeholder-tag">{KIND_LABELS[kind]}预览</span>
        <Skeleton kind={kind} />
      </div>
      <p className="pv-placeholder-note">{note}</p>
    </div>
  );
}
