/**
 * 文本 / 代码 / Markdown 预览：只读前 128 KB，等宽显示。
 * Markdown 按纯文本呈现——M1 的目标是「看清内容」，不做排版还原。
 */
import { useEffect, useState } from "react";
import {
  TEXT_PREVIEW_BYTES,
  previewErrorMessage,
  readTextPreview,
} from "@/lib/preview";
import { PreviewError, PreviewLoading } from "./PreviewStates";

type State =
  | { status: "loading" }
  | { status: "ready"; text: string; truncated: boolean }
  | { status: "error"; message: string };

export function TextPreview({ path }: { path: string }) {
  const [state, setState] = useState<State>({ status: "loading" });

  useEffect(() => {
    let alive = true;
    setState({ status: "loading" });

    void (async () => {
      try {
        const text = await readTextPreview(path);
        if (!alive) return;
        const encoded = new TextEncoder().encode(text).length;
        setState({
          status: "ready",
          text,
          // 读满上限时大概率还有后续内容；这里只说「可能被截断」。
          truncated: encoded >= TEXT_PREVIEW_BYTES,
        });
      } catch (error) {
        if (alive) setState({ status: "error", message: previewErrorMessage(error) });
      }
    })();

    return () => {
      alive = false;
    };
  }, [path]);

  if (state.status === "loading") return <PreviewLoading label="正在读取文本…" />;
  if (state.status === "error") return <PreviewError detail={state.message} />;

  return (
    <div className="pv-text-wrap">
      {state.truncated && (
        <p className="pv-warn" role="note">
          文件较大，仅显示前 128 KB。
        </p>
      )}
      {state.text ? (
        <pre className="pv-text">{state.text}</pre>
      ) : (
        <p className="pv-state">这个文件是空的。</p>
      )}
    </div>
  );
}
