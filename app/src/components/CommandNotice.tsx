import { useSyncExternalStore } from "react";
import { noticeStore } from "../lib/commands";
import "./CommandNotice.css";

/** A short message at the bottom of the window, for a menu command that cannot run here. */
export function CommandNotice() {
  const text = useSyncExternalStore(noticeStore.subscribe, noticeStore.get);
  if (!text) return null;
  return <div className="cmd-notice" role="status">{text}</div>;
}
