import { useEffect, useRef } from "react";
import { commands, type CommandId } from "./commands";

/** Commands of the menu bar that this page answers, as long as it is on screen. */
export function useCommands(map: Partial<Record<CommandId, () => void>>): void {
  const latest = useRef(map);
  latest.current = map;
  const ids = Object.keys(map).sort().join(",");
  useEffect(() => {
    const off = ids
      .split(",")
      .filter(Boolean)
      .map((id) => commands.register(id as CommandId, () => latest.current[id as CommandId]?.()));
    return () => off.forEach((f) => f());
  }, [ids]);
}
