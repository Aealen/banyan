/**
 * 顶栏搜索面板（跨目录定位）。
 *
 * - 输入即搜：文件名与所在目录，忽略大小写，前缀匹配优先；
 * - ↑↓ 选择、Enter 定位、Esc 关闭，点击结果同样定位；
 * - 定位复用 `showItem`：跨目录时先导航到文件所在目录并选中，
 *   画布通过 `revealRequest` 把卡片平移进可视区。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import "@/features/overlays.css";
import { FileIcon, SearchIcon } from "@/components/icons";
import { useWorkspace } from "@/store/workspace";
import { searchWorkspace } from "./model";
import type { TextRange } from "./model";

/** 把命中的字符区间包成 <mark>，便于一眼看出匹配位置。 */
function Highlight({ text, ranges }: { text: string; ranges: TextRange[] }) {
  if (ranges.length === 0) return <>{text}</>;

  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const range of ranges) {
    if (range.start > cursor) parts.push(text.slice(cursor, range.start));
    parts.push(<mark key={`${range.start}-${range.end}`}>{text.slice(range.start, range.end)}</mark>);
    cursor = range.end;
  }
  if (cursor < text.length) parts.push(text.slice(cursor));
  return <>{parts}</>;
}

function optionId(index: number): string {
  return `search-option-${index}`;
}

export function SearchDialog() {
  const open = useWorkspace((state) => state.searchOpen);
  const closeSearch = useWorkspace((state) => state.closeSearch);
  const data = useWorkspace((state) => state.data);
  const busy = useWorkspace((state) => state.busy);
  const showItem = useWorkspace((state) => state.showItem);

  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);

  const outcome = useMemo(() => searchWorkspace(data, query), [data, query]);
  const hits = outcome.hits;
  const trimmed = query.trim();

  // 打开时弹成模态、清空上次输入并把焦点交给输入框；关闭时收起。
  // StrictMode 下 effect 会跑两遍，showModal 用 open 状态守门。
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (!dialog.open) {
        dialog.showModal();
        setQuery("");
        setActive(0);
      }
      inputRef.current?.focus();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  // 结果变短时把选择收回到有效范围。
  useEffect(() => {
    setActive((current) => (hits.length === 0 ? 0 : Math.min(current, hits.length - 1)));
  }, [hits.length]);

  // 键盘移动选择时把对应行滚进列表可视区。
  useEffect(() => {
    if (!open) return;
    listRef.current
      ?.querySelectorAll<HTMLElement>("[data-hit]")
      [active]?.scrollIntoView({ block: "nearest" });
  }, [active, open, hits]);

  const choose = (index: number) => {
    const hit = hits[index];
    if (!hit) return;
    closeSearch();
    showItem(hit.file.id);
  };

  const onInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (hits.length) setActive((active + 1) % hits.length);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (hits.length) setActive((active - 1 + hits.length) % hits.length);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      choose(active);
    }
  };

  let status: ReactNode;
  if (busy) {
    status = (
      <>
        <span className="search-spinner" aria-hidden="true" />
        正在读取工作区文件…
      </>
    );
  } else if (!trimmed) {
    status = "输入文件名或路径，跨目录查找";
  } else if (outcome.total === 0) {
    status = `没有找到与「${trimmed}」匹配的文件`;
  } else if (outcome.total > hits.length) {
    status = `找到 ${outcome.total} 个文件，显示前 ${hits.length} 个`;
  } else {
    status = `找到 ${outcome.total} 个文件`;
  }

  return (
    <dialog
      ref={dialogRef}
      className="search-dialog"
      aria-label="搜索文件"
      onCancel={(event) => {
        // 交给我们统一收口，保证 store 与面板状态一致。
        event.preventDefault();
        closeSearch();
      }}
      onClose={() => {
        if (useWorkspace.getState().searchOpen) closeSearch();
      }}
      onClick={(event) => {
        // 点击面板外的遮罩（事件目标是 dialog 本身）关闭。
        if (event.target === dialogRef.current) closeSearch();
      }}
    >
      <div className="search-head">
        <div className="search-field">
          <SearchIcon className="search-head-icon" />
          <input
            ref={inputRef}
            className="search-input"
            type="text"
            value={query}
            placeholder="搜索文件名或路径…"
            role="combobox"
            aria-label="搜索文件名或路径"
            aria-autocomplete="list"
            aria-expanded={hits.length > 0}
            aria-controls="search-results"
            aria-activedescendant={hits.length ? optionId(active) : undefined}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(0);
            }}
            onKeyDown={onInputKeyDown}
          />
        </div>
        <kbd className="search-esc">Esc</kbd>
      </div>

      <p className={`search-meta${busy ? " busy" : ""}`} role="status" aria-live="polite">
        {status}
      </p>

      {hits.length > 0 && (
        <ul
          id="search-results"
          ref={listRef}
          className="search-results"
          role="listbox"
          aria-label="搜索结果"
        >
          {hits.map((hit, index) => (
            <li
              key={hit.file.id}
              id={optionId(index)}
              role="option"
              aria-selected={index === active}
              className={`search-hit${index === active ? " active" : ""}`}
              data-hit={hit.file.id}
              // 保住输入框焦点：点击时不要先 blur，避免面板闪一下。
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => choose(index)}
            >
              <span className={`search-kind ${hit.file.type}`}>
                <FileIcon type={hit.file.type} />
              </span>
              <span className="search-text">
                <span className="search-name" title={hit.file.name}>
                  <Highlight text={hit.file.name} ranges={hit.nameRanges} />
                </span>
                <span className="search-path" title={hit.dirLabel}>
                  位于 <Highlight text={hit.dirLabel} ranges={hit.pathRanges} />
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}

      {!busy && hits.length === 0 && (
        <div className="search-empty">
          <SearchIcon />
          <p>
            {trimmed
              ? `没有找到与「${trimmed}」匹配的文件`
              : "输入文件名或路径，跨目录查找"}
          </p>
          <span>
            {trimmed ? "试试更短的关键词，或检查文件名。" : "忽略大小写，前缀匹配优先。"}
          </span>
        </div>
      )}

      <footer className="search-foot">
        <span>
          <kbd>↑</kbd>
          <kbd>↓</kbd> 选择
        </span>
        <span>
          <kbd>Enter</kbd> 定位
        </span>
        <span>
          <kbd>Esc</kbd> 关闭
        </span>
      </footer>
    </dialog>
  );
}
