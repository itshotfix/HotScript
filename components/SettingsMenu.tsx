"use client";

import { useEffect, useId, useState } from "react";
import {
  BookOpen,
  Compass,
  Cpu,
  ExternalLink,
  Bug,
  Moon,
  Settings,
  Sun,
} from "lucide-react";
import { GithubIcon, InstagramIcon } from "./BrandIcons";
import Credits from "./Credits";
import {
  INSTAGRAM_URL,
  LINKEDIN_URL,
  REPOSITORY_URL,
} from "@/lib/brand";
import {
  loadCustomFillers,
  subscribeCustomFillers,
} from "@/lib/customFillers";
import { useEditorStore } from "@/lib/store";
import { useTourStore } from "@/lib/tour";
import { buildReportIssueUrl } from "@/lib/reportIssue";
import { isElectron } from "@/lib/platform";
import { TRANSCRIPT_LANGUAGES } from "@/lib/languages";
import FillerDictionaryDialog from "./FillerDictionaryDialog";
import TranscriptionRuntimeDialog, {
  fetchLocalRuntimeStatus,
} from "./TranscriptionRuntimeDialog";
import type { RuntimeDiagnostics } from "@/lib/transcription/types";
import { useAppearance } from "@/hooks/useAppearance";
import { useTelemetryPref } from "@/hooks/useTelemetryPref";
import Popover, { PopoverContent, PopoverTrigger } from "./Popover";
import type { Appearance } from "@/lib/theme";
import { useI18n } from "./I18nProvider";
import {
  UI_LOCALES,
  UI_LOCALE_META,
  isUiLocalePreference,
} from "@/lib/i18n";
import { INDIAN_UI_LOCALES } from "@/lib/i18n/locales";

/**
 * Top-bar settings popover. Houses appearance, interface language, and privacy
 * preferences — structure is section-based so more prefs can land here later.
 */
