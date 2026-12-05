/**
 * 「放入文件」弹窗的挂载点：与版本/便签弹窗共用 dialog 状态。
 */
import { useWorkspace } from "@/store/workspace";
import { PlaceFileDialog } from "./PlaceFileDialog";

export function PlaceFileDialogHost() {
  const dialog = useWorkspace((state) => state.dialog);
  if (dialog?.kind !== "place") return null;
  return <PlaceFileDialog />;
}
