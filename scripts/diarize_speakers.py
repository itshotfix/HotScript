#!/usr/bin/env python3
"""HotScript speaker detection for the desktop engine.

Two models, both ONNX on CPU:

1. pyannote segmentation 3.0 finds who speaks when inside short overlapping
   windows. Its speaker numbers are only valid inside one window.
2. A WeSpeaker ResNet34 speaker-embedding model gives every (window, local
   speaker) a voice fingerprint. The fingerprints are clustered across the
   whole recording, so the same voice gets the same global speaker everywhere,
   even when that person is silent for minutes.

This is the pyannote 3.1 pipeline in miniature. The older approach (matching
local speakers across window overlaps) invented a new speaker whenever someone
was silent across a window boundary, and it treated overlapped speech as a
speaker of its own, which is why two people came out as three.

Output JSON: {"sampleRate", "clustered": true, "segments": [{id, start, end,
confidence}]} with id >= 1 a global speaker. lib/transcription/speakers.ts
labels words from it.

Needs only numpy, onnxruntime and huggingface_hub, which the managed
transcription venv already has.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
import urllib.request
import wave

import numpy as np

SEG_REPO = "onnx-community/pyannote-segmentation-3.0"
SEG_FILE = "onnx/model.onnx"
EMB_URL = (
    "https://github.com/k2-fsa/sherpa-onnx/releases/download/"
    "speaker-recongition-models/wespeaker_en_voxceleb_resnet34.onnx"
)
EMB_SHA256 = "6928c40c3b5c695352998c261cb6f2250c4e52a991e324c0f63c2e10fe7c31f8"
SAMPLE_RATE = 16_000

# pyannote segmentation 3.0 powerset classes -> active local speakers.
POWERSET = [(), (0,), (1,), (2,), (0, 1), (0, 2), (1, 2)]

WINDOW_S = 10.0  # the segmentation model's training window
STEP_S = 5.0
MIN_EMBED_S = 1.0  # exclusive speech needed for a fingerprint
# pyannote 3.1 clusters WeSpeaker ResNet34 embeddings with centroid linkage at
# this cosine distance.
CLUSTER_THRESHOLD = 0.7045654963945799
# A cluster with less speech than this is folded into the nearest big one:
# real people in a recording talk for more than a few seconds.
MIN_CLUSTER_S = 6.0
MIN_CLUSTER_SHARE = 0.03


# ---------------------------------------------------------------- audio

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
        n = int(round(len(audio) * SAMPLE_RATE / rate))
        audio = np.interp(np.linspace(0, len(audio) - 1, n), np.arange(len(audio)), audio).astype(np.float32)
    return audio


def window_spans(total: int, window_s: float, step_s: float) -> list[tuple[int, int]]:
    win = max(1, round(window_s * SAMPLE_RATE))
    step = max(1, round(step_s * SAMPLE_RATE))
    if total <= win:
        return [(0, total)] if total > 0 else []
    spans = []
    start = 0
    while True:
        end = min(total, start + win)
        spans.append((max(0, end - win), end))
        if end == total:
            break
        start += step
    return spans


def _mel_banks(n_fft: int = 512, n_mels: int = 80, low: float = 20.0) -> np.ndarray:
    """Kaldi-style triangular mel filters (mel = 1127 ln(1 + f/700))."""
    high = SAMPLE_RATE / 2
    mel = lambda f: 1127.0 * np.log(1.0 + f / 700.0)  # noqa: E731
    fft_freqs = np.arange(n_fft // 2) * SAMPLE_RATE / n_fft
    fft_mel = mel(fft_freqs)
    lo, hi = mel(low), mel(high)
    delta = (hi - lo) / (n_mels + 1)
    banks = np.zeros((n_mels, n_fft // 2 + 1), dtype=np.float32)
    for m in range(n_mels):
        left, center, right = lo + m * delta, lo + (m + 1) * delta, lo + (m + 2) * delta
        up = (fft_mel - left) / (center - left)
        down = (right - fft_mel) / (right - center)
        banks[m, : n_fft // 2] = np.maximum(0.0, np.minimum(up, down))
    return banks


_BANKS = None


def fbank(samples: np.ndarray) -> np.ndarray:
    """80-dim Kaldi fbank (25 ms / 10 ms, Hamming window, no dither), mean-normalised."""
    global _BANKS
    if _BANKS is None:
        _BANKS = _mel_banks()
    x = samples.astype(np.float64) * 32768.0
    flen, shift, n_fft = 400, 160, 512
    if len(x) < flen:
        x = np.pad(x, (0, flen - len(x)))
    n = 1 + (len(x) - flen) // shift
    idx = np.arange(flen)[None, :] + shift * np.arange(n)[:, None]
    frames = x[idx]
    frames = frames - frames.mean(axis=1, keepdims=True)
    frames = np.concatenate([frames[:, :1] * (1 - 0.97), frames[:, 1:] - 0.97 * frames[:, :-1]], axis=1)
    # WeSpeaker computes its training features with a Hamming window.
    window = 0.54 - 0.46 * np.cos(2 * np.pi * np.arange(flen) / (flen - 1))
    spec = np.abs(np.fft.rfft(frames * window, n=n_fft)) ** 2
    feats = np.log(np.maximum(spec @ _BANKS.T.astype(np.float64), np.finfo(np.float32).eps))
    feats -= feats.mean(axis=0, keepdims=True)
    return feats.astype(np.float32)


# ---------------------------------------------------------------- models

def _session(path: str):
    import onnxruntime as ort

    opts = ort.SessionOptions()
    opts.log_severity_level = 3
    return ort.InferenceSession(path, sess_options=opts, providers=["CPUExecutionProvider"])


def seg_model_path(override: str | None) -> str:
    if override:
        return override
    from huggingface_hub import hf_hub_download

    return hf_hub_download(SEG_REPO, SEG_FILE)


def emb_model_path(override: str | None) -> str:
    if override:
        return override
    base = os.environ.get("HOTSCRIPT_MODEL_CACHE") or os.path.join(
        os.path.expanduser("~"), ".cache", "hotscript", "speaker"
    )
    os.makedirs(base, exist_ok=True)
    path = os.path.join(base, "wespeaker_en_voxceleb_resnet34.onnx")
    if os.path.exists(path) and _sha256(path) == EMB_SHA256:
        return path
    tmp = path + ".part"
    with urllib.request.urlopen(EMB_URL, timeout=120) as resp, open(tmp, "wb") as fh:
        while True:
            chunk = resp.read(1 << 20)
            if not chunk:
                break
            fh.write(chunk)
    if _sha256(tmp) != EMB_SHA256:
        os.remove(tmp)
        raise RuntimeError("speaker model download failed its checksum")
    os.replace(tmp, path)
    return path


def _sha256(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


# ---------------------------------------------------------------- pipeline

def softmax(x: np.ndarray) -> np.ndarray:
    x = x - x.max(axis=-1, keepdims=True)
    e = np.exp(x)
    return e / e.sum(axis=-1, keepdims=True)


def local_activity(logits: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Per-frame activity [frames, 3] of the window's local speakers, plus confidence."""
    probs = softmax(logits.astype(np.float64))
    ids = probs.argmax(axis=-1)
    act = np.zeros((len(ids), 3), dtype=bool)
    for cls, speakers in enumerate(POWERSET):
        for s in speakers:
            act[ids == cls, s] = True
    return act, probs.max(axis=-1)


