"""IndicConformer transcription for Indian languages written in their own script.

Used by whisperx_transcribe.py for the modes in NATIVE_INDIC_MODES (bn, ta,
te, kn, ml, gu, pa, as). Output matches the faster-whisper pipeline:
segments with per-word start/end, plus speech_segments, so the TypeScript
side (buildWordsFromWhisperX) needs no changes.

Model: AI4Bharat IndicConformer-600M (MIT), CTC head, int8 ONNX exports by
OpenVoiceOS on Hugging Face (MIT, ungated). Each language downloads once on
first use (~140 MB) into the Hugging Face cache. Runtime: onnx-asr (MIT) +
onnxruntime on CPU. Word times come from the model's own CTC token times.
"""
from __future__ import annotations

import importlib.util
import os
import unicodedata
from typing import Any, Callable

import numpy as np

SAMPLE_RATE = 16000

# One ungated int8 ONNX export per language (OpenVoiceOS, MIT).
INDIC_MODEL_REPOS: dict[str, str] = {
    code: f"OpenVoiceOS/ai4bharat-indicconformer-{code}-onnx"
    for code in ("bn", "ta", "te", "kn", "ml", "gu", "pa", "as", "or")
}
INDIC_MODEL_QUANTIZATION = "int8"
INDIC_MODEL_DOWNLOAD_MB = 140

# CTC models handle any length, but memory and latency grow with it; cut long
# speech runs at their quietest point into chunks of at most this length.
MAX_CHUNK_S = 25.0
MIN_CHUNK_S = 12.0
CHUNK_PAD_S = 0.15
# Spans are merged only across short gaps: with 2-3 s silences inside one
# chunk, the int8 model drops whole stretches of speech (FLEURS bn/ta, 12 Dec).
MAX_MERGE_GAP_S = 1.0


def indic_engine_available() -> bool:
    return all(importlib.util.find_spec(m) is not None for m in ("onnx_asr", "onnxruntime"))


def model_repo_for(mode: str) -> str | None:
    override = os.environ.get(f"HOTSCRIPT_INDIC_MODEL_{mode.upper()}")
    return override or INDIC_MODEL_REPOS.get(mode)


def _speech_spans(audio: np.ndarray) -> list[tuple[float, float]]:
    """Speech regions from faster-whisper's bundled Silero VAD (no download)."""
    try:
        from faster_whisper.vad import VadOptions, get_speech_timestamps

        stamps = get_speech_timestamps(audio, VadOptions(min_silence_duration_ms=300, speech_pad_ms=150))
        spans = [(s["start"] / SAMPLE_RATE, s["end"] / SAMPLE_RATE) for s in stamps]
        if spans:
            return spans
    except Exception:
        pass
    return [(0.0, len(audio) / SAMPLE_RATE)]


def _quietest_cut(audio: np.ndarray, lo: float, hi: float) -> float:
    """Time in [lo, hi] with the lowest 50 ms energy."""
    a, b = int(lo * SAMPLE_RATE), int(hi * SAMPLE_RATE)
    seg = audio[a:b]
    win = int(0.05 * SAMPLE_RATE)
    if len(seg) <= win:
        return hi
    energy = np.convolve(seg.astype(np.float64) ** 2, np.ones(win), mode="valid")
    return lo + float(np.argmin(energy)) / SAMPLE_RATE


def plan_chunks(audio: np.ndarray, spans: list[tuple[float, float]]) -> list[tuple[float, float]]:
    """Group speech spans less than MAX_MERGE_GAP_S apart into chunks of at most MAX_CHUNK_S; split long spans at quiet points."""
    total = len(audio) / SAMPLE_RATE
    chunks: list[tuple[float, float]] = []
    cur: tuple[float, float] | None = None
    prev_end: float | None = None
    for raw_start, raw_end in spans:
        gap = raw_start - prev_end if prev_end is not None else 0.0
        prev_end = raw_end
        start, end = max(0.0, raw_start - CHUNK_PAD_S), min(total, raw_end + CHUNK_PAD_S)
        if cur and gap < MAX_MERGE_GAP_S and end - cur[0] <= MAX_CHUNK_S:
            cur = (cur[0], end)
            continue
        if cur:
            chunks.append(cur)
        cur = (start, end)
        while cur[1] - cur[0] > MAX_CHUNK_S:
            cut = _quietest_cut(audio, cur[0] + MIN_CHUNK_S, cur[0] + MAX_CHUNK_S)
            chunks.append((cur[0], cut))
            cur = (cut, cur[1])
    if cur:
        chunks.append(cur)
    return [c for c in chunks if c[1] - c[0] >= 0.2]


