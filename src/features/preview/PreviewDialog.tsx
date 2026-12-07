/**
 * 文件预览模态。
 *
 * 由 App 渲染一次；store.preview 决定打开哪份文件。宽度约 720px、高 80vh，
 * Esc 由原生 <dialog> 处理，关闭后焦点归还触发元素（见 store.closePreview）。
 *
 * 分流：
 * - 图片 → Blob URL 等比适应
 * - PDF → pdfjs-dist 逐页 canvas
 * - 文本 / 代码 / Markdown → 前 128 KB 等宽
 * - docx → mammoth 只读 HTML；xlsx → SheetJS 表格（顶部固定标注近似预览）
 */
import { X } from "lucide-react";
import { useEffect, useRef } from "react";
import "@/features/overlays.css";
import { FileIcon } from "@/components/icons";
import { isTauriRuntime } from "@/lib/directory";
import { placeholderFile } from "@/lib/fsEvents";
import {
  MAX_PREVIEW_BYTES,
  extensionOf,
  isNearPreview,
  previewKindOf,
  unsupportedHint,
} from "@/lib/preview";
import { fileFor, pathFor } from "@/lib/workspace";
import { useWorkspace } from "@/store/workspace";
import { DocxPreview } from "./DocxPreview";
import { ImagePreview } from "./ImagePreview";
import { PdfPreview } from "./PdfPreview";
import { PreviewError, PreviewPlaceholder } from "./PreviewStates";
import { TextPreview } from "./TextPreview";
import { XlsxPreview } from "./XlsxPreview";

export function PreviewDialogHost() {
  const preview = useWorkspace((state) => state.preview);
  if (!preview) return null;
  // key：切换到另一份文件时重建渲染器，避免沿用上一份的加载状态。
  return <PreviewDialog key={preview.id} targetId={preview.id} />;
}

function PreviewDialog({ targetId }: { targetId: string }) {
  const data = useWorkspace((state) => state.data);
  const projectId = useWorkspace((state) => state.projectId);
  const rootPath = useWorkspace((state) => state.rootPath);
  const closePreview = useWorkspace((state) => state.closePreview);

  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const element = dialogRef.current;
    if (!element) return;
    if (!element.open) element.showModal();
    element.querySelector<HTMLElement>(".pv-close")?.focus();
  }, []);

  const missing = data.missing.includes(targetId);
  const file = fileFor(data, targetId) ?? (missing ? placeholderFile(targetId) : null);

  if (!file) {
    return (
      <dialog
        ref={dialogRef}
        className="dialog preview-dialog"
        aria-labelledby="previewTitle"
        onClose={closePreview}
      >
        <div className="pv-head">
          <h2 id="previewTitle">预览</h2>
          <button
            type="button"
            className="icon-btn pv-close"
            aria-label="关闭预览"
            onClick={closePreview}
          >
            <X />
          </button>
        </div>
        <div className="pv-body">
          <PreviewError detail="找不到这份文件，可能已经从清单中移除。" />
        </div>
      </dialog>
    );
  }

  const kind = previewKindOf(file);
  const ext = extensionOf(file);
  const path = pathFor(file, rootPath);
  const tooLarge =
    typeof file.bytes === "number" && file.bytes > MAX_PREVIEW_BYTES;

  let body;
  if (missing) {
    body = (
      <PreviewError
        detail={`文件已缺失：磁盘上已找不到「${file.name}」。把文件放回原路径后即可预览。`}
      />
    );
  } else if (!isTauriRuntime()) {
    body = (
      <PreviewPlaceholder
        kind={kind}
        note="浏览器预览无法读取本地磁盘。请在桌面应用中打开这个项目后查看真实内容。"
      />
    );
  } else if (projectId === null) {
    body = (
      <PreviewPlaceholder
        kind={kind}
        note="示例工作区没有真实文件。接入本地文件夹后，这里会显示文件内容。"
      />
    );
  } else if (tooLarge) {
    body = (
      <PreviewError
        detail={`文件大小为 ${file.size || "超过 20 MB"}，超过 20 MB 的预览上限，暂不加载。请用系统程序打开原文件。`}
      />
    );
  } else if (kind === "unsupported") {
    body = <PreviewError detail={unsupportedHint(file)} />;
  } else if (kind === "image") {
    body = <ImagePreview path={path} />;
  } else if (kind === "pdf") {
    body = <PdfPreview path={path} />;
  } else if (kind === "text") {
    body = <TextPreview path={path} />;
  } else if (kind === "docx") {
    body = <DocxPreview path={path} />;
  } else {
    body = <XlsxPreview path={path} />;
  }

  return (
    <dialog
      ref={dialogRef}
      className="dialog preview-dialog"
      aria-labelledby="previewTitle"
      aria-describedby="previewMeta"
      onClose={closePreview}
    >
      <header className="pv-head">
        <span className={`ref-kind ${file.type}`}>
          <FileIcon type={file.type} />
        </span>
        <div className="pv-headings">
          <h2 id="previewTitle">{file.name}</h2>
          <p id="previewMeta" className="pv-meta">
            {ext ? ext.toUpperCase() : "文件"}
            {file.size ? ` · ${file.size}` : ""}
            {file.modified && file.modified !== "—" ? ` · ${file.modified}` : ""}
          </p>
        </div>
        <button
          type="button"
          className="icon-btn pv-close"
          aria-label="关闭预览"
          title="关闭预览（Esc）"
          onClick={closePreview}
        >
          <X />
        </button>
      </header>

      {isNearPreview(kind) && !missing && (
        <p className="pv-near" role="note">
          近似预览，版式可能与原文件不同
        </p>
      )}

      <div className="pv-body">{body}</div>
    </dialog>
  );
}
