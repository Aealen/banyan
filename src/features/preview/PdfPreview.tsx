/**
 * PDF 预览：pdfjs-dist 在 WebView 内逐页渲染到 canvas。
 *
 * - worker 用 Vite 的 `?url` 资产引入，桌面端不依赖 CDN；
 * - 逐页按容器宽度等比缩放，最多按 2 倍设备像素渲染；
 * - 20 MB 以上的 PDF 会在读取阶段被截断，通常无法解析，这里统一按
 *   「无法预览」提示，避免白屏。
 */
import { useEffect, useRef, useState } from "react";
import type { PDFDocumentLoadingTask, PDFDocumentProxy } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import {
  base64ToBytes,
  previewErrorMessage,
  readFileBase64,
} from "@/lib/preview";
import { PreviewError, PreviewLoading } from "./PreviewStates";

let workerConfigured = false;

async function loadPdfjs() {
  const pdfjs = await import("pdfjs-dist");
  if (!workerConfigured) {
    pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
    workerConfigured = true;
  }
  return pdfjs;
}

type State =
  | { status: "loading" }
  | { status: "ready"; doc: PDFDocumentProxy; truncated: boolean }
  | { status: "error"; message: string };

export function PdfPreview({ path }: { path: string }) {
  const [state, setState] = useState<State>({ status: "loading" });
  const [renderError, setRenderError] = useState<string | null>(null);
  const hostRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    let task: PDFDocumentLoadingTask | null = null;
    setState({ status: "loading" });
    setRenderError(null);

    void (async () => {
      try {
        const payload = await readFileBase64(path);
        const pdfjs = await loadPdfjs();
        task = pdfjs.getDocument({ data: base64ToBytes(payload.base64) });
        const doc = await task.promise;
        if (!alive) {
          void task.destroy();
          return;
        }
        setState({ status: "ready", doc, truncated: payload.truncated });
      } catch (error) {
        if (alive) setState({ status: "error", message: previewErrorMessage(error) });
      }
    })();

    return () => {
      alive = false;
      // 用 loadingTask 销毁，worker 才会真正释放。
      if (task) void task.destroy();
    };
  }, [path]);

  // 文档就绪后逐页渲染；尺寸取容器当前宽度。
  useEffect(() => {
    if (state.status !== "ready") return;
    const host = hostRef.current;
    if (!host) return;

    let cancelled = false;
    host.replaceChildren();

    void (async () => {
      try {
        const width = Math.max(320, host.clientWidth || 640);
        const ratio = Math.min(2, Math.max(1, window.devicePixelRatio || 1));

        for (let number = 1; number <= state.doc.numPages; number += 1) {
          if (cancelled) return;
          const page = await state.doc.getPage(number);
          const base = page.getViewport({ scale: 1 });
          const viewport = page.getViewport({ scale: (width - 2) / base.width });

          const canvas = document.createElement("canvas");
          canvas.className = "pv-pdf-page";
          canvas.width = Math.floor(viewport.width * ratio);
          canvas.height = Math.floor(viewport.height * ratio);
          canvas.style.width = `${Math.floor(viewport.width)}px`;
          canvas.style.height = `${Math.floor(viewport.height)}px`;
          host.appendChild(canvas);

          await page.render({
            canvas,
            viewport,
            transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0],
          }).promise;
          page.cleanup();
        }
      } catch (error) {
        if (!cancelled) setRenderError(previewErrorMessage(error));
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [state]);

  if (state.status === "loading") return <PreviewLoading label="正在解析 PDF…" />;
  if (state.status === "error") return <PreviewError detail={state.message} />;

  return (
    <div className="pv-pdf-wrap">
      {state.truncated && (
        <p className="pv-warn" role="note">
          文件超过 20 MB，仅载入了前 20 MB；若页面缺失或无法解析，请用系统程序打开原文件。
        </p>
      )}
      <p className="pv-pdf-meta">共 {state.doc.numPages} 页</p>
      {renderError && <PreviewError detail={`页面渲染失败：${renderError}`} />}
      <div className="pv-pdf" ref={hostRef} />
    </div>
  );
}
