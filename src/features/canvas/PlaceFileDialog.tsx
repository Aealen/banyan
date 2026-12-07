/**
 * 「放入文件」弹窗（原型 `openPlaceDialog`）。
 *
 * 只列出尚未在当前层画布上的文件，选项后标注文件所在目录；选中后由
 * store.placeFile 在画布空闲位置生成引用卡片。已经在画布上的文件不出现在
 * 列表里，因此不会重复放入。
 */
import { FileInput, X } from "lucide-react";
import type { FormEvent } from "react";
import "@/features/overlays.css";
import { folderPathLabel } from "@/features/versions/model";
import { useDialogFocus } from "@/features/overlays/useDialogFocus";
import { folderName } from "@/lib/sample";
import { fileFor, hasCard } from "@/lib/workspace";
import { useWorkspace } from "@/store/workspace";

export function PlaceFileDialog() {
  const data = useWorkspace((state) => state.data);
  const folder = useWorkspace((state) => state.folder);
  const selected = useWorkspace((state) => state.selected);
  const placeFile = useWorkspace((state) => state.placeFile);
  const closeDialog = useWorkspace((state) => state.closeDialog);

  const { ref, onCancel } = useDialogFocus<HTMLDialogElement>();

  const candidates = data.files.filter((file) => !hasCard(data, folder, file.id));

  // 默认选中：详情里选中的文件（且仍在候选里）→ 当前目录里的文件 → 第一份。
  const selectedFile = fileFor(data, selected);
  const preferred =
    selectedFile && candidates.some((file) => file.id === selectedFile.id)
      ? selectedFile.id
      : candidates.find((file) => file.dir === folder)?.id ?? candidates[0]?.id ?? "";

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const id = String(new FormData(event.currentTarget).get("file") ?? "");
    if (id) placeFile(id);
  };

  return (
    <dialog
      ref={ref}
      className="dialog dialog-panel"
      aria-labelledby="placeDialogTitle"
      aria-describedby="placeDialogHint"
      onCancel={onCancel}
      onClose={closeDialog}
    >
      <form className="dialog-form" onSubmit={onSubmit}>
        <header className="dialog-head">
          <span className="dialog-icon" aria-hidden="true">
            <FileInput />
          </span>
          <div className="dialog-headings">
            <h2 id="placeDialogTitle">放入文件</h2>
            <p id="placeDialogHint">
              将文件引用放入「{folderName(folder)}」。文件保留在原目录，可随时移出画布。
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
          {candidates.length === 0 ? (
            <div className="source-box">
              当前画布已放下工作区里的全部文件，没有可再放入的条目。
            </div>
          ) : (
            <>
              <label htmlFor="placeFile">工作区文件</label>
              <select
                id="placeFile"
                name="file"
                defaultValue={preferred}
                data-autofocus
              >
                {candidates.map((file) => (
                  <option key={file.id} value={file.id}>
                    {file.name} · {folderPathLabel(file.dir)}
                  </option>
                ))}
              </select>
              <p className="dialog-hint">
                只列出尚未放进当前画布的文件。
              </p>
            </>
          )}
        </div>

        <footer className="dialog-actions">
          <button type="button" className="action-btn" onClick={closeDialog}>
            {candidates.length === 0 ? "关闭" : "取消"}
          </button>
          {candidates.length > 0 && (
            <button type="submit" className="action-btn primary">
              放入画布
            </button>
          )}
        </footer>
      </form>
    </dialog>
  );
}
