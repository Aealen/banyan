/**
 * 右侧详情栏。
 * 文件：顶部身份、文档操作、版本历史、修改说明、关联内容、文件位置。
 * 便签：正文、关联文件、编辑/移除。
 * 关系：类型、两端、说明（版本只读）与解除。
 * 所有写操作与预览、打开、放入/移除行为保持原状。
 */
import type { ReactNode } from "react";
import { Check, X } from "lucide-react";
import { FileIcon, PageIcon } from "@/components/icons";
import {
  edition,
  fileFor,
  hasCard,
  isAdopted,
  latestVersionId,
  nameFor,
  pathFor,
  routeFor,
  routeLabel,
  routeVersions,
  versionFor,
} from "@/lib/workspace";
import type { Note } from "@/lib/workspace";
import { relationFor, relationKey } from "@/lib/relations";
import { RelationDetail } from "@/features/relations/RelationDetail";
import { useWorkspace } from "@/store/workspace";
import { placeholderFile } from "@/lib/fsEvents";

function DetailFrame({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <aside className="detail" id="detail" aria-label="选中项详情">
      <div className="dt-head">
        <h2 tabIndex={-1}>{title}</h2>
        <button
          type="button"
          className="icon-btn dt-close"
          aria-label="关闭详情"
          title="关闭详情"
          onClick={onClose}
        >
          <X size={16} strokeWidth={1.8} aria-hidden="true" />
        </button>
      </div>
      <div id="detailBody">{children}</div>
    </aside>
  );
}

