#!/usr/bin/env node
/**
 * Download the uv binary the desktop app ships, so the local transcription
 * engine (WhisperX / IndicConformer) and the voice engine (Chatterbox) can be
 * set up without the user installing Python or uv first.
 *
 * setup-transcription.mjs and setup-voice.mjs look for this binary first (the
 * packaged app passes its path in HOTSCRIPT_UV_PATH, see electron/main.ts).
 * uv then downloads a standalone CPython (3.12 for transcription, 3.11 for the
 * voice engine) and creates each engine's own venv. The Python packages and the
 * model weights still download on first use: they are several GB and depend on
 * the machine, so they can't sit inside an installer.
 *
 * Binaries are the pinned astral-sh/uv release, verified against the SHA-256
 * digests below and written to build/uv/<os>-<arch>/ (electron-builder's
 * `${os}-${arch}`), which `extraResources` copies into resources/uv/.
 *
 *   node scripts/fetch-uv.mjs           # every target this OS builds
 *   node scripts/fetch-uv.mjs --host    # just this machine
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

export const UV_VERSION = "0.13.15";
const RELEASE_URL = `https://github.com/astral-sh/uv/releases/download/${UV_VERSION}`;

/** electron-builder `${os}-${arch}` → upstream archive and its SHA-256 (GitHub release API). */
export const TARGETS = {
  "mac-arm64": {
    archive: "uv-aarch64-apple-darwin.tar.gz",
    sha256: "fd5de59c5e2bb987ee79ecfc4176973a0ad0befa8a8833e2dbf09a17678a6c21",
  },
  "mac-x64": {
    archive: "uv-x86_64-apple-darwin.tar.gz",
    sha256: "75e3ab5a3697d6dcc63c1a164d22e1737b7f3d14f81ee0a139eae6727f95def5",
  },
  "win-x64": {
    archive: "uv-x86_64-pc-windows-msvc.zip",
    sha256: "acd56d3aa1f34368c52f7f5d3230abdf3e17f43247c396c0096821f5219b5c6c",
  },
  "win-arm64": {
    archive: "uv-aarch64-pc-windows-msvc.zip",
    sha256: "3992b7145b046670430ef0b7797c6df30072f934c944cc3cd0ef67630eef2055",
  },
};

const OS_NAME = { darwin: "mac", win32: "win" };

const LICENSE_NOTE = `uv ${UV_VERSION} by Astral Software Inc.
https://github.com/astral-sh/uv
Licensed under either of the Apache License, Version 2.0 or the MIT license, at your option.
`;

function binName(target) {
  return target.startsWith("win-") ? "uv.exe" : "uv";
}

function findFile(dir, name) {
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) {
      const hit = findFile(p, name);
      if (hit) return hit;
    } else if (entry === name) {
      return p;
    }
  }
  return null;
}

async function fetchTarget(target) {
  const { archive, sha256 } = TARGETS[target];
  const dir = join(root, "build", "uv", target);
  const bin = join(dir, binName(target));
  const stamp = join(dir, ".version");
  if (
    existsSync(bin) &&
    existsSync(stamp) &&
    readFileSync(stamp, "utf8").trim() === `${UV_VERSION} ${sha256}`
  ) {
    console.log(`[fetch-uv] ${target}: up to date`);
    return;
  }
  console.log(`[fetch-uv] ${target}: downloading ${archive} (${UV_VERSION})`);
  const res = await fetch(`${RELEASE_URL}/${archive}`);
  if (!res.ok) throw new Error(`GET ${archive} → ${res.status} ${res.statusText}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const actual = createHash("sha256").update(buf).digest("hex");
  if (actual !== sha256)
    throw new Error(`Checksum mismatch for ${archive}: expected ${sha256}, got ${actual}`);

  const work = mkdtempSync(join(tmpdir(), "hotscript-uv-"));
  try {
    const archivePath = join(work, archive);
    writeFileSync(archivePath, buf);
    const out = join(work, "x");
    mkdirSync(out);
    // .zip on Windows through PowerShell: the `tar` first on a CI runner's PATH
    // can be Git's GNU tar, which can't read zip files.
    const extract = archive.endsWith(".zip")
      ? spawnSync(
          "powershell.exe",
          [
            "-NoProfile",
            "-Command",
            `Expand-Archive -LiteralPath '${archivePath}' -DestinationPath '${out}' -Force`,
          ],
          { stdio: "inherit" }
        )
      : spawnSync("tar", ["-xzf", archivePath, "-C", out], { stdio: "inherit" });
    if (extract.error || extract.status !== 0) throw new Error(`Could not extract ${archive}`);
    const extracted = findFile(out, binName(target));
    if (!extracted) throw new Error(`${binName(target)} not found in ${archive}`);
    mkdirSync(dir, { recursive: true });
    copyFileSync(extracted, bin);
    if (!target.startsWith("win-")) chmodSync(bin, 0o755);
    writeFileSync(join(dir, "LICENSE-uv.txt"), LICENSE_NOTE);
    writeFileSync(stamp, `${UV_VERSION} ${sha256}\n`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

async function main() {
  const os = OS_NAME[process.platform];
  const hostOnly = process.argv.includes("--host");
  const targets = hostOnly
    ? [`${os}-${process.arch}`].filter((t) => TARGETS[t])
    : Object.keys(TARGETS).filter((t) => os && t.startsWith(`${os}-`));
  if (targets.length === 0) {
    console.warn(
      `[fetch-uv] no bundled uv for ${process.platform}-${process.arch}; setup will look for uv or Python on PATH.`
    );
    return;
  }
  for (const target of targets) await fetchTarget(target);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
