import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import type { Sequence } from "../api/types";
import { emptyDoc, normalizeDoc, type SequenceDoc } from "./model";

const HISTORY = 100;

// One load per project at a time (React may run effects twice in development),
// so an empty project gets exactly one first sequence.
const loading = new Map<string, Promise<Sequence[]>>();
function loadSequences(projectId: string): Promise<Sequence[]> {
  let p = loading.get(projectId);
  if (!p) {
    p = (async () => {
      const sequences = await api.listSequences(projectId);
      return sequences.length ? sequences : [await api.createSequence(projectId, "Montaggio 1")];
    })().finally(() => loading.delete(projectId));
    loading.set(projectId, p);
  }
  return p;
}

/** Sequences of a project; the open one is edited with undo/redo and saved shortly after each change. */
export function useSequences(projectId: string) {
  const [list, setList] = useState<Sequence[] | null>(null);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [doc, setDocState] = useState<SequenceDoc>(emptyDoc());
  const docRef = useRef(doc);
  const setDoc = (next: SequenceDoc) => {
    docRef.current = next;
    setDocState(next);
  };
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const past = useRef<SequenceDoc[]>([]);
  const future = useRef<SequenceDoc[]>([]);
  const pending = useRef<{ id: string; doc: SequenceDoc } | null>(null);
  const timer = useRef(0);
  const [, force] = useState(0);

  const flush = useCallback(async () => {
    window.clearTimeout(timer.current);
    const job = pending.current;
    if (!job) return;
    pending.current = null;
    setSaving(true);
    try {
      await api.updateSequence(projectId, job.id, { doc: job.doc });
      setError("");
    } catch (e) {
      pending.current = pending.current ?? job;
      setError(`Montaggio non salvato: ${(e as Error).message}`);
    } finally {
      setSaving(false);
    }
  }, [projectId]);

  const open = useCallback((seq: Sequence) => {
    void flush();
    setCurrentId(seq.id);
    setDoc(normalizeDoc(seq.doc));
    past.current = [];
    future.current = [];
  }, [flush]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const sequences = await loadSequences(projectId);
        if (cancelled) return;
        setList(sequences);
        open(sequences[0]);
      } catch (e) {
        if (!cancelled) setError((e as Error).message);
      }
    })();
    return () => {
      cancelled = true;
    };
    // Load once per project.
  }, [projectId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Save before leaving the page.
  useEffect(() => () => void flush(), [flush]);

  const commit = useCallback(
    (next: SequenceDoc) => {
      setDoc(next);
      if (!currentId) return;
      pending.current = { id: currentId, doc: next };
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => void flush(), 400);
      setList((l) => l?.map((s) => (s.id === currentId ? { ...s, doc: next } : s)) ?? l);
    },
    [currentId, flush],
  );

  const edit = useCallback(
    (fn: (doc: SequenceDoc) => SequenceDoc) => {
      const current = docRef.current;
      const next = fn(current);
      if (next === current) return;
      past.current.push(current);
      if (past.current.length > HISTORY) past.current.shift();
      future.current = [];
      commit(next);
    },
    [commit],
  );

  const undo = useCallback(() => {
    const prev = past.current.pop();
    if (!prev) return;
    future.current.push(docRef.current);
    commit(prev);
    force((n) => n + 1);
  }, [commit]);

  const redo = useCallback(() => {
    const next = future.current.pop();
    if (!next) return;
    past.current.push(docRef.current);
    commit(next);
    force((n) => n + 1);
  }, [commit]);

  const create = useCallback(async (name: string) => {
    const seq = await api.createSequence(projectId, name);
    setList((l) => [...(l ?? []), seq]);
    open(seq);
  }, [projectId, open]);

  const rename = useCallback(async (name: string) => {
    if (!currentId) return;
    const seq = await api.updateSequence(projectId, currentId, { name });
    setList((l) => l?.map((s) => (s.id === seq.id ? { ...s, name: seq.name } : s)) ?? l);
  }, [projectId, currentId]);

  const remove = useCallback(async () => {
    if (!currentId || !list) return;
    window.clearTimeout(timer.current);
    pending.current = null;
    await api.deleteSequence(projectId, currentId);
    let rest = list.filter((s) => s.id !== currentId);
    if (!rest.length) rest = [await api.createSequence(projectId, "Montaggio 1")];
    setList(rest);
    open(rest[0]);
  }, [projectId, currentId, list, open]);

  const select = useCallback((id: string) => {
    const seq = list?.find((s) => s.id === id);
    if (seq) open(seq);
  }, [list, open]);

  return {
    list, currentId, doc, edit, undo, redo, create, rename, remove, select, saving, error, retry: flush,
    canUndo: past.current.length > 0, canRedo: future.current.length > 0,
  };
}
