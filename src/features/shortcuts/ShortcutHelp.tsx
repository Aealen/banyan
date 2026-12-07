/**
 * 快捷键说明弹窗：原生 <dialog> + 统一清单 SHORTCUTS 按组展示。
 *
 * Esc 和关闭按钮都走原生 close，焦点由浏览器还给弹窗打开前的元素。
 * 展示只用 label 与 keys，键位提示文案以清单为准。
 */
import { Fragment } from "react";
import { Keyboard, X } from "lucide-react";
import { useDialogFocus } from "@/features/overlays/useDialogFocus";
import { SHORTCUTS } from "@/features/shortcuts/shortcuts";
import "./shortcut-help.css";

type ShortcutEntry = (typeof SHORTCUTS)[number];

/** 按清单原有顺序分组，组名即 section 标题。 */
function groupShortcuts(): [string, ShortcutEntry[]][] {
  const map = new Map<string, ShortcutEntry[]>();
  for (const item of SHORTCUTS) {
    const list = map.get(item.group);
    if (list) list.push(item);
    else map.set(item.group, [item]);
  }
  return Array.from(map.entries());
}

const groups = groupShortcuts();

export function ShortcutHelp({ onClose }: { onClose: () => void }) {
  const { ref: dialogRef, onCancel } = useDialogFocus<HTMLDialogElement>();

  return (
    <dialog
      ref={dialogRef}
      className="dialog dialog-panel shortcut-help"
      aria-labelledby="shortcut-help-title"
      aria-describedby="shortcut-help-desc"
      onCancel={onCancel}
      onClose={onClose}
    >
      <header className="dialog-head">
        <span className="dialog-icon" aria-hidden="true">
          <Keyboard />
        </span>
        <div className="dialog-headings">
          <h2 id="shortcut-help-title">键盘快捷键</h2>
          <p id="shortcut-help-desc">Windows 用 Ctrl，macOS 用 Cmd（⌘）。</p>
        </div>
        <button
          type="button"
          className="icon-btn dialog-close"
          aria-label="关闭快捷键说明"
          data-autofocus
          onClick={() => dialogRef.current?.close()}
        >
          <X />
        </button>
      </header>

      <div className="dialog-body shortcut-help-body" role="region" aria-label="快捷键列表" tabIndex={0}>
        {groups.map(([group, items]) => (
          <section key={group} className="shortcut-group">
            <h3>{group}</h3>
            <ul>
              {items.map((item) => (
                <li key={item.action} className="shortcut-row">
                  <span className="shortcut-label">{item.label}</span>
                  <span className="shortcut-keys">
                    {item.keys.split(" / ").map((combo, index) => (
                      <Fragment key={combo}>
                        {index > 0 && (
                          <i className="shortcut-key-sep" aria-hidden="true">
                            /
                          </i>
                        )}
                        <kbd>{combo}</kbd>
                      </Fragment>
                    ))}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>

      <footer className="shortcut-help-foot">
        <p>在画布内按 Delete 可移出文件卡片，不删除原文件；解除关联需要确认。</p>
        <p>输入框里的 Ctrl+Z 只撤销文字；Ctrl+R 仍然刷新，刷新后撤销和重做历史会清空。</p>
        <p>网页预览中，部分组合键可能由浏览器优先处理。</p>
      </footer>
    </dialog>
  );
}