def tokens_to_words(
    tokens: list[str],
    starts: list[float] | None,
    ends: list[float] | None,
    offset: float,
    chunk_end: float,
) -> list[dict[str, Any]]:
    """Join sentencepiece tokens (a leading space starts a word) into timed words."""
    words: list[dict[str, Any]] = []
    for i, tok in enumerate(tokens):
        t0 = offset + (starts[i] if starts and i < len(starts) else 0.0)
        t1 = offset + (ends[i] if ends and i < len(ends) else (starts[i] if starts and i < len(starts) else 0.0))
        piece = tok.strip()
        if not piece:
            continue
        if tok.startswith(" ") or not words:
            words.append({"word": piece, "start": t0, "end": max(t1, t0)})
        else:
            words[-1]["word"] += piece
            words[-1]["end"] = max(words[-1]["end"], t1, t0)
    # A CTC token time marks its first frame; extend each word to the next
    # word's start when the model gave no end, capped so pauses stay pauses.
    for i, w in enumerate(words):
        nxt = words[i + 1]["start"] if i + 1 < len(words) else chunk_end
        if w["end"] - w["start"] < 0.04:
            w["end"] = min(nxt, w["start"] + 0.6)
        w["end"] = round(min(max(w["end"], w["start"] + 0.02), max(nxt, w["start"] + 0.02)), 3)
        w["start"] = round(w["start"], 3)
        w["word"] = unicodedata.normalize("NFC", w["word"])
    return words


def run_indic_pipeline(
    audio: np.ndarray,
    mode: str,
    progress: Callable[[str, str, float | None, str | None], None],
    warnings_out: list[str],
) -> tuple[list[dict[str, Any]], list[list[float]], str]:
    """Transcribe 16 kHz mono float32 audio. Returns (segments, speech_segments, model id)."""
    import onnx_asr  # type: ignore

    repo = model_repo_for(mode)
    if not repo:
        raise RuntimeError(f"No IndicConformer model is configured for '{mode}'.")
    progress(
        "loading",
        f"Loading IndicConformer ({mode.upper()}); the first use downloads ~{INDIC_MODEL_DOWNLOAD_MB} MB…",
        0.06,
        None,
    )
    model = onnx_asr.load_model(repo, quantization=INDIC_MODEL_QUANTIZATION).with_timestamps()

    spans = _speech_spans(audio)
    chunks = plan_chunks(audio, spans)
    total = max(1e-6, len(audio) / SAMPLE_RATE)
    segments: list[dict[str, Any]] = []
    partial = ""
    for idx, (c0, c1) in enumerate(chunks):
        wave = audio[int(c0 * SAMPLE_RATE) : int(c1 * SAMPLE_RATE)].astype(np.float32)
        result = model.recognize(wave, sample_rate=SAMPLE_RATE)
        tokens = list(getattr(result, "tokens", None) or [])
        words = tokens_to_words(
            tokens,
            getattr(result, "timestamps", None),
            getattr(result, "end_timestamps", None),
            c0,
            c1,
        )
        if not tokens and (getattr(result, "text", "") or "").strip():
            warnings_out.append("IndicConformer returned no token times; words were spread across the chunk.")
            text_words = result.text.split()
            step = (c1 - c0) / max(1, len(text_words))
            words = [
                {"word": t, "start": round(c0 + k * step, 3), "end": round(c0 + (k + 1) * step, 3)}
                for k, t in enumerate(text_words)
            ]
        if not words:
            continue
        text = unicodedata.normalize("NFC", " ".join(w["word"] for w in words))
        segments.append(
            {
                "start": words[0]["start"],
                "end": words[-1]["end"],
                "text": text,
                "language": mode,
                "words": words,
            }
        )
        partial = (f"{partial} {text}".strip())[-360:]
        progress(
            "transcribe",
            f"Transcribing speech ({idx + 1}/{len(chunks)} parts)…",
            0.22 + 0.72 * min(1.0, c1 / total),
            partial or None,
        )
    speech_segments = [[round(s, 3), round(e, 3)] for s, e in spans if e > s]
    return segments, speech_segments, repo
