"""
Local WhisperX transcription runner for HotScript.

Enforces `task="transcribe"` across all modes so spoken Hindi/Hinglish is
never silently translated into English.
"""

from __future__ import annotations

import argparse
import ctypes
from datetime import datetime, timezone
import gc
import json
import os
import platform
import re
import sys
import time
import types
import unicodedata
from typing import Any

import ctranslate2
import numpy as np
from faster_whisper import WhisperModel
from faster_whisper.tokenizer import Tokenizer

try:
    import torch  # type: ignore
except ImportError:
    torch = None  # type: ignore

try:
    from whisperx.alignment import align, load_align_model  # type: ignore
    from whisperx.asr import load_model  # type: ignore
    from whisperx.audio import (  # type: ignore
        N_SAMPLES,
        SAMPLE_RATE,
        load_audio,
        log_mel_spectrogram,
    )
    from whisperx.vads import Pyannote, Vad  # type: ignore
    from whisperx.vads.pyannote import Binarize  # type: ignore

    HAS_WHISPERX = True
except ImportError:
    HAS_WHISPERX = False
    N_SAMPLES = 480_000
    SAMPLE_RATE = 16_000
    Vad = object  # type: ignore
    Pyannote = None  # type: ignore
    Binarize = None  # type: ignore
    align = None  # type: ignore
    load_align_model = None  # type: ignore
    load_model = None  # type: ignore
    load_audio = None  # type: ignore
    log_mel_spectrogram = None  # type: ignore


DEVANAGARI_RE = re.compile(r"[\u0900-\u097F]")
# Any Brahmic Indian script (Devanagari through Malayalam).
INDIC_SCRIPT_RE = re.compile(r"[\u0900-\u0D7F]")
# Indian languages written in their own script (lib/languages.ts, scriptPolicy
# "indic-native"). Whisper decodes them with their own language code.
NATIVE_INDIC_MODES = frozenset({"bn", "ta", "te", "kn", "ml", "gu", "pa", "as", "or"})
# Whisper has no model for these: the Indian-language engine is the only decoder.
INDIC_ONLY_MODES = frozenset({"or"})
PROGRESS_ENABLED = False


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def emit_progress(
    stage: str,
    message: str,
    value: float | None = None,
    partial: str | None = None,
    segment: dict[str, Any] | None = None,
    reset_segments: bool = False,
) -> None:
    """Write one progress line to stderr for the Node adapter.

    `segment` carries one finished segment (same shape as the final JSON's
    segments) so the editor can show the transcript while decoding goes on.
    `reset_segments` tells it to drop the segments sent so far, as when a
    failed Apple GPU run starts over on the CPU.
    """
    if not PROGRESS_ENABLED:
        return
    payload: dict[str, Any] = {"stage": stage, "message": message}
    if value is not None:
        payload["value"] = max(0.0, min(1.0, float(value)))
    if partial:
        payload["partial"] = partial
    if segment is not None:
        payload["segment"] = segment
    if reset_segments:
        payload["reset_segments"] = True
    sys.stderr.write(f"HOTSCRIPT_PROGRESS:{json.dumps(payload, ensure_ascii=False)}\n")
    sys.stderr.flush()

PROMPTS = {
    "hinglish": (
        "नमस्ते, आज हम Hindi और English में बात करेंगे। "
        "Hindi words को हमेशा Devanagari (देवनागरी) में और English words को Latin script में लिखें।"
    ),
    "hi": (
        "नमस्ते, यह हिंदी बातचीत है। "
        "सभी हिंदी शब्द देवनागरी लिपि में लिखें और English brand names सुरक्षित रखें।"
    ),
    "mr": "नमस्कार, ही मराठी बातचीत आहे. सर्व मराठी शब्द देवनागरी लिपीत लिहा.",
    "ur": "السلام علیکم، یہ اردو گفتگو ہے۔",
}


def decode_clean_tokens(
    tokenizer: Tokenizer,
    raw_tokens: list[int],
    warnings_out: list[str] | None = None,
) -> str:
    """Decode BPE token IDs safely without emitting dangling tail U+FFFD bytes."""
    text_tokens = [tk for tk in raw_tokens if tk < tokenizer.eot]
    if not text_tokens:
        return ""
    decoded = tokenizer.tokenizer.decode(text_tokens)
    if "\ufffd" in decoded:
        trimmed = list(text_tokens)
        stripped_tail = False
        for _ in range(2):
            if not trimmed or not decoded.endswith("\ufffd"):
                break
            candidate = trimmed[:-1]
            cand_decoded = tokenizer.tokenizer.decode(candidate) if candidate else ""
            if cand_decoded.count("\ufffd") < decoded.count("\ufffd"):
                trimmed = candidate
                decoded = cand_decoded
                stripped_tail = True
            else:
                break
        if stripped_tail and warnings_out is not None:
            msg = "Trimmed an incomplete trailing UTF-8 byte sequence at a VAD/decoder boundary."
            if msg not in warnings_out:
                warnings_out.append(msg)
        if "\ufffd" in decoded and warnings_out is not None:
            msg = "WhisperX decoded an incomplete UTF-8 character (U+FFFD); review highlighted word."
            if msg not in warnings_out:
                warnings_out.append(msg)
    return unicodedata.normalize("NFC", decoded)


def install_utf8_safe_decoder(
    whisper_model: Any,
    warnings_out: list[str],
    progress_state: dict[str, Any] | None = None,
) -> None:
    """Wrap WhisperModel.generate_segment_batched to guard UTF-8 BPE tails & emit progress."""

    def safe_generate_segment_batched(
        self: Any,
        features: np.ndarray,
        tokenizer: Tokenizer,
        options: Any,
        encoder_output: Any = None,
    ) -> dict[str, Any]:
        batch_size = features.shape[0]
        all_tokens: list[int] = []
        if options.initial_prompt is not None:
            initial_prompt = " " + options.initial_prompt.strip()
            all_tokens.extend(tokenizer.encode(initial_prompt))
        prompt = self.get_prompt(
            tokenizer,
            all_tokens,
            without_timestamps=options.without_timestamps,
            prefix=options.prefix,
            hotwords=options.hotwords,
        )
        encoder_output = self.encode(features)
        result = self.model.generate(
            encoder_output,
            [prompt] * batch_size,
            beam_size=options.beam_size,
            patience=options.patience,
            length_penalty=options.length_penalty,
            max_length=self.max_length,
            suppress_blank=options.suppress_blank,
            suppress_tokens=options.suppress_tokens,
            no_repeat_ngram_size=options.no_repeat_ngram_size,
            repetition_penalty=options.repetition_penalty,
            return_scores=True,
        )
        tokens_batch = [x.sequences_ids[0] for x in result]
        avg_logprobs: list[float] = []
        for res in result:
            seq_len = len(res.sequences_ids[0])
            cum_logprob = res.scores[0] * (seq_len ** options.length_penalty)
            avg_logprobs.append(cum_logprob / (seq_len + 1))

        text = [decode_clean_tokens(tokenizer, tk, warnings_out) for tk in tokens_batch]
        if progress_state is not None:
            progress_state["done_segments"] = progress_state.get("done_segments", 0) + batch_size
            total_est = max(progress_state.get("total_segments", batch_size), progress_state["done_segments"])
            frac = progress_state["done_segments"] / total_est
            snippet = " ".join(t.strip() for t in text if t.strip()).strip()
            prev_text = progress_state.get("partial", "")
            combined = f"{prev_text} {snippet}".strip() if snippet else prev_text
            if len(combined) > 360:
                combined = "…" + combined[-350:]
            progress_state["partial"] = combined
            emit_progress(
                "transcribe",
                f"Transcribing speech ({progress_state['done_segments']}/{total_est} segments)…",
                0.30 + 0.48 * frac,
                combined or None,
            )
        return {"text": text, "avg_logprob": avg_logprobs}

    whisper_model.generate_segment_batched = types.MethodType(
        safe_generate_segment_batched,
        whisper_model,
    )