def cluster(embs: np.ndarray, weights: np.ndarray, threshold: float) -> np.ndarray:
    """Centroid-linkage agglomerative clustering on cosine distance."""
    n = len(embs)
    if n == 0:
        return np.zeros(0, dtype=int)
    unit = embs / np.maximum(np.linalg.norm(embs, axis=1, keepdims=True), 1e-9)
    labels = np.arange(n)
    sums = unit.copy()
    counts = np.ones(n)
    alive = np.ones(n, dtype=bool)

    def centroids():
        c = sums / counts[:, None]
        return c / np.maximum(np.linalg.norm(c, axis=1, keepdims=True), 1e-9)

    cent = centroids()
    dist = 1.0 - cent @ cent.T
    np.fill_diagonal(dist, np.inf)
    while alive.sum() > 1:
        flat = np.argmin(dist)
        i, j = divmod(int(flat), n)
        if dist[i, j] > threshold:
            break
        sums[i] += sums[j]
        counts[i] += counts[j]
        alive[j] = False
        labels[labels == j] = i
        c = sums[i] / counts[i]
        c /= max(np.linalg.norm(c), 1e-9)
        cent[i] = c
        row = 1.0 - cent @ c
        row[~alive] = np.inf
        row[i] = np.inf
        dist[i, :] = row
        dist[:, i] = row
        dist[j, :] = np.inf
        dist[:, j] = np.inf

    # Fold clusters with too little speech into the nearest big one.
    total = float(weights.sum())
    while True:
        ids = np.unique(labels)
        if len(ids) <= 1:
            break
        speech = {int(k): float(weights[labels == k].sum()) for k in ids}
        small = [k for k in ids if speech[int(k)] < max(MIN_CLUSTER_S, MIN_CLUSTER_SHARE * total)]
        big = [k for k in ids if k not in small]
        if not small or not big:
            break
        k = min(small, key=lambda s: speech[int(s)])
        ck = cent_of(unit, labels, k)
        best = max(big, key=lambda b: float(ck @ cent_of(unit, labels, b)))
        labels[labels == k] = best

    # Renumber 1..K in order of first appearance.
    order: dict[int, int] = {}
    out = np.zeros(n, dtype=int)
    for idx, lab in enumerate(labels):
        if int(lab) not in order:
            order[int(lab)] = len(order) + 1
        out[idx] = order[int(lab)]
    return out


