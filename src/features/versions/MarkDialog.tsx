/**
 * 添加/编辑标记弹窗（原型 `openMarkDialog`）。
 * 标记是文件级的短标签；清空已存在的标记即移除。空内容提交时就地报错。
 */
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { fileFor } from "@/lib/workspace";
import { useWorkspace } from "@/store/workspace";
import type { WorkspaceDialog } from "@/store/workspace";

type MarkDialogState = Extract<WorkspaceDialog, { kind: "mark" }>;

export function MarkDialog({ dialog }: { dialog: MarkDialogState }) {
  const data = useWorkspace((state) => state.data);
  const saveMark = useWorkspace((state) => state.saveMark);
  const closeDialog = useWorkspace((state) => state.closeDialog);

  const [error, setError] = useState("");
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const element = ref.current;
    if (!element || element.open) return;
    element.showModal();
    element.querySelector<HTMLElement>("[data-autofocus]")?.focus();
  }, []);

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
      className="dialog"
      aria-labelledby="markDialogTitle"
      onClose={closeDialog}
    >
      <form
        onSubmit={onSubmit}
        onInput={() => {
          if (error) setError("");
        }}
      >
        <h2 id="markDialogTitle">{mark ? "编辑标记" : "添加标记"}</h2>
        <p>用简短文字标注这份文件，例如「需复核」。</p>

        <label htmlFor="markText">标记</label>
        <input
          id="markText"
          name="text"
          maxLength={14}
          defaultValue={mark}
          data-autofocus
        />
        {mark && <p>清空内容可以移除标记。</p>}

        <p className="form-error" role="alert" hidden={!error}>
          {error}
        </p>

        <div className="dialog-actions">
          <button type="button" className="action-btn" onClick={closeDialog}>
            取消
          </button>
          <button type="submit" className="action-btn primary">
            保存标记
          </button>
        </div>
      </form>
    </dialog>
  );
}
