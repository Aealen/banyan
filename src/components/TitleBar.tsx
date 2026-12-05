/**
 * 顶栏：品牌、项目名、搜索、详情开关。
 * 窄屏（≤900px）露出左侧栏抽屉按钮；毛玻璃效果由 `.titlebar` 提供。
 */
import { BrandIcon, MenuIcon, PanelIcon, SearchIcon } from "@/components/icons";
import { useWorkspace } from "@/store/workspace";

export function TitleBar() {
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
        <span>版衍</span>
        <span className="brand-en">BANYAN</span>
      </div>

      <span className="project-name" title={projectName}>
        {projectName}
      </span>

      <button
        type="button"
        className="icon-btn search-btn"
        aria-label="搜索文件"
        title="搜索文件（Ctrl+K）"
        aria-keyshortcuts="Control+K Meta+K"
        aria-haspopup="dialog"
        aria-expanded={searchOpen}
        onClick={openSearch}
      >
        <SearchIcon />
      </button>

      <button
        type="button"
        className="icon-btn detail-toggle"
        aria-label="查看详情"
        aria-controls="detail"
        aria-expanded={detailOpen}
        onClick={toggleDetail}
      >
        <PanelIcon />
      </button>
    </header>
  );
}