def cent_of(unit: np.ndarray, labels: np.ndarray, k) -> np.ndarray:
    c = unit[labels == k].mean(axis=0)
    return c / max(np.linalg.norm(c), 1e-9)


def diarize(audio: np.ndarray, seg_session, emb_session, threshold: float = CLUSTER_THRESHOLD) -> list[dict]:
    seg_in = seg_session.get_inputs()[0].name
    emb_in = emb_session.get_inputs()[0].name
    spans = window_spans(len(audio), WINDOW_S, STEP_S)

    windows = []  # (start, end, activity, confidence, frame_s)
    keys = []  # (window index, local speaker)
    embs = []
    weights = []
    for w, (start, end) in enumerate(spans):
        chunk = np.ascontiguousarray(audio[start:end], dtype=np.float32)[None, None, :]
        logits = seg_session.run(None, {seg_in: chunk})[0][0]
        act, conf = local_activity(logits)
        frame_s = (end - start) / max(1, len(act)) / SAMPLE_RATE
        windows.append((start, end, act, conf, frame_s))
        exclusive = act & (act.sum(axis=1, keepdims=True) == 1)
        for s in range(3):
            frames = np.flatnonzero(exclusive[:, s])
            if len(frames) * frame_s < MIN_EMBED_S:
                continue
            samples = []
            for f in frames:
                a = start + int(round(f * frame_s * SAMPLE_RATE))
                b = start + int(round((f + 1) * frame_s * SAMPLE_RATE))
                samples.append(audio[a:b])
            feats = fbank(np.concatenate(samples))
            emb = emb_session.run(None, {emb_in: feats[None, :, :]})[0][0]
            keys.append((w, s))
            embs.append(emb)
            weights.append(len(frames) * frame_s)

    if not keys:
        return []
    labels = cluster(np.asarray(embs, dtype=np.float32), np.asarray(weights), threshold)
    global_of = {k: int(l) for k, l in zip(keys, labels)}

    # Each instant is described by the window whose centre is nearest to it.
    centres = np.array([(s + e) / 2 / SAMPLE_RATE for s, e, *_ in windows])
    total_s = len(audio) / SAMPLE_RATE
    bounds = [0.0] + [float((centres[i] + centres[i + 1]) / 2) for i in range(len(centres) - 1)] + [total_s]

    segments: list[dict] = []
    for w, (start, end, act, conf, frame_s) in enumerate(windows):
        lo, hi = bounds[w], bounds[w + 1]
        # Local speakers without a fingerprint (too little clean speech) are
        # dropped; their words take the nearest labelled speaker.
        local_speech = act.sum(axis=0)
        for f in range(len(act)):
            t0 = start / SAMPLE_RATE + f * frame_s
            t1 = t0 + frame_s
            if t1 <= lo or t0 >= hi:
                continue
            active = [s for s in range(3) if act[f, s] and (w, s) in global_of]
            if not active:
                continue
            # Overlapped speech goes to whoever talks most in this window.
            s = max(active, key=lambda k: local_speech[k])
            gid = global_of[(w, s)]
            t0, t1 = max(t0, lo), min(t1, hi)
            prev = segments[-1] if segments else None
            if prev and prev["id"] == gid and t0 - prev["end"] < 1e-6:
                prev["end"] = t1
                prev["_c"].append(float(conf[f]))
            else:
                segments.append({"id": gid, "start": t0, "end": t1, "_c": [float(conf[f])]})
    for seg in segments:
        seg["confidence"] = float(np.mean(seg.pop("_c")))
    return segments


def main() -> int:
    parser = argparse.ArgumentParser(description="HotScript speaker detection")
    parser.add_argument("input_file")
    parser.add_argument("--output-json", required=True)
    parser.add_argument("--model-path", default=None, help="Local segmentation ONNX (skips the download)")
    parser.add_argument("--embedding-model-path", default=None, help="Local WeSpeaker ONNX (skips the download)")
    parser.add_argument("--threshold", type=float, default=CLUSTER_THRESHOLD)
    args = parser.parse_args()

    audio = read_wav(args.input_file)
    seg = _session(seg_model_path(args.model_path))
    emb = _session(emb_model_path(args.embedding_model_path))
    segments = diarize(audio, seg, emb, args.threshold)
    with open(args.output_json, "w", encoding="utf-8") as fh:
        json.dump({"sampleRate": SAMPLE_RATE, "clustered": True, "segments": segments}, fh)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:  # reported to the app as a warning, never fatal
        sys.stderr.write(f"diarize_speakers failed: {exc}\n")
        sys.exit(1)
