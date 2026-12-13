#!/usr/bin/env python3
"""HotScript speaker detection for the desktop engine.

Runs pyannote segmentation 3.0 (ONNX, the same model the in-browser engine
uses) over a 16 kHz mono WAV in overlapping windows and writes each window's
raw powerset segments as JSON. Stitching the windows into one timeline and
labelling words happens in TypeScript (lib/diarize.ts), shared with the
browser engine.

Needs only numpy, onnxruntime and huggingface_hub, which the managed
transcription venv already has (faster-whisper / onnx-asr).
"""
from __future__ import annotations

import argparse
import json
import sys
import wave

import numpy as np

MODEL_REPO = "onnx-community/pyannote-segmentation-3.0"
MODEL_FILE = "onnx/model.onnx"
SAMPLE_RATE = 16_000


def read_wav(path: str) -> np.ndarray:
    with wave.open(path, "rb") as wf:
        channels = wf.getnchannels()
        width = wf.getsampwidth()
        rate = wf.getframerate()
        raw = wf.readframes(wf.getnframes())
    if width != 2:
        raise ValueError(f"Expected 16-bit PCM WAV, got {8 * width}-bit.")
    audio = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768.0
    if channels > 1:
        audio = audio.reshape(-1, channels).mean(axis=1)
    if rate != SAMPLE_RATE:
        # Linear resample; the app always sends 16 kHz, this is only a guard.
        n = int(round(len(audio) * SAMPLE_RATE / rate))
        audio = np.interp(np.linspace(0, len(audio) - 1, n), np.arange(len(audio)), audio).astype(np.float32)
    return audio


def windows(total: int, window_s: float, overlap_s: float) -> list[tuple[int, int]]:
    """Same spans as diarizationWindows() in lib/diarize.ts."""
    if total <= 0:
        return []
    win = max(1, round(window_s * SAMPLE_RATE))
    ov = max(0, round(overlap_s * SAMPLE_RATE))
    if total <= win:
        return [(0, total)]
    step = max(1, win - ov)
    spans = []
    start = 0
    while start < total:
        end = min(total, start + win)
        snapped = max(0, end - win) if end == total else start
        spans.append((snapped, end))
        if end == total:
            break
        start += step
    return spans


def softmax(x: np.ndarray) -> np.ndarray:
    x = x - x.max(axis=-1, keepdims=True)
    e = np.exp(x)
    return e / e.sum(axis=-1, keepdims=True)


def segments_from_logits(logits: np.ndarray, num_samples: int) -> list[dict]:
    """Port of PyAnnoteFeatureExtractor.post_process_speaker_diarization."""
    frames = logits.shape[0]
    if frames == 0:
        return []
    ratio = num_samples / frames / SAMPLE_RATE
    probs = softmax(logits.astype(np.float64))
    ids = probs.argmax(axis=-1)
    scores = probs.max(axis=-1)
    out: list[dict] = []
    start = 0
    for i in range(1, frames + 1):
        if i == frames or ids[i] != ids[start]:
            out.append(
                {
                    "id": int(ids[start]),
                    "start": start * ratio,
                    "end": i * ratio,
                    "confidence": float(scores[start:i].mean()),
                }
            )
            start = i
    return out


def load_session(model_path: str | None):
    import onnxruntime as ort

    if not model_path:
        from huggingface_hub import hf_hub_download

        model_path = hf_hub_download(MODEL_REPO, MODEL_FILE)
    opts = ort.SessionOptions()
    opts.log_severity_level = 3
    return ort.InferenceSession(model_path, sess_options=opts, providers=["CPUExecutionProvider"])


def main() -> int:
    parser = argparse.ArgumentParser(description="HotScript speaker segmentation")
    parser.add_argument("input_file")
    parser.add_argument("--output-json", required=True)
    parser.add_argument("--model-path", default=None, help="Local ONNX file (skips the download)")
    parser.add_argument("--window", type=float, default=30.0)
    parser.add_argument("--overlap", type=float, default=5.0)
    args = parser.parse_args()

    audio = read_wav(args.input_file)
    session = load_session(args.model_path)
    input_name = session.get_inputs()[0].name

    result = []
    for start, end in windows(len(audio), args.window, args.overlap):
        chunk = np.ascontiguousarray(audio[start:end], dtype=np.float32)[None, None, :]
        logits = session.run(None, {input_name: chunk})[0][0]
        result.append(
            {
                "offsetS": start / SAMPLE_RATE,
                "durationS": (end - start) / SAMPLE_RATE,
                "segments": segments_from_logits(logits, end - start),
            }
        )

    with open(args.output_json, "w", encoding="utf-8") as fh:
        json.dump({"sampleRate": SAMPLE_RATE, "windows": result}, fh)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:  # reported to the app as a warning, never fatal
        sys.stderr.write(f"diarize_speakers failed: {exc}\n")
        sys.exit(1)
