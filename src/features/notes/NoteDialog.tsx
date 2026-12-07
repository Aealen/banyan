/**
 * 添加/编辑便签弹窗（原型 `openNoteDialog`）。
 *
 * 正文必填；关联文件可选，选「独立放在画布上」即独立节点。新增便签会
 * 落在当前目录，优先靠近关联文件；编辑时保持原位。
 */
import { StickyNote, X } from "lucide-react";
import { useState } from "react";
import type { FormEvent } from "react";
import "@/features/overlays.css";
import { useDialogFocus } from "@/features/overlays/useDialogFocus";
import { folderPathLabel } from "@/features/versions/model";
import { fileFor } from "@/lib/workspace";
import { useWorkspace } from "@/store/workspace";
import type { WorkspaceDialog } from "@/store/workspace";

type NoteDialogState = Extract<WorkspaceDialog, { kind: "note" }>;

export function NoteDialog({ dialog }: { dialog: NoteDialogState }) {
  const data = useWorkspace((state) => state.data);
  const selected = useWorkspace((state) => state.selected);
  const saveNote = useWorkspace((state) => state.saveNote);
  const closeDialog = useWorkspace((state) => state.closeDialog);

  const [error, setError] = useState("");
  const { ref, onCancel } = useDialogFocus<HTMLDialogElement>();

  const note = dialog.noteId ? data.notes[dialog.noteId] : undefined;
  if (dialog.noteId && !note) return null;

  const defaultTarget = note?.target ?? fileFor(data, selected)?.id ?? "";

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const message = saveNote({
      noteId: dialog.noteId,
      text: String(values.get("text") ?? ""),
      target: String(values.get("target") ?? ""),
    });
    if (message) setError(message);
  };

  return (
    <dialog
      ref={ref}
      className="dialog dialog-panel"
      aria-labelledby="noteDialogTitle"
      aria-describedby="noteDialogDesc"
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
            <StickyNote />
          </span>
          <div className="dialog-headings">
            <h2 id="noteDialogTitle">{note ? "编辑便签" : "添加便签"}</h2>
            <p id="noteDialogDesc">
              {note
                ? "修改便签内容，或重新选择它关联的文件。"
                : "便签会落在当前画布上，可关联一份文件，也可独立放置。"}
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
          <label htmlFor="noteText">便签内容</label>
          <textarea
            id="noteText"
            name="text"
            maxLength={250}
            defaultValue={note?.text ?? ""}
            required
            data-autofocus
            aria-invalid={error ? true : undefined}
            aria-describedby={
              error ? "noteHint noteError" : "noteHint"
            }
          />
          <p id="noteHint" className="dialog-hint">
            最多 250 字，换行会原样保留。
          </p>

          <label htmlFor="noteTarget">关联文件（可选）</label>
          <select id="noteTarget" name="target" defaultValue={defaultTarget}>
            <option value="">独立放在画布上</option>
            {data.files.map((file) => (
              <option key={file.id} value={file.id}>
                {file.name} · {folderPathLabel(file.dir)}
              </option>
            ))}
          </select>

          {error && (
            <p id="noteError" className="form-error" role="alert">
              {error}
            </p>
          )}
        </div>

        <footer className="dialog-actions">
          <button type="button" className="action-btn" onClick={closeDialog}>
            取消
          </button>
          <button type="submit" className="action-btn primary">
            {note ? "保存便签" : "添加便签"}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
