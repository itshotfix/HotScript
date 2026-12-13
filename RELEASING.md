# Releasing HotScript

Releases are built and published automatically by GitHub Actions
(`.github/workflows/release.yml`) whenever you push a `v*.*.*` tag. Each platform
runs on its own runner (macOS / Windows), and electron-builder uploads
the installers **and** the `latest-*.yml` update manifests to a GitHub Release.
The app's auto-updater (`electron/updater.ts`) reads those manifests straight
from the release — there is no separate update server to maintain.

The desktop build packages the Next.js **static export** (`out/`) inside Electron.
The GitHub Pages web app continues to deploy from `main` via
`.github/workflows/deploy.yml` and is unaffected by desktop releases.

## Cutting a release

From a clean working tree, run one of the cut scripts. Each bumps the version
in `package.json`, makes a `Release vX.Y.Z` commit, creates a matching `vX.Y.Z`
tag, and pushes both — which triggers the release workflow:

```bash
npm run cut:patch   # 0.1.0 -> 0.1.1
npm run cut:minor   # 0.1.0 -> 0.2.0
npm run cut:major   # 0.1.0 -> 1.0.0
```

> These wrap `npm version <type> && git push --follow-tags`. `npm version`
> refuses to run with uncommitted changes, so commit your work first.

Then watch the build at <https://github.com/itshotfix/HotScript/actions>.
electron-builder uploads installers to a **draft** GitHub Release while the
three platform jobs run. Once they all succeed, the `publish` job writes
AI-generated release notes (from the diff since the previous tag) and flips
the release to **published**. Auto-update only picks up published releases.

To preview notes for unreleased commits on your machine:

```bash
npm run notes:preview   # needs AI_GATEWAY_API_KEY in .env
```

## Signing (none paid)

HotScript ships without an Apple Developer ID or a Windows code-signing
certificate, so the workflow needs no signing secrets:

- **macOS:** `build.mac.identity` is `"-"`, which gives the app an *ad-hoc*
  signature, and `notarize` is `false`. An ad-hoc signature is what lets Apple
  Silicon Macs run the app at all (an unsigned app is reported as "damaged").
  The first launch is still blocked by Gatekeeper; users allow it once under
  **System Settings → Privacy & Security → Open Anyway** (`docs/INSTALL.md`).
- **Mac updates:** Squirrel.Mac only installs updates signed with a real
  Developer ID, so `electron/updater.ts` only *checks* on macOS and offers a
  **Download** button that opens the latest release. Windows keeps
  downloading and installing updates in the background.
- **Windows:** unsigned. Windows SmartScreen shows "Windows protected
  your PC"; users click **More info → Run anyway**.

To sign later, set `mac.identity` back to a Developer ID (or remove it), turn
`notarize` on, and pass `CSC_LINK`, `CSC_KEY_PASSWORD` and the
`APPLE_API_KEY*` variables to the build step; then the Mac auto-update can be
re-enabled by making `CAN_SELF_INSTALL` true on every platform.

## Optional GitHub secrets

Set these under **Settings → Secrets and variables → Actions**. Releases work
without any of them.

| Secret | What it is |
| --- | --- |
| `AI_GATEWAY_API_KEY` | Vercel AI Gateway key — appends an AI-written changelog to the release notes |
| `SENTRY_DSN`, `SENTRY_AUTH_TOKEN`, `SENTRY_ORG`, `SENTRY_PROJECT` | crash reporting and source-map upload |

`GITHUB_TOKEN` is provided automatically by Actions — no setup needed.

Every release's notes start with `.github/release-notes-header.md` (beta
notice, which file to download, first-launch steps). Edit that file to change
the text.

## Windows arm64

`build.win` targets both `x64` and `arm64`, cross-built from the same x64
runner — the app has no native modules (`--config.npmRebuild=false`), so
electron-builder just fetches the arm64 Electron and packs it.

