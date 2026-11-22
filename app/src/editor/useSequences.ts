import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import type { Sequence } from "../api/types";
import { emptyDoc, normalizeDoc, type SequenceDoc } from "./model";
import { History, SaveQueue } from "./saving";

const HISTORY = 100;

// One load per project at a time (React may run effects twice in development),
// so an empty project gets exactly one first sequence.
const loading = new Map<string, Promise<Sequence[]>>();
function loadSequences(projectId: string): Promise<Sequence[]> {
  let p = loading.get(projectId);
  if (!p) {
    p = (async () => {
      // Back in the Editor right after leaving it: read what was just saved, not what was there before.
      await whenSaved(projectId);
      const sequences = await api.listSequences(projectId);
      return sequences.length ? sequences : [await api.createSequence(projectId, "Montaggio 1")];
    })().finally(() => loading.delete(projectId));
    loading.set(projectId, p);
  }
  return p;
}

// The saves of each project outlive the Editor page, so that Export can wait for them.
const queues = new Map<string, SaveQueue<SequenceDoc>>();
function queueOf(projectId: string): SaveQueue<SequenceDoc> {
  let q = queues.get(projectId);
  if (!q) {
    q = new SaveQueue<SequenceDoc>((id, doc) => api.updateSequence(projectId, id, { doc }));
    queues.set(projectId, q);
  }
  return q;
}

/** Resolves once every change made in the Editor has been saved (or has failed to). */
export function whenSaved(projectId: string): Promise<void> {
  return queues.get(projectId)?.flush() ?? Promise.resolve();
}

const openKey = (projectId: string) => `trama-match.sequence.${projectId}`;

/** The sequence last open in the Editor, for Export to start from. */
export function openSequenceId(projectId: string): string | null {
  try {
    return localStorage.getItem(openKey(projectId));
  } catch {
    return null;
  }
}

function rememberOpen(projectId: string, id: string) {
  try {
    localStorage.setItem(openKey(projectId), id);
  } catch {
    // Private window: Export then opens the first sequence.
  }
}

export interface EditOptions {
  /** Changes with the same key within about a second are a single undo step (a slider, a field being typed in). */
  coalesce?: string;
  /** What the step is, for the tooltips of undo and redo («Annulla: Fermo immagine»). */
  label?: string;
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
  const history = useRef(new History<SequenceDoc>(HISTORY));
  const timer = useRef(0);
  const [, force] = useState(0);
  const queue = queueOf(projectId);

  useEffect(() => {
    queue.onState = (busy, message) => {
      setSaving(busy);
      setError(message);
    };
    return () => {
      queue.onState = () => undefined;
    };
  }, [queue]);

  const flush = useCallback(() => {
    window.clearTimeout(timer.current);
    return queue.flush();
  }, [queue]);

  const open = useCallback((seq: Sequence) => {
    void flush();
    setCurrentId(seq.id);
    rememberOpen(projectId, seq.id);
    setDoc(normalizeDoc(seq.doc));
    history.current.clear();
  }, [flush, projectId]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const sequences = await loadSequences(projectId);
        if (cancelled) return;
        setList(sequences);
        // The one open last time, if it is still there.
        const last = openSequenceId(projectId);
        open(sequences.find((s) => s.id === last) ?? sequences[0]);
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
      queue.set(currentId, next);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => void queue.flush(), 400);
      setList((l) => l?.map((s) => (s.id === currentId ? { ...s, doc: next } : s)) ?? l);
    },
    [currentId, queue],
  );

  const edit = useCallback(
    (fn: (doc: SequenceDoc) => SequenceDoc, options?: EditOptions) => {
      const current = docRef.current;
      const next = fn(current);
      if (next === current) return;
      history.current.record(current, options?.coalesce, Date.now(), options?.label);
      commit(next);
    },
    [commit],
  );

  const undo = useCallback(() => {
    const prev = history.current.undo(docRef.current);
    if (!prev) return;
    commit(prev);
    force((n) => n + 1);
  }, [commit]);

  const redo = useCallback(() => {
    const next = history.current.redo(docRef.current);
    if (!next) return;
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
    queue.drop(currentId);
    // A save of this sequence already under way must not land after the delete.
    await queue.flush();
    await api.deleteSequence(projectId, currentId);
    let rest = list.filter((s) => s.id !== currentId);
    if (!rest.length) rest = [await api.createSequence(projectId, "Montaggio 1")];
    setList(rest);
    open(rest[0]);
  }, [projectId, currentId, list, open, queue]);

  const select = useCallback((id: string) => {
    const seq = list?.find((s) => s.id === id);
    if (seq) open(seq);
  }, [list, open]);

  return {
    list, currentId, doc, edit, undo, redo, create, rename, remove, select, saving, error, retry: flush, flush,
    canUndo: history.current.past.length > 0, canRedo: history.current.future.length > 0,
    undoLabel: history.current.undoLabel, redoLabel: history.current.redoLabel,
  };
}
