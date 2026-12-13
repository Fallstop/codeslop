import { createThreadDialog } from "./threadOverlayRetention";

export const chatExportDialog = createThreadDialog("chat-export:dialog-thread");
export const openChatExportDialog = chatExportDialog.open;
