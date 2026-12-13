import { buildReportIssueUrl, describeEnvironment } from "../lib/reportIssue";

function assert(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

const mac =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const win =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) HotScript/1.2.5 Chrome/130.0.0.0 Electron/33.2.0 Safari/537.36";
const safari =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15";

assert(describeEnvironment(mac) === "macOS · Chrome 131", describeEnvironment(mac));
assert(describeEnvironment(win) === "Windows · Electron 33", describeEnvironment(win));
assert(describeEnvironment(safari) === "macOS · Safari 18", describeEnvironment(safari));

const url = new URL(
  buildReportIssueUrl({
    version: "1.2.5",
    app: "Web app",
    userAgent: mac,
    transcriptLanguage: "Hinglish",
  })
);
assert(url.origin + url.pathname === "https://github.com/itshotfix/HotScript/issues/new", url.href);
assert(url.searchParams.get("template") === "bug_report.yml", "uses the bug form");
assert(url.searchParams.get("version") === "1.2.5", "prefills version");
assert(
  url.searchParams.get("environment") === "Web app · macOS · Chrome 131",
  "prefills environment"
);
assert(url.searchParams.get("language") === "Hinglish", "prefills language");
assert(!url.href.includes("@"), "no email address in the link");

console.log("ALL REPORT ISSUE TESTS PASSED");
