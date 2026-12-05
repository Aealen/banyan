/**
 * 版本/标记弹窗的挂载点：由 App 渲染一次，按 store.dialog.kind 决定显示哪个。
 */
import { useWorkspace } from "@/store/workspace";
import { MarkDialog } from "./MarkDialog";
import { VersionDialog } from "./VersionDialog";

export function VersionDialogHost() {
  const dialog = useWorkspace((state) => state.dialog);
  if (!dialog) return null;
  if (dialog.kind === "version") return <VersionDialog dialog={dialog} />;
  if (dialog.kind === "mark") return <MarkDialog dialog={dialog} />;
  return null;
}