export default function SettingsMenu() {
  const [open, setOpen] = useState(false);
  const [dictOpen, setDictOpen] = useState(false);
  const [runtimeOpen, setRuntimeOpen] = useState(false);
  const [runtimeDiag, setRuntimeDiag] = useState<RuntimeDiagnostics | null>(null);
  const [customCount, setCustomCount] = useState(() => loadCustomFillers().length);
  const projectRuleCount = useEditorStore((s) => s.projectFillerRules.length);
  const transcriptLanguage = useEditorStore((s) => s.transcriptLanguage);
  // The tour points at editor parts, so it can only replay inside a project.
  const inEditor = useEditorStore((s) => s.status !== "idle");
  const startTour = useTourStore((s) => s.start);
  // Built when the menu opens so it reads the live user agent (client only).
  const reportIssueUrl = open
    ? buildReportIssueUrl({
        version: process.env.NEXT_PUBLIC_APP_VERSION,
        app: isElectron ? "Desktop app" : "Web app",
        userAgent: navigator.userAgent,
        transcriptLanguage: TRANSCRIPT_LANGUAGES[transcriptLanguage]?.shortLabel,
      })
    : undefined;
  const panelId = useId();
  const { appearance, setAppearance } = useAppearance();
  const { enabled: telemetry, setEnabled: setTelemetry } = useTelemetryPref();
  const { t, preference, setPreference } = useI18n();

  useEffect(() => {
    return subscribeCustomFillers(() => {
      setCustomCount(loadCustomFillers().length);
    });
  }, []);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void fetchLocalRuntimeStatus(false)
      .then((res) => {
        if (!cancelled && res) setRuntimeDiag(res);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open]);

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      placement="bottom-end"
      backdrop
    >
      <div className="relative z-30 shrink-0">
        <PopoverTrigger>
          <button
            type="button"
            aria-label={t("common.settings")}
            data-tour="settings"
            aria-haspopup="dialog"
            aria-expanded={open}
            aria-controls={panelId}
            title={t("common.settings")}
            onClick={() => setOpen((v) => !v)}
            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-neutral-500 transition hover:bg-neutral-100 hover:text-neutral-800 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
          >
            <Settings size={16} />
          </button>
        </PopoverTrigger>

        <PopoverContent
          id={panelId}
          role="dialog"
          aria-label={t("common.settings")}
          className="z-40 w-[15rem] overflow-hidden"
        >
          <section className="border-b border-neutral-100 px-3 py-2.5 dark:border-neutral-800">
            <p className="mb-2 text-[11px] font-semibold tracking-wide text-neutral-500 dark:text-neutral-400">
              {t("settings.appearance")}
            </p>
            <div
              className="grid grid-cols-2 gap-0.5 rounded-full bg-neutral-100 p-1 dark:bg-neutral-800"
              role="radiogroup"
              aria-label={t("settings.appearance")}
            >
              <AppearanceOption
                value="light"
                label={t("settings.light")}
                icon={Sun}
                selected={appearance === "light"}
                onSelect={setAppearance}
              />
              <AppearanceOption
                value="dark"
                label={t("settings.dark")}
                icon={Moon}
                selected={appearance === "dark"}
                onSelect={setAppearance}
              />
            </div>
          </section>

          <section className="border-b border-neutral-100 px-3 py-2.5 dark:border-neutral-800">
            <label className="block text-[11px] font-semibold tracking-wide text-neutral-500 dark:text-neutral-400">
              {t("settings.interfaceLanguage")}
              <select
                value={preference}
                onChange={(event) => {
                  const next = event.target.value;
                  if (isUiLocalePreference(next)) setPreference(next);
                }}
                className="mt-2 block h-8 w-full rounded-xl border border-neutral-200 bg-white px-2 text-[12px] text-neutral-700 outline-none dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-200"
              >
                <option value="system">{t("common.system")}</option>
                <option value="en">{UI_LOCALE_META.en.nativeLabel}</option>
                <optgroup label={t("language.indian")}>
                  {INDIAN_UI_LOCALES.map((locale) => (
                    <option key={locale} value={locale}>
                      {UI_LOCALE_META[locale].nativeLabel}
                    </option>
                  ))}
                </optgroup>
                <optgroup label={t("language.international")}>
                  {UI_LOCALES.filter(
                    (locale) => locale !== "en" && !INDIAN_UI_LOCALES.includes(locale)
                  ).map((locale) => (
                    <option key={locale} value={locale}>
                      {UI_LOCALE_META[locale].nativeLabel}
                    </option>
                  ))}
                </optgroup>
              </select>
            </label>
          </section>

          <nav
            aria-label="HotScript links"
            className="border-b border-neutral-100 px-1.5 py-1.5 dark:border-neutral-800"
          >
            <LinkRow
              href={reportIssueUrl ?? "#"}
              icon={Bug}
              label={t("settings.reportIssue")}
              onNavigate={() => setOpen(false)}
            />
            {inEditor && (
              <button
                type="button"
                data-testid="settings-replay-tour"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => {
                  setOpen(false);
                  startTour();
                }}
                className="flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-xl px-2 text-left text-[12.5px] text-neutral-700 transition hover:bg-neutral-100 hover:text-neutral-950 dark:text-neutral-300 dark:hover:bg-neutral-800 dark:hover:text-neutral-50"
              >
                <Compass size={14} className="shrink-0 text-neutral-500 dark:text-neutral-400" />
                <span className="flex-1 truncate">Replay tour</span>
              </button>
            )}
            <LinkRow
              href={REPOSITORY_URL}
              icon={GithubIcon}
              label={t("settings.github")}
              onNavigate={() => setOpen(false)}
            />
            <LinkRow
              href={INSTAGRAM_URL}
              icon={InstagramIcon}
              label={t("settings.followInstagram")}
              onNavigate={() => setOpen(false)}
            />
          </nav>

          <section className="border-b border-neutral-100 px-3 py-2.5 dark:border-neutral-800">
            <p className="mb-2 text-[11px] font-semibold tracking-wide text-neutral-500 dark:text-neutral-400">
              {t("settings.privacy")}
            </p>
            <label className="flex cursor-pointer items-start gap-2.5">
              <input
                type="checkbox"
                checked={telemetry}
                onChange={(e) => setTelemetry(e.target.checked)}
                className="mt-0.5 h-3.5 w-3.5 shrink-0 cursor-pointer accent-transparent"
              />
              <span>
                <span className="block text-[12px] text-neutral-700 dark:text-neutral-300">
                  {t("settings.helpImprove")}
                </span>
                <span className="mt-0.5 block text-[11px] leading-snug text-neutral-500 dark:text-neutral-400">
                  {t("settings.telemetryHelp")}
                </span>
              </span>
            </label>
          </section>

          <section className="border-b border-neutral-100 px-3 py-2.5 dark:border-neutral-800">
            <p className="mb-1.5 text-[11px] font-semibold tracking-wide text-neutral-500 dark:text-neutral-400">
              Filler Words
            </p>
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                setDictOpen(true);
              }}
              className="flex w-full cursor-pointer items-center justify-between rounded-xl border border-neutral-200 bg-white px-2.5 py-1.5 text-[12px] font-medium text-neutral-700 transition hover:bg-neutral-50 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-200 dark:hover:bg-neutral-800"
            >
              <span className="flex items-center gap-1.5">
                <BookOpen size={13} />
                <span>Manage dictionary</span>
              </span>
              <span className="rounded-full bg-neutral-100 px-1.5 py-0.5 text-[10px] tabular-nums text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300">
                {customCount + projectRuleCount}
              </span>
            </button>
          </section>

          <section className="border-b border-neutral-100 px-3 py-2.5 dark:border-neutral-800">
            <p className="mb-1.5 text-[11px] font-semibold tracking-wide text-neutral-500 dark:text-neutral-400">
              Local Transcription
            </p>
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                setRuntimeOpen(true);
              }}
              className="flex w-full cursor-pointer items-center justify-between rounded-xl border border-neutral-200 bg-white px-2.5 py-1.5 text-[12px] font-medium text-neutral-700 transition hover:bg-neutral-50 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-200 dark:hover:bg-neutral-800"
            >
              <span className="flex items-center gap-1.5">
                <Cpu size={13} />
                <span>Runtime &amp; paths</span>
              </span>
              <span
                className={`rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
                  runtimeDiag?.ready
                    ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300"
                    : "bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300"
                }`}
              >
                {runtimeDiag
                  ? runtimeDiag.ready
                    ? runtimeDiag.activeEngine
                    : "setup"
                  : "check"}
              </span>
            </button>
          </section>

          <section className="px-3 py-2.5">
            <p className="text-[11px] leading-snug text-neutral-600 dark:text-neutral-300">
              <Credits onNavigate={() => setOpen(false)} />
            </p>
            <div className="mt-1.5 flex items-center gap-3 text-[11px] text-neutral-500 dark:text-neutral-400">
              <a
                href={LINKEDIN_URL}
                target="_blank"
                rel="noopener noreferrer"
                aria-label="Harish Thakur on LinkedIn"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => setOpen(false)}
                className="inline-flex items-center gap-1 transition hover:text-neutral-800 dark:hover:text-neutral-200"
              >
                <span>LinkedIn</span>
                <ExternalLink size={10} />
              </a>
            </div>
          </section>

        </PopoverContent>
      </div>
      {dictOpen && (
        <FillerDictionaryDialog onClose={() => setDictOpen(false)} />
      )}
      {runtimeOpen && (
        <TranscriptionRuntimeDialog
          onClose={() => setRuntimeOpen(false)}
          onUpdated={setRuntimeDiag}
        />
      )}
    </Popover>
  );
}

