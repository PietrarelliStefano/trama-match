/**
 * Preferences of the interface saved under the old name (`matchmind.*`, docs/RINOMINA.md): copied once into
 * `trama-match.*`, then removed. A key already written under the new name wins.
 */
const OLD = "matchmind.";
const NEW = "trama-match.";

export function moveOldPrefs(storage: Pick<Storage, "length" | "key" | "getItem" | "setItem" | "removeItem">): number {
  const old: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const k = storage.key(i);
    if (k?.startsWith(OLD)) old.push(k);
  }
  for (const k of old) {
    const target = NEW + k.slice(OLD.length);
    const value = storage.getItem(k);
    if (value !== null && storage.getItem(target) === null) storage.setItem(target, value);
    storage.removeItem(k);
  }
  return old.length;
}
