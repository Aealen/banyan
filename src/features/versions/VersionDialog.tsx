/**
 * 「新建修订版 / 基于此版另开方案」弹窗。
 *
 * 结构与原型 `openVersionDialog` 一致：
 * 来源说明 → 方案名称（仅另开方案）→ 文件来源（复制文件/已有文件）→
 * 这一版的名称 → 修改说明。表单错误就地显示，弹窗保持打开；
 * Esc 或「取消」关闭后由 store 把焦点还给触发按钮。
 */
import { GitBranchPlus, X } from "lucide-react";
import { useState } from "react";
import type { FormEvent } from "react";
import "@/features/overlays.css";
import { useDialogFocus } from "@/features/overlays/useDialogFocus";
import { fileFor } from "@/lib/workspace";
import { useWorkspace } from "@/store/workspace";
import type { WorkspaceDialog } from "@/store/workspace";
import {
  folderPathLabel,
  versionCandidates,
  versionSourceLabel,
} from "./model";
import type { VersionMethod } from "./model";

type VersionDialogState = Extract<WorkspaceDialog, { kind: "version" }>;

export function VersionDialog({ dialog }: { dialog: VersionDialogState }) {
  const data = useWorkspace((state) => state.data);
  const folder = useWorkspace((state) => state.folder);
  const projectId = useWorkspace((state) => state.projectId);
  const createVersion = useWorkspace((state) => state.createVersion);
  const closeDialog = useWorkspace((state) => state.closeDialog);

  // 拖线建关系带过来的目标文件：直接预选「选用已有文件」并选中它。
  const candidates = versionCandidates(data, dialog.targetId);
  const presetExisting =
    dialog.existingId && candidates.some((item) => item.id === dialog.existingId)
      ? dialog.existingId
      : "";
  // 拖过来的文件不可用（例如已经登记过版本）：不能静默回落到「复制一份」，
  // 否则用户以为在登记关系，实际却复制出一个新文件。保持 existing 模式并说明原因。
  const unusableExisting =
    dialog.existingId && !presetExisting ? dialog.existingId : "";

  const [method, setMethod] = useState<VersionMethod>(
    dialog.existingId ? "existing" : "copy",
  );
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const { ref, onCancel } = useDialogFocus<HTMLDialogElement>({
    locked: submitting,
  });

  const file = fileFor(data, dialog.targetId);

  if (!file) return null;

  const submitLabel = dialog.fork ? "创建方案" : "创建修订版";
  const existingLabel = dialog.fork ? "登记新方案" : "登记修订版";
  const acceptLabel = method === "existing" ? existingLabel : submitLabel;

  const existingDescription = [
    unusableExisting ? "versionExistingNote" : "",
    error && method === "existing" ? "versionError" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    const values = new FormData(event.currentTarget);
    setSubmitting(true);
    try {
      const message = await createVersion({
        targetId: dialog.targetId,
        fork: dialog.fork,
        routeName: String(values.get("route") ?? ""),
        method,
        existingId: String(values.get("existing") ?? ""),
        title: String(values.get("title") ?? ""),
        summary: String(values.get("summary") ?? ""),
      });
      if (message) setError(message);
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <dialog
      ref={ref}
      className="dialog dialog-panel"
      aria-labelledby="versionDialogTitle"
      aria-describedby="versionDialogDesc"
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
            <GitBranchPlus />
          </span>
          <div className="dialog-headings">
            <h2 id="versionDialogTitle">
              {dialog.fork ? "基于此版另开方案" : "新建修订版"}
            </h2>
            <p id="versionDialogDesc">
              {dialog.fork
                ? "从所选版本另开一套方案，之后可以单独修订。"
                : "沿用当前方案，记录一份新的修订版。"}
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
          <div className="source-box">
            来源 · {versionSourceLabel(data, dialog.targetId)}
          </div>

          {dialog.fork && (
            <>
              <label htmlFor="newRoute">方案名称</label>
              <input
                id="newRoute"
                name="route"
                maxLength={36}
                placeholder="如：分期实施方案"
                required
                data-autofocus
                disabled={submitting}
                aria-invalid={error && dialog.fork ? true : undefined}
                aria-describedby={
                  error && dialog.fork ? "versionError" : undefined
                }
              />
            </>
          )}

          <div className="dialog-section">
            <label htmlFor="versionMethod">文件来源</label>
            <select
              id="versionMethod"
              name="method"
              value={method}
              data-autofocus={dialog.fork ? undefined : true}
              disabled={submitting}
              onChange={(event) =>
                setMethod(event.target.value === "existing" ? "existing" : "copy")
              }
            >
              <option value="copy">
                {projectId === null ? "创建一份示例副本" : "复制一份文件"}
              </option>
              {(candidates.length > 0 || unusableExisting) && (
                <option value="existing">选用已有文件</option>
              )}
            </select>

            <p id="copyLocation" className="dialog-hint" hidden={method === "existing"}>
              {projectId === null
                ? `示例副本将放在「${folderPathLabel(folder)}」。`
                : "将在源文件所在目录复制一份，并放入当前画布。"}
            </p>

            <div
              id="existingChoice"
              className="dialog-choice"
              hidden={method !== "existing"}
            >
              {unusableExisting && (
                <p id="versionExistingNote" className="form-note" role="status">
                  「{fileFor(data, unusableExisting)?.name ?? "这份文件"}
                  」已经登记过版本，不能作为这次修订的目标；请另外选一份文件，或改用参考资料关系。
                </p>
              )}
              <label htmlFor="existingFile">登记为新版的文件</label>
              <select
                id="existingFile"
                name="existing"
                disabled={submitting || method !== "existing"}
                required={method === "existing"}
                defaultValue={presetExisting}
                aria-invalid={
                  error && method === "existing" ? true : undefined
                }
                aria-describedby={existingDescription || undefined}
              >
                <option value="">选择一份文件</option>
                {candidates.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name} · {folderPathLabel(item.dir)}
                  </option>
                ))}
              </select>
              <p className="dialog-hint">可选工作区内尚未登记为版本的文件。</p>
            </div>
          </div>

          <label htmlFor="newTitle">这一版的名称（可选）</label>
          <input
            id="newTitle"
            name="title"
            maxLength={48}
            placeholder="如：补充评审意见"
            disabled={submitting}
          />

          <label htmlFor="newSummary">修改说明（可选）</label>
          <textarea
            id="newSummary"
            name="summary"
            maxLength={240}
            disabled={submitting}
          />

          {error && (
            <p id="versionError" className="form-error" role="alert">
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
            {submitting ? "处理中…" : acceptLabel}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