function AppearanceOption({
  value,
  label,
  icon: Icon,
  selected,
  onSelect,
}: {
  value: Appearance;
  label: string;
  icon: typeof Sun;
  selected: boolean;
  onSelect: (value: Appearance) => void;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={() => onSelect(value)}
      className={`flex cursor-pointer items-center justify-center gap-1 rounded-full px-1.5 py-1 text-[13px] font-medium transition ${
        selected
          ? "bg-white text-neutral-900 shadow-sm dark:bg-neutral-700 dark:text-neutral-50"
          : "text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-neutral-200"
      }`}
    >
      <Icon size={14} />
      {label}
    </button>
  );
}

/** One row of the links list: icon, label, and an external-link mark. */
function LinkRow({
  href,
  icon: Icon,
  label,
  onNavigate,
}: {
  href: string;
  icon: React.ComponentType<{ size?: number; className?: string }>;
  label: string;
  onNavigate: () => void;
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      // The popover closes on outside pointer-down; keep the click alive.
      onPointerDown={(e) => e.stopPropagation()}
      onClick={onNavigate}
      className="flex h-8 items-center gap-2.5 rounded-xl px-2 text-[12.5px] text-neutral-700 transition hover:bg-neutral-100 hover:text-neutral-950 dark:text-neutral-300 dark:hover:bg-neutral-800 dark:hover:text-neutral-50"
    >
      <Icon size={14} className="shrink-0 text-neutral-500 dark:text-neutral-400" />
      <span className="flex-1 truncate">{label}</span>
      <ExternalLink size={12} className="shrink-0 text-neutral-400 dark:text-neutral-500" />
    </a>
  );
}
