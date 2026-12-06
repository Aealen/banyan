/**
 * 「新建修订版 / 基于此版另开方案」弹窗。
 *
 * 结构与原型 `openVersionDialog` 一致：
 * 来源说明 → 方案名称（仅另开方案）→ 文件来源（复制文件/已有文件）→
 * 这一版的名称 → 修改说明。表单错误就地显示，弹窗保持打开；
 * Esc 或「取消」关闭后由 store 把焦点还给触发按钮。
 */
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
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
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const element = ref.current;
    if (!element || element.open) return;
    element.showModal();
    element.querySelector<HTMLElement>("[data-autofocus]")?.focus();
  }, []);

  const file = fileFor(data, dialog.targetId);

  if (!file) return null;

  const submitLabel = dialog.fork ? "创建方案" : "创建修订版";
  const existingLabel = dialog.fork ? "登记新方案" : "登记修订版";
  const acceptLabel = method === "existing" ? existingLabel : submitLabel;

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
      className="dialog"
      aria-labelledby="versionDialogTitle"
      onCancel={(event) => {
        // 复制/登记进行中不允许 Esc 关掉弹窗，避免结果回来时界面已消失。
        if (submitting) event.preventDefault();
      }}
      onClose={closeDialog}
    >
      <form
        onSubmit={onSubmit}
        onInput={() => {
          if (error) setError("");
        }}
      >
        <h2 id="versionDialogTitle">
          {dialog.fork ? "基于此版另开方案" : "新建修订版"}
        </h2>
        <p>
          {dialog.fork
            ? "从所选版本另开一套方案，之后可以单独修订。"
            : "沿用当前方案，记录一份新的修订版。"}
        </p>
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
            />
          </>
        )}

        <label htmlFor="versionMethod">文件来源</label>
        <select
          id="versionMethod"
          name="method"
          value={method}
          data-autofocus={dialog.fork ? undefined : true}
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

        <p id="copyLocation" hidden={method === "existing"}>
          {projectId === null
            ? `示例副本将放在「${folderPathLabel(folder)}」。`
            : "将在源文件所在目录复制一份，并放入当前画布。"}
        </p>

        <div id="existingChoice" hidden={method !== "existing"}>
          {unusableExisting && (
            <p className="form-note" role="status">
              「{fileFor(data, unusableExisting)?.name ?? "这份文件"}
              」已经登记过版本，不能作为这次修订的目标；请另外选一份文件，或改用参考资料关系。
            </p>
          )}
          <label htmlFor="existingFile">登记为新版的文件</label>
          <select
            id="existingFile"
            name="existing"
            disabled={method !== "existing"}
            required={method === "existing"}
            defaultValue={presetExisting}
          >
            <option value="">选择一份文件</option>
            {candidates.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name} · {folderPathLabel(item.dir)}
              </option>
            ))}
          </select>
          <p>可选工作区内尚未登记为版本的文件。</p>
        </div>

        <label htmlFor="newTitle">这一版的名称（可选）</label>
        <input
          id="newTitle"
          name="title"
          maxLength={48}
          placeholder="如：补充评审意见"
        />

        <label htmlFor="newSummary">修改说明（可选）</label>
        <textarea id="newSummary" name="summary" maxLength={240} />

        <p className="form-error" role="alert" hidden={!error}>
          {error}
        </p>

        <div className="dialog-actions">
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
        </div>
      </form>
    </dialog>
  );
}
