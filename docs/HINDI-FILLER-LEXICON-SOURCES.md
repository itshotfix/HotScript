# Hindi & Hinglish Filler Lexicon Sources and Provenance

This document records every external dataset, repository, paper, and curated lexicon inspected during the design of HotScript's built-in Hindi/Hinglish filler lexicon ([lib/lexicon.ts](file:///D:/APP%20DEVELOPMENT/HotScripts/lib/lexicon.ts)), including actual inspected files, licensing status, adopted entries, and explicit exclusions.

---

## Summary Table

| Resource | URL | Inspected Artifacts | Licence Status | Redistribution / Use |
|---|---|---|---|---|
| **Bhasik Indic Disfluency Corpus** (IIIT-H LTRC) | https://huggingface.co/datasets/ltrciiith/bhasik_Indic_disfluency_corpus | Hugging Face API metadata (`gated: "auto"`, 24,453 train / 2,711 test Parquet, languages `hi, te, ta, mr, bn, kn`, features `language, text, label`) | **Gated access** (HTTP 401 without HF auth/terms acceptance) | **Not downloaded / not bundled.** Access control respected; cited for multi-Indic taxonomy only. |
| **DISCO** (Bhat et al., EMNLP 2023) | https://github.com/vineet2104/DISCO | `README.md`, repo metadata, `data/labeled-data/Hindi.xlsx` (3,182 rows; types `R:1659, C:486, F:419, FL:347, FS:269`) | **CC BY 4.0** (per arXiv/ACL paper & author citation) | **Permitted with attribution.** Dataset spreadsheet is NOT shipped in HotScript; only verified non-lexical vocal filler tokens and contextual study informed `lib/lexicon.ts`. |
| **hindi_asr_project** | https://github.com/Ashish-AI-ML/hindi_asr_project | `README.md`, `disfluency/lexicon.py`, repo file listing | **No LICENSE file in repository** | **Research reference only — NOT redistributed verbatim.** Independently audited; false-positive words (`हम`, `हां`, `ओके`, `और`, `वो`) explicitly excluded from Confirmed fillers. |
| **Hindi Speech Disfluencies** | https://github.com/dhruvsaini0001/disfluencies | `Speech Disfluencies List - Sheet1.csv`, `loaded_patterns.json`, `disfluency_detector.py` | **No LICENSE file in repository** | **Research reference only — NOT copied verbatim.** Structural ideas (prolongation, hyphenated repetition, em-dash false starts) re-implemented cleanly in TypeScript; high-false-positive items (`हूँ`, `ओके`, `ओह`) excluded from Confirmed. |
| **Zero-Shot Disfluency Detection** | https://github.com/RKKUNDU/zero-shot-disfluency-detection | `README.md`, `code/disfluency detection/eval-f1score.py`, `evaluation dataset/real disfluency correction data/` (`hindi`, `bengali`, `marathi`) | **No LICENSE file in repository** | **Methodology reference only** (precision/recall/F1 evaluation metrics on word labels; synthetic negative examples). No dataset bundled. |
| **Hindi Whisper Verbatimizer** | https://huggingface.co/Yaajneshini/dlp-nppe2-whisper-verbatim | Model card (`README.md`), `disfluency_utils.py`, HF API metadata | **MIT License** | Evaluated as research reference; `whisper-large-v3-turbo` prompt-based verbatim restoration (`precision 0.5, recall 0.1167` on held-out fold, trained on ~2.4h single-task Hindi competition clips). Not added to production pipeline (WhisperX `large-v3` preserved). |
| **erm** | https://github.com/dougcalobrisi/erm | `LICENSE` (`MIT`), `README.md`, `src/erm/detect.py`, `src/erm/fillers.py` | **MIT License** | Multi-pass architecture (text stems + elongations, inter-word voiced gaps, intra-word dip splitting, overlong-word duration checks) adapted conservatively into HotScript's Pass 4 & Pass 5. |
| **WhisperX** | https://github.com/m-bain/WhisperX | Local `.venv` site-packages (`asr.py`, `alignment.py`, `vads/pyannote.py`) | **BSD-2-Clause** (installed local engine) | Preserved; single-pass `RecordingVad` + UTF-8 BPE tail decoding wrapper added in `scripts/whisperx_transcribe.py`. |
| **WILDRE 2024** (Kochar et al.) | https://aclanthology.org/2024.wildre-1.1/ | Paper abstract & taxonomy | **CC BY 4.0** (ACL Anthology) | Informed separation of **Filled Pauses** vs **Pet Phrases** (`मतलब`, `यार`), **Grammatical Reduplication** (`धीरे धीरे`, `अलग-अलग`, `साथ साथ`), **Repetitions**, **Repairs**, and **False Starts**. |

