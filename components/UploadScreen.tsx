"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import Image from "next/image";
import {
  AudioLines,
  Download,
  Film,
  Info,
  Loader2,
  Plus,
  Scissors,
  ShieldAlert,
  Trash2,
  Type,
  X,
} from "lucide-react";
import logoHorizontal from "@/assets/logo-horizontal.png";
import logoHorizontalDark from "@/assets/logo-horizontal-dark.png";
import { INSTAGRAM_URL, LINKEDIN_URL } from "@/lib/brand";
import SettingsMenu from "./SettingsMenu";
import MadeForIndia from "./MadeForIndia";
import Credits from "./Credits";
import ModelSelector, { LanguageSection, ModelOption, ModelOptionSeparator } from "./ModelSelector";
import ImportTranscriptOption from "./ImportTranscriptOption";
import ImportLanguageDialog from "./ImportLanguageDialog";
import { TRANSCRIPT_LANGUAGES, type TranscriptLanguage } from "@/lib/languages";
import { MODEL_ORDER } from "@/lib/models";
import { isMediaEngineReady, useMediaEngineSupport } from "@/hooks/useMediaEngineSupport";
import { detectMediaKind, MEDIA_ACCEPT, type MediaKind } from "@/lib/media";
import { formatTime } from "@/lib/edits";
import { listProjects, type ProjectMeta } from "@/lib/projects";
import { isElectron } from "@/lib/platform";
import { useEditorStore } from "@/lib/store";
import type { SpeakerInfo, Word } from "@/lib/types";
import { useI18n } from "./I18nProvider";
import { formatRelativeTime, localizeRuntimeMessage } from "@/lib/i18n";

