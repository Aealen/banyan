/**
 * 预览的类型分流与 Tauri 调用封装。
 *
 * 渲染器不直接 invoke：统一从这里拿 base64 / 文本，错误文案也只在一处兜底。
 * 真正的越权与 20 MB 截断校验在 Rust 侧（`src-tauri/src/preview.rs`）。
 */
import { invoke } from "@tauri-apps/api/core";
import type { FileEntry } from "@/lib/workspace";

/** Rust 侧允许读取的最大字节数（20 MB）。 */
export const MAX_PREVIEW_BYTES = 20 * 1024 * 1024;
/** 文本预览最多读取 128 KB。 */
export const TEXT_PREVIEW_BYTES = 128 * 1024;

export type PreviewKind = "image" | "pdf" | "text" | "docx" | "xlsx" | "unsupported";

const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "webp", "gif", "svg"]);
const TEXT_EXTS = new Set([
  "txt",
  "text",
  "log",
  "md",
  "markdown",
  "json",
  "js",
  "jsx",
  "ts",
  "tsx",
  "css",
  "html",
  "htm",
  "xml",
  "yaml",
  "yml",
  "toml",
  "ini",
  "cfg",
  "env",
  "py",
  "rs",
  "java",
  "kt",
  "c",
  "h",
  "cc",
  "cpp",
  "cs",
  "go",
  "rb",
  "php",
  "sh",
  "bash",
  "bat",
  "ps1",
  "sql",
]);

/** 文件扩展名（小写、不含点）；优先用扫描结果，示例数据从文件名推断。 */
export function extensionOf(file: FileEntry): string {
  const fromEntry = file.ext?.replace(/^\./, "").toLowerCase();
  if (fromEntry) return fromEntry;
  const name = file.name.toLowerCase();
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1) : "";
}

export function previewKindOf(file: FileEntry): PreviewKind {
  const ext = extensionOf(file);
  if (IMAGE_EXTS.has(ext)) return "image";
  if (ext === "pdf") return "pdf";
  if (TEXT_EXTS.has(ext)) return "text";
  if (ext === "docx") return "docx";
  if (ext === "xlsx" || ext === "xls" || ext === "csv") return "xlsx";
  return "unsupported";
}

/** Office 两类只做近似预览，界面必须固定标注版式差异。 */
export function isNearPreview(kind: PreviewKind): boolean {
  return kind === "docx" || kind === "xlsx";
}

/** 旧版 .doc / 其它二进制格式的说明文案。 */
export function unsupportedHint(file: FileEntry): string {
  const ext = extensionOf(file);
  if (ext === "doc") return "旧版 .doc 暂不支持预览，请在 Word 中另存为 .docx 后再试。";
  return ext ? `暂不支持预览 .${ext} 文件。` : "暂不支持预览这类文件。";
}

export interface Base64Payload {
  mime: string;
  base64: string;
  truncated: boolean;
}

/** 读取文件（最多 20 MB）并返回 base64；路径必须位于当前项目根内。 */
export function readFileBase64(path: string): Promise<Base64Payload> {
  return invoke<Base64Payload>("read_file_base64", {
    path,
    maxBytes: MAX_PREVIEW_BYTES,
  });
}

/** 读取文本前 128 KB；Rust 侧同样会夹在 20 MB 以内。 */
export function readTextPreview(path: string): Promise<string> {
  return invoke<string>("read_text_preview", {
    path,
    maxBytes: TEXT_PREVIEW_BYTES,
  });
}

/** base64 → 字节；用于构造 Blob 或交给 pdf.js / SheetJS。 */
export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

/** 错误统一成可读文案；Rust 返回的字符串本身就是中文说明。 */
export function previewErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return String(error);
}
