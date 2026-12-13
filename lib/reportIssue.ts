import { NEW_ISSUE_URL } from "./brand";

export interface IssueContext {
  /** App version (package.json, via NEXT_PUBLIC_APP_VERSION). */
  version?: string;
  /** "Desktop app" or "Web app". */
  app: "Desktop app" | "Web app";
  /** Raw user agent; reduced to OS + browser below, nothing else is sent. */
  userAgent: string;
  /** Spoken language picked for the transcript, e.g. "Hinglish". */
  transcriptLanguage?: string;
}

/** Short "macOS · Chrome 131" style summary from a user agent string. */
export function describeEnvironment(userAgent: string): string {
  const ua = userAgent;
  const os = /Windows NT/.test(ua)
    ? "Windows"
    : /iPhone|iPad|iPod/.test(ua)
      ? "iOS"
      : /Mac OS X|Macintosh/.test(ua)
        ? "macOS"
        : /Android/.test(ua)
          ? "Android"
          : /Linux/.test(ua)
            ? "Linux"
            : "Unknown OS";
  const browser =
    ua.match(/Electron\/(\d+)/)?.[0].replace("/", " ") ??
    ua.match(/Edg\/(\d+)/)?.[0].replace("Edg/", "Edge ") ??
    ua.match(/Firefox\/(\d+)/)?.[0].replace("/", " ") ??
    ua.match(/Chrome\/(\d+)/)?.[0].replace("/", " ") ??
    (/Safari\//.test(ua)
      ? `Safari ${ua.match(/Version\/(\d+)/)?.[1] ?? ""}`.trim()
      : "Unknown browser");
  return `${os} · ${browser}`;
}

/**
 * New-issue link for the GitHub bug form (.github/ISSUE_TEMPLATE/bug_report.yml).
 * Query keys match the form's field ids so GitHub prefills them; the person
 * still reviews everything before submitting.
 */
export function buildReportIssueUrl(ctx: IssueContext): string {
  const params = new URLSearchParams({
    template: "bug_report.yml",
    version: ctx.version ?? "unknown",
    environment: `${ctx.app} · ${describeEnvironment(ctx.userAgent)}`,
  });
  if (ctx.transcriptLanguage) params.set("language", ctx.transcriptLanguage);
  return `${NEW_ISSUE_URL}?${params.toString()}`;
}
