<p align="center">
  <img src="assets/logo.png" alt="HotScript logo" width="96" />
</p>

<h1 align="center">HotScript</h1>

<p align="center">Edit video and audio by editing the transcript. Made for India.</p>

> HotScript is built on [Rescript](https://github.com/wassgha/rescript) by [Wassim Gharbi](https://github.com/wassgha) and the Rescript contributors. Most of the editor is their work.
>
> HotScript adapts Rescript for Indian users. It adds and changes features for Hinglish and other Indian languages. It is maintained by [Harish Thakur (HotFix)](https://www.instagram.com/itshotfix) and is not endorsed by the Rescript team.

> [!NOTE]
> HotScript is still in development. Please [report bugs](https://github.com/itshotfix/HotScript/issues/new/choose), especially for your language.

![HotScript editor](./screenshots/editor-light.png)

## Features

### Added in HotScript

**Stable**

- **Indian languages.** Hinglish (default), Hindi, Marathi and Urdu.
- **Mixed scripts.** In Hinglish, Hindi is written in Devanagari and English in Latin. Alt+click a word to switch its script.
- **Filler removal** for Hindi, Hinglish and English, with a dictionary you can edit.
- **Silence and breath removal** in one click.
- **Faster transcription on Apple Silicon.** WhisperX runs on the Mac's GPU, about twice as fast as before.
- **Live transcript.** Long videos show the transcript as it is made, not only at the end.
- **Feature tour.** New users get a short tour of the editor while the first transcript is made.
- **Faster editing and export.** Export time stays flat with many cuts, and saved projects reopen without decoding the audio again.
- **Per-clip speed** that keeps the voice pitch.
- **Hindi and Marathi interface**, plus light and dark mode.

**Beta**

- **Nine more Indian languages.** Bengali, Tamil, Telugu, Kannada, Malayalam, Gujarati, Punjabi, Assamese and Odia, in their own scripts.
- **Indian languages in Roman letters.** Marathish, Bengalish, Tanglish, Telugish, Kannadish, Manglish, Gujaratish, Punjabish and Odish. The speech is transcribed in its own script, then written in Roman letters. English words stay in English. Alt+click a word to see the original script.
- **Filler words for these languages.** A starter list of common filler words for each of them. These words are only suggested, never removed on their own.
- **Share your filler words.** In the filler dictionary, press **Share** to send the words you added for review. Only the word, its language, script and type are sent. A maintainer checks every word before it is added to HotScript.
- **Duplicate takes.** Finds repeated lines and keeps the best take.
- **Regenerate speech.** Select a line, type new words, and HotScript says them in the same speaker's voice.

### From Rescript

- Delete words in the transcript to cut the video.
- Everything runs on your computer. No account, no uploads. (The one exception is **Share** above, and only when you press it.)
- Timeline with waveform, split and trim.
- Speaker labels.
- Import SRT, VTT or JSON transcripts.
- Export video, audio, captions, transcripts and NLE timelines.
- Desktop app for macOS and Windows.

## Screenshots

| | |
| --- | --- |
| ![Hinglish transcript](./screenshots/hinglish-transcript.png) | ![Duplicate takes](./screenshots/duplicate-takes.png) |
| Hinglish transcript | Duplicate takes |
| ![Language picker](./screenshots/import-language.png) | ![Dark mode](./screenshots/editor-dark.png) |
| Language picker | Dark mode |

## Indian languages

| Language | Engine | Status |
| --- | --- | --- |
| Hinglish, Hindi, Marathi, Urdu | Whisper | Stable |
| Bengali, Tamil, Telugu, Kannada, Malayalam, Gujarati, Punjabi, Assamese | IndicConformer (Whisper fallback) | Beta |
| Odia | IndicConformer only | Beta |
| Marathish, Bengalish, Tanglish, Telugish, Kannadish, Manglish, Gujaratish, Punjabish | Same as the base language, then written in Roman letters | Beta |
| Odish | IndicConformer only, then written in Roman letters | Beta |

The Roman spelling is simple and phonetic. It may not match how you usually type a word.

For Beta languages, choose **WhisperX Large-v3** in the model menu. Each language model downloads once (about 140 MB). If it is missing, use **Settings → Local Transcription → Repair Environment**.

## Regenerate speech (Beta)

Works for Hinglish, Hindi, English, Spanish, French, German, Portuguese, Chinese and Swedish. It is hidden for other languages.

The first time, click **Install voice engine** in the Regenerate box. It downloads about 4 GB once. The desktop app sets up Python by itself. When you run from source, you need Python 3.11 or [uv](https://docs.astral.sh/uv/). Everything runs on your computer. Use it only on your own recordings or with the speaker's consent. Generated audio carries an inaudible watermark.

## Download

<div align="center">

<a href="https://github.com/itshotfix/HotScript/releases/latest/download/HotScript-mac-arm64.dmg"><img src="assets/download/download-macos-arm64.svg" alt="Download for macOS, Apple Silicon" height="48"></a> &nbsp; <a href="https://github.com/itshotfix/HotScript/releases/latest/download/HotScript-mac-x64.dmg"><img src="assets/download/download-macos-x64.svg" alt="Download for macOS, Intel" height="48"></a> &nbsp; <a href="https://github.com/itshotfix/HotScript/releases/latest/download/HotScript-Setup.exe"><img src="assets/download/download-windows.svg" alt="Download for Windows" height="48"></a>

</div>

- **macOS, Apple Silicon** (M1 or later): `HotScript-mac-arm64.dmg`
- **macOS, Intel**: `HotScript-mac-x64.dmg`
- **Windows** (x64 and ARM): `HotScript-Setup.exe`

The installers are not signed, so you confirm once on first launch. See the [installation guide](docs/INSTALL.md).

The app includes everything it needs to set up the local speech and voice engines. The speech models download the first time you use them (Whisper Large-v3 about 3 GB, each Indian language model about 140 MB, the voice engine about 4 GB).

## Run on your computer (localhost)

You need [Node.js](https://nodejs.org) 22 or later and [Git](https://git-scm.com).

```bash
git clone https://github.com/itshotfix/HotScript.git
cd HotScript
npm install
npm run dev
```

Open http://127.0.0.1:3000 in your browser.

Optional, for the local speech engine (WhisperX and the Beta Indian languages) and for Regenerate speech. These need [uv](https://docs.astral.sh/uv/), or Python 3.12 for speech and Python 3.11 for the voice engine:

```bash
npm run setup:transcription
npm run setup:voice
```

To run a production build on localhost:

```bash
npm run build
npm run start
```

Other commands:

- `npm run electron:dev` runs the desktop app.
- `npm run dist` builds the installers for your computer. See [RELEASING.md](./RELEASING.md).

## Feedback

[Open a GitHub issue](https://github.com/itshotfix/HotScript/issues/new/choose), or use **Settings → Report an issue** in the app.

## License

HotScript is a modified version of Rescript.

```
Required Notice: Copyright (c) 2026 Wassim Gharbi and Rescript contributors (https://github.com/wassgha/rescript)
```

Licensed under the [PolyForm Noncommercial License 1.0.0](LICENSE). You may use, change and share it for noncommercial purposes only. Keep the license and the notice above with every copy. Commercial use is not allowed. HotScript's changes use the same license. See [UPSTREAM-LICENSING.md](UPSTREAM-LICENSING.md).

The Beta Indian languages use [IndicConformer](https://github.com/AI4Bharat/IndicConformerASR) by AI4Bharat, the ONNX models by [OpenVoiceOS](https://huggingface.co/collections/OpenVoiceOS/stt-asr-onnx-nemo-conformer) and [onnx-asr](https://github.com/istupakov/onnx-asr), all MIT licensed. Regenerate speech uses [Chatterbox](https://github.com/resemble-ai/chatterbox) by Resemble AI, MIT licensed. Models download on first use and are not bundled. The desktop app bundles [uv](https://github.com/astral-sh/uv) by Astral (MIT or Apache 2.0) to set up Python.