export function DetailPanel() {
  const data = useWorkspace((state) => state.data);
  const selected = useWorkspace((state) => state.selected);
  const selectedRelation = useWorkspace((state) => state.selectedRelation);
  const folder = useWorkspace((state) => state.folder);
  const view = useWorkspace((state) => state.view);
  const rootPath = useWorkspace((state) => state.rootPath);
  const showItem = useWorkspace((state) => state.showItem);
  const placeFile = useWorkspace((state) => state.placeFile);
  const openVersionDialog = useWorkspace((state) => state.openVersionDialog);
  const openMarkDialog = useWorkspace((state) => state.openMarkDialog);
  const openNoteDialog = useWorkspace((state) => state.openNoteDialog);
  const adoptVersion = useWorkspace((state) => state.adoptVersion);
  const removeCard = useWorkspace((state) => state.removeCard);
  const openFile = useWorkspace((state) => state.openFile);
  const openPreview = useWorkspace((state) => state.openPreview);
  const toggleDetail = useWorkspace((state) => state.toggleDetail);

  const note: Note | undefined =
    selected && Object.hasOwn(data.notes, selected) ? data.notes[selected] : undefined;
  const missing = Boolean(selected && data.missing.includes(selected));
  const file =
    fileFor(data, selected) ?? (missing && selected ? placeholderFile(selected) : null);

  // 关系选择优先于节点详情；仅画布视图有效，失效关系回落到节点/空态。
  const resolvedRelation =
    selectedRelation && view === "graph"
      ? relationFor(data, selectedRelation)
      : null;

  if (selectedRelation && resolvedRelation) {
    return (
      <DetailFrame title="关系详情" onClose={toggleDetail}>
        <RelationDetail
          key={relationKey(selectedRelation)}
          selection={selectedRelation}
          relation={resolvedRelation}
        />
      </DetailFrame>
    );
  }

  if (note && selected) {
    const target = note.target;
    return (
      <DetailFrame title="便签详情" onClose={toggleDetail}>
        <div className="d-note-top">
          <span className="d-note-icon">
            <PageIcon />
          </span>
          <div>
            <div className="d-title">便签</div>
            <p className="d-filename">画布上的独立说明</p>
          </div>
        </div>

        <section>
          <h3>便签内容</h3>
          <p className="d-note">{note.text}</p>
        </section>

        {target && (
          <section>
            <h3>关联文件</h3>
            <button
              type="button"
              className="link-btn"
              onClick={() => showItem(target)}
            >
              {nameFor(data, target)}
            </button>
          </section>
        )}

        <div className="d-primary-row">
          <button
            type="button"
            className="action-btn primary d-primary"
            onClick={() => openNoteDialog(selected)}
          >
            编辑便签
          </button>
        </div>
        <div className="d-secondary">
          <button
            type="button"
            className="action-btn d-secondary-wide"
            onClick={() => removeCard(selected)}
          >
            移除便签
          </button>
        </div>
      </DetailFrame>
    );
  }

  if (!file || !selected) {
    return (
      <DetailFrame title="文件详情" onClose={toggleDetail}>
        <div className="d-empty">
          <span className="d-empty-icon">
            <PageIcon />
          </span>
          <p>选中画布上的文件、便签或连接线，这里会显示详情与操作。</p>
        </div>
      </DetailFrame>
    );
  }

  const id = selected;
  const version = versionFor(data, id);
  const route = routeFor(data, id);
  const latest = latestVersionId(data, id);
  const mark = Object.hasOwn(data.marks, id) ? data.marks[id] : "";
  const adoptedNow = isAdopted(data, id);
  const onBoard = hasCard(data, folder, id);
  const placementNeeded = !(view === "graph" && onBoard);
  const canRevise = !version || latest === id;
  const source = version?.source ?? null;

  const origin = source ? (
    <p className="source-text">
      {versionFor(data, source)?.route === version?.route ? "修订自" : "基于"}{" "}
      <button
        type="button"
        className="link-btn"
        onClick={() => showItem(source)}
      >
        {routeLabel(data, source)} · {nameFor(data, source)}
      </button>
    </p>
  ) : null;

  const referenceIds = data.references.flatMap((reference) =>
    reference.to === id ? [reference.from] : reference.from === id ? [reference.to] : [],
  );
  const relatedNotes = Object.entries(data.notes).filter(
    ([, item]) => item.target === id,
  );

  // 主操作只保留一个：能继续修订时是「新建修订版」，否则直接预览当前版本。
  const primaryKind = !missing ? (canRevise ? "revise" : "preview") : null;

  return (
    <DetailFrame title="文件详情" onClose={toggleDetail}>
      <div className="d-top">
        <span className={`ref-kind ${file.type}`}>
          <FileIcon type={file.type} />
        </span>
        <div>
          <div className="d-title">{version?.title ?? file.name}</div>
          <p className="d-filename" title={file.name}>
            {file.name}
          </p>
          <div className="d-chips">
            {version && <span className="chip">{edition(data, id)}</span>}
            {missing && <span className="chip missing">文件已缺失</span>}
            {adoptedNow && (
              <span className="chip active">
                <Check size={11} strokeWidth={2.2} aria-hidden="true" />
                当前采用
              </span>
            )}
            {mark && <span className="chip">{mark}</span>}
          </div>
        </div>
      </div>

      {missing && (
        <div className="d-missing" role="status">
          <strong>文件已缺失</strong>
          <p>
            磁盘上已找不到「{file.name}」。卡片位置与版本关系已保留；把文件放回原路径后会自动复原。
          </p>
        </div>
      )}

      <section>
        <h3>文档操作</h3>
        {primaryKind && (
          <div className="d-primary-row">
            <button
              type="button"
              className="action-btn primary d-primary"
              onClick={() =>
                primaryKind === "revise"
                  ? openVersionDialog(id)
                  : openPreview(id)
              }
            >
              {primaryKind === "revise" ? "新建修订版" : "预览文件"}
            </button>
          </div>
        )}
        <div className="d-secondary">
          {!missing && placementNeeded && (
            <button
              type="button"
              className="action-btn"
              onClick={() => placeFile(id)}
            >
              {onBoard ? "在画布中查看" : "放入画布"}
            </button>
          )}
          <button
            type="button"
            className={`action-btn${missing || !placementNeeded ? " d-secondary-wide" : ""}`}
            onClick={() => openMarkDialog(id)}
          >
            {mark ? "编辑标记" : "添加标记"}
          </button>
          {!missing && (
            <button
              type="button"
              className="action-btn d-secondary-wide"
              onClick={() => openVersionDialog(id, true)}
            >
              基于此版另开方案
            </button>
          )}
          {!missing && primaryKind !== "preview" && (
            <button
              type="button"
              className="action-btn"
              onClick={() => openPreview(id)}
            >
              预览
            </button>
          )}
          {!missing && (
            <button
              type="button"
              className={`action-btn${primaryKind === "preview" ? " d-secondary-wide" : ""}`}
              onClick={() => void openFile(id)}
            >
              打开文件
            </button>
          )}
        </div>
        {version && latest && latest !== id && (
          <p className="source-text">
            继续修订请从本方案的{" "}
            <button
              type="button"
              className="link-btn"
              onClick={() => showItem(latest)}
            >
              {edition(data, latest)}
            </button>{" "}
            开始。
          </p>
        )}
      </section>

      {version && route && (
        <section className="history-section">
          <h3>{route.name}的版本</h3>
          {origin}
          <ol className="history-list">
            {routeVersions(data, version.route).map((item) => (
              <li key={item}>
                <button
                  type="button"
                  className={`link-btn${item === id ? " sel" : ""}`}
                  aria-current={item === id ? "true" : undefined}
                  onClick={() => showItem(item)}
                >
                  <span>{nameFor(data, item)}</span>
                  <span className="version-no">
                    {edition(data, item)}
                    {isAdopted(data, item) ? " · 采用" : ""}
                  </span>
                </button>
              </li>
            ))}
          </ol>
          {!adoptedNow && (
            <div className="d-secondary">
              <button
                type="button"
                className="action-btn d-secondary-wide"
                onClick={() => adoptVersion(id)}
              >
                设为当前采用
              </button>
            </div>
          )}
        </section>
      )}

      {version?.summary && (
        <section>
          <h3>修改说明</h3>
          <p className="d-note">{version.summary}</p>
        </section>
      )}

      {(referenceIds.length > 0 || relatedNotes.length > 0) && (
        <section>
          <h3>关联内容</h3>
          {referenceIds.map((referenceId) => (
            <button
              key={referenceId}
              type="button"
              className="link-btn"
              onClick={() => showItem(referenceId)}
            >
              {nameFor(data, referenceId)}
            </button>
          ))}
          {relatedNotes.map(([noteId, item]) => (
            <button
              key={noteId}
              type="button"
              className="link-btn"
              onClick={() => showItem(noteId)}
            >
              {item.text}
            </button>
          ))}
        </section>
      )}

      <section>
        <h3>文件位置</h3>
        <dl className="dm">
          <div>
            <dt>目录</dt>
            <dd title={pathFor(file, rootPath)}>{pathFor(file, rootPath)}</dd>
          </div>
          <div>
            <dt>修改时间</dt>
            <dd>{file.modified}</dd>
          </div>
          {file.size && (
            <div>
              <dt>大小</dt>
              <dd>{file.size}</dd>
            </div>
          )}
        </dl>
        {onBoard && (
          <div className="d-secondary">
            <button
              type="button"
              className="action-btn d-secondary-wide"
              onClick={() => removeCard(id)}
            >
              移出画布
            </button>
          </div>
        )}
      </section>
    </DetailFrame>
  );
}
