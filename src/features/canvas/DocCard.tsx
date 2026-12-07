/**
 * 文件卡片（两种形态）：
 * - version：已登记为版本的文档，显示类型/版次/采用、业务标题、真实文件名、
 *   修改说明与方案日期；
 * - reference：只是引用的文件，显示文件名、类型与来源。
 *
 * 卡片是一个 `<button>`，拖动由 CanvasView 的指针事件处理；原地松开才选中。
 * 文件卡右边缘中部另有一个连线起点（`data-link-handle`），按下时
 * stopPropagation 并交给 CanvasView 开始拖线建关系；它不参与拖动与选中。
 */
import { memo } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { Check, Link2 } from "lucide-react";
import { FileIcon } from "@/components/icons";
import type { FileEntry, Point, Route, Version } from "@/lib/workspace";

/**
 * 连线起点：悬浮/选中时显露的胶囊，不接收键盘焦点。
 *
 * pointerdown 在这里就 stopPropagation：不进入卡片拖动、画布平移或选中；
 * 真正的拖线手势由 CanvasView 通过 `onLinkPointerDown` 接管。
 * 外观与触区由 canvas.css 决定，DOM 结构保持 span + data-link-handle。
 */
function LinkHandle({
  id,
  onLinkPointerDown,
}: {
  id: string;
  onLinkPointerDown?: (event: ReactPointerEvent<HTMLSpanElement>, id: string) => void;
}) {
  return (
    <span
      className="link-handle"
      data-link-handle=""
      title="拖到另一张卡上建立关系"
      aria-hidden="true"
      onPointerDown={(event) => {
        event.stopPropagation();
        onLinkPointerDown?.(event, id);
      }}
      onClick={(event) => event.stopPropagation()}
    >
      <Link2
        className="link-handle-icon"
        size={13}
        strokeWidth={1.8}
        aria-hidden="true"
      />
      <span className="link-handle-label">关联</span>
    </span>
  );
}

interface BaseProps {
  id: string;
  point: Point;
  file: FileEntry;
  selected: boolean;
  /** 文件已在磁盘上消失：卡片灰显并提示「文件已缺失」。 */
  missing?: boolean;
  /** 连接点按下：由 CanvasView 开始拖线（事件已在连接点上 stopPropagation）。 */
  onLinkPointerDown?: (event: ReactPointerEvent<HTMLSpanElement>, id: string) => void;
}

export interface VersionCardProps extends BaseProps {
  variant: "version";
  version: Version;
  route: Route;
  adopted: boolean;
  mark?: string;
  /** 形如「第 2 版」。 */
  edition: string;
  /** 形如「主方案 · 第 2 版」，用于无障碍标签。 */
  label: string;
}

export interface ReferenceCardProps extends BaseProps {
  variant: "reference";
  /** 副标题：标记、或「文件引用」「来自 XX」。 */
  caption: string;
}

export type DocCardProps = VersionCardProps | ReferenceCardProps;

function dateLabel(stamp: string): string {
  return `${Number(stamp.slice(5, 7))}月${Number(stamp.slice(8, 10))}日`;
}

/** 首行类型标签：优先真实扩展名，示例数据按文件类型兜底。 */
function formatLabel(file: FileEntry): string {
  if (file.ext) return file.ext.toUpperCase();
  if (file.type === "docx") return "DOCX";
  if (file.type === "xlsx") return "XLSX";
  if (file.type === "pdf") return "PDF";
  return "FILE";
}

export const DocCard = memo(function DocCard(props: DocCardProps) {
  const { id, point, file, selected } = props;

  if (props.variant === "reference") {
    const missing = Boolean(props.missing);
    return (
      <button
        type="button"
        className={`node nr${selected ? " sel" : ""}${missing ? " missing" : ""}`}
        data-id={id}
        aria-pressed={selected}
        aria-label={`${file.name}${missing ? "，文件已缺失" : ""}`}
        style={{ left: point.x, top: point.y }}
        title={missing ? `${file.name}（文件已缺失）` : file.name}
      >
        <span className={`ref-kind ${file.type}`}>
          <FileIcon type={file.type} />
        </span>
        <span className="ref-text">
          <span className="rn" title={file.name}>
            {file.name}
          </span>
          <span className="rm">{props.caption}</span>
        </span>
        {missing ? (
          <span className="missing-tag">文件已缺失</span>
        ) : (
          <LinkHandle id={id} onLinkPointerDown={props.onLinkPointerDown} />
        )}
      </button>
    );
  }

  const { version, route, adopted, mark, edition, label } = props;
  const missing = Boolean(props.missing);
  const caption = missing ? "文件已缺失" : mark || route.name;
  return (
    <button
      type="button"
      className={`node nv${route.fork ? " branch" : ""}${selected ? " sel" : ""}${
        missing ? " missing" : ""
      }`}
      data-id={id}
      aria-pressed={selected}
      aria-label={`${label} ${version.title}（${file.name}）${
        adopted ? "，当前采用" : ""
      }${missing ? "，文件已缺失" : ""}`}
      style={{ left: point.x, top: point.y }}
      title={missing ? `${file.name}（文件已缺失）` : file.name}
    >
      <span className="doc-top">
        <span className="doc-kind">
          <FileIcon type={file.type} />
        </span>
        <span className="doc-format">{formatLabel(file)}</span>
        <span className="doc-badges">
          <span className="doc-edition">{edition}</span>
          {adopted && (
            <span className="doc-status" title="当前采用">
              <Check size={12} strokeWidth={2.3} aria-hidden="true" />
            </span>
          )}
        </span>
      </span>

      <span className="doc-body">
        <span className="nj" title={version.title}>
          {version.title}
        </span>
        <span className="doc-file" title={file.name}>
          {file.name}
        </span>
        <span className="ns" title={version.summary}>
          {version.summary || "暂无修改说明"}
        </span>
        <span className="nf">
          <span className="tn" title={caption}>
            {caption}
          </span>
          {missing ? (
            <span className="missing-tag">文件已缺失</span>
          ) : (
            <time dateTime={file.modified.slice(0, 10)}>
              {dateLabel(file.modified)}
            </time>
          )}
        </span>
      </span>
      {!missing && (
        <LinkHandle id={id} onLinkPointerDown={props.onLinkPointerDown} />
      )}
    </button>
  );
});
