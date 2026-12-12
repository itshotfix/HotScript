# Installing HotScript

HotScript is free and is not sold through the Mac App Store or Microsoft Store. The installers on the [Releases](https://github.com/itshotfix/HotScript/releases/latest) page are not signed with a paid Apple or Microsoft certificate, so your computer asks you to confirm the first time you open HotScript. You only do this once.

## Mac

1. Download the right file:
   - **Apple Silicon** (M1, M2, M3, M4 or later): `HotScript-mac-arm64.dmg`
   - **Intel**: `HotScript-mac-x64.dmg`

   Not sure which you have? Open the Apple menu, choose **About This Mac**, and look at **Chip** or **Processor**.
2. Open the `.dmg` and drag **HotScript** into **Applications**.
3. Open HotScript from Applications. macOS says it can't verify that HotScript is free of malware. Click **Done** (or **OK**).
4. Open **System Settings → Privacy & Security**, scroll down to the message about HotScript, and click **Open Anyway**. Confirm with your password or Touch ID.
5. HotScript opens. From now on it opens normally.

**Updates on Mac:** when a new version is out, HotScript shows **Update available** with a **Download** button. Download the new `.dmg` and drag HotScript into Applications again, choosing **Replace**. Your projects are kept. You may need to repeat step 4 once for the new version.

## Windows

1. Download `HotScript-Setup.exe`. It works on both regular (x64) and ARM Windows PCs.
2. Run it. If Windows shows **Windows protected your PC**, click **More info**, then **Run anyway**.
3. Follow the installer.

**Updates on Windows** download in the background. HotScript asks you to restart when one is ready.

## Linux

- **AppImage:** download `HotScript-linux.AppImage`, make it executable (`chmod +x HotScript-linux.AppImage`), and run it.
- **Debian / Ubuntu:** download `HotScript-linux.deb` and install it with `sudo apt install ./HotScript-linux.deb`.

## First transcription

The first time you transcribe, HotScript downloads the speech model you picked (for example Whisper Base) from Hugging Face and keeps it on your computer. Later transcriptions work offline. Your media never leaves your computer.

**WhisperX Large-v3** (best for Hinglish) runs through Python, so it needs Python 3.11/3.12 or [uv](https://docs.astral.sh/uv/) installed on your computer first. Then open the local transcription runtime settings in HotScript and click **Repair Environment**: HotScript creates its own Python environment with the packages it needs.

**Bengali, Tamil, Telugu, Kannada, Malayalam, Gujarati, Punjabi, Assamese and Odia (Beta)** also use **WhisperX Large-v3** in the model menu. HotScript transcribes them with AI4Bharat's IndicConformer, downloading each language's model (about 140 MB) the first time you use it. If you set up HotScript before these languages were added, click **Repair Environment** once to install the engine. Odia works only with this engine, not with the browser models.

## Regenerate speech (Beta)

Select a line in the transcript and click **Regenerate**. The first time, click **Install voice engine**. It needs Python 3.11 or [uv](https://docs.astral.sh/uv/), downloads about 4 GB once, and can take 10 to 30 minutes. You can keep editing while it installs.

## Something not working?

HotScript is still being tested with Indian languages. Please [report a bug](https://github.com/itshotfix/HotScript/issues/new/choose), or use **Settings → Report an issue** in the app.