---

## Detailed Provenance & Category Mapping

### 1. Adopted into Confirmed Built-In Fillers (`category: "confirmed"`)
Only non-lexical vocalizations and hesitations verified across multiple sources and safe against meaning loss:
- **Devanagari:** `अ`, `अं`, `अँ`, `उम`, `उम्`, `उम्म`, `अम`, `अम्म`, `उह`, `अह`, `उहं`, `हम्`, `हम्म`, `ह्म्म`, `हं`, `आह`, `हुं`, `एर्म`, `मम्`, plus non-lexical DISCO prolongations (`अअअ`, `उउउ`, `ममम`, `उम्म्म`, `अम्म्म`, `हम्म्म`, `अम्मम`) and safe regex elongations (`HESITATION_PATTERNS`).
  - *Observed DISCO `Hindi.xlsx` frequencies (removed in Disfluent → Fluent pairs):* `उम्म` (174 + 32 punctuated), `उम्म्म` (77), `अह` (47), `अम्म्म` (44), `हम्म` (33), `अ` (29), `अअअ` (24), `अम्म` (21), `अमम` (20), `उह` (19), `उम` (17 + 12), `उम्` (17), `अम` (16), `ममम` (14).
- **Romanized Hinglish / English / Shared:** `um`, `umm`, `ummm`, `uh`, `uhh`, `uhm`, `hmm`, `hmmm`, `hm`, `erm`, `er`, `ah`, `ahh`, `eh`, `ehh`, `mh`, `mhh`, `mm`, `mmm`, `mhm`, `mm-hmm`, `uh-huh`, plus EU/CJK baseline entries from upstream.

### 2. Routed to Possible (Contextual Review) (`category: "possible"`)
Expressions that function as meaningful discourse connectors, responses, pronouns, or interjections depending on speaker intent:
- **Devanagari (`hesitation-marker` / `interjection`):** `मतलब`, `यानी`, `अच्छा`, `ठीक`, `यार`, `हाँ`, `हां`, `ना`, `तो`, `देखो`, `सुनो`, `वैसे`, `वो`, `बस`, `अरे`, `ओह`, `ओके`.
- **Romanized Hindi:** `matlab`, `yaani`, `yani`, `accha`, `achha`, `theek`, `thik`, `yaar`, `haan`, `toh`, `dekho`, `suno`, `waise`, `wo`, `woh`, `bas`.
- **English:** `actually`, `basically`, `like`, `okay`, `ok`, `right`, `so`, `well`, `"you know"`, `"I mean"`.

### 3. Explicitly Excluded from Confirmed Deletion (False-Positive Safeguards)
| Candidate in External Sources | Source Where Seen | Reason Excluded |
|---|---|---|
| `हम` | `Ashish-AI-ML/hindi_asr_project` `"filler"` | Standard Hindi 1st-person plural pronoun (**"we"**). Listed in `PROTECTED_HINDI_WORDS`. Only `हम्`/`हम्म`/`ह्म्म` match `"hmm"`. |
| `हूँ` / `हूं` | `dhruvsaini0001/disfluencies` `"filled_pause"` | Standard Hindi copula verb (**"am"**, e.g. `"मैं जा रहा हूँ"`). Listed in `PROTECTED_HINDI_WORDS`. |
| `धीरे धीरे`, `अलग-अलग`, `साथ साथ` | Repetition detectors without lexical filter | Grammatical/distributive Hindi reduplications (highlighted in WILDRE 2024 `2024.wildre-1.1` and verified in real audio `IMG_9487.MOV`). Protected by `HINDI_LEXICAL_REDUPLICATIONS`. |
| `to`, `na` (Latin) | Romanized Hindi approximations | `to` is the English infinitive/preposition; `na` conflicts with abbreviations. Replaced with unambiguous `toh` / Devanagari `तो` / `ना`. |
| `ज़ा`, `ओके`, `ओह`, `हां…` as confirmed | `dhruvsaini0001/disfluencies` | Either meaningful affirmatives/exclamations (`ओके`, `ओह`, `हां`) or ambiguous single consonant fragments (`ज़`). Routed to Possible or excluded. |
| Multi-word correction sentences (e.g. `"बट अगर मैं आपको फिर भी..."`) | `dhruvsaini0001/disfluencies` (`self_correction`) | Sentence-level annotations, not word-level dictionary rules. |