Both architectures ship inside **one** `HotScript-Setup.exe`, which is
electron-builder's default for NSIS with more than one arch: `NsisTarget`
combines them unless `nsis.buildUniversalInstaller` is `false`. That keeps the
download URL, the artifact name and the update manifests exactly as they were,
at the cost of a roughly twice-as-large installer. Splitting them would mean
adding `${arch}` to `nsis.artifactName` — without it the two builds collide on
one output path — which renames the file every existing download link points at.

An arm64 build matters beyond speed: running the x64 build under Windows-on-Arm
emulation can leave V8 without the SSE4.1 it requires to enable Wasm SIMD, and
every wasm binary the app ships is a SIMD build, so the editor cannot start at
all. See `lib/wasmFeatures.ts`.

## Native ffmpeg

The desktop app extracts audio and renders exports with a bundled static
ffmpeg run from the main process (`electron/media.ts`), not ffmpeg.wasm — the
wasm heap caps out at 2 GiB and holds the whole render in memory, which is what
made long and high-resolution desktop exports fail.

`npm run dist` / `npm run release` run `npm run fetch:ffmpeg` first, which
downloads the pinned [ffmpeg-static](https://github.com/eugeneware/ffmpeg-static)
release for every arch the current OS builds (mac: x64 + arm64; win: x64, also
used for arm64 under emulation; linux: x64, used only by CI tests), checks it against the SHA-256
digests in `scripts/fetch-ffmpeg.mjs`, and writes it to
`build/ffmpeg/<os>-<arch>/` (gitignored). `build.extraResources` copies the
matching one into `resources/ffmpeg/`, and `scripts/after-pack.cjs` fails the
build if it's missing. osx-sign signs it with the rest of the bundle.

The binaries are GPL builds; their LICENSE and README ship next to them. To
move to a newer upstream release, update `RELEASE_TAG` and the digests
(`gh api repos/eugeneware/ffmpeg-static/releases/tags/<tag>` lists them).

If the bundled binary is missing or won't start on a user's machine, the app
falls back to ffmpeg.wasm and reports `stage=native-media-fallback` to Sentry.
`RESCRIPT_MEDIA_ENGINE=wasm` forces the wasm engine; `RESCRIPT_FFMPEG_PATH`
points at a specific binary.

On macOS, exports use VideoToolbox: hardware decoding for HEVC / ProRes / AV1
sources (software stays faster for H.264) and the hardware H.264 encoder for
MP4. If a hardware attempt fails, the same job re-runs in software and the
failure is reported as `stage=native-hw-fallback`. `RESCRIPT_MEDIA_HW=0`
turns hardware off. Windows renders in software for now.

## Installer size

- `build.compression` is `maximum`: smaller installers, slower builds.
- `build.files` leaves out `out/_next/static/media/ort-wasm-*.wasm`. The
  bundler copies onnxruntime's WASM there, but the transcription worker always
  sets `wasmPaths` to `/vendor/ort/` and `/vendor/ort-parakeet/`, so ONNX
  Runtime only loads those copies. Remove the exclusion if that ever changes.
- `scripts/fetch-uv.mjs` adds uv (about 30-40 MB per arch) to `resources/uv/`, so
  the speech and voice engines can download Python themselves. `after-pack.cjs`
  fails the build if it is missing.

## Testing the build locally

```bash
npm run dist          # static-export Next, bundle electron main, build installers into dist/
```

The Electron main/preload process is bundled with esbuild (`scripts/build-electron.mjs`)
so the installer does **not** ship the Next.js / transformers / ffmpeg `node_modules`
tree — those assets already live inside the static `out/` export. Auto-update is
disabled in `npm run electron:dev` and only runs in packaged builds
(`app.isPackaged`).

## Notes

- App icons live in `build/` (`icon.png` ≥512px). electron-builder derives
  `.icns` / `.ico` from it.
- Desktop builds set `NEXT_PUBLIC_ELECTRON=1` so the static export skips the
  COI service worker (headers come from the `app://` protocol). Google Analytics
  still loads in the desktop app the same as on the web.