def normalize_segments_nfc(segments: list[dict[str, Any]]) -> list[dict[str, Any]]:
    for seg in segments:
        if isinstance(seg.get("text"), str):
            seg["text"] = unicodedata.normalize("NFC", seg["text"])
        if isinstance(seg.get("words"), list):
            for w in seg["words"]:
                if isinstance(w, dict) and isinstance(w.get("word"), str):
                    w["word"] = unicodedata.normalize("NFC", w["word"])
    return segments


class RecordingVad(Vad):
    """Wraps WhisperX's VAD model to capture speech intervals in a single pass."""

    def __init__(
        self,
        inner: Vad,
        onset: float = 0.500,
        offset: float = 0.363,
        progress_state: dict[str, Any] | None = None,
    ):
        super().__init__(onset)
        self.inner = inner
        self.progress_state = progress_state
        self.binarize = Binarize(
            onset=onset,
            offset=offset,
            min_duration_on=0.1,
            min_duration_off=0.1,
        )
        self.speech_segments: list[list[float]] = []

    def __call__(self, audio: Any, **kwargs: Any) -> Any:
        emit_progress("vad", "Detecting speech segments (VAD)…", 0.20)
        scores = self.inner(audio, **kwargs)
        try:
            annotation = self.binarize(scores)
            self.speech_segments = [
                [round(float(seg.start), 3), round(float(seg.end), 3)]
                for seg in annotation.get_timeline()
                if seg.end > seg.start
            ]
        except Exception:
            self.speech_segments = []
        est_chunks = max(1, len(self.speech_segments))
        if self.progress_state is not None:
            # Estimate 30s merged chunks conservatively (most segments are merged into fewer chunks)
            self.progress_state["total_segments"] = max(1, est_chunks // 2)
        emit_progress(
            "vad",
            f"Found {len(self.speech_segments)} speech intervals — transcribing…",
            0.28,
        )
        return scores

    def preprocess_audio(self, audio: Any) -> Any:
        return self.inner.preprocess_audio(audio)

    def merge_chunks(self, segments: Any, chunk_size: int, onset: float = 0.5, offset: float | None = None) -> Any:
        merged = self.inner.merge_chunks(segments, chunk_size, onset=onset, offset=offset)
        if self.progress_state is not None:
            self.progress_state["total_segments"] = max(1, len(merged))
        return merged


def _cuda_runtime_usable() -> bool:
    if torch is not None and torch.cuda.is_available():
        return True
    try:
        if ctranslate2.get_cuda_device_count() <= 0:
            return False
    except Exception:
        return False
    if os.name == "nt":
        try:
            ctypes.WinDLL("cublas64_12.dll")
            return True
        except OSError:
            return False
    return True


def _mps_runtime_usable() -> bool:
    if torch is None:
        return False
    try:
        return bool(
            sys.platform == "darwin"
            and hasattr(torch.backends, "mps")
            and torch.backends.mps.is_available()
        )
    except Exception:
        return False


def resolve_devices(requested: str) -> tuple[str, str]:
    """Return (asr_device, torch_device) safely across macOS, Linux, and Windows."""
    has_torch_cuda = bool(torch is not None and torch.cuda.is_available())
    has_usable_ct2_cuda = _cuda_runtime_usable()

    if requested == "cuda":
        if not has_usable_ct2_cuda:
            raise RuntimeError(
                "CUDA was requested but CUDA runtime libraries are not available on this machine."
            )
        return "cuda", ("cuda" if has_torch_cuda else "cpu")
    if requested == "mps":
        # CTranslate2 (faster-whisper) does not implement an MPS backend; on Apple
        # Silicon it runs optimized ARM64 CPU int8 while PyTorch alignment can use
        # CPU (or MPS when explicitly requested and supported).
        return "cpu", ("mps" if _mps_runtime_usable() else "cpu")
    if requested == "cpu":
        return "cpu", "cpu"
    return ("cuda" if has_usable_ct2_cuda else "cpu"), ("cuda" if has_torch_cuda else "cpu")


def resolve_mode_language(mode: str) -> str | None:
    if mode in ("hinglish", "hi"):
        return "hi"
    if mode == "mr":
        return "mr"
    if mode == "ur":
        return "ur"
    if mode == "auto":
        return None
    return mode


def detect_segment_language(pipeline_model: Any, segment_audio: np.ndarray) -> str:
    """Detect language for one speech slice instead of locking on the first 30s."""
    model_n_mels = pipeline_model.model.feat_kwargs.get("feature_size") or 80
    slice_30s = segment_audio[:N_SAMPLES]
    padding = 0 if slice_30s.shape[0] >= N_SAMPLES else N_SAMPLES - slice_30s.shape[0]
    mel = log_mel_spectrogram(slice_30s, n_mels=model_n_mels, padding=padding)
    encoder_output = pipeline_model.model.encode(mel)
    results = pipeline_model.model.model.detect_language(encoder_output)
    candidates = [(tok[2:-2], float(prob)) for tok, prob in results[0]]
    if not candidates:
        return "hi"
    top_lang, top_prob = candidates[0]
    probs = dict(candidates)
    # In code-switched Hinglish clips, English intros frequently win top-1 while
    # Hindi still carries significant probability. Prefer "hi" so Hindi words
    # are transcribed in Devanagari instead of translated to English.
    if top_lang == "en" and probs.get("hi", 0.0) >= 0.20:
        return "hi"
    # Hindustani speech is frequently confused with Urdu on short/noisy clips.
    # Prefer Hindi (Devanagari) in auto mode unless Urdu overwhelmingly dominates.
    if top_lang == "ur" and (probs.get("hi", 0.0) >= 0.12 or top_prob < 0.85):
        return "hi"
    return top_lang


def transcribe_auto_per_segment(
    pipeline_model: Any,
    audio: np.ndarray,
    chunk_size: int = 30,
) -> list[dict[str, Any]]:
    vad = pipeline_model.vad_model
    if issubclass(type(vad), Vad):
        waveform = vad.preprocess_audio(audio)
        merge_chunks = vad.merge_chunks
    else:
        waveform = Pyannote.preprocess_audio(audio)
        merge_chunks = Pyannote.merge_chunks

    vad_segments = vad({"waveform": waveform, "sample_rate": SAMPLE_RATE})
    vad_segments = merge_chunks(
        vad_segments,
        chunk_size,
        onset=pipeline_model._vad_params["vad_onset"],
        offset=pipeline_model._vad_params["vad_offset"],
    )

    tokenizer_cache: dict[str, Tokenizer] = {}
    segments: list[dict[str, Any]] = []
    for seg in vad_segments:
        f1 = int(seg["start"] * SAMPLE_RATE)
        f2 = int(seg["end"] * SAMPLE_RATE)
        seg_audio = audio[f1:f2]
        if seg_audio.shape[0] == 0:
            continue

        seg_lang = detect_segment_language(pipeline_model, seg_audio)
        tokenizer = tokenizer_cache.get(seg_lang)
        if tokenizer is None:
            tokenizer = Tokenizer(
                pipeline_model.model.hf_tokenizer,
                pipeline_model.model.model.is_multilingual,
                task="transcribe",
                language=seg_lang,
            )
            tokenizer_cache[seg_lang] = tokenizer

        features = pipeline_model.preprocess({"inputs": seg_audio})["inputs"].unsqueeze(0)
        out = pipeline_model.model.generate_segment_batched(
            features, tokenizer, pipeline_model.options
        )
        text = out["text"][0] if out.get("text") else ""
        avg_logprob = out["avg_logprob"][0] if out.get("avg_logprob") else None
        entry: dict[str, Any] = {
            "text": text,
            "start": round(float(seg["start"]), 3),
            "end": round(float(seg["end"]), 3),
            "language": seg_lang,
        }
        if avg_logprob is not None:
            entry["avg_logprob"] = float(avg_logprob)
        segments.append(entry)

    return segments


def pick_align_language(seg_text: str, seg_lang: str, mode: str) -> str:
    if mode in ("hinglish", "hi"):
        if DEVANAGARI_RE.search(seg_text):
            return "hi"
        # Pure-Latin segments inside Hinglish/Hindi align more accurately with
        # the English phoneme aligner when available.
        return "en"
    if mode == "mr":
        if DEVANAGARI_RE.search(seg_text):
            return "mr"
        return "en"
    if mode in NATIVE_INDIC_MODES:
        # Spoken English inside Tamil, Bengali… comes out in Latin script and
        # aligns with the English model, like Latin segments in Hindi mode.
        if INDIC_SCRIPT_RE.search(seg_text):
            return mode
        return "en"
    if mode == "auto":
        if DEVANAGARI_RE.search(seg_text):
            return "hi"
        return seg_lang or "en"
    return seg_lang


def align_segments_by_language(
    segments: list[dict[str, Any]],
    audio: np.ndarray,
    device: str,
    mode: str,
    default_lang: str,
    warnings_out: list[str],
) -> list[dict[str, Any]]:
    if not segments:
        return []

    align_cache: dict[str, tuple[Any, dict[str, Any]] | None] = {}

    def get_aligner(lang: str) -> tuple[Any, dict[str, Any]] | None:
        if lang in align_cache:
            return align_cache[lang]
        try:
            loaded = load_align_model(lang, device)
            align_cache[lang] = loaded
            return loaded
        except Exception as exc:  # pragma: no cover - runtime model availability
            warnings_out.append(f"Aligner unavailable for '{lang}': {exc}")
            align_cache[lang] = None
            return None

    # Group contiguous segments sharing the same target alignment language.
    groups: list[tuple[str, list[dict[str, Any]]]] = []
    for seg in segments:
        seg_lang = str(seg.get("language") or default_lang)
        target_lang = pick_align_language(str(seg.get("text") or ""), seg_lang, mode)
        if groups and groups[-1][0] == target_lang:
            groups[-1][1].append(seg)
        else:
            groups.append((target_lang, [seg]))

    aligned_all: list[dict[str, Any]] = []
    total_groups = max(1, len(groups))
    for g_idx, (target_lang, batch) in enumerate(groups):
        emit_progress(
            "align",
            f"Aligning word timestamps ({target_lang.upper()}, {g_idx + 1}/{total_groups})…",
            0.82 + 0.14 * (g_idx / total_groups),
        )
        loaded = get_aligner(target_lang)
        if loaded is None and target_lang != default_lang and default_lang in ("hi", "en"):
            loaded = get_aligner(default_lang)
        if loaded is None:
            aligned_all.extend(batch)
            continue
        align_model, align_metadata = loaded
        try:
            aligned = align(
                batch,
                align_model,
                align_metadata,
                audio,
                device,
                interpolate_method="nearest",
                return_char_alignments=False,
                print_progress=False,
            )
            aligned_all.extend(aligned.get("segments") or batch)
        except Exception as exc:  # pragma: no cover - defensive fallback
            warnings_out.append(f"Alignment skipped for '{target_lang}' batch: {exc}")
            aligned_all.extend(batch)

    align_cache.clear()
    gc.collect()
    if device == "cuda":
        torch.cuda.empty_cache()
    return aligned_all


# ---------------------------------------------------------------------------
# Oversized-word rescue
#
# Whisper sometimes skips speech it judges repetitive (a retake said again
# straight away) and the word timing then stretches one word across the
# skipped audio: "आप" lasting 10 s. That speech is invisible to the editor, so
# it can't be cut or flagged. Each oversized word is re-transcribed on its own
# audio slice, where nothing precedes it to "repeat", and replaced by what is
# found there.
# ---------------------------------------------------------------------------

RESCUE_MIN_S = 3.0
RESCUE_MAX_SPANS = 40
RESCUE_MAX_TOTAL_S = 240.0
# A phrase said this many times back to back in one slice is a decoder loop,
# not retakes: real retakes vary, and stop after two or three.
SLICE_LOOP_REPEATS = 4


def expected_word_seconds(text: str) -> float:
    letters = sum(1 for ch in unicodedata.normalize("NFC", text) if ch.isalpha())
    return 1.0 + 0.12 * max(1, letters)


def find_oversized_words(
    segments: list[dict[str, Any]],
    skip: set[tuple[str, float, float]] | None = None,
    max_spans: int = RESCUE_MAX_SPANS,
    max_total_s: float = RESCUE_MAX_TOTAL_S,
) -> list[tuple[int, int]]:
    found: list[tuple[int, int, float]] = []
    for si, seg in enumerate(segments):
        for wi, w in enumerate(seg.get("words") or []):
            try:
                dur = float(w["end"]) - float(w["start"])
            except (KeyError, TypeError, ValueError):
                continue
            if skip and word_key(w) in skip:
                continue
            limit = max(RESCUE_MIN_S, expected_word_seconds(str(w.get("word") or "")) + 1.5)
            if dur > limit:
                found.append((si, wi, dur))
    found.sort(key=lambda x: -x[2])
    picked: list[tuple[int, int]] = []
    total = 0.0
    for si, wi, dur in found:
        if len(picked) >= max_spans or total + dur > max_total_s:
            break
        picked.append((si, wi))
        total += dur
    return sorted(picked)


def word_key(w: dict[str, Any]) -> tuple[str, float, float]:
    return (str(w.get("word") or ""), round(float(w["start"]), 3), round(float(w["end"]), 3))


def char_script(ch: str) -> str | None:
    """Unicode script of a letter, by its name's first word (DEVANAGARI, LATIN, HANGUL…)."""
    if not ch.isalpha():
        return None
    try:
        name = unicodedata.name(ch)
    except ValueError:
        return "UNKNOWN"
    if name.startswith("CJK"):
        return "CJK"
    return name.split(" ")[0]


def transcript_scripts(segments: list[dict[str, Any]]) -> set[str]:
    """Scripts a re-check may produce: those already in the transcript, plus
    Latin (English words in code-mixed speech)."""
    scripts: set[str] = {"LATIN"}
    for seg in segments:
        for w in seg.get("words") or []:
            for ch in str(w.get("word") or ""):
                sc = char_script(ch)
                if sc:
                    scripts.add(sc)
    return scripts


def _plain_tokens(text: str) -> list[str]:
    return [t for t in re.split(r"[\s.,!?।॥…'\"“”‘’()\-]+", unicodedata.normalize("NFC", text)) if t]


def slice_output_problem(
    found: list[tuple[str, float, float, Any]],
    allowed_scripts: set[str],
    prompt: str | None,
) -> str | None:
    """Why a re-transcribed slice can't be trusted, or None when it looks like speech.

    Two failure modes seen on real clips (IMG_9723): with nothing before it but
    the initial prompt, Whisper echoes the prompt ("आज हम बात करेंगे।", the
    last word stretched over the whole slice), and a hallucinating decoder
    emits other scripts ("Besch기") or dotted runs ("युद्धि.......").
    """
    texts = [unicodedata.normalize("NFC", str(t or "")).strip() for t, *_ in found]
    texts = [t for t in texts if t]
    if not texts:
        return "empty"
    for t in texts:
        if "\ufffd" in t or re.search(r"[.…]{3,}", t):
            return "garbled"
        for ch in t:
            sc = char_script(ch)
            if sc and allowed_scripts and sc not in allowed_scripts:
                return f"unexpected {sc.lower()} text"
    # Decoder loop: the same phrase over and over, words a few ms long
    # ("आपको बात करते हैं, आपको बात करते हैं, …" at 20 ms a word).
    norm = [" ".join(_plain_tokens(t)) for t in texts]
    for n in range(1, 7):
        for i in range(0, len(norm) - n * SLICE_LOOP_REPEATS + 1):
            gram = norm[i : i + n]
            if all(norm[i + k * n : i + (k + 1) * n] == gram for k in range(1, SLICE_LOOP_REPEATS)):
                return "repetition loop"
    durs = [float(e) - float(s) for _t, s, e, *_ in found if str(_t or "").strip()]
    if len(durs) >= 4 and sum(1 for d in durs if d <= 0.04) >= 0.4 * len(durs):
        return "degenerate word timings"
    if prompt:
        prompt_toks = set(_plain_tokens(prompt))
        toks = [tok for t in texts for tok in _plain_tokens(t)]
        if len(toks) >= 2 and sum(1 for tok in toks if tok in prompt_toks) >= 0.6 * len(toks):
            return "echoed the prompt"
    return None


def rescue_oversized_words(
    segments: list[dict[str, Any]],
    audio: np.ndarray,
    transcribe_slice: Any,
    warnings_out: list[str],
    fallback_slice: Any = None,
    prompt: str | None = None,
    max_passes: int = 2,
    attempted: set[tuple[str, float, float]] | None = None,
    budget: dict[str, float] | None = None,
    allowed_scripts: set[str] | None = None,
    announce: bool = True,
) -> list[dict[str, Any]]:
    """Replace oversized words with the words re-transcribed from their audio.

    Run once over a whole transcript, or segment by segment while decoding
    streams (see rescue_segment_inline): then `attempted` and `budget`
    ({"spans", "seconds"} left, shared by every call) carry over between
    calls so the same RESCUE_MAX_SPANS / RESCUE_MAX_TOTAL_S limits hold for
    the whole file.

    `transcribe_slice(samples)` returns [(text, start, end, prob)] relative to
    the slice. When its output looks untrustworthy (`slice_output_problem`),
    `fallback_slice` (e.g. the same model without the initial prompt) is tried.
    Never drops the original word unless a usable slice yields at least two
    words; never changes any other word. A spliced-in word that is itself still
    oversized gets one more pass (`max_passes`).
    """
    if allowed_scripts is None:
        allowed_scripts = transcript_scripts(segments)
    if attempted is None:
        attempted = set()
    rescued_spans = 0
    for pass_idx in range(max(1, max_passes)):
        if budget is not None:
            targets = find_oversized_words(
                segments, attempted, int(budget["spans"]), float(budget["seconds"])
            )
        else:
            targets = find_oversized_words(segments, attempted)
        if not targets:
            break
        if budget is not None:
            budget["spans"] -= len(targets)
            budget["seconds"] -= sum(
                float(segments[si]["words"][wi]["end"]) - float(segments[si]["words"][wi]["start"])
                for si, wi in targets
            )
        if pass_idx == 0 and announce:
            emit_progress("align", f"Re-checking {len(targets)} long word(s) for missed speech…", 0.95)
        rescued_spans += _rescue_pass(
            segments, audio, targets, transcribe_slice, fallback_slice, prompt,
            allowed_scripts, attempted, warnings_out,
        )
    if budget is not None:
        budget["rescued"] = budget.get("rescued", 0) + rescued_spans
    elif rescued_spans:
        warnings_out.append(rescue_summary_warning(rescued_spans))
    return segments


def rescue_summary_warning(rescued_spans: int) -> str:
    return f"Recovered speech hidden in {rescued_spans} over-long word(s); review those spans."


# Scripts a language mode is written in, so a segment re-checked before the
# rest of the transcript exists still accepts them (see rescue_segment_inline).
MODE_SCRIPTS: dict[str, set[str]] = {
    "hinglish": {"DEVANAGARI"},
    "hi": {"DEVANAGARI"},
    "mr": {"DEVANAGARI"},
    "ur": {"ARABIC"},
}


def new_inline_rescue_state() -> dict[str, Any]:
    return {
        "attempted": set(),
        "budget": {"spans": RESCUE_MAX_SPANS, "seconds": RESCUE_MAX_TOTAL_S, "rescued": 0},
        "scripts": {"LATIN"},
    }


def rescue_segment_inline(
    seg: dict[str, Any],
    audio: np.ndarray,
    transcribe_slice: Any,
    fallback_slice: Any,
    prompt: str | None,
    mode: str,
    state: dict[str, Any],
    warnings_out: list[str],
) -> dict[str, Any]:
    """Re-check one just-decoded segment's oversized words before it is shown.

    Same checks as the whole-file pass, with limits shared through `state`
    (from new_inline_rescue_state). Allowed scripts are those seen so far,
    this segment's, and the mode's own, since later segments don't exist yet.
    """
    state["scripts"] |= transcript_scripts([seg]) | MODE_SCRIPTS.get(mode, set())
    if not find_oversized_words([seg], state["attempted"]):
        return seg
    rescue_oversized_words(
        [seg],
        audio,
        transcribe_slice,
        warnings_out,
        fallback_slice=fallback_slice,
        prompt=prompt,
        attempted=state["attempted"],
        budget=state["budget"],
        allowed_scripts=set(state["scripts"]),
        announce=False,
    )
    return seg


def _rescue_pass(
    segments: list[dict[str, Any]],
    audio: np.ndarray,
    targets: list[tuple[int, int]],
    transcribe_slice: Any,
    fallback_slice: Any,
    prompt: str | None,
    allowed_scripts: set[str],
    attempted: set[tuple[str, float, float]],
    warnings_out: list[str],
) -> int:
    pad = 0.15
    rescued_spans = 0
    by_seg: dict[int, set[int]] = {}
    for si, wi in targets:
        by_seg.setdefault(si, set()).add(wi)
    for si, wis in by_seg.items():
        seg = segments[si]
        old_words = seg.get("words") or []
        new_words: list[dict[str, Any]] = []
        for wi, w in enumerate(old_words):
            if wi not in wis:
                new_words.append(w)
                continue
            attempted.add(word_key(w))
            start = float(w["start"])
            end = float(w["end"])
            a = max(0, int((start - pad) * SAMPLE_RATE))
            b = min(len(audio), int((end + pad) * SAMPLE_RATE))
            offset = a / SAMPLE_RATE
            found: list[tuple[str, float, float, Any]] | None = None
            for attempt, fn in enumerate((transcribe_slice, fallback_slice)):
                if fn is None:
                    continue
                try:
                    out = fn(audio[a:b])
                except Exception as exc:  # keep the original word on any failure
                    warnings_out.append(f"Long-word re-check failed at {start:.2f}s: {exc}")
                    continue
                problem = slice_output_problem(out, allowed_scripts, prompt if attempt == 0 else None)
                if problem is None:
                    found = out
                    break
            if not found:
                new_words.append(w)
                continue
            words_in: list[dict[str, Any]] = []
            prev_end = start
            for text, ws, we, prob in found:
                text = unicodedata.normalize("NFC", str(text or "").replace("\ufffd", "").strip())
                if not text:
                    continue
                ws_abs = round(max(prev_end, start, offset + float(ws)), 3)
                we_abs = round(min(end, offset + float(we)), 3)
                mid = (offset + float(ws) + offset + float(we)) / 2
                # The slice is padded, so it can repeat the neighbouring words:
                # only words centred inside the oversized word replace it.
                if mid < start or mid > end or ws_abs >= end:
                    continue
                entry: dict[str, Any] = {
                    "word": text,
                    "start": ws_abs,
                    "end": max(we_abs, round(ws_abs + 0.02, 3)),
                }
                if isinstance(prob, (int, float)):
                    entry["score"] = round(float(prob), 4)
                words_in.append(entry)
                prev_end = entry["end"]
            # A last word running well past the span is the next word, which
            # is already in the transcript ("…transcript करेंगे। | करेगा।").
            if words_in and found:
                raw_end = offset + float(found[-1][2])
                if raw_end > end + 0.15 and words_in[-1]["word"] == unicodedata.normalize(
                    "NFC", str(found[-1][0] or "").replace("\ufffd", "").strip()
                ):
                    words_in.pop()
            if len(words_in) >= 2:
                new_words.extend(words_in)
                rescued_spans += 1
            else:
                new_words.append(w)
        seg["words"] = new_words
        seg["text"] = " ".join(str(x.get("word") or "") for x in new_words).strip()
    return rescued_spans


def make_slice_transcriber(
    model: Any,
    language: str | None,
    initial_prompt: str | None,
    beam_size: int,
) -> Any:
    def transcribe_slice(samples: np.ndarray) -> list[tuple[str, float, float, float | None]]:
        segs, _info = model.transcribe(
            samples.astype(np.float32),
            language=language,
            task="transcribe",
            beam_size=beam_size,
            word_timestamps=True,
            vad_filter=False,
            condition_on_previous_text=False,
            initial_prompt=initial_prompt,
            # One deterministic decode: the temperature fallback is what turns a
            # hard slice into minutes of sampling and foreign-script garbage.
            temperature=0.0,
        )
        out: list[tuple[str, float, float, float | None]] = []
        for seg in segs:
            for w in getattr(seg, "words", None) or []:
                out.append(
                    (
                        getattr(w, "word", ""),
                        float(getattr(w, "start", 0.0)),
                        float(getattr(w, "end", 0.0)),
                        getattr(w, "probability", None),
                    )
                )
        return out

    return transcribe_slice


def _ct2_mps_usable() -> bool:
    """True on Apple Silicon when CTranslate2 ships its Metal (MPS) backend.

    CTranslate2 >= 4.7 on macOS arm64 runs Whisper on the Apple GPU; older
    builds, Intel Macs, Windows and Linux report no "mps" device and stay on
    their usual path. HOTSCRIPT_WHISPER_MPS=0 opts out.
    """
    if os.environ.get("HOTSCRIPT_WHISPER_MPS", "1") == "0":
        return False
    if sys.platform != "darwin" or platform.machine() != "arm64":
        return False
    try:
        return "float16" in ctranslate2.get_supported_compute_types("mps")
    except Exception:
        return False


def resolve_fw_device(requested: str, asr_device: str) -> str:
    """faster-whisper device: the Apple GPU when asked for ("auto", "mps") and usable."""
    if asr_device == "cpu" and requested in ("auto", "mps") and _ct2_mps_usable():
        return "mps"
    return asr_device


# Batched decoding (HOTSCRIPT_WHISPER_BATCHED=1) sends several VAD chunks
# through the model at once: 2-3x faster again, but on real Hinglish clips it
# dropped some back-to-back retakes that sequential decoding keeps (IMG_9843),
# and duplicate-take cutting depends on those. So it is opt-in. Chunks must
# stay short: at 30 s the batched decoder dropped whole stretches of speech.
FW_BATCH_CHUNK_S = int(os.environ.get("HOTSCRIPT_WHISPER_CHUNK_S", "10"))
FW_BATCH_SIZE = {"cuda": 16, "mps": 8, "cpu": 8}


def run_faster_whisper_pipeline(
    input_file: str,
    model_name: str,
    mode: str,
    asr_device: str,
    beam_size: int,
    cpu_threads: int,
    warnings_out: list[str],
) -> tuple[list[dict[str, Any]], str, list[list[float]], str]:
    """Cross-platform faster-whisper transcription with word timestamps + VAD.

    Runs on CUDA, the Apple GPU (MPS) or the CPU. Any failure on a GPU, while
    loading or mid-decode, falls back to a fresh CPU pass.
    """
    whisper_lang = resolve_mode_language(mode)
    initial_prompt = PROMPTS.get(mode)
    cpu_beam = int(os.environ.get("HOTSCRIPT_WHISPERX_CPU_BEAM_SIZE", "1"))
    batched = os.environ.get("HOTSCRIPT_WHISPER_BATCHED", "0") == "1"

    def load_fw(target_dev: str) -> WhisperModel:
        compute_candidates = {
            "cuda": ["float16", "int8_float16"],
            "mps": ["float16", "float32"],
        }.get(target_dev, ["int8", "float32"])
        last_exc: Exception | None = None
        for ct in compute_candidates:
            for cached_only in (True, False):
                try:
                    return WhisperModel(
                        model_name,
                        device=target_dev,
                        compute_type=ct,
                        cpu_threads=cpu_threads,
                        local_files_only=cached_only,
                    )
                except Exception as exc:
                    last_exc = exc
        raise last_exc or RuntimeError(f"Unable to load faster-whisper model on {target_dev}")

    def dev_label(dev: str) -> str:
        if dev == "mps":
            return "Apple GPU"
        if dev == "cpu" and sys.platform == "darwin" and platform.machine() == "arm64":
            return "Apple Silicon CPU"
        return dev.upper()

    def decode_beam(dev: str) -> int:
        # The Apple GPU is closer to a fast CPU than to CUDA: keep greedy decoding.
        return max(1, min(beam_size, cpu_beam)) if dev in ("cpu", "mps") else max(1, beam_size)

    def run_pass(
        fw_model: WhisperModel, dev: str
    ) -> tuple[list[dict[str, Any]], list[list[float]], str]:
        eff_beam = decode_beam(dev)
        common: dict[str, Any] = {
            "task": "transcribe",
            "beam_size": eff_beam,
            "word_timestamps": True,
            "vad_filter": True,
            "condition_on_previous_text": False,
        }
        if batched:
            from faster_whisper import BatchedInferencePipeline

            pipeline = BatchedInferencePipeline(model=fw_model)

            def transcribe(lang: str | None, prompt: str | None) -> Any:
                return pipeline.transcribe(
                    input_file,
                    language=lang,
                    initial_prompt=prompt,
                    batch_size=FW_BATCH_SIZE.get(dev, 8),
                    chunk_length=FW_BATCH_CHUNK_S,
                    **common,
                )

        else:
            extra: dict[str, Any] = (
                {
                    "best_of": 1,
                    "temperature": (0.0, 0.2),
                    "vad_parameters": {"max_speech_duration_s": 15},
                }
                if dev in ("cpu", "mps")
                else {}
            )

            def transcribe(lang: str | None, prompt: str | None) -> Any:
                return fw_model.transcribe(
                    input_file, language=lang, initial_prompt=prompt, **common, **extra
                )

        emit_progress("transcribe", "Transcribing speech with word timestamps…", 0.22)
        raw_segments, info = transcribe(whisper_lang, initial_prompt)

        reported_lang = str(getattr(info, "language", None) or whisper_lang or "auto")
        if mode == "auto" and reported_lang == "ur":
            top_prob = float(getattr(info, "language_probability", 1.0) or 0.0)
            lang_probs = dict(getattr(info, "all_language_probs", None) or [])
            hi_prob = float(lang_probs.get("hi", 0.0) or 0.0)
            if hi_prob >= 0.12 or top_prob < 0.85:
                raw_segments, info = transcribe("hi", PROMPTS.get("hinglish"))
                reported_lang = "hi"
        total_duration = float(getattr(info, "duration", 0.0) or 0.0)

        segments_out: list[dict[str, Any]] = []
        speech_segments: list[list[float]] = []
        partial = ""

        # Long-word re-check, one segment at a time as decoding streams, so
        # the live preview already holds the recovered retakes and nothing is
        # left to do when decoding ends. Fresh state per pass: a GPU-to-CPU
        # restart re-checks from the start.
        rescue_state = new_inline_rescue_state() if rescue_enabled else None
        slice_lang = whisper_lang or (reported_lang if reported_lang != "auto" else None)
        # Full beam even where the main pass is greedy: on IMG_9843 a greedy
        # re-check recovered far fewer retakes (436 vs 521 words on CPU). On the
        # Apple GPU the full beam costs only ~30 s more.
        slice_beam = max(1, beam_size)
        main_slice = make_slice_transcriber(fw_model, slice_lang, initial_prompt, slice_beam)
        bare_slice = make_slice_transcriber(fw_model, slice_lang, None, slice_beam)

        for seg in raw_segments:
            seg_start = round(float(seg.start), 3)
            seg_end = round(float(seg.end), 3)
            seg_text = unicodedata.normalize("NFC", (seg.text or "").strip())
            if seg_end > seg_start:
                speech_segments.append([seg_start, seg_end])

            words_list: list[dict[str, Any]] = []
            for w in getattr(seg, "words", None) or []:
                w_text = unicodedata.normalize(
                    "NFC", (getattr(w, "word", "") or "").replace("�", "").strip()
                )
                if not w_text:
                    continue
                w_start = round(float(getattr(w, "start", seg_start)), 3)
                w_end = round(float(getattr(w, "end", max(w_start + 0.02, seg_end))), 3)
                entry: dict[str, Any] = {
                    "word": w_text,
                    "start": w_start,
                    "end": max(w_end, round(w_start + 0.02, 3)),
                }
                prob = getattr(w, "probability", None)
                if isinstance(prob, (int, float)):
                    entry["score"] = round(float(prob), 4)
                words_list.append(entry)

            seg_entry = {
                "start": seg_start,
                "end": max(seg_end, round(seg_start + 0.02, 3)),
                "text": seg_text,
                "language": reported_lang,
                "words": words_list,
            }
            if rescue_state is not None and find_oversized_words([seg_entry], rescue_state["attempted"]):
                try:
                    rescue_segment_inline(
                        seg_entry,
                        rescue_audio(),
                        main_slice,
                        bare_slice,
                        initial_prompt,
                        mode,
                        rescue_state,
                        warnings_out,
                    )
                except Exception as exc:
                    warnings_out.append(f"Long-word re-check skipped at {seg_start:.2f}s: {exc}")
                seg_entry["text"] = unicodedata.normalize("NFC", seg_entry["text"])
            segments_out.append(seg_entry)

            shown_text = seg_entry["text"]
            if shown_text:
                partial = f"{partial} {shown_text}".strip() if partial else shown_text
                if len(partial) > 360:
                    partial = "…" + partial[-350:]
            frac = min(1.0, seg_end / total_duration) if total_duration > 0 else 0.5
            emit_progress(
                "transcribe",
                f"Transcribing speech ({len(segments_out)} segments)…",
                0.22 + 0.72 * frac,
                partial or None,
                segment=seg_entry,
            )
        if rescue_state is not None and rescue_state["budget"]["rescued"]:
            warnings_out.append(rescue_summary_warning(int(rescue_state["budget"]["rescued"])))
        return segments_out, speech_segments, reported_lang

    rescue_enabled = os.environ.get("HOTSCRIPT_RESCUE_LONG_WORDS", "1") != "0"
    decoded_audio: list[np.ndarray] = []

    def rescue_audio() -> np.ndarray:
        """The whole file at 16 kHz, decoded once and only if a word needs a re-check."""
        if not decoded_audio:
            from faster_whisper.audio import decode_audio

            decoded_audio.append(decode_audio(input_file, sampling_rate=SAMPLE_RATE))
        return decoded_audio[0]

    emit_progress(
        "loading", f"Loading Faster-Whisper {model_name} ({dev_label(asr_device)})…", 0.10
    )
    active_dev = asr_device
    fw_model: WhisperModel | None = None
    try:
        fw_model = load_fw(asr_device)
        segments_out, speech_segments, reported_lang = run_pass(fw_model, asr_device)
    except Exception as gpu_exc:
        if asr_device == "cpu":
            raise
        label = "CUDA" if asr_device == "cuda" else "Apple GPU"
        warnings_out.append(f"{label} execution fell back to CPU: {gpu_exc}")
        fw_model = None
        gc.collect()
        active_dev = "cpu"
        emit_progress(
            "loading",
            f"Retrying Faster-Whisper {model_name} on CPU…",
            0.14,
            reset_segments=True,
        )
        fw_model = load_fw("cpu")
        segments_out, speech_segments, reported_lang = run_pass(fw_model, "cpu")

    del fw_model
    gc.collect()
    return normalize_segments_nfc(segments_out), reported_lang, speech_segments, active_dev


def try_indic_engine(
    args: argparse.Namespace, mode: str, task: str, warnings_out: list[str]
) -> dict[str, Any] | None:
    """IndicConformer for native-script Indian languages; None means use Whisper."""
    fallback = "" if mode in INDIC_ONLY_MODES else " Whisper was used instead, so accuracy is lower."
    try:
        import indic_engine  # sibling module in scripts/
    except Exception as exc:  # pragma: no cover - packaging problem
        warnings_out.append(f"Indian-language engine missing ({exc}).{fallback}")
        return None
    if not indic_engine.indic_engine_available():
        warnings_out.append(
            "The Indian-language engine (onnx-asr) is not installed in this Python environment."
            f"{fallback} Re-run transcription setup to install it."
        )
        return None
    try:
        from faster_whisper.audio import decode_audio

        audio = decode_audio(args.input_file, sampling_rate=SAMPLE_RATE)
        started = _utc_now()
        t0 = time.perf_counter()
        segments, speech_segments, model_id = indic_engine.run_indic_pipeline(
            audio,
            mode,
            lambda stage, msg, value=None, partial=None: emit_progress(stage, msg, value, partial),
            warnings_out,
        )
    except Exception as exc:
        warnings_out.append(f"Indian-language engine failed ({exc}).{fallback}")
        return None
    completed = _utc_now()
    ms = round((time.perf_counter() - t0) * 1000)
    word_count = sum(len(seg.get("words") or []) for seg in segments)
    emit_progress("done", "Finalizing transcript…", 0.96)
    return {
        "engine": "indicconformer",
        "mode": mode,
        "task": task,
        "language": mode,
        "device": "cpu",
        "model": model_id,
        "segments": normalize_segments_nfc(segments),
        "speech_segments": speech_segments,
        "warnings": warnings_out,
        "stage_timings": {
            "speech_recognition": {
                "startedAt": started,
                "completedAt": completed,
                "durationMs": ms,
                "status": "ok",
                "detail": f"indicconformer segments={len(segments)} words={word_count}",
            },
            "word_alignment": {
                "startedAt": completed,
                "completedAt": completed,
                "durationMs": 0,
                "status": "ok",
                "detail": f"CTC token timestamps words={word_count}",
            },
        },
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="HotScript local WhisperX / faster-whisper runner")
    parser.add_argument("input_file", help="Path to WAV audio file")
    parser.add_argument("--output-json", required=True, help="Output JSON file path")
    parser.add_argument(
        "--engine",
        default="auto",
        choices=["auto", "whisperx", "faster-whisper"],
        help="Local Python engine to execute",
    )
    parser.add_argument("--mode", default="hinglish", help="Language mode (hinglish, hi, en, auto, ...)")
    parser.add_argument("--model", default="large-v3", help="Whisper model name")
    parser.add_argument("--device", default="auto", choices=["auto", "cuda", "cpu", "mps"])
    parser.add_argument("--batch-size", type=int, default=8)
    parser.add_argument("--beam-size", type=int, default=5)
    parser.add_argument("--emit-progress", action="store_true")
    args = parser.parse_args()

    global PROGRESS_ENABLED
    PROGRESS_ENABLED = bool(args.emit_progress)

    mode = (args.mode or "hinglish").strip().lower()
    asr_device, torch_device = resolve_devices(args.device)
    cpu_threads = min(12, max(4, os.cpu_count() or 4))
    whisper_lang = resolve_mode_language(mode)
    initial_prompt = PROMPTS.get(mode)
    warnings_out: list[str] = []
    task = "transcribe"

    selected_engine = args.engine
    if selected_engine == "auto":
        selected_engine = "whisperx" if (HAS_WHISPERX and torch is not None) else "faster-whisper"
    elif selected_engine == "whisperx" and not (HAS_WHISPERX and torch is not None):
        warnings_out.append(
            "WhisperX package is not installed in this Python environment; using faster-whisper."
        )
        selected_engine = "faster-whisper"

    if mode in NATIVE_INDIC_MODES and (
        mode in INDIC_ONLY_MODES or os.environ.get("HOTSCRIPT_INDIC_ENGINE", "indicconformer") != "whisper"
    ):
        payload = try_indic_engine(args, mode, task, warnings_out)
        if payload is not None:
            os.makedirs(os.path.dirname(os.path.abspath(args.output_json)), exist_ok=True)
            with open(args.output_json, "w", encoding="utf-8") as fh:
                json.dump(payload, fh, ensure_ascii=False)
            return 0
        if mode in INDIC_ONLY_MODES:
            reason = warnings_out[-1] if warnings_out else "Unknown error."
            hint = (
                ""
                if "not installed" in reason
                else " If this is the first time, check the internet connection: the model is downloaded once."
            )
            print(
                f"This language can only be transcribed with the Indian-language engine "
                f"(IndicConformer), and it could not run. {reason}{hint}",
                file=sys.stderr,
            )
            return 3

    if selected_engine == "faster-whisper":
        rec_started = _utc_now()
        rec_t0 = time.perf_counter()
        aligned_segments, reported_lang, speech_segments, active_asr_device = (
            run_faster_whisper_pipeline(
                input_file=args.input_file,
                model_name=args.model,
                mode=mode,
                asr_device=resolve_fw_device(args.device, asr_device),
                beam_size=args.beam_size,
                cpu_threads=cpu_threads,
                warnings_out=warnings_out,
            )
        )
        rec_completed = _utc_now()
        rec_ms = round((time.perf_counter() - rec_t0) * 1000)
        word_count = sum(len(seg.get("words") or []) for seg in aligned_segments)
        emit_progress("done", "Finalizing transcript…", 0.96)
        payload = {
            "engine": "faster-whisper",
            "mode": mode,
            "task": task,
            "language": reported_lang,
            "device": active_asr_device,
            "model": args.model,
            "segments": aligned_segments,
            "speech_segments": speech_segments,
            "warnings": warnings_out,
            "stage_timings": {
                "speech_recognition": {
                    "startedAt": rec_started,
                    "completedAt": rec_completed,
                    "durationMs": rec_ms,
                    "status": "ok",
                    "detail": f"segments={len(aligned_segments)} words={word_count}",
                },
                "word_alignment": {
                    "startedAt": rec_completed,
                    "completedAt": rec_completed,
                    "durationMs": 0,
                    "status": "ok",
                    "detail": f"inline faster-whisper word_timestamps words={word_count}",
                },
            },
        }
        os.makedirs(os.path.dirname(os.path.abspath(args.output_json)), exist_ok=True)
        with open(args.output_json, "w", encoding="utf-8") as fh:
            json.dump(payload, fh, ensure_ascii=False)
        return 0

    emit_progress(
        "loading",
        f"Loading WhisperX {args.model} ({asr_device.upper()})…",
        0.08,
    )

    def init_whisper_ct2(target_dev: str) -> tuple[WhisperModel, str]:
        compute_candidates = (
            ["float16", "int8_float16"] if target_dev == "cuda" else ["int8"]
        )
        last_exc: Exception | None = None
        for ct in compute_candidates:
            for cached_only in (True, False):
                try:
                    m = WhisperModel(
                        args.model,
                        device=target_dev,
                        compute_type=ct,
                        cpu_threads=cpu_threads,
                        local_files_only=cached_only,
                    )
                    return m, target_dev
                except Exception as exc:
                    last_exc = exc
        raise last_exc or RuntimeError(f"Unable to load WhisperModel on {target_dev}")

    emit_progress("audio", "Preparing extracted audio for VAD…", 0.14)
    audio = load_audio(args.input_file)

    def run_asr_pass(target_dev: str) -> tuple[list[dict[str, Any]], str, list[list[float]]]:
        ct2_model, active_dev = init_whisper_ct2(target_dev)
        batch_sz = (
            max(1, min(args.batch_size, 4))
            if active_dev == "cpu"
            else max(1, args.batch_size)
        )
        cpu_beam = int(os.environ.get("HOTSCRIPT_WHISPERX_CPU_BEAM_SIZE", "1"))
        eff_beam = (
            max(1, min(args.beam_size, cpu_beam))
            if active_dev == "cpu"
            else max(1, args.beam_size)
        )
        asr_opts = {
            "beam_size": eff_beam,
            "condition_on_previous_text": False,
            "initial_prompt": initial_prompt,
        }
        p_model = load_model(
            args.model,
            device=torch_device,
            language=whisper_lang,
            asr_options=asr_opts,
            model=ct2_model,
            task="transcribe",
            threads=cpu_threads,
        )
        p_state: dict[str, Any] = {
            "done_segments": 0,
            "total_segments": 1,
            "partial": "",
        }
        install_utf8_safe_decoder(p_model.model, warnings_out, p_state)

        vad_rec: RecordingVad | None = None
        if isinstance(p_model.vad_model, Vad):
            vad_params = getattr(p_model, "_vad_params", {}) or {}
            vad_rec = RecordingVad(
                p_model.vad_model,
                onset=float(vad_params.get("vad_onset", 0.500)),
                offset=float(vad_params.get("vad_offset", 0.363)),
                progress_state=p_state,
            )
            p_model.vad_model = vad_rec

        if whisper_lang is None:
            segs = transcribe_auto_per_segment(p_model, audio, chunk_size=30)
            detected_langs = [s.get("language") for s in segs if s.get("language")]
            rep_lang = detected_langs[0] if detected_langs else "auto"
        else:
            raw_res = p_model.transcribe(
                audio,
                batch_size=batch_sz,
                chunk_size=30,
                language=whisper_lang,
                task="transcribe",
                print_progress=False,
                verbose=False,
            )
            segs = raw_res.get("segments") or []
            for seg in segs:
                seg.setdefault("language", whisper_lang)
            rep_lang = raw_res.get("language") or whisper_lang

        speech_segs = vad_rec.speech_segments if vad_rec else []
        del p_model
        del ct2_model
        gc.collect()
        return segs, rep_lang, speech_segs

    task = "transcribe"
    active_asr_device = asr_device
    rec_started = _utc_now()
    rec_t0 = time.perf_counter()
    try:
        segments, reported_lang, speech_segments = run_asr_pass(asr_device)
    except Exception as cuda_exc:
        if asr_device == "cuda":
            warnings_out.append(f"CUDA execution fell back to CPU: {cuda_exc}")
            active_asr_device = "cpu"
            emit_progress("loading", f"Retrying WhisperX {args.model} on CPU…", 0.12)
            segments, reported_lang, speech_segments = run_asr_pass("cpu")
        else:
            raise
    rec_completed = _utc_now()
    rec_ms = round((time.perf_counter() - rec_t0) * 1000)

    if torch is not None and torch_device == "cuda":
        torch.cuda.empty_cache()

    align_started = _utc_now()
    align_t0 = time.perf_counter()
    aligned_segments = normalize_segments_nfc(
        align_segments_by_language(
            segments=segments,
            audio=audio,
            device=torch_device,
            mode=mode,
            default_lang=whisper_lang or "hi",
            warnings_out=warnings_out,
        )
    )
    if os.environ.get("HOTSCRIPT_RESCUE_LONG_WORDS", "1") != "0" and find_oversized_words(aligned_segments):
        try:
            rescue_model, _ = init_whisper_ct2(active_asr_device)
            # Slices are short, so the full beam is affordable even on CPU; the
            # greedy first pass is what collapsed this speech in the first place.
            rescue_beam = max(1, args.beam_size)
            slice_lang = whisper_lang or (reported_lang if reported_lang not in ("auto", None) else None)
            aligned_segments = normalize_segments_nfc(
                rescue_oversized_words(
                    aligned_segments,
                    audio,
                    make_slice_transcriber(rescue_model, slice_lang, initial_prompt, rescue_beam),
                    warnings_out,
                    fallback_slice=make_slice_transcriber(rescue_model, slice_lang, None, rescue_beam),
                    prompt=initial_prompt,
                )
            )
            del rescue_model
            gc.collect()
        except Exception as exc:
            warnings_out.append(f"Long-word re-check skipped: {exc}")
    align_completed = _utc_now()
    align_ms = round((time.perf_counter() - align_t0) * 1000)

    emit_progress("done", "Finalizing transcript & alignment…", 0.96)

    payload = {
        "engine": "whisperx",
        "mode": mode,
        "task": task,
        "language": reported_lang,
        "device": active_asr_device,
        "model": args.model,
        "segments": aligned_segments,
        "speech_segments": speech_segments,
        "warnings": warnings_out,
        "stage_timings": {
            "speech_recognition": {
                "startedAt": rec_started,
                "completedAt": rec_completed,
                "durationMs": rec_ms,
                "status": "ok",
                "detail": f"segments={len(segments)}",
            },
            "word_alignment": {
                "startedAt": align_started,
                "completedAt": align_completed,
                "durationMs": align_ms,
                "status": "ok",
                "detail": f"segments={len(aligned_segments)}",
            },
        },
    }

    os.makedirs(os.path.dirname(os.path.abspath(args.output_json)), exist_ok=True)
    with open(args.output_json, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, ensure_ascii=False)
    return 0


if __name__ == "__main__":
    sys.exit(main())