function RecentProjects({
  projects,
  busyId,
  onOpen,
  onRemove,
}: {
  projects: ProjectMeta[];
  busyId: string | null;
  onOpen: (id: string) => void;
  onRemove: (id: string) => void;
}) {
  const { locale, t } = useI18n();
  if (projects.length === 0) return null;
  return (
    <div className="mt-10">
      <p className="mb-3 text-[11px] font-semibold uppercase tracking-[0.08em] text-neutral-500 dark:text-neutral-400">
        {t("upload.recentProjects")}
      </p>
      <ul className="divide-y divide-neutral-100 overflow-hidden rounded-2xl border border-neutral-200 bg-white dark:divide-neutral-800 dark:border-neutral-800 dark:bg-neutral-900">
        {projects.map((p) => {
          const KindIcon = p.mediaKind === "audio" ? AudioLines : Film;
          const opening = busyId === p.id;
          return (
            <li key={p.id}>
              <div className="flex items-center gap-1 pr-1">
                <button
                  type="button"
                  disabled={busyId !== null}
                  onClick={() => onOpen(p.id)}
                  className="flex cursor-pointer min-w-0 flex-1 items-center gap-3 px-4 py-3 text-left transition hover:bg-neutral-50 disabled:opacity-60 dark:hover:bg-neutral-800/60"
                >
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-neutral-100 text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300">
                    <KindIcon size={16} strokeWidth={1.75} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-medium text-neutral-800 dark:text-neutral-100">
                      {p.name}
                    </span>
                    <span className="mt-0.5 block text-[11px] text-neutral-500 dark:text-neutral-400">
                      {formatRelativeTime(locale, p.updatedAt)}
                      {p.duration > 0 ? ` · ${formatTime(p.duration)}` : ""}
                      {` · ${p.mediaKind === "audio" ? t("export.audio") : t("export.video")}`}
                    </span>
                  </span>
                  {opening && (
                    <Loader2 size={14} className="shrink-0 animate-spin text-neutral-400" />
                  )}
                </button>
                <button
                  type="button"
                  title={t("upload.removeRecent")}
                  disabled={busyId !== null}
                  onClick={(e) => {
                    e.stopPropagation();
                    onRemove(p.id);
                  }}
                  aria-label={t("upload.removeRecent")}
                  className="mr-2 flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-neutral-400 transition hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/40 dark:hover:text-red-400 disabled:opacity-40 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
                >
                  <Trash2 size={14} />
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

const COMPAT_NOTICE_DISMISSED_KEY = "hotscript.compatNoticeDismissed";

export default function UploadScreen({
  onFile,
}: {
  onFile: (file: File, options?: { words?: Word[]; speakers?: SpeakerInfo[] }) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const inputId = useId();
  const [dragging, setDragging] = useState(false);
  const [projects, setProjects] = useState<ProjectMeta[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [compatDismissed, setCompatDismissed] = useState(() => {
    if (typeof window === "undefined") return false;
    try {
      return window.localStorage.getItem(COMPAT_NOTICE_DISMISSED_KEY) === "1";
    } catch {
      return false;
    }
  });
  const [pendingImport, setPendingImport] = useState<{
    file: File;
    mediaKind: MediaKind;
  } | null>(null);
  // Accept files in both multi-threaded ("ready") and non-isolated
  // compatibility ("single-threaded") modes; only block while probing or when
  // the CPU lacks WebAssembly SIMD altogether.
  const engine = useMediaEngineSupport();
  const ready = isMediaEngineReady(engine);
  const singleThreaded = engine === "single-threaded";
  const unsupported = engine === "no-simd";
  const source = useEditorStore((s) => s.source);
  const transcriptLanguage = useEditorStore((s) => s.transcriptLanguage);
  const setTranscriptLanguage = useEditorStore((s) => s.setTranscriptLanguage);
  const pendingTranscript = useEditorStore((s) => s.pendingTranscript);
  const openProject = useEditorStore((s) => s.openProject);
  const removeProject = useEditorStore((s) => s.removeProject);
  const { t } = useI18n();

  const refreshProjects = useCallback(async () => {
    try {
      setProjects(await listProjects());
    } catch (err) {
      console.warn("Failed to list saved projects.", err);
      setProjects([]);
    }
  }, []);

  const dismissCompatNotice = useCallback(() => {
    setCompatDismissed(true);
    try {
      window.localStorage.setItem(COMPAT_NOTICE_DISMISSED_KEY, "1");
    } catch {
      // Private mode / disabled storage.
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    // IndexedDB is an external store; load once on mount for the recent list.
    void listProjects()
      .then((rows) => {
        if (!cancelled) setProjects(rows);
      })
      .catch((err) => {
        console.warn("Failed to list saved projects.", err);
        if (!cancelled) setProjects([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleFiles = useCallback(
    (files: FileList | null) => {
      if (!ready) return;
      const file = files?.[0];
      if (!file) return;
      const kind = detectMediaKind(file);
      if (!kind) {
        alert(t("editor.chooseMedia"));
        return;
      }
      const { source, pendingTranscript: pending } = useEditorStore.getState();
      if (source === "import") {
        if (!pending) {
          alert(t("editor.chooseTranscript"));
          return;
        }
        onFile(file, { words: pending.words, speakers: pending.speakers });
        return;
      }
      setPendingImport({ file, mediaKind: kind });
    },
    [onFile, ready, t]
  );

  const confirmImportLanguage = useCallback(
    (language: TranscriptLanguage) => {
      if (!pendingImport) return;
      const { file } = pendingImport;
      setPendingImport(null);
      setTranscriptLanguage(language);
      onFile(file);
    },
    [onFile, pendingImport, setTranscriptLanguage]
  );

  const handleOpen = useCallback(
    async (id: string) => {
      if (!ready) return;
      setBusyId(id);
      try {
        await openProject(id);
      } catch (err) {
        console.error(err);
        alert(
          err instanceof Error ? localizeRuntimeMessage(err.message, t) : t("error.openProject")
        );
        await refreshProjects();
      } finally {
        setBusyId(null);
      }
    },
    [openProject, ready, refreshProjects, t]
  );

  const handleRemove = useCallback(
    async (id: string) => {
      try {
        await removeProject(id);
        await refreshProjects();
      } catch (err) {
        console.error(err);
        alert(t("error.removeProject"));
      }
    },
    [removeProject, refreshProjects, t]
  );

  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain bg-white dark:bg-neutral-950">
      {!isElectron && (
        <nav className="flex h-16 items-center gap-2 border-b border-neutral-100 px-5 sm:px-10 dark:border-neutral-900">
          <div className="flex shrink-0 flex-col items-start gap-1">
            {/* Two artworks, so dark mode needs no white plate behind the logo
                and the tagline sits at the same height in both themes. */}
            <Image
              src={logoHorizontal}
              alt="HotScript"
              priority
              className="h-7 w-auto dark:hidden"
            />
            <Image
              src={logoHorizontalDark}
              alt="HotScript"
              priority
              className="hidden h-7 w-auto dark:block"
            />
            <MadeForIndia className="pl-0.5" />
          </div>
          <div className="ml-auto flex min-w-0 items-center gap-2">
            <ModelSelector groupLabel={t("model.transcriptSource")}>
              <ModelOption
                id="whisperx"
                label="WhisperX Large-v3"
                meta="Local · GPU / CPU"
                icon={AudioLines}
              />
              <ModelOptionSeparator />
              <LanguageSection />
              <ModelOptionSeparator />
              {MODEL_ORDER.map((id) => (
                <ModelOption key={id} id={id} />
              ))}
              <ModelOptionSeparator />
              <ImportTranscriptOption />
            </ModelSelector>
            <SettingsMenu />
          </div>
        </nav>
      )}

      <main className="mx-auto w-full max-w-3xl px-5 pb-12 pt-12 sm:px-8 sm:pt-20">
        <h1 className="text-[40px] font-semibold leading-[1.05] tracking-[-0.04em] text-neutral-950 sm:text-[60px] dark:text-neutral-50">
          {t("upload.heroTitle")}
        </h1>
        <p className="mt-4 max-w-xl text-[17px] leading-relaxed text-neutral-500 sm:text-lg dark:text-neutral-400">
          {t("upload.heroText")}
        </p>

        {/*
          Native <label htmlFor> opens the file dialog without a synthetic
          input.click(). display:none inputs + .click() fail in some Chromium
          setups (DnD still works), which matches "browse does nothing".
        */}
        <label
          htmlFor={inputId}
          aria-disabled={!ready}
          tabIndex={ready ? 0 : -1}
          onClick={(e) => {
            if (!ready) e.preventDefault();
          }}
          onKeyDown={(e) => {
            if (!ready) return;
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              inputRef.current?.click();
            }
          }}
          onDragOver={(e) => {
            e.preventDefault();
            if (ready) setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            handleFiles(e.dataTransfer.files);
          }}
          className={`group mt-10 flex flex-col items-start gap-5 rounded-3xl border border-dashed px-6 py-8 outline-none transition focus-visible:ring-2 focus-visible:ring-neutral-900/20 sm:flex-row sm:items-center sm:gap-6 sm:px-9 sm:py-10 dark:focus-visible:ring-neutral-100/20 ${
            !ready
              ? "cursor-default border-neutral-200 bg-neutral-50 dark:border-neutral-800 dark:bg-neutral-900/50"
              : dragging
                ? "cursor-pointer border-neutral-900 bg-neutral-100 dark:border-neutral-200 dark:bg-neutral-900"
                : "cursor-pointer border-neutral-300 bg-neutral-50 hover:border-neutral-400 hover:bg-neutral-100/70 dark:border-neutral-700 dark:bg-neutral-900/50 dark:hover:border-neutral-600 dark:hover:bg-neutral-900"
          }`}
        >
          <span
            className={`flex h-16 w-16 shrink-0 items-center justify-center rounded-full transition duration-300 ${
              unsupported
                ? "bg-amber-50 text-amber-600 dark:bg-amber-950/40 dark:text-amber-400"
                : ready
                  ? `bg-neutral-950 text-white dark:bg-neutral-50 dark:text-neutral-950 ${dragging ? "scale-110" : "group-hover:scale-105"}`
                  : "bg-neutral-200 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300"
            }`}
          >
            {unsupported ? (
              <ShieldAlert size={24} strokeWidth={1.75} />
            ) : ready ? (
              <Plus size={26} strokeWidth={1.75} />
            ) : (
              <Loader2 size={24} className="animate-spin" />
            )}
          </span>
          <span className="flex min-w-0 flex-col gap-1.5">
            {unsupported ? (
              <>
                <span className="text-lg font-semibold tracking-tight text-neutral-950 dark:text-neutral-50">
                  {t(engine === "no-simd" ? "upload.unsupportedSimd" : "upload.unsupported")}
                </span>
                <span className="max-w-md text-[13px] leading-relaxed text-neutral-500 dark:text-neutral-400">
                  {t(
                    engine === "no-simd" ? "upload.unsupportedSimdHelp" : "upload.unsupportedHelp"
                  )}
                </span>
              </>
            ) : ready ? (
              <>
                <span className="text-lg font-semibold tracking-tight text-neutral-950 dark:text-neutral-50">
                  {t("upload.dropPrefix")}{" "}
                  <span className="underline decoration-neutral-300 underline-offset-4 group-hover:decoration-neutral-900 dark:decoration-neutral-600 dark:group-hover:decoration-neutral-100">
                    {t("upload.browse")}
                  </span>
                </span>
                <span className="text-[13px] text-neutral-500 dark:text-neutral-400">
                  {source === "import"
                    ? pendingTranscript
                      ? t("upload.willUseTranscript", {
                          name: pendingTranscript.name,
                        })
                      : t("upload.chooseTranscriptFirst")
                    : `${t("upload.mediaFormats")} · ${TRANSCRIPT_LANGUAGES[transcriptLanguage].label}`}
                </span>
              </>
            ) : (
              <>
                <span className="text-lg font-semibold tracking-tight text-neutral-950 dark:text-neutral-50">
                  {t("upload.gettingReady")}
                </span>
                <span className="text-[13px] text-neutral-500 dark:text-neutral-400">
                  {t("upload.gettingReadyHelp")}
                </span>
              </>
            )}
          </span>
          <input
            id={inputId}
            ref={inputRef}
            type="file"
            accept={MEDIA_ACCEPT}
            disabled={!ready}
            // Visually hidden but present in the layout tree — display:none
            // breaks programmatic / label-activated pickers in some browsers.
            className="sr-only"
            onChange={(e) => {
              const files = e.target.files;
              handleFiles(files);
              e.target.value = "";
            }}
          />
        </label>

        {pendingImport && (
          <ImportLanguageDialog
            file={pendingImport.file}
            mediaKind={pendingImport.mediaKind}
            source={source}
            initialLanguage={transcriptLanguage}
            onCancel={() => setPendingImport(null)}
            onConfirm={confirmImportLanguage}
          />
        )}

        {singleThreaded && !isElectron && !compatDismissed && (
          <div
            role="status"
            data-testid="compatibility-mode-notice"
            className="mt-4 flex items-start gap-3 rounded-2xl bg-neutral-50 px-4 py-3 text-xs leading-relaxed text-neutral-600 dark:bg-neutral-900 dark:text-neutral-300"
          >
            <Info size={15} className="mt-px shrink-0 text-neutral-500 dark:text-neutral-400" />
            <p className="flex-1">{t("upload.compatibilityNotice")}</p>
            <button
              type="button"
              onClick={dismissCompatNotice}
              aria-label={t("banner.dismiss")}
              title={t("banner.dismiss")}
              data-testid="dismiss-compatibility-notice"
              className="-mr-1 flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-neutral-400 transition hover:bg-neutral-200/70 hover:text-neutral-800 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
            >
              <X size={13} />
            </button>
          </div>
        )}

        {/* On desktop the recent list lives in the native File menu instead. */}
        {ready && !isElectron && (
          <RecentProjects
            projects={projects}
            busyId={busyId}
            onOpen={handleOpen}
            onRemove={handleRemove}
          />
        )}

        <div className="mt-10 grid grid-cols-1 gap-6 border-t border-neutral-100 pt-8 sm:grid-cols-3 dark:border-neutral-900">
          {[
            { icon: Type, title: t("upload.transcribeTitle"), text: t("upload.transcribeText") },
            { icon: Scissors, title: t("upload.editTitle"), text: t("upload.editText") },
            { icon: Download, title: t("upload.exportTitle"), text: t("upload.exportText") },
          ].map(({ icon: Icon, title, text }) => (
            <div key={title} className="flex gap-3">
              <Icon
                size={18}
                strokeWidth={1.75}
                className="mt-px shrink-0 text-neutral-900 dark:text-neutral-100"
              />
              <div>
                <p className="text-[13px] font-semibold text-neutral-950 dark:text-neutral-50">
                  {title}
                </p>
                <p className="mt-0.5 text-[13px] leading-relaxed text-neutral-500 dark:text-neutral-400">
                  {text}
                </p>
              </div>
            </div>
          ))}
        </div>

        {!isElectron && (
          <footer className="mt-12 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-neutral-500 dark:text-neutral-400">
            <Credits />
            <span className="text-neutral-300 dark:text-neutral-700" aria-hidden>
              ·
            </span>
            <a
              href={INSTAGRAM_URL}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="HotFix on Instagram"
              className="transition hover:text-neutral-900 dark:hover:text-neutral-100"
            >
              Instagram
            </a>
            <span className="text-neutral-300 dark:text-neutral-700" aria-hidden>
              ·
            </span>
            <a
              href={LINKEDIN_URL}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Harish Thakur on LinkedIn"
              className="transition hover:text-neutral-900 dark:hover:text-neutral-100"
            >
              LinkedIn
            </a>
          </footer>
        )}
      </main>
    </div>
  );
}
