import { app, BrowserWindow, dialog, shell } from "electron";
import log from "electron-log";
import { autoUpdater } from "electron-updater";
import { desktopText as t } from "./locale";

const CHECK_INTERVAL_MS = 60 * 60 * 1000; // hourly

/**
 * macOS builds are only ad-hoc signed (no Apple Developer ID), and Squirrel.Mac
 * refuses to install an update that isn't signed by a real identity. So on Mac
 * the updater only *checks*, then offers to open the release page; Windows and
 * Linux keep downloading and installing in the background.
 */
const CAN_SELF_INSTALL = process.platform !== "darwin";
const RELEASES_URL = "https://github.com/itshotfix/HotScript/releases/latest";
/** Versions already offered this session, so the hourly check doesn't nag. */
const offeredVersions = new Set<string>();

/**
 * Wire up auto-updates against GitHub Releases (provider configured in
 * package.json `build.publish`). electron-updater reads the `latest-*.yml`
 * manifests published alongside the installers — no separate update server.
 *
 * Only runs in packaged builds; dev launches never check for updates.
 */
export function initAutoUpdater(): void {
  if (!app.isPackaged) return;

  autoUpdater.logger = log;
  log.transports.file.level = "info";
  autoUpdater.autoDownload = CAN_SELF_INSTALL;
  autoUpdater.autoInstallOnAppQuit = CAN_SELF_INSTALL;

  autoUpdater.on("error", (err) => {
    log.error("[updater] error", err);
  });
  autoUpdater.on("checking-for-update", () => {
    log.info("[updater] checking for update");
  });
  autoUpdater.on("update-available", (info) => {
    log.info("[updater] update available", info.version);
    if (!CAN_SELF_INSTALL) offerManualDownload(info.version);
  });
  autoUpdater.on("update-not-available", () => {
    log.info("[updater] up to date");
  });
  autoUpdater.on("download-progress", (progress) => {
    log.info("[updater] download progress", Math.round(progress.percent));
  });

  autoUpdater.on("update-downloaded", (info) => {
    log.info("[updater] update downloaded", info.version);
    const opts = {
      type: "info" as const,
      buttons: [t("restart"), t("later")],
      defaultId: 0,
      cancelId: 1,
      title: t("updateTitle"),
      message: t("updateMessage", { version: info.version }),
      detail: t("updateDetail"),
    };
    const win = BrowserWindow.getFocusedWindow();
    void (win ? dialog.showMessageBox(win, opts) : dialog.showMessageBox(opts)).then(
      ({ response }) => {
        if (response === 0) autoUpdater.quitAndInstall();
      }
    );
  });

  checkForUpdates();
  setInterval(checkForUpdates, CHECK_INTERVAL_MS);
}

/** Mac: tell the user a new version exists and open the release page on request. */
function offerManualDownload(version: string): void {
  if (offeredVersions.has(version)) return;
  offeredVersions.add(version);
  const opts = {
    type: "info" as const,
    buttons: [t("download"), t("later")],
    defaultId: 0,
    cancelId: 1,
    title: t("updateTitle"),
    message: t("updateAvailableMessage", { version }),
    detail: t("updateDownloadDetail"),
  };
  const win = BrowserWindow.getFocusedWindow();
  void (win ? dialog.showMessageBox(win, opts) : dialog.showMessageBox(opts)).then(
    ({ response }) => {
      if (response === 0) void shell.openExternal(RELEASES_URL);
    }
  );
}

/**
 * electron-updater emits "error" (logged above) and then re-throws from both
 * the check promise and the auto-download promise it hands back. Nobody else
 * awaits those, so a flaky network (ERR_CONNECTION_TIMED_OUT mid-download)
 * would surface as an unhandled rejection. Swallow them here; the next hourly
 * check retries.
 */
function checkForUpdates(): void {
  autoUpdater
    .checkForUpdates()
    .then((result) => {
      result?.downloadPromise?.catch(() => {});
    })
    .catch(() => {});
}
