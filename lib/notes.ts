/**
 * Local persistent Personal Script Notes (distinct from Filler Dictionary rules
 * and Built-in Lexicon).
 *
 * Global notes persist in `localStorage` (`hotscript.scriptNotes.v1`).
 * Project-scoped notes (including transcript word/timestamp attachments)
 * persist inside the active project's store & IndexedDB record.
 */

export interface NoteWordAttachment {
  wordIds: number[];
  excerpt: string;
  start: number;
  end: number;
}

export interface ScriptNote {
  id: string;
  content: string;
  scope: "project" | "global";
  createdAt: string;
  updatedAt: string;
  attachment?: NoteWordAttachment;
}

const STORAGE_KEY = "hotscript.scriptNotes.v1";

let cache: ScriptNote[] | null = null;
const listeners = new Set<() => void>();

function notifyListeners() {
  for (const fn of listeners) fn();
}

export function subscribeGlobalNotes(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function readFromStorage(): ScriptNote[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is ScriptNote =>
        !!item &&
        typeof item === "object" &&
        typeof item.id === "string" &&
        typeof item.content === "string" &&
        item.content.trim().length > 0
    );
  } catch {
    return [];
  }
}

function writeToStorage(notes: ScriptNote[]) {
  cache = notes;
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(notes));
    } catch {
      // Ignore storage quota errors cleanly
    }
  }
  notifyListeners();
}

export function loadGlobalNotes(): ScriptNote[] {
  if (typeof window === "undefined") return cache ?? [];
  if (cache === null) {
    cache = readFromStorage();
  }
  return cache;
}

export function resetGlobalNotesForTest(notes: ScriptNote[] = []) {
  cache = notes;
  if (typeof window !== "undefined") {
    try {
      if (notes.length === 0) window.localStorage.removeItem(STORAGE_KEY);
      else window.localStorage.setItem(STORAGE_KEY, JSON.stringify(notes));
    } catch {
      // ignore
    }
  }
  notifyListeners();
}

export function createScriptNote(input: {
  content: string;
  scope: "project" | "global";
  attachment?: NoteWordAttachment;
}): ScriptNote {
  const trimmed = input.content.trim();
  if (!trimmed) {
    throw new Error("Note text cannot be empty.");
  }
  const now = new Date().toISOString();
  return {
    id:
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `note-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    content: trimmed,
    scope: input.scope,
    createdAt: now,
    updatedAt: now,
    ...(input.attachment ? { attachment: input.attachment } : {}),
  };
}

export function addGlobalNote(input: {
  content: string;
  attachment?: NoteWordAttachment;
}): ScriptNote {
  const note = createScriptNote({
    content: input.content,
    scope: "global",
    attachment: input.attachment,
  });
  const existing = loadGlobalNotes();
  writeToStorage([note, ...existing]);
  return note;
}

export function updateGlobalNote(
  id: string,
  patch: { content: string }
): ScriptNote | null {
  const trimmed = patch.content.trim();
  if (!trimmed) return null;
  const existing = loadGlobalNotes();
  let updated: ScriptNote | null = null;
  const next = existing.map((n) => {
    if (n.id !== id) return n;
    updated = { ...n, content: trimmed, updatedAt: new Date().toISOString() };
    return updated;
  });
  if (updated) writeToStorage(next);
  return updated;
}

export function removeGlobalNote(id: string): boolean {
  const existing = loadGlobalNotes();
  const next = existing.filter((n) => n.id !== id);
  if (next.length === existing.length) return false;
  writeToStorage(next);
  return true;
}
