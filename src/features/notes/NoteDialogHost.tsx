/**
 * 便签弹窗的挂载点：与版本弹窗共用一个 dialog 状态，同一时刻只显示一个。
 */
import { useWorkspace } from "@/store/workspace";
import { NoteDialog } from "./NoteDialog";

export function NoteDialogHost() {
  const dialog = useWorkspace((state) => state.dialog);
  if (dialog?.kind !== "note") return null;
  return <NoteDialog dialog={dialog} />;
}
