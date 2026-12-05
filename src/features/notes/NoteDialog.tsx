/**
 * 添加/编辑便签弹窗（原型 `openNoteDialog`）。
 *
 * 正文必填；关联文件可选，选「独立放在画布上」即独立节点。新增便签会
 * 落在当前目录，优先靠近关联文件；编辑时保持原位。
 */
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { fileFor } from "@/lib/workspace";
import { folderPathLabel } from "@/features/versions/model";
import { useWorkspace } from "@/store/workspace";
import type { WorkspaceDialog } from "@/store/workspace";

type NoteDialogState = Extract<WorkspaceDialog, { kind: "note" }>;

export function NoteDialog({ dialog }: { dialog: NoteDialogState }) {
  const data = useWorkspace((state) => state.data);
  const selected = useWorkspace((state) => state.selected);
  const saveNote = useWorkspace((state) => state.saveNote);
  const closeDialog = useWorkspace((state) => state.closeDialog);

  const [error, setError] = useState("");
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const element = ref.current;
    if (!element || element.open) return;
    element.showModal();
    element.querySelector<HTMLElement>("[data-autofocus]")?.focus();
  }, []);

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
      className="dialog"
      aria-labelledby="noteDialogTitle"
      onClose={closeDialog}
    >
      <form
        onSubmit={onSubmit}
        onInput={() => {
          if (error) setError("");
        }}
      >
        <h2 id="noteDialogTitle">{note ? "编辑便签" : "添加便签"}</h2>

        <label htmlFor="noteText">便签内容</label>
        <textarea
          id="noteText"
          name="text"
          maxLength={250}
          defaultValue={note?.text ?? ""}
          required
          data-autofocus
        />

        <label htmlFor="noteTarget">关联文件（可选）</label>
        <select id="noteTarget" name="target" defaultValue={defaultTarget}>
          <option value="">独立放在画布上</option>
          {data.files.map((file) => (
            <option key={file.id} value={file.id}>
              {file.name} · {folderPathLabel(file.dir)}
            </option>
          ))}
        </select>

        <p className="form-error" role="alert" hidden={!error}>
          {error}
        </p>

        <div className="dialog-actions">
          <button type="button" className="action-btn" onClick={closeDialog}>
            取消
          </button>
          <button type="submit" className="action-btn primary">
            {note ? "保存便签" : "添加便签"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
