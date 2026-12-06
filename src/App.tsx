/**
 * 版衍 · 应用壳
 *
 * 布局照 `原型/版衍-工作台.html`：
 * 顶栏（品牌／项目名／详情开关） / 左侧目录树 / 中栏（面包屑 + 工具条 +
 * 画布占位或文件列表） / 右侧详情 / 窄屏抽屉遮罩。
 */
import { useEffect } from "react";
import { CenterHead } from "@/components/CenterHead";
import { DetailPanel } from "@/components/DetailPanel";
import { FileList } from "@/components/FileList";
import { Sidebar } from "@/components/Sidebar";
import { TitleBar } from "@/components/TitleBar";
import { Toolbar } from "@/components/Toolbar";
import { CanvasView } from "@/features/canvas/CanvasView";
import { NewEntryDialogHost } from "@/features/canvas/NewEntryDialog";
import { PlaceFileDialogHost } from "@/features/canvas/PlaceFileDialogHost";
import { NoteDialogHost } from "@/features/notes";
import { PreviewDialogHost } from "@/features/preview/PreviewDialog";
import { SearchDialog } from "@/features/search/SearchDialog";
import { VersionDialogHost } from "@/features/versions";
import { isTauriRuntime } from "@/lib/directory";
import { markWatchUnavailable, startFsWatch, stopFsWatch } from "@/store/fsWatch";
import { startWorkspacePersistence } from "@/store/persistence";
import { useWorkspace } from "@/store/workspace";

export default function App() {
  const view = useWorkspace((state) => state.view);
  const detailOpen = useWorkspace((state) => state.detailOpen);
  const sidebarOpen = useWorkspace((state) => state.sidebarOpen);
  const closePanels = useWorkspace((state) => state.closePanels);
  const notice = useWorkspace((state) => state.notice);
  const dismissNotice = useWorkspace((state) => state.dismissNotice);
  const projectId = useWorkspace((state) => state.projectId);
  const rootPath = useWorkspace((state) => state.rootPath);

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

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const state = useWorkspace.getState();
      // 弹窗打开时 Esc 只关弹窗，不连详情/侧栏一起收。
      if (
        event.key === "Escape" &&
        !state.dialog &&
        !state.preview &&
        !state.searchOpen
      ) {
        closePanels();
        return;
      }

      // Ctrl/Cmd+K 打开跨目录搜索；模态弹窗/预览之上不再叠一层。
      if (
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLocaleLowerCase() === "k"
      ) {
        if (state.dialog || state.preview) return;
        event.preventDefault();
        state.openSearch();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [closePanels]);

  return (
    <div
      className="app-shell"
      data-view={view}
      data-detail={detailOpen ? "open" : "closed"}
      data-sidebar={sidebarOpen ? "open" : "closed"}
    >
      <TitleBar />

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
              <Toolbar />
              <CanvasView />
            </section>
          ) : (
            <FileList />
          )}
        </main>

        {detailOpen && <DetailPanel />}
      </div>

      <button
        type="button"
        className="scrim"
        aria-label="关闭侧栏"
        tabIndex={-1}
        onClick={closePanels}
      />

      <VersionDialogHost />
      <NoteDialogHost />
      <NewEntryDialogHost />
      <PlaceFileDialogHost />
      <PreviewDialogHost />
      <SearchDialog />
    </div>
  );
}
