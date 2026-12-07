/**
 * 顶栏：品牌、项目名、搜索入口、快捷键说明、详情开关。
 * 窄屏（≤900px）露出左侧栏抽屉按钮；搜索按钮带可见文案与快捷键提示。
 */
import { Keyboard } from "lucide-react";
import { BrandIcon, MenuIcon, PanelIcon, SearchIcon } from "@/components/icons";
import { shortcutAria, shortcutTitle } from "@/features/shortcuts/shortcuts";
import { useWorkspace } from "@/store/workspace";

export function TitleBar({
  onOpenShortcuts,
  shortcutsOpen,
}: {
  /** 打开快捷键说明弹窗（App 持有开关状态）。 */
  onOpenShortcuts: () => void;
  /** 说明弹窗当前是否打开：同步 aria-expanded。 */
  shortcutsOpen: boolean;
}) {
  const projectName = useWorkspace((state) => state.projectName);
  const detailOpen = useWorkspace((state) => state.detailOpen);
  const sidebarOpen = useWorkspace((state) => state.sidebarOpen);
  const searchOpen = useWorkspace((state) => state.searchOpen);
  const openSearch = useWorkspace((state) => state.openSearch);
  const toggleDetail = useWorkspace((state) => state.toggleDetail);
  const toggleSidebar = useWorkspace((state) => state.toggleSidebar);

  return (
    <header className="titlebar">
      <button
        type="button"
        className="icon-btn menu-btn"
        aria-label="工作区文件夹"
        aria-controls="sidebar"
        aria-expanded={sidebarOpen}
        onClick={toggleSidebar}
      >
        <MenuIcon />
      </button>

      <div className="brand">
        <BrandIcon />
        <span className="brand-name">版衍</span>
        <span className="brand-en">BANYAN</span>
      </div>

      <span className="project-name" title={projectName}>
        {projectName}
      </span>

      <div className="titlebar-actions">
        <button
          type="button"
          className="search-trigger"
          aria-label="搜索文件"
          title={shortcutTitle("search", "搜索文件")}
          aria-keyshortcuts={shortcutAria("search")}
          aria-haspopup="dialog"
          aria-expanded={searchOpen}
          onClick={openSearch}
        >
          <SearchIcon />
          <span className="search-trigger-label">搜索文件</span>
          <kbd>Ctrl K</kbd>
        </button>

        <button
          type="button"
          className="icon-btn"
          aria-label="快捷键说明"
          title={shortcutTitle("help", "快捷键说明")}
          aria-keyshortcuts={shortcutAria("help")}
          aria-haspopup="dialog"
          aria-expanded={shortcutsOpen}
          onClick={onOpenShortcuts}
        >
          <Keyboard size={16} strokeWidth={1.8} aria-hidden="true" />
        </button>

        <button
          type="button"
          className="icon-btn detail-toggle"
          aria-label="文件详情"
          aria-controls="detail"
          aria-expanded={detailOpen}
          onClick={toggleDetail}
        >
          <PanelIcon />
          <span className="detail-toggle-label">详情</span>
        </button>
      </div>
    </header>
  );
}
