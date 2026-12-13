"use client";

import { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Pencil,
  Plus,
  Search,
  Send,
  Trash2,
  X,
} from "lucide-react";
import {
  CUSTOM_FILLER_LANGUAGES,
  addCustomFiller,
  createCustomFillerEntry,
  customFillerLanguageForTranscript,
  formatScopeLabel,
  loadCustomFillers,
  removeCustomFiller,
  subscribeCustomFillers,
  updateCustomFiller,
  type CustomFillerEntry,
  type CustomFillerLanguage,
  type FillerMatchScope,
} from "@/lib/customFillers";
import {
  sanitizeFillerContributions,
  submitFillerContributions,
} from "@/lib/fillerContribution";
import { BUILTIN_LEXICON } from "@/lib/lexicon";
import { useEditorStore } from "@/lib/store";

export default function FillerDictionaryView() {
  const transcriptLanguage = useEditorStore((s) => s.transcriptLanguage);
  const projectRules = useEditorStore((s) => s.projectFillerRules);
  const addProjectFillerRule = useEditorStore((s) => s.addProjectFillerRule);
  const updateProjectFillerRule = useEditorStore(
    (s) => s.updateProjectFillerRule
  );
  const removeProjectFillerRule = useEditorStore(
    (s) => s.removeProjectFillerRule
  );
  const bumpFillerPrefsVersion = useEditorStore(
    (s) => s.bumpFillerPrefsVersion
  );
  const hasProject = useEditorStore((s) => s.words.length > 0);

  const [personal, setPersonal] = useState<CustomFillerEntry[]>(() =>
    loadCustomFillers()
  );
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<"personal" | "builtin">("personal");

  const scopedLang = customFillerLanguageForTranscript(transcriptLanguage);
  const defaultLang: CustomFillerLanguage =
    scopedLang && scopedLang !== "other" ? scopedLang : "hinglish";

  const [exprInput, setExprInput] = useState("");
  const [langInput, setLangInput] = useState<CustomFillerLanguage>(defaultLang);
  const [scopeInput, setScopeInput] = useState<FillerMatchScope>(defaultLang);
  const [noteInput, setNoteInput] = useState("");

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editExpr, setEditExpr] = useState("");
  const [editLang, setEditLang] = useState<CustomFillerLanguage>("hinglish");
  const [editScope, setEditScope] = useState<FillerMatchScope>("hinglish");
  const [editNote, setEditNote] = useState("");

  const [sharing, setSharing] = useState(false);
  const [feedback, setFeedback] = useState<{
    kind: "success" | "error";
    text: string;
  } | null>(null);

  const shareableCount = useMemo(
    () => sanitizeFillerContributions([...personal, ...projectRules]).length,
    [personal, projectRules]
  );

  const handleShareFillers = async () => {
    if (sharing) return;
    setSharing(true);
    try {
      const appKind =
        typeof window !== "undefined" &&
        (window as { rescriptDesktop?: unknown }).rescriptDesktop
          ? "Desktop app"
          : "Web app";
      const res = await submitFillerContributions(
        [...personal, ...projectRules],
        appKind
      );
      if (!res.ok) {
        notify("error", res.error);
        return;
      }
      if (res.mode === "github-url") {
        window.open(res.issueUrl, "_blank", "noopener,noreferrer");
        notify(
          "success",
          `Prepared ${res.count} filler${res.count === 1 ? "" : "s"} for GitHub review.`
        );
      } else {
        notify(
          "success",
          `Sent ${res.count} filler${res.count === 1 ? "" : "s"} for review. Thank you!`
        );
      }
    } finally {
      setSharing(false);
    }
  };

  const notify = (kind: "success" | "error", text: string) => {
    setFeedback({ kind, text });
  };

  useEffect(() => {
    if (!feedback) return;
    const id = setTimeout(() => setFeedback(null), 3500);
    return () => clearTimeout(id);
  }, [feedback]);

  useEffect(() => {
    return subscribeCustomFillers(() => {
      setPersonal([...loadCustomFillers()]);
    });
  }, []);

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = exprInput.trim();
    if (!trimmed) {
      notify("error", "Enter a filler word or phrase first.");
      return;
    }

    try {
      const targetScope: FillerMatchScope =
        scopeInput === "project" && !hasProject ? langInput : scopeInput;

      if (targetScope === "project") {
        const entry = createCustomFillerEntry({
          expression: trimmed,
          language: langInput,
          scope: "project",
          source: "user",
          note: noteInput.trim() || undefined,
        });
        const dup = projectRules.find(
          (r) => r.normalized === entry.normalized && r.scope === "project"
        );
        addProjectFillerRule(entry);
        notify(
          "success",
          dup
            ? `Updated "${entry.expression}" in this project's filler rules.`
            : `Saved "${entry.expression}" to this project's filler rules.`
        );
      } else {
        const prevCount = loadCustomFillers().length;
        const saved = addCustomFiller({
          expression: trimmed,
          language: langInput,
          scope: targetScope,
          source: "user",
          note: noteInput,
        });
        bumpFillerPrefsVersion();
        const addedNew = loadCustomFillers().length > prevCount;
        notify(
          "success",
          addedNew
            ? `Saved "${saved.expression}" to personal filler rules.`
            : `Updated "${saved.expression}" in personal filler rules.`
        );
      }
      setExprInput("");
      setNoteInput("");
      setTab("personal");
    } catch (err) {
      notify(
        "error",
        err instanceof Error
          ? err.message
          : "Could not save filler entry (check word text)."
      );
    }
  };

  const handleSaveEdit = (entry: CustomFillerEntry) => {
    const trimmed = editExpr.trim();
    if (!trimmed) {
      notify("error", "Filler word or phrase cannot be empty.");
      return;
    }
    const isProject = entry.scope === "project";
    const updated = isProject
      ? updateProjectFillerRule(entry.id, {
          expression: trimmed,
          language: editLang,
          note: editNote.trim() || undefined,
        })
      : updateCustomFiller(entry.id, {
          expression: trimmed,
          language: editLang,
          scope: editScope === "project" ? editLang : editScope,
          note: editNote.trim() || undefined,
        });

    if (!updated) {
      notify("error", "Enter at least one letter or syllable to update.");
      return;
    }
    if (!isProject) bumpFillerPrefsVersion();
    setEditingId(null);
    notify("success", `Updated "${updated.expression}".`);
  };

  const allPersonal = useMemo(
    () => [...projectRules, ...personal],
    [projectRules, personal]
  );

  const filteredPersonal = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return allPersonal;
    return allPersonal.filter(
      (e) =>
        e.expression.toLowerCase().includes(q) ||
        e.normalized.includes(q) ||
        e.language.toLowerCase().includes(q) ||
        e.scope.toLowerCase().includes(q) ||
        (e.note ? e.note.toLowerCase().includes(q) : false)
    );
  }, [allPersonal, query]);

  const filteredBuiltin = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return BUILTIN_LEXICON;
    return BUILTIN_LEXICON.filter(
      (e) =>
        e.expression.toLowerCase().includes(q) ||
        e.normalized.includes(q) ||
        e.language.toLowerCase().includes(q) ||
        e.category.toLowerCase().includes(q) ||
        e.confidence.toLowerCase().includes(q) ||
        e.source.toLowerCase().includes(q)
    );
  }, [query]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Add filler rule form */}
      <form
        onSubmit={handleAdd}
        className="border-b border-neutral-200/80 bg-neutral-50/70 px-3.5 py-3 dark:border-neutral-800 dark:bg-neutral-900/60"
      >
        <p className="mb-2 text-[11px] font-medium text-neutral-600 dark:text-neutral-300">
          Add custom filler rule
        </p>
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={exprInput}
              onChange={(e) => setExprInput(e.target.value)}
              placeholder="Word or phrase (e.g. basically, मतलब, you know)"
              aria-label="Filler word or phrase"
              className="h-8 min-w-0 flex-1 rounded-lg border border-neutral-200 bg-white px-2.5 text-xs text-neutral-800 outline-none focus:border-neutral-400 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
            />
            <button
              type="submit"
              className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 rounded-full bg-neutral-950 px-3 text-xs font-medium text-white transition hover:bg-neutral-800 dark:bg-neutral-100 dark:text-neutral-900 dark:hover:bg-neutral-200"
            >
              <Plus size={13} />
              <span>Add</span>
            </button>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <select
              value={langInput}
              onChange={(e) => {
                const nextLang = e.target.value as CustomFillerLanguage;
                setLangInput(nextLang);
                if (scopeInput !== "any" && scopeInput !== "project") {
                  setScopeInput(nextLang);
                }
              }}
              aria-label="Language"
              className="h-8 w-full rounded-lg border border-neutral-200 bg-white px-2 text-xs text-neutral-700 outline-none dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-200"
            >
              {CUSTOM_FILLER_LANGUAGES.map((l) => (
                <option key={l.value} value={l.value}>
                  {l.label}
                </option>
              ))}
            </select>
            <select
              value={scopeInput}
              onChange={(e) =>
                setScopeInput(e.target.value as FillerMatchScope)
              }
              aria-label="Matching scope"
              className="h-8 w-full rounded-lg border border-neutral-200 bg-white px-2 text-xs text-neutral-700 outline-none dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-200"
            >
              {hasProject && <option value="project">This project only</option>}
              <option value={langInput}>All {langInput} transcripts</option>
              <option value="any">Any supported language</option>
            </select>
          </div>
          <input
            type="text"
            value={noteInput}
            onChange={(e) => setNoteInput(e.target.value)}
            placeholder="Optional rule note (e.g. speaker pet phrase)"
            aria-label="Optional rule note"
            className="h-8 w-full rounded-full border border-neutral-200 bg-white px-2.5 text-[11px] text-neutral-700 outline-none focus:border-neutral-400 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-200"
          />
        </div>

        {feedback && (
          <div
            role="status"
            className={`mt-2 flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-medium ${
              feedback.kind === "error"
                ? "bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300"
                : "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300"
            }`}
          >
            {feedback.kind === "error" ? (
              <AlertCircle size={12} className="shrink-0" />
            ) : (
              <CheckCircle2 size={12} className="shrink-0" />
            )}
            <span>{feedback.text}</span>
          </div>
        )}
      </form>

      {/* Sub-tabs & Search */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-neutral-200/80 px-3.5 py-2 dark:border-neutral-800">
        <div className="flex items-center gap-1 rounded-lg bg-neutral-100 p-0.5 dark:bg-neutral-800">
          <button
            type="button"
            onClick={() => setTab("personal")}
            className={`cursor-pointer rounded-md px-2 py-1 text-[11px] font-medium transition ${
              tab === "personal"
                ? "bg-white text-neutral-900 shadow-sm dark:bg-neutral-700 dark:text-neutral-100"
                : "text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-neutral-200"
            }`}
          >
            Personal Rules ({allPersonal.length})
          </button>
          <button
            type="button"
            onClick={() => setTab("builtin")}
            className={`cursor-pointer rounded-md px-2 py-1 text-[11px] font-medium transition ${
              tab === "builtin"
                ? "bg-white text-neutral-900 shadow-sm dark:bg-neutral-700 dark:text-neutral-100"
                : "text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-neutral-200"
            }`}
          >
            Built-in Lexicon ({BUILTIN_LEXICON.length})
          </button>
        </div>

        <div className="relative min-w-[140px] flex-1">
          <Search
            size={12}
            className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-neutral-400"
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search rules or lexicon…"
            aria-label="Search filler dictionary"
            className="h-8 w-full rounded-full border border-neutral-200 bg-white pr-2.5 pl-7 text-xs text-neutral-700 outline-none focus:border-neutral-400 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-200"
          />
        </div>
      </div>

      {/* Entries list */}
      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3.5">
        {tab === "personal" && shareableCount > 0 && (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-neutral-200/80 bg-neutral-50/70 px-2.5 py-2 dark:border-neutral-800 dark:bg-neutral-900/50">
            <span className="text-[11px] text-neutral-600 dark:text-neutral-300">
              Share {shareableCount} custom filler{shareableCount === 1 ? "" : "s"} (word + language only) for review to improve HotScript.
            </span>
            <button
              type="button"
              onClick={handleShareFillers}
              disabled={sharing}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full border border-neutral-300 bg-white px-2.5 py-1 text-[11px] font-medium text-neutral-800 transition hover:bg-neutral-100 disabled:opacity-50 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-200 dark:hover:bg-neutral-800"
            >
              <Send size={11} />
              <span>{sharing ? "Sending…" : "Share"}</span>
            </button>
          </div>
        )}
        {tab === "personal" ? (
          filteredPersonal.length === 0 ? (
            <div className="rounded-xl border border-dashed border-neutral-200 px-4 py-8 text-center dark:border-neutral-800">
              <p className="text-xs font-medium text-neutral-600 dark:text-neutral-300">
                {allPersonal.length === 0
                  ? "No personal filler rules yet"
                  : `No personal rules match "${query.trim()}"`}
              </p>
              <p className="mt-1 text-[11px] text-neutral-500 dark:text-neutral-400">
                {allPersonal.length === 0
                  ? "Add filler words above or click any word in the transcript to teach HotScript."
                  : "Try clearing the search box or checking Built-in Lexicon."}
              </p>
            </div>
          ) : (
            filteredPersonal.map((entry) => {
              const isProject = entry.scope === "project";
              const isEditing = editingId === entry.id;
              return (
                <div
                  key={entry.id}
                  className={`rounded-xl border px-3 py-2 text-xs transition ${
                    entry.enabled
                      ? "border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-900"
                      : "border-neutral-200 bg-neutral-50 opacity-60 dark:border-neutral-800 dark:bg-neutral-900/40"
                  }`}
                >
                  {isEditing ? (
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <input
                          value={editExpr}
                          onChange={(e) => setEditExpr(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Escape") {
                              e.stopPropagation();
                              setEditingId(null);
                            }
                          }}
                          aria-label="Edit filler word"
                          className="h-7 min-w-[120px] flex-1 rounded-md border border-neutral-300 bg-white px-2 text-xs outline-none focus:border-neutral-500 dark:border-neutral-600 dark:bg-neutral-950"
                        />
                        <select
                          value={editLang}
                          onChange={(e) =>
                            setEditLang(
                              e.target.value as CustomFillerLanguage
                            )
                          }
                          aria-label="Edit language"
                          className="h-7 rounded-md border border-neutral-300 bg-white px-2 text-xs dark:border-neutral-600 dark:bg-neutral-950"
                        >
                          {CUSTOM_FILLER_LANGUAGES.map((l) => (
                            <option key={l.value} value={l.value}>
                              {l.label}
                            </option>
                          ))}
                        </select>
                        {!isProject && (
                          <select
                            value={editScope}
                            onChange={(e) =>
                              setEditScope(e.target.value as FillerMatchScope)
                            }
                            aria-label="Edit scope"
                            className="h-7 rounded-md border border-neutral-300 bg-white px-2 text-xs dark:border-neutral-600 dark:bg-neutral-950"
                          >
                            <option value={editLang}>All {editLang}</option>
                            <option value="any">Any language</option>
                          </select>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <input
                          value={editNote}
                          onChange={(e) => setEditNote(e.target.value)}
                          placeholder="Optional rule note…"
                          aria-label="Edit rule note"
                          className="h-7 flex-1 rounded-md border border-neutral-300 bg-white px-2 text-[11px] outline-none focus:border-neutral-500 dark:border-neutral-600 dark:bg-neutral-950"
                        />
                        <button
                          type="button"
                          onClick={() => handleSaveEdit(entry)}
                          className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-full bg-neutral-950 px-2.5 text-[11px] font-medium text-white hover:bg-neutral-800 dark:bg-neutral-100 dark:text-neutral-900"
                        >
                          <Check size={12} />
                          <span>Save</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border border-neutral-200 px-2 text-[11px] text-neutral-600 hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-800"
                        >
                          <X size={12} />
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 flex-1 flex-col gap-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <input
                            type="checkbox"
                            checked={entry.enabled}
                            onChange={(e) => {
                              if (isProject) {
                                updateProjectFillerRule(entry.id, {
                                  enabled: e.target.checked,
                                });
                              } else {
                                updateCustomFiller(entry.id, {
                                  enabled: e.target.checked,
                                });
                                bumpFillerPrefsVersion();
                              }
                            }}
                            aria-label={`Enable ${entry.expression}`}
                            className="h-3.5 w-3.5 cursor-pointer"
                          />
                          <span className="font-semibold text-neutral-900 dark:text-neutral-100">
                            {entry.expression}
                          </span>
                          <span className="rounded-full bg-rose-50 px-1.5 py-0.5 text-[10px] font-medium text-rose-700 dark:bg-rose-950/50 dark:text-rose-300">
                            {entry.source === "learned" ? "Learned" : "Custom"}
                          </span>
                          <span className="rounded-full border border-neutral-200 px-1.5 py-0.5 text-[10px] text-neutral-500 dark:border-neutral-700 dark:text-neutral-400">
                            {formatScopeLabel(entry.scope)}
                          </span>
                          <span className="text-[10px] text-neutral-400">
                            {entry.language} · {entry.script}
                          </span>
                        </div>
                        {entry.note && (
                          <p className="pl-5 text-[11px] text-neutral-500 dark:text-neutral-400">
                            {entry.note}
                          </p>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-0.5">
                        <button
                          type="button"
                          title="Edit entry"
                          aria-label={`Edit ${entry.expression}`}
                          onClick={() => {
                            setEditingId(entry.id);
                            setEditExpr(entry.expression);
                            setEditLang(entry.language);
                            setEditScope(entry.scope);
                            setEditNote(entry.note ?? "");
                          }}
                          className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-neutral-400 hover:bg-neutral-100 hover:text-neutral-700 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
                        >
                          <Pencil size={12} />
                        </button>
                        <button
                          type="button"
                          title="Delete entry"
                          aria-label={`Delete ${entry.expression}`}
                          onClick={() => {
                            if (isProject) {
                              removeProjectFillerRule(entry.id);
                            } else {
                              removeCustomFiller(entry.id);
                              bumpFillerPrefsVersion();
                            }
                            if (editingId === entry.id) setEditingId(null);
                            notify("success", `Deleted "${entry.expression}".`);
                          }}
                          className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-neutral-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/40"
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )
        ) : filteredBuiltin.length === 0 ? (
          <div className="rounded-xl border border-dashed border-neutral-200 px-4 py-8 text-center dark:border-neutral-800">
            <p className="text-xs font-medium text-neutral-600 dark:text-neutral-300">
              No built-in lexicon entries match &ldquo;{query.trim()}&rdquo;
            </p>
          </div>
        ) : (
          filteredBuiltin.map((entry, idx) => (
            <div
              key={`${entry.normalized}-${entry.language}-${idx}`}
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-neutral-200 px-3 py-2 text-xs dark:border-neutral-800"
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-semibold text-neutral-900 dark:text-neutral-100">
                  {entry.expression}
                </span>
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
                    entry.confidence === "confirmed"
                      ? "bg-rose-50 text-rose-700 dark:bg-rose-950/50 dark:text-rose-300"
                      : "bg-amber-50 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300"
                  }`}
                >
                  {entry.confidence === "confirmed" ? "Confirmed" : "Possible"}
                </span>
                <span className="rounded-full border border-neutral-200 px-1.5 py-0.5 text-[10px] text-neutral-500 dark:border-neutral-700 dark:text-neutral-400">
                  Built-in · {entry.category}
                </span>
                <span className="text-[10px] text-neutral-400">
                  {entry.language} · {entry.script}
                </span>
              </div>
              <span className="text-[10px] text-neutral-400">{entry.source}</span>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
