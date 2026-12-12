# Upstream provenance and licensing

- Upstream: https://github.com/wassgha/rescript
- The upstream Git history is retained.
- The original LICENSE file and copyright notices must remain intact.
- The inherited upstream code in this checkout is licensed under PolyForm Noncommercial 1.0.0.
- Do not replace that license with MIT, Apache-2.0, GPL, or another license without authorization from all relevant copyright holders.
- A public repository is not automatically OSI-approved open source; PolyForm Noncommercial restricts commercial use.
- Review all dependencies, models, fonts, icons, images, and inherited assets before public redistribution.
- Speech models for the Beta Indian languages (bn, ta, te, kn, ml, gu, pa, as, or): AI4Bharat IndicConformer (MIT), ONNX conversions OpenVoiceOS/ai4bharat-indicconformer-{code}-onnx (MIT), run with onnx-asr (MIT). Downloaded at first use from Hugging Face, not bundled.
- Voice model for Regenerate Speech (Beta): Resemble AI Chatterbox Multilingual 0.1.7 (MIT), with its Perth watermark left on. Installed at first use into its own Python environment, not bundled.
- Not used on purpose: Meta MMS models (CC-BY-NC; note `lib/alignModels.ts` still uses an MMS aligner for es/fr/de/pt, to review), Aksharamukha (AGPL), Indic-Transcribe (custom licence, unreviewed).
- This note is project documentation, not legal advice.