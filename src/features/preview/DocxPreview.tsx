/**
 * Word（docx）近似预览：mammoth 转 HTML，只读展示。
 *
 * 只做内容可读，不还原分页、页眉页脚与精确版式；界面顶部固定标注差异。
 * 旧版 .doc 不在支持范围（见 lib/preview 的 unsupportedHint）。
 */
import { useEffect, useState } from "react";
import {
  base64ToBytes,
  previewErrorMessage,
  readFileBase64,
} from "@/lib/preview";
import { PreviewError, PreviewLoading } from "./PreviewStates";

type State =
  | { status: "loading" }
  | { status: "ready"; html: string; truncated: boolean }
  | { status: "error"; message: string };

export function DocxPreview({ path }: { path: string }) {
  const [state, setState] = useState<State>({ status: "loading" });

  useEffect(() => {
    let alive = true;
    setState({ status: "loading" });

    void (async () => {
      try {
        const payload = await readFileBase64(path);
        const bytes = base64ToBytes(payload.base64);
        const module = await import("mammoth");
        const convertToHtml = module.default?.convertToHtml ?? module.convertToHtml;
        const result = await convertToHtml({
          arrayBuffer: bytes.buffer as ArrayBuffer,
        });
        if (!alive) return;
        setState({
          status: "ready",
          html: result.value || "<p>文档里没有可显示的文本。</p>",
          truncated: payload.truncated,
        });
      } catch (error) {
        if (alive) setState({ status: "error", message: previewErrorMessage(error) });
      }
    })();

    return () => {
      alive = false;
    };
  }, [path]);

  if (state.status === "loading") return <PreviewLoading label="正在解析 Word 文档…" />;
  if (state.status === "error") return <PreviewError detail={state.message} />;

  return (
    <div className="pv-doc">
      {state.truncated && (
        <p className="pv-warn" role="note">
          文件超过 20 MB，仅载入了前 20 MB，内容可能不完整。
        </p>
      )}
      {/*
        mammoth 只输出文档自身的段落/表格 HTML，不执行脚本；
        图片以内联 data URI 形式带出，不发起外部请求。
      */}
      <div className="pv-rich" dangerouslySetInnerHTML={{ __html: state.html }} />
    </div>
  );
}
