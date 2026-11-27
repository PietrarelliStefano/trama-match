import { X } from "lucide-react";
import { Icon } from "./Icon";
import { useSyncExternalStore } from "react";
import { notices } from "../lib/notify";
import "./CommandNotice.css";

/**
 * The notices of the whole app (lib/notify.ts), stacked at the bottom of the window: mounted once in the shell.
 * A notice with an action is a button reachable with Tab; pointer or focus on it keeps it on screen.
 */
export function NoticeHost() {
  const list = useSyncExternalStore(notices.subscribe, notices.list);
  return (
    <div className="notices" role="region" aria-label="Avvisi">
      {list.map((n) => (
        <div
          key={n.id}
          className={`notice-toast ${n.tone}${n.subtle ? " subtle" : ""}`}
          role={n.tone === "error" ? "alert" : "status"}
          onMouseEnter={() => notices.hold(n.id)}
          onMouseLeave={() => notices.release(n.id)}
          onFocus={() => notices.hold(n.id)}
          onBlur={() => notices.release(n.id)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              notices.dismiss(n.id);
            }
          }}
        >
          <span className={`notice-text${n.tone === "warn" ? " warn-icon" : ""}`}>{n.text}</span>
          {n.action && (
            <button className="btn sm notice-action" onClick={() => notices.act(n.id)}>
              {n.action.label}
            </button>
          )}
          {!n.subtle && (
            <button className="btn ghost sm icon notice-close" onClick={() => notices.dismiss(n.id)} aria-label="Chiudi l'avviso" title="Chiudi">
              <Icon icon={X} />
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

/** The name the shell mounts it with (it began as the message of the menu commands). */
export const CommandNotice = NoticeHost;
