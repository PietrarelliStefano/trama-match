import { useEffect, useRef } from "react";
import { commands, type CommandId } from "./commands";

/**
 * Commands of the menu bar that this page answers, as long as it is on screen.
 * With `ready` false (the page is still loading its data) the commands are held: one chosen meanwhile
 * waits and runs once the page is ready, instead of running on data that is not there yet.
 */
export function useCommands(map: Partial<Record<CommandId, () => void>>, ready = true): void {
  const latest = useRef(map);
  latest.current = map;
  const ids = Object.keys(map).sort().join(",");
  useEffect(() => {
    const list = ids.split(",").filter(Boolean) as CommandId[];
    const off = ready
      ? list.map((id) => commands.register(id, () => latest.current[id]?.()))
      : list.map((id) => commands.hold(id));
    return () => off.forEach((f) => f());
  }, [ids, ready]);
}
