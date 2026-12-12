<p align="center">
  <img src="assets/logo.png" alt="HotScript logo" width="96" /><br/>
  <b>Edit video and audio by editing the transcript, in Hinglish, Hindi, Marathi, Urdu, English and 9 more Indian languages.</b><br/>
  Made for India 🇮🇳
</p>

# HotScript

> **HotScript is built on [Rescript](https://github.com/wassgha/rescript), created by [Wassim Gharbi](https://github.com/wassgha) and the Rescript contributors.**
> Rescript is the open, transcript-based media editor that this project starts from: word-level editing, the timeline, the export hub, the desktop app and most of the engine are their work. Thank you to Wassim and everyone who has contributed to Rescript.
>
> HotScript is an **adaptation of Rescript** with altered and added features designed specifically for **Indian users and multiple Indian languages**, including Hinglish code-switching. It is maintained independently by [HotFix (Harish Thakur)](https://www.instagram.com/itshotfix) and is not an official Rescript release or endorsed by the Rescript team. If you don't need Indian-language features, use [Rescript](https://github.com/wassgha/rescript) itself.

> [!NOTE]
> **This is HotScript's first version, and it is still in development.** It is being tested with Hindi, Hinglish, Marathi and the other Indian languages listed below. If something doesn't work, or your language doesn't transcribe well, please [report it](https://github.com/itshotfix/HotScript/issues/new/choose).

![HotScript editor](./screenshots/editor-light.png)

HotScript transcribes your video or audio on your own computer, with a timestamp for every word. Delete words in the transcript and the matching part of the media is cut. Export the final edit without your file ever leaving your device.

## What HotScript adds for Indian creators

- 🇮🇳 **Indian languages first.** Hinglish (Hindi + English) is selected by default when you import. Hindi, Marathi, Urdu, English and Auto Detect are one click away; Spanish, French, German, Portuguese, Chinese and Swedish are also available.
- 🗺️ **9 more Indian languages (Beta):** Bengali (বাংলা), Tamil (தமிழ்), Telugu (తెలుగు), Kannada (ಕನ್ನಡ), Malayalam (മലയാളം), Gujarati (ગુજરાતી), Punjabi (ਪੰਜਾਬੀ), Assamese (অসমীয়া) and Odia (ଓଡ଼ିଆ), each written in its own script. With the local engine they are transcribed by AI4Bharat's IndicConformer, which is faster and far more accurate on these languages than Whisper. Duplicate takes and hum fillers ("hmm") work in every one of them; their word lists are starters that native speakers haven't reviewed yet. See [Indian languages](#indian-languages) for details.
- 🔤 **English words stay in Latin script.** In Hinglish transcripts, Hindi is written in Devanagari and English and technical words in Latin script, the way people actually type. **Alt+click** any word to switch its script.
- 🧹 **Indian filler removal.** One-click removal of Hindi and Hinglish fillers as well as English ones like "um" and "uh", with a custom filler dictionary you can edit.
- 🌬️ **Silence and breath removal.** Cut pauses, dead air and audible breaths in one pass.
- 🔁 **Duplicate takes (Beta).** Finds the places where you repeated a line and keeps the best take. Takes it suggests are marked with a dashed violet underline for you to review. Removed takes are skipped in playback and export, and one click brings them back.
- ⏩ **Per-clip speed.** Speed up or slow down a single clip while keeping the voice at its natural pitch.
- 🎙️ **Local WhisperX / faster-whisper / whisper.cpp transcription** with an in-app setup dialog, plus in-browser models as a zero-setup fallback.
- 🗣️ **Interface in Hindi (हिन्दी) and Marathi (मराठी)**, listed first alongside English and the languages that came with Rescript.
- 📄 **Paper design** with light and dark mode.

## Everything from Rescript

These features come from Rescript and work the same way in HotScript:

- 🔒 **Private by design.** No account, no uploads; media is processed on your device.
- 📝 **Word-level editing.** Select words, press ⌫, and the cut follows the text.
- 📥 **Import your own transcript** (SRT, VTT or JSON) and skip transcription.
- 🗣️ **Speaker labels.** The transcript is grouped by speaker.
- 🎬 **Timeline** with waveform, split at the playhead, draggable clip and word edges, and zoom.
- ⚡ **Live preview** that skips your cuts as it plays.
- 📤 **Export** video (MP4, WebM, original; 720p to 4K), audio (MP3, WAV, M4A), captions (SRT, VTT), transcripts (TXT, MD, DOCX, PDF, JSON) and an NLE timeline (XML).
- 🌐 **Interface in many languages:** English, 简体中文, 繁體中文, 日本語, 한국어, Español, Français, Deutsch, Português, Italiano and Svenska.
- 🖥️ **Desktop app** for macOS, Windows and Linux through Electron.

## Screenshots

| | |
| --- | --- |
| ![Home screen](./screenshots/home.png) | ![Import language picker](./screenshots/import-language.png) |
| Home screen | Pick the transcript language on import |
| ![Hinglish transcript](./screenshots/hinglish-transcript.png) | ![Duplicate takes](./screenshots/duplicate-takes.png) |
| Hinglish transcript with English in Latin script | Duplicate takes (Beta) |
| ![Silence removal](./screenshots/fillers.png) | ![Dark mode](./screenshots/editor-dark.png) |
| Remove silences from the Tools menu | Dark mode |
| ![Interface languages](./screenshots/settings-languages.png) | ![Dark home screen](./screenshots/home-dark.png) |
| Interface in Hindi, Marathi and more | Home screen in dark mode |

## Indian languages

| Language | Script | Engine | Status |
| --- | --- | --- | --- |
| Hinglish (Hindi + English) | Devanagari + Latin | Whisper | Stable, default |
| Hindi | Devanagari | Whisper | Stable |
| Marathi | Devanagari | Whisper | Stable |
| Urdu | Urdu | Whisper | Stable |
| Bengali, Tamil, Telugu, Kannada, Malayalam, Gujarati, Punjabi, Assamese | Each language's own script | IndicConformer (local), Whisper fallback | Beta |
| Odia | Odia | IndicConformer (local) only | Beta |

- **Use WhisperX Large-v3 in the model menu** for the Beta languages. HotScript then runs IndicConformer on your computer. The first time you use a language it downloads that language's model once (about 140 MB); after that, 4 minutes of speech takes a few seconds.
- If the IndicConformer engine isn't installed, the first eight fall back to Whisper (slower and less accurate) and Odia stops with a message, because Whisper has no Odia model. **Settings → Local Transcription → Repair Environment** installs it.
- The browser models can't transcribe Odia.
- Tested on Google FLEURS read speech (4-minute clips): word error rate about 25% for Tamil, 29% for Telugu, 26% for Bengali and 34% for Odia, against 54–88% for Whisper large-v3. Expect more errors on noisy or fast speech, and please [report](https://github.com/itshotfix/HotScript/issues/new/choose) words it gets wrong.

## Download

<div align="center">

<a href="https://github.com/itshotfix/HotScript/releases/latest/download/HotScript-mac-arm64.dmg"><img src="assets/download/download-macos-arm64.svg" alt="Download for macOS — Apple Silicon" height="48"></a> &nbsp; <a href="https://github.com/itshotfix/HotScript/releases/latest/download/HotScript-mac-x64.dmg"><img src="assets/download/download-macos-x64.svg" alt="Download for macOS — Intel" height="48"></a> &nbsp; <a href="https://github.com/itshotfix/HotScript/releases/latest/download/HotScript-Setup.exe"><img src="assets/download/download-windows.svg" alt="Download for Windows" height="48"></a> &nbsp; <a href="https://github.com/itshotfix/HotScript/releases/latest/download/HotScript-linux.AppImage"><img src="assets/download/download-linux-appimage.svg" alt="Download the AppImage for Linux" height="48"></a> &nbsp; <a href="https://github.com/itshotfix/HotScript/releases/latest/download/HotScript-linux.deb"><img src="assets/download/download-debian-deb.svg" alt="Download the .deb for Linux" height="48"></a>

</div>

All versions are on the [Releases](https://github.com/itshotfix/HotScript/releases) page. The installers aren't signed with a paid Apple or Microsoft certificate, so the first time you open HotScript you confirm it once: on Mac in **System Settings → Privacy & Security → Open Anyway**, on Windows with **More info → Run anyway**. See the [installation guide](docs/INSTALL.md) for step-by-step help. Windows and Linux builds update themselves; on Mac, HotScript tells you when a new version is ready to download.

## Run from source

Requirements: macOS (Apple Silicon or Intel), Windows 10/11 or Linux, with Git and Node.js.

```bash
git clone https://github.com/itshotfix/HotScript.git
cd HotScript
npm install
npm run dev          # web app at http://127.0.0.1:3000
npm run electron:dev # desktop shell + dev server
```

The dev server listens on this computer only (`127.0.0.1`), because the local API routes can run programs on it. Only on a network you trust, use `npm run dev -- -H 0.0.0.0` to open it from another device.

### Local transcription runtime

HotScript finds a local `whisperx`, `faster-whisper` or `whisper.cpp` install on its own, or falls back to in-browser Whisper with no setup. To install a managed Python runtime in your app-data folder:

```bash
npm run setup:transcription               # faster-whisper (lightweight)
npm run setup:transcription -- --whisperx # WhisperX + wav2vec2 alignment
```

Both also install [onnx-asr](https://github.com/istupakov/onnx-asr), which runs IndicConformer for the Beta Indian languages. Set `HOTSCRIPT_INDIC_ENGINE=whisper` to use Whisper for them instead (Odia always needs IndicConformer).

Managed runtime locations:

- **macOS:** `~/Library/Application Support/HotScript/whisperx/.venv/bin/python`
- **Windows:** `%LOCALAPPDATA%\HotScript\whisperx\.venv\Scripts\python.exe`
- **Linux:** `~/.local/share/hotscript/whisperx/.venv/bin/python`

You can check runtime health or set a custom Python or `whisper-cli` path in **Settings → Local Transcription**, or with `HOTSCRIPT_PYTHON_PATH`, `HOTSCRIPT_WHISPERX_PYTHON`, `HOTSCRIPT_WHISPER_BIN`, `HOTSCRIPT_WHISPER_CPP_MODEL`, `HOTSCRIPT_WHISPERX_MODEL` and `HOTSCRIPT_WHISPERX_DEVICE`.

### Build, test and package

```bash
npm run lint
npm run build      # production web build
npm run dist       # unsigned desktop installers in dist/
npm run test:hinglish
npm run test:indic
npm run test:duplicates
npm run test:i18n
```

See [RELEASING.md](./RELEASING.md) for signing and publishing desktop builds.

## Keyboard shortcuts

| Key | Action |
| --- | --- |
| Space | Play / pause |
| ⌫ / Delete | Cut the selected words, or restore a selected cut |
| S | Split at the playhead |
| ⌘/Ctrl + Z, ⇧⌘/Ctrl + Shift + Z | Undo, redo |
| Alt + click a word | Switch between Devanagari and Latin script |
| @ | Change the speaker |
| Esc | Clear the selection |

## Privacy

Your media and transcripts never leave your computer. The first run of a browser model downloads it from Hugging Face. Anonymous usage stats and crash reports are off in source builds; any build that turns them on lets you switch them off in **Settings → Privacy**.

## Feedback

Found a bug, or want support for your language? [Open a GitHub issue](https://github.com/itshotfix/HotScript/issues/new/choose). **Settings → Report an issue** in the app opens the same page. You can also follow updates on [Instagram (@itshotfix)](https://www.instagram.com/itshotfix).

## License and credits

HotScript is a modified version of **Rescript**.

```
Required Notice: Copyright (c) 2026 Wassim Gharbi and Rescript contributors (https://github.com/wassgha/rescript)
```

Rescript, and therefore HotScript, is licensed under the [PolyForm Noncommercial License 1.0.0](LICENSE). You may use, modify and share HotScript for **noncommercial purposes only**, and you must keep the license and the Required Notice above with any copy. Commercial use, including selling or redistributing the software for a fee, is not permitted. For commercial licensing of Rescript, contact its author. This is not an OSI-approved open-source license.

HotScript's changes are released under the same license. Third-party libraries, speech models, fonts and icons keep their own licenses. See [UPSTREAM-LICENSING.md](UPSTREAM-LICENSING.md).

The Beta Indian languages use [IndicConformer](https://github.com/AI4Bharat/IndicConformerASR) by AI4Bharat (MIT), in the ONNX conversions published by [OpenVoiceOS](https://huggingface.co/collections/OpenVoiceOS/stt-asr-onnx-nemo-conformer) (MIT), run with [onnx-asr](https://github.com/istupakov/onnx-asr) (MIT). The models are downloaded on first use and are not bundled.
