export const isElectron =
  typeof navigator !== "undefined" && /electron/i.test(navigator.userAgent);

/**
 * Desktop platforms the app ships builds for. "mobile" is local to this app:
 * the in-app banner must not pitch a desktop build to a phone.
 */
export type Platform =
  | "mac-arm"
  | "mac-intel"
  | "windows"
  | "linux"
  | "mobile"
  | "unknown";

/** Phones and tablets, including iPadOS, which reports a desktop Mac UA. */
function isMobile(ua: string): boolean {
  if (/android|iphone|ipod|ipad|windows phone|mobile/.test(ua)) return true;
  // iPadOS 13+ masquerades as macOS; a touch-capable "Mac" is really an iPad.
  return (
    ua.includes("mac") &&
    typeof navigator !== "undefined" &&
    navigator.maxTouchPoints > 1
  );
}

export function detectPlatform(): Platform {
  if (typeof navigator === "undefined") return "unknown";
  const ua = navigator.userAgent.toLowerCase();
  const platform = (navigator.platform || "").toLowerCase();

  if (isMobile(ua)) return "mobile";
  if (ua.includes("win") || platform.includes("win")) return "windows";
  if (ua.includes("linux") || platform.includes("linux")) return "linux";
  if (ua.includes("mac") || platform.includes("mac")) {
    // Apple Silicon is the common default for recent Macs; the download page
    // offers Intel as the alternate.
    return "mac-arm";
  }
  return "unknown";
}

export const DOWNLOAD_PAGE_URL =
  "https://github.com/itshotfix/HotScript/releases/latest";

/**
 * Installer file names come from `artifactName` in package.json `build`
 * (mac: HotScript-mac-<arch>.dmg, win: HotScript-Setup.exe, linux:
 * HotScript-linux.<ext>). GitHub serves the newest release's copy at
 * `releases/latest/download/<name>`.
 */
const INSTALLER_FILE: Partial<Record<Platform, string>> = {
  "mac-arm": "HotScript-mac-arm64.dmg",
  "mac-intel": "HotScript-mac-x64.dmg",
  windows: "HotScript-Setup.exe",
  linux: "HotScript-linux.AppImage",
};

export function downloadUrlFor(platform: Platform): string {
  const file = INSTALLER_FILE[platform];
  return file ? `${DOWNLOAD_PAGE_URL}/download/${file}` : DOWNLOAD_PAGE_URL;
}

export const PLATFORM_LABEL: Record<Platform, string> = {
  "mac-arm": "Mac",
  "mac-intel": "Mac",
  windows: "Windows",
  linux: "Linux",
  mobile: "",
  unknown: "",
};
