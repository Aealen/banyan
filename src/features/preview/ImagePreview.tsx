/**
 * 图片预览：Rust 读取 → base64 → Blob URL。
 * Blob URL 在卸载时回收；超过 20 MB 的文件由 Rust 截断，这里给出提示。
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
  | { status: "ready"; src: string; truncated: boolean }
  | { status: "error"; message: string };

export function ImagePreview({ path }: { path: string }) {
  const [state, setState] = useState<State>({ status: "loading" });

  useEffect(() => {
    let alive = true;
    let objectUrl: string | null = null;
    setState({ status: "loading" });

    void (async () => {
      try {
        const payload = await readFileBase64(path);
        const bytes = base64ToBytes(payload.base64);
        // base64ToBytes 每次新建完整缓冲区，直接取 buffer 作为 BlobPart。
        const blob = new Blob([bytes.buffer as ArrayBuffer], {
          type: payload.mime || "application/octet-stream",
        });
        objectUrl = URL.createObjectURL(blob);
        if (!alive) {
          URL.revokeObjectURL(objectUrl);
          return;
        }
        setState({ status: "ready", src: objectUrl, truncated: payload.truncated });
      } catch (error) {
        if (alive) setState({ status: "error", message: previewErrorMessage(error) });
      }
    })();

    return () => {
      alive = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [path]);

  if (state.status === "loading") return <PreviewLoading label="正在载入图片…" />;
  if (state.status === "error") return <PreviewError detail={state.message} />;

  return (
    <div className="pv-image-wrap">
      {state.truncated && (
        <p className="pv-warn" role="note">
          文件超过 20 MB，只载入了前 20 MB，图片可能不完整。
        </p>
      )}
      <img
        className="pv-image"
        src={state.src}
        alt="图片预览"
        onError={() => setState({ status: "error", message: "图片解码失败，文件可能已损坏或格式不受支持。" })}
      />
    </div>
  );
}
