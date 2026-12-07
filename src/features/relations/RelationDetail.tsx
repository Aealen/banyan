/**
 * 右侧详情栏中的关系详情。
 *
 * 关系由画布连线选择得到：版本连线（修订/分叉）只读，参考资料与便签关联
 * 可以编辑说明、解除关联。端点定位复用 store 的 showItem。
 */
import { useEffect, useId, useRef, useState } from "react";
import { GitCommitHorizontal, GitFork, Link2, StickyNote } from "lucide-react";
import "./relations.css";
import {
  MAX_RELATION_DESCRIPTION,
  type RelationKind,
  type RelationSelection,
  type ResolvedRelation,
  sameRelation,
} from "@/lib/relations";
import { fileFor, nameFor, routeLabel, versionFor } from "@/lib/workspace";
import type { WorkspaceData } from "@/lib/workspace";
import { useWorkspace } from "@/store/workspace";

interface TypeMeta {
  label: string;
  meaning: string;
  Icon: typeof GitCommitHorizontal;
}

const TYPE_META: Record<RelationKind, TypeMeta> = {
  revision: {
    label: "修订",
    meaning: "去向版本由来源版本修订而来，属于同一方案的版本历史。",
    Icon: GitCommitHorizontal,
  },
  fork: {
    label: "分叉",
    meaning: "去向版本从来源版本另开方案，属于新的方案分支。",
    Icon: GitFork,
  },
  reference: {
    label: "参考资料",
    meaning: "来源是去向的参考资料，不改变版本历史。",
    Icon: Link2,
  },
  note: {
    label: "便签关联",
    meaning: "来源便签指向去向文件，是画布上的说明入口。",
    Icon: StickyNote,
  },
};

interface EndpointInfo {
  name: string;
  meta: string;
  missing: boolean;
  available: boolean;
}

function endpointInfo(data: WorkspaceData, id: string): EndpointInfo {
  const version = versionFor(data, id);
  const file = fileFor(data, id);
  const note = Object.hasOwn(data.notes, id) ? data.notes[id] : undefined;
  const missing = data.missing.includes(id);

  if (version) {
    return {
      name: version.title,
      meta: [routeLabel(data, id), file?.name].filter(Boolean).join(" · "),
      missing,
      available: true,
    };
  }
  if (note) {
    const firstLine = note.text.split(/\r?\n/)[0]?.trim() ?? "";
    return {
      name: "便签",
      meta: firstLine,
      missing: false,
      available: true,
    };
  }
  if (file) {
    return { name: file.name, meta: "", missing: false, available: true };
  }
  if (missing) {
    return {
      name: nameFor(data, id),
      meta: "文件已缺失",
      missing: true,
      available: true,
    };
  }
  return { name: id, meta: "关联对象已不可用", missing: false, available: false };
}

function EndpointCard({
  role,
  id,
  info,
  onLocate,
}: {
  role: string;
  id: string;
  info: EndpointInfo;
  onLocate: (id: string) => void;
}) {
  return (
    <div className={`relation-endpoint${info.missing ? " missing" : ""}`}>
      <div className="relation-endpoint-main">
        <p className="relation-endpoint-role">{role}</p>
        <p className="relation-endpoint-name">{info.name}</p>
        {info.meta && <p className="relation-endpoint-meta">{info.meta}</p>}
        {info.missing && (
          <span className="chip missing">文件已缺失</span>
        )}
      </div>
      {info.available && (
        <button
          type="button"
          className="action-btn relation-endpoint-open"
          aria-label={`定位到${info.name}`}
          onClick={() => onLocate(id)}
        >
          定位
        </button>
      )}
    </div>
  );
}

interface Feedback {
  tone: "status" | "alert";
  message: string;
}

