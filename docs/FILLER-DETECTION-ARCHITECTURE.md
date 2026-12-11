# HotScript Multi-Pass Filler Detection Architecture

## 1. Two-Category Design Philosophy

HotScript separates internal linguistic disfluency classes into **two clear, color-coded editing categories**:

1. **Confirmed Fillers (Rose / Red)**
   - High-confidence non-lexical vocalizations (`उम्म`, `उह`, `हम्म`, `um`, `uh`, `hmm`, `erm`).
   - User-taught fillers promoted via **Click-to-Teach (`Always treat as filler`)** or added manually to the **Personal Filler Dictionary** (respecting active language/project scope).
2. **Possible Fillers (Amber / Yellow)**
   - Context-dependent discourse markers and pet phrases (`मतलब`, `अच्छा`, `यार`, `तो`, `हाँ`, `basically`, `actually`, `like`, `you know`, `I mean`, `okay`).
   - Stutter repetitions (`मैं मैं`, `मैं-मैं`, `वो-वो`, `ये-ये`, `जी-जी`, `नहीं-नहीं`, consecutive repeated 2-word phrases) — protecting Hindi grammatical reduplications (`धीरे धीरे`, `अलग-अलग`, `साथ साथ`).
   - False starts (`जा—`, `कर—`, `बिल्-`, `अच्-`).
   - Textual & acoustic prolongations (`अच्छ्छ्छा`, plus overlong/intra-word voiced-run candidates from 10 ms RMS analysis).
   - WhisperX Pyannote VAD uncovered speech gaps (`speechFrames` runs `>= 0.3s` with no aligned ASR word).
   - Optional local Ollama (`127.0.0.1:11434`) contextual proposals.

---

## 2. Six-Pass Detection Engine ([lib/fillers.ts](file:///D:/APP%20DEVELOPMENT/HotScripts/lib/fillers.ts))

All candidate passes run inside `detectFillerCandidates()` in deterministic priority order:

| Pass | Module | Target | Default Category |
|---|---|---|---|
| **Pass 1 — Built-in Lexical** | [lib/lexicon.ts](file:///D:/APP%20DEVELOPMENT/HotScripts/lib/lexicon.ts), [lib/fillers.ts](file:///D:/APP%20DEVELOPMENT/HotScripts/lib/fillers.ts) | `BUILTIN_CONFIRMED_SET` + `HESITATION_PATTERNS` (`PROTECTED_HINDI_WORDS` safeguarded) | `confirmed` |
| **Pass 2 — Personal & Project Dictionary** | [lib/customFillers.ts](file:///D:/APP%20DEVELOPMENT/HotScripts/lib/customFillers.ts) | User-added & learned single words and multi-word phrases filtered by `scope` (`project`, `hinglish`, `hi`, `en`, `mr`, ..., `any`) and `script` | `confirmed` |
| **Pass 3 — Contextual, Repetitions & False Starts** | [lib/fillers.ts](file:///D:/APP%20DEVELOPMENT/HotScripts/lib/fillers.ts) | Contextual singles/bigrams, hyphenated/adjacent repetitions (skipping `HINDI_LEXICAL_REDUPLICATIONS`), trailing-dash false starts | `possible` |
| **Pass 4 — WhisperX / VAD Acoustic Gaps** | [lib/disfluencies.ts](file:///D:/APP%20DEVELOPMENT/HotScripts/lib/disfluencies.ts), [scripts/whisperx_transcribe.py](file:///D:/APP%20DEVELOPMENT/HotScripts/scripts/whisperx_transcribe.py) | `RecordingVad` extracts Pyannote speech intervals (`speech_segments`) in one pass; `findUncoveredSpeechCandidates` extracts `>= 0.3s` gaps without inserting `...` auto-cut tokens | `possible` |
| **Pass 5 — Prolongation & Intra-Word** | [lib/prolongations.ts](file:///D:/APP%20DEVELOPMENT/HotScripts/lib/prolongations.ts) | Triple+ repeated characters (`DEVANAGARI_PROLONGATION_RE`) + 10 ms RMS dip/duration check on `>0.85s` words during WhisperX PCM handoff | `possible` |
| **Pass 6 — Optional Local AI** | [lib/localAiFillers.ts](file:///D:/APP%20DEVELOPMENT/HotScripts/lib/localAiFillers.ts), [classify/route.ts](file:///D:/APP%20DEVELOPMENT/HotScripts/app/api/ollama/classify/route.ts) | On-demand local Ollama check (`qwen3.5:9b`, `qwen3.5:4b`, `gemma4:12b`, `mimo-v2.6:9b`); validates returned `wordIds` strictly against kept words | `possible` |

**Overlap guarantee:** Confirmed candidates reserve their `wordIds` first (`confirmedWordIds`), so teaching a Possible word immediately promotes it cleanly to Confirmed without duplicate entries in Possible.

**Performance & caching:** [useFillerDetection.ts](file:///D:/APP%20DEVELOPMENT/HotScripts/hooks/useFillerDetection.ts) memoizes `detectFillerCandidates()` strictly on transcript/cuts/dictionary inputs so `currentTime` playhead updates trigger zero re-scans.

---

## 3. UI Workflow, Click-to-Teach & Persistence

- **One-Click Bulk Tools ([TranscriptToolsMenu.tsx](file:///D:/APP%20DEVELOPMENT/HotScripts/components/TranscriptToolsMenu.tsx)):**
  - Always visible whenever `status === "ready"` (shows `0` disabled state rather than hiding).
  - Separates **Confirmed Fillers** (`Remove Fillers`, `Restore Fillers`) and **Possible Fillers** (`Remove Possible Fillers`, `Restore Possible Fillers`), each running in **one undoable batch** (`pushEdit`) with a brief toast + `Undo` link.
- **Transcript & Timeline Visuals ([TranscriptPanel.tsx](file:///D:/APP%20DEVELOPMENT/HotScripts/components/TranscriptPanel.tsx), [Timeline.tsx](file:///D:/APP%20DEVELOPMENT/HotScripts/components/Timeline.tsx)):**
  - Confirmed words use rose highlights/badges; Possible words and inline `speech gap` chips use amber highlights on both the transcript and the timeline waveform/wordbar.
- **Click-to-Teach:**
  - Clicking any word or phrase in the transcript shows `"Always treat as filler"` plus a compact scope picker (`This project`, `Hinglish`, `Hindi`, `English`, `Any language`) defaulting to `defaultLearnScopeForLanguage(transcriptLanguage)`.
  - Selecting it immediately writes to `projectFillerRules` (for `This project`) or `localStorage` `hotscript.customFillers.v1` (for language/global scopes) and updates highlights across the current transcript and future recordings.
- **Settings → Filler Words ([SettingsMenu.tsx](file:///D:/APP%20DEVELOPMENT/HotScripts/components/SettingsMenu.tsx), [FillerDictionaryDialog.tsx](file:///D:/APP%20DEVELOPMENT/HotScripts/components/FillerDictionaryDialog.tsx)):**
  - Full local CRUD dictionary supporting Hinglish, Hindi, English, Marathi, Tamil, Telugu, Bengali, Gujarati, Kannada, Malayalam, Punjabi, and other languages, plus read-only searchable browsing of the built-in lexicon.
- **Category-Safe Undo/Redo & Project Persistence ([lib/store.ts](file:///D:/APP%20DEVELOPMENT/HotScripts/lib/store.ts), [lib/projects.ts](file:///D:/APP%20DEVELOPMENT/HotScripts/lib/projects.ts), [lib/autosave.ts](file:///D:/APP%20DEVELOPMENT/HotScripts/lib/autosave.ts)):**
  - `removedFillerRecords` lives inside `EditSnapshot` and IndexedDB `ProjectRecord`, so **Restore Fillers** never restores Possible cuts, **Restore Possible Fillers** never restores Confirmed cuts or manual blade cuts, and `Ctrl+Z` / `Ctrl+Shift+Z` revert/reapply each batch atomically.
