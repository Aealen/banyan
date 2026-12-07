/**
 * 版衍 · 应用壳
 *
 * 顶栏（品牌／项目名／搜索／详情开关） / 左侧目录树 / 中栏（目录头 +
 * 画布或文件列表） / 右侧详情 / 窄屏抽屉遮罩。
 * 画布工具行由 CenterHead 统一承载，不再单独占一条分割横线。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { CenterHead } from "@/components/CenterHead";
import { DetailPanel } from "@/components/DetailPanel";
import { FileList } from "@/components/FileList";
import { Sidebar } from "@/components/Sidebar";
import { TitleBar } from "@/components/TitleBar";
import { CanvasView } from "@/features/canvas/CanvasView";
import { NewEntryDialogHost } from "@/features/canvas/NewEntryDialog";
import { PlaceFileDialogHost } from "@/features/canvas/PlaceFileDialogHost";
import { NoteDialogHost } from "@/features/notes";
import { ShortcutHelp } from "@/features/shortcuts/ShortcutHelp";
import type { CanvasShortcutController } from "@/features/shortcuts/shortcuts";
import {
  keyboardTargetBlocked,
  useWorkspaceShortcuts,
} from "@/features/shortcuts/useWorkspaceShortcuts";
import { PreviewDialogHost } from "@/features/preview/PreviewDialog";
import { SearchDialog } from "@/features/search/SearchDialog";
import { VersionDialogHost } from "@/features/versions";
import { isTauriRuntime } from "@/lib/directory";
import { markWatchUnavailable, startFsWatch, stopFsWatch } from "@/store/fsWatch";
import { startWorkspacePersistence } from "@/store/persistence";
import { useWorkspace } from "@/store/workspace";

function ListStatus() {
  const status = useWorkspace((state) => state.status);
  return (
    <footer className="board-foot">
      <p className="board-status" role="status" title={status}>{status}</p>
    </footer>
  );
}

export default function App() {
  const view = useWorkspace((state) => state.view);
  const detailOpen = useWorkspace((state) => state.detailOpen);
  const sidebarOpen = useWorkspace((state) => state.sidebarOpen);
  const closePanels = useWorkspace((state) => state.closePanels);
  const notice = useWorkspace((state) => state.notice);
  const dismissNotice = useWorkspace((state) => state.dismissNotice);
  const projectId = useWorkspace((state) => state.projectId);
  const rootPath = useWorkspace((state) => state.rootPath);

  // 快捷键帮助（F1 / 顶栏入口）：原生 <dialog>，打开时快捷键全部让路。
  const [helpOpen, setHelpOpen] = useState(false);
  const openHelp = useCallback(() => setHelpOpen(true), []);
  const closeHelp = useCallback(() => setHelpOpen(false), []);
  const canvasRef = useRef<CanvasShortcutController>(null);
  useWorkspaceShortcuts({ canvasRef, helpOpen, openHelp });

  // 先把持久化订阅挂上，再尝试恢复上次目录；两者都只执行一次。
  useEffect(() => {
    startWorkspacePersistence();
    void useWorkspace.getState().restoreLastWorkspace();
  }, []);

  // 真实工作区打开后订阅磁盘变化；切换工作区或退出时停止。
  // 浏览器预览没有 Tauri 运行时：标记监听不可用，界面给出提示而不报错。
  useEffect(() => {
    if (!isTauriRuntime()) {
      markWatchUnavailable();
      return;
    }
    if (!projectId) {
      stopFsWatch();
      return;
    }
    void startFsWatch(rootPath);
    return () => stopFsWatch();
  }, [projectId, rootPath]);

  // Esc 收起侧栏/详情面板。弹窗、预览、搜索、帮助打开时交给它们自己
  // 处理；输入控件与 IME 里保持输入语义。CanvasView 的拖线取消与关系
  // 选中 Esc 在更内层注册并 stopPropagation，天然优先于这里。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (event.defaultPrevented) return;
      // IME 组合输入中：Esc 属于输入法本身。
      if (event.isComposing || event.keyCode === 229) return;
      const state = useWorkspace.getState();
      if (state.dialog || state.preview || state.searchOpen || helpOpen) return;
      if (keyboardTargetBlocked(event)) return;
      closePanels();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [closePanels, helpOpen]);

  return (
    <div
      className="app-shell"
      data-view={view}
      data-detail={detailOpen ? "open" : "closed"}
      data-sidebar={sidebarOpen ? "open" : "closed"}
    >
      <TitleBar onOpenShortcuts={openHelp} shortcutsOpen={helpOpen} />

      <div className="app-body">
        <Sidebar />

        <main className="center">
          <CenterHead />
          {notice && (
            <div className="notice" role="status">
              <span>{notice}</span>
              <button
                type="button"
                className="notice-close"
                aria-label="关闭提示"
                onClick={dismissNotice}
              >
                ×
              </button>
            </div>
          )}
          {view === "graph" ? (
            <section className="canvas" aria-label="文件夹画布">
              <CanvasView ref={canvasRef} />
            </section>
          ) : (
            <>
              <FileList />
              <ListStatus />
            </>
          )}
        </main>

        {detailOpen && <DetailPanel />}
      </div>

      <button
        type="button"
        className="scrim"
        aria-label="关闭面板"
        tabIndex={-1}
        onClick={closePanels}
      />

      <VersionDialogHost />
      <NoteDialogHost />
      <NewEntryDialogHost />
      <PlaceFileDialogHost />
      <PreviewDialogHost />
      <SearchDialog />
      {helpOpen && <ShortcutHelp onClose={closeHelp} />}
    </div>
  );
}