export function RelationDetail({
  selection,
  relation,
}: {
  selection: RelationSelection;
  relation: ResolvedRelation;
}) {
  const data = useWorkspace((state) => state.data);
  const showItem = useWorkspace((state) => state.showItem);
  const saveRelationDescription = useWorkspace(
    (state) => state.saveRelationDescription,
  );
  const unlinkRelation = useWorkspace((state) => state.unlinkRelation);
  const openNoteDialog = useWorkspace((state) => state.openNoteDialog);
  const relationUnlinkRequest = useWorkspace(
    (state) => state.relationUnlinkRequest,
  );
  const clearRelationUnlinkRequest = useWorkspace(
    (state) => state.clearRelationUnlinkRequest,
  );

  const fieldId = useId();
  const errorId = `${fieldId}-error`;
  const statusId = `${fieldId}-status`;
  const hintId = `${fieldId}-hint`;

  const [draft, setDraft] = useState(relation.description);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [confirming, setConfirming] = useState(false);

  const previousExternal = useRef(relation.description);
  const unlinkRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  // 外部（撤销、便签换目标等）改动说明时同步草稿；已有未保存输入时不覆盖。
  useEffect(() => {
    if (relation.description === previousExternal.current) return;
    const previous = previousExternal.current;
    previousExternal.current = relation.description;
    setDraft((current) => (current === previous ? relation.description : current));
  }, [relation.description]);

  useEffect(() => {
    if (confirming) cancelRef.current?.focus();
  }, [confirming]);

  // Delete 快捷键发起的解除请求（store transient）：匹配当前关系时进入与
  // 按钮点击相同的确认态，焦点沿 confirming 效应落到取消按钮；不绕过确认。
  useEffect(() => {
    if (!relationUnlinkRequest) return;
    if (!sameRelation(relationUnlinkRequest, selection)) return;
    clearRelationUnlinkRequest();
    setConfirming(true);
  }, [relationUnlinkRequest, clearRelationUnlinkRequest, selection]);

  const meta = TYPE_META[relation.type];
  const Icon = meta.Icon;
  const from = endpointInfo(data, selection.from);
  const to = endpointInfo(data, selection.to);
  const isVersion = relation.type === "revision" || relation.type === "fork";
  const editable = !isVersion && relation.editable;
  // store 保存前会 trim，草稿按同样口径判断是否有实际改动。
  const clean = draft.trim() === relation.description;

  const onSave = () => {
    const message = saveRelationDescription(selection, draft);
    setFeedback(
      message
        ? { tone: "alert", message }
        : {
            tone: "status",
            message: draft.trim() ? "关系说明已保存。" : "关系说明已清空。",
          },
    );
  };

  const cancelConfirm = () => {
    setConfirming(false);
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => unlinkRef.current?.focus());
    } else {
      unlinkRef.current?.focus();
    }
  };

  return (
    <div className="relation-detail">
      <div className="relation-type">
        <span className={`relation-type-chip ${relation.type}`}>
          <Icon size={13} strokeWidth={1.8} aria-hidden="true" />
          {meta.label}
        </span>
      </div>
      <p className="relation-meaning">{meta.meaning}</p>

      <section>
        <h3>关系两端</h3>
        <div className="relation-endpoints">
          <EndpointCard
            role="来源"
            id={selection.from}
            info={from}
            onLocate={showItem}
          />
          <EndpointCard
            role="去向"
            id={selection.to}
            info={to}
            onLocate={showItem}
          />
        </div>
      </section>

      {isVersion ? (
        <section>
          <h3>修改说明</h3>
          {relation.description ? (
            <p className="d-note">{relation.description}</p>
          ) : (
            <p className="d-note relation-empty-note">无修改说明</p>
          )}
          <p className="relation-hint">
            版本来源参与版本历史，本轮不支持在此改动或解除。
          </p>
        </section>
      ) : (
        <>
          <section>
            <h3>关系说明</h3>
            <label className="relation-label" htmlFor={fieldId}>
              说明
            </label>
            <textarea
              id={fieldId}
              className="relation-textarea"
              value={draft}
              maxLength={MAX_RELATION_DESCRIPTION}
              placeholder="补充这条关系的用途或说明（可留空）"
              aria-invalid={feedback?.tone === "alert" ? true : undefined}
              aria-describedby={
                feedback?.tone === "alert"
                  ? `${hintId} ${errorId}`
                  : hintId
              }
              onChange={(event) => {
                setDraft(event.target.value);
                setFeedback(null);
              }}
            />
            <div className="relation-counter-row">
              <span id={hintId} className="relation-hint">
                最多 {MAX_RELATION_DESCRIPTION} 字；点击保存后生效，留空可清除说明。
              </span>
              <span className="relation-counter" aria-hidden="true">
                {draft.length}/{MAX_RELATION_DESCRIPTION}
              </span>
            </div>
            {feedback && (
              <p
                id={feedback.tone === "alert" ? errorId : statusId}
                className={`relation-feedback ${feedback.tone}`}
                role={feedback.tone}
              >
                {feedback.message}
              </p>
            )}
            <div className="d-primary-row">
              <button
                type="button"
                className="action-btn primary d-primary"
                disabled={clean}
                onClick={onSave}
              >
                保存说明
              </button>
            </div>
          </section>

          {relation.type === "note" && (
            <section>
              <h3>便签关联</h3>
              <div className="d-secondary">
                <button
                  type="button"
                  className="action-btn d-secondary-wide"
                  onClick={() => openNoteDialog(selection.from)}
                >
                  更换关联文件
                </button>
              </div>
              <p className="relation-hint">
                会打开便签编辑；更换关联文件会清除这条关系的说明，便签正文不受影响。
              </p>
            </section>
          )}

          {editable && (
            <section className="relation-danger">
              <h3>关联操作</h3>
              {!confirming ? (
                <button
                  ref={unlinkRef}
                  type="button"
                  className="action-btn relation-unlink d-secondary-wide"
                  onClick={() => setConfirming(true)}
                >
                  解除关联
                </button>
              ) : (
                <div
                  className="relation-confirm"
                  role="group"
                  aria-label="确认解除关联"
                >
                  <p>仅解除关联，不删除文件或便签，可撤销。</p>
                  <div className="relation-confirm-actions">
                    <button
                      ref={cancelRef}
                      type="button"
                      className="action-btn"
                      onClick={cancelConfirm}
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      className="action-btn relation-confirm-danger"
                      onClick={() => unlinkRelation(selection)}
                    >
                      确认解除
                    </button>
                  </div>
                </div>
              )}
            </section>
          )}
        </>
      )}
    </div>
  );
}
