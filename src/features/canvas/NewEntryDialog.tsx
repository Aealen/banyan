/**
 * 新建空文件 / 文件夹弹窗（画布右键空白 → 新建文件 / 新建文件夹）。
 *
 * 名字必填，只接受纯名字（不带路径分隔符）；后端会再校验一次，
 * 同名时追加全角序号不覆盖已有内容，文件没写扩展名时补 `.txt`。
 */
import { FilePlus2, FolderPlus, X } from "lucide-react";
import { useState } from "react";
import type { FormEvent } from "react";
import "@/features/overlays.css";
import { useDialogFocus } from "@/features/overlays/useDialogFocus";
import { folderName } from "@/lib/sample";
import { useWorkspace } from "@/store/workspace";
import type { WorkspaceDialog } from "@/store/workspace";

type NewEntryDialogState = Extract<WorkspaceDialog, { kind: "newEntry" }>;

export function NewEntryDialog({ dialog }: { dialog: NewEntryDialogState }) {
  const folder = useWorkspace((state) => state.folder);
  const createEntry = useWorkspace((state) => state.createEntry);
  const closeDialog = useWorkspace((state) => state.closeDialog);

  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const { ref, onCancel } = useDialogFocus<HTMLDialogElement>({
    locked: submitting,
  });

  const isFolder = dialog.entryKind === "folder";
  const errorId = "newEntryError";

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    const values = new FormData(event.currentTarget);
    const name = String(values.get("name") ?? "");
    if (!name.trim()) {
      setError("请填写名称。");
      return;
    }
    setSubmitting(true);
    const message = await createEntry(name);
    setSubmitting(false);
    if (message) setError(message);
  };

  return (
    <dialog
      ref={ref}
      className="dialog dialog-panel"
      aria-labelledby="newEntryTitle"
      aria-describedby="newEntryDesc"
      onCancel={onCancel}
      onClose={closeDialog}
    >
      <form
        className="dialog-form"
        aria-busy={submitting}
        onSubmit={onSubmit}
        onInput={() => {
          if (error) setError("");
        }}
      >
        <header className="dialog-head">
          <span className="dialog-icon" aria-hidden="true">
            {isFolder ? <FolderPlus /> : <FilePlus2 />}
          </span>
          <div className="dialog-headings">
            <h2 id="newEntryTitle">{isFolder ? "新建文件夹" : "新建文件"}</h2>
            <p id="newEntryDesc">
              将创建在「{folderName(folder)}」里，直接写入磁盘。同名不会覆盖，会自动追加序号。
            </p>
          </div>
          <button
            type="button"
            className="icon-btn dialog-close"
            aria-label="关闭"
            onClick={closeDialog}
            disabled={submitting}
          >
            <X />
          </button>
        </header>

        <div className="dialog-body">
          <label htmlFor="newEntryName">名称</label>
          <input
            id="newEntryName"
            name="name"
            maxLength={60}
            placeholder={isFolder ? "如：阶段资料" : "如：评审纪要.txt"}
            data-autofocus
            disabled={submitting}
            aria-invalid={error ? true : undefined}
            aria-describedby={
              error ? "newEntryHint newEntryError" : "newEntryHint"
            }
          />
          <p id="newEntryHint" className="dialog-hint">
            {isFolder ? "只填名字，不要带路径。" : "不写扩展名时会自动补 .txt。"}
          </p>

          {error && (
            <p id={errorId} className="form-error" role="alert">
              {error}
            </p>
          )}
        </div>

        <footer className="dialog-actions">
          <button
            type="button"
            className="action-btn"
            onClick={closeDialog}
            disabled={submitting}
          >
            取消
          </button>
          <button type="submit" className="action-btn primary" disabled={submitting}>
            {submitting ? "创建中…" : isFolder ? "创建文件夹" : "创建文件"}
          </button>
        </footer>
      </form>
    </dialog>
  );
}

export function NewEntryDialogHost() {
  const dialog = useWorkspace((state) => state.dialog);
  if (dialog?.kind !== "newEntry") return null;
  return <NewEntryDialog dialog={dialog} />;
}
