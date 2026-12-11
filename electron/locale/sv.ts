import type { DesktopMessageKey } from "./en";

export const sv: Record<DesktopMessageKey, string> = {
  file: "Arkiv", openProject: "Öppna projekt…", reopenLast: "Öppna senaste projektet igen",
  recentProjects: "Senaste projekt", noRecent: "Inga senaste projekt", clearRecent: "Rensa senaste projekt",
  edit: "Redigera", undo: "Ångra", redo: "Gör om", cut: "Klipp ut", copy: "Kopiera", paste: "Klistra in",
  pasteMatch: "Klistra in och anpassa stil", delete: "Radera", selectAll: "Markera allt", view: "Visa",
  reload: "Läs in igen", forceReload: "Tvinga ominläsning", devTools: "Visa eller dölj utvecklarverktyg",
  resetZoom: "Faktisk storlek", zoomIn: "Zooma in", zoomOut: "Zooma ut", fullscreen: "Växla helskärm",
  window: "Fönster", minimize: "Minimera", zoom: "Zooma", front: "Placera alla överst", close: "Stäng fönster",
  quit: "Avsluta HotScript", about: "Om HotScript", services: "Tjänster", hide: "Dölj HotScript",
  hideOthers: "Dölj övriga", unhide: "Visa alla", restart: "Starta om", later: "Senare",
  updateTitle: "Uppdatering tillgänglig", updateMessage: "HotScript {version} är redo att installeras.",
  updateDetail: "Starta om nu för att installera uppdateringen.",
  download: "Ladda ner",
  updateAvailableMessage: "HotScript {version} finns tillgänglig.",
  updateDownloadDetail: "Ladda ner det nya installationsprogrammet och ersätt HotScript i mappen Program.",
};
