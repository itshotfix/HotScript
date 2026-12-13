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

**Added in HotScript**

- **Indian languages.** Hinglish (default), Hindi, Marathi and Urdu. Nine more in Beta: Bengali, Tamil, Telugu, Kannada, Malayalam, Gujarati, Punjabi, Assamese and Odia.
- **Mixed scripts.** In Hinglish, Hindi is written in Devanagari and English in Latin. Alt+click a word to switch its script.
- **Filler removal** for Hindi, Hinglish and English, with a dictionary you can edit.
- **Silence and breath removal** in one click.
- **Duplicate takes (Beta).** Finds repeated lines and keeps the best take.
- **Regenerate speech (Beta).** Select a line, type new words, and HotScript says them in the same speaker's voice.
- **Faster transcription on Apple Silicon.** WhisperX runs on the Mac's GPU, about twice as fast as before.
- **Live transcript.** Long videos show the transcript as it is made, not only at the end.
- **Feature tour.** New users get a short tour of the editor while the first transcript is made.
- **Faster editing and export.** Export time stays flat with many cuts, and saved projects reopen without decoding the audio again.
- **Per-clip speed** that keeps the voice pitch.
- **Hindi and Marathi interface**, plus light and dark mode.

**From Rescript**

- Delete words in the transcript to cut the video.
- Everything runs on your computer. No account, no uploads.
- Timeline with waveform, split and trim.
- Speaker labels.
- Import SRT, VTT or JSON transcripts.
- Export video, audio, captions, transcripts and NLE timelines.
- Desktop app for macOS, Windows and Linux.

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

For Beta languages, choose **WhisperX Large-v3** in the model menu. Each language model downloads once (about 140 MB). If it is missing, use **Settings → Local Transcription → Repair Environment**.

## Regenerate speech (Beta)

Works for Hinglish, Hindi, English, Spanish, French, German, Portuguese, Chinese and Swedish. It is hidden for other languages.

The first time, click **Install voice engine** in the Regenerate box. It downloads about 4 GB once and needs Python 3.11 or [uv](https://docs.astral.sh/uv/) on your computer. Everything runs on your computer. Use it only on your own recordings or with the speaker's consent. Generated audio carries an inaudible watermark.

## Download

<div align="center">

<a href="https://github.com/itshotfix/HotScript/releases/latest/download/HotScript-mac-arm64.dmg"><img src="assets/download/download-macos-arm64.svg" alt="Download for macOS, Apple Silicon" height="48"></a> &nbsp; <a href="https://github.com/itshotfix/HotScript/releases/latest/download/HotScript-mac-x64.dmg"><img src="assets/download/download-macos-x64.svg" alt="Download for macOS, Intel" height="48"></a> &nbsp; <a href="https://github.com/itshotfix/HotScript/releases/latest/download/HotScript-Setup.exe"><img src="assets/download/download-windows.svg" alt="Download for Windows" height="48"></a> &nbsp; <a href="https://github.com/itshotfix/HotScript/releases/latest/download/HotScript-linux.AppImage"><img src="assets/download/download-linux-appimage.svg" alt="Download the AppImage for Linux" height="48"></a> &nbsp; <a href="https://github.com/itshotfix/HotScript/releases/latest/download/HotScript-linux.deb"><img src="assets/download/download-debian-deb.svg" alt="Download the .deb for Linux" height="48"></a>

</div>

The installers are not signed, so you confirm once on first launch. See the [installation guide](docs/INSTALL.md).

## Run from source

```bash
git clone https://github.com/itshotfix/HotScript.git
cd HotScript
npm install
npm run setup:transcription   # optional: local speech engine
npm run setup:voice           # optional: Regenerate speech engine
npm run dev                   # http://127.0.0.1:3000
```

Use `npm run electron:dev` for the desktop app and `npm run dist` to build installers. See [RELEASING.md](./RELEASING.md).

## Feedback

[Open a GitHub issue](https://github.com/itshotfix/HotScript/issues/new/choose), or use **Settings → Report an issue** in the app.

## License

HotScript is a modified version of Rescript.

```
Required Notice: Copyright (c) 2026 Wassim Gharbi and Rescript contributors (https://github.com/wassgha/rescript)
```

Licensed under the [PolyForm Noncommercial License 1.0.0](LICENSE). You may use, change and share it for noncommercial purposes only. Keep the license and the notice above with every copy. Commercial use is not allowed. HotScript's changes use the same license. See [UPSTREAM-LICENSING.md](UPSTREAM-LICENSING.md).

The Beta Indian languages use [IndicConformer](https://github.com/AI4Bharat/IndicConformerASR) by AI4Bharat, the ONNX models by [OpenVoiceOS](https://huggingface.co/collections/OpenVoiceOS/stt-asr-onnx-nemo-conformer) and [onnx-asr](https://github.com/istupakov/onnx-asr), all MIT licensed. Regenerate speech uses [Chatterbox](https://github.com/resemble-ai/chatterbox) by Resemble AI, MIT licensed. Models download on first use and are not bundled.
