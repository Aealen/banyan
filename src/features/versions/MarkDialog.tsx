/**
 * 添加/编辑标记弹窗（原型 `openMarkDialog`）。
 * 标记是文件级的短标签；清空已存在的标记即移除。空内容提交时就地报错。
 */
import { Tag, X } from "lucide-react";
import { useState } from "react";
import type { FormEvent } from "react";
import "@/features/overlays.css";
import { useDialogFocus } from "@/features/overlays/useDialogFocus";
import { fileFor } from "@/lib/workspace";
import { useWorkspace } from "@/store/workspace";
import type { WorkspaceDialog } from "@/store/workspace";

type MarkDialogState = Extract<WorkspaceDialog, { kind: "mark" }>;

export function MarkDialog({ dialog }: { dialog: MarkDialogState }) {
  const data = useWorkspace((state) => state.data);
  const saveMark = useWorkspace((state) => state.saveMark);
  const closeDialog = useWorkspace((state) => state.closeDialog);

  const [error, setError] = useState("");
  const { ref, onCancel } = useDialogFocus<HTMLDialogElement>();

  const file = fileFor(data, dialog.targetId);
  if (!file) return null;

  const mark = data.marks[dialog.targetId] ?? "";

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const message = saveMark(dialog.targetId, String(values.get("text") ?? ""));
    if (message) setError(message);
  };

  return (
    <dialog
      ref={ref}
      className="dialog dialog-panel"
      aria-labelledby="markDialogTitle"
      aria-describedby="markDialogDesc"
      onCancel={onCancel}
      onClose={closeDialog}
    >
      <form
        className="dialog-form"
        onSubmit={onSubmit}
        onInput={() => {
          if (error) setError("");
        }}
      >
        <header className="dialog-head">
          <span className="dialog-icon" aria-hidden="true">
            <Tag />
          </span>
          <div className="dialog-headings">
            <h2 id="markDialogTitle">{mark ? "编辑标记" : "添加标记"}</h2>
            <p id="markDialogDesc">
              用简短文字标注这份文件，例如「需复核」。
            </p>
          </div>
          <button
            type="button"
            className="icon-btn dialog-close"
            aria-label="关闭"
            onClick={closeDialog}
          >
            <X />
          </button>
        </header>

        <div className="dialog-body">
          <label htmlFor="markText">标记</label>
          <input
            id="markText"
            name="text"
            maxLength={14}
            defaultValue={mark}
            data-autofocus
            aria-invalid={error ? true : undefined}
            aria-describedby={
              error ? "markHint markError" : "markHint"
            }
          />
          <p id="markHint" className="dialog-hint">
            {mark ? "清空内容可以移除标记。" : "标记会显示在文件卡片上。"}
          </p>

          {error && (
            <p id="markError" className="form-error" role="alert">
              {error}
            </p>
          )}
        </div>

        <footer className="dialog-actions">
          <button type="button" className="action-btn" onClick={closeDialog}>
            取消
          </button>
          <button type="submit" className="action-btn primary">
            保存标记
          </button>
        </footer>
      </form>
    </dialog>
  );
}
