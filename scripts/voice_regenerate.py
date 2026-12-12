"""Regenerate Speech (Beta): speak a line in a speaker's cloned voice, locally.

Engine: Chatterbox Multilingual (Resemble AI, MIT) on PyTorch, Apple Silicon
GPU (MPS) when available, else CPU. Weights download once from the Hugging
Face hub (ResembleAI/chatterbox, ungated) into the hub cache. Every output
carries Resemble's inaudible PerTh watermark (built into the model package).

Modes:
  --download  fetch the model weights (≈3 GB) with retries, so the first
              Regenerate doesn't stall on a flaky connection
  --check   print one JSON line: {"ok": bool, "engine", "device", "error"?}
  --serve   long-lived worker. Reads one JSON request per stdin line:
              {"id", "text", "language", "ref", "out"}
            writes one JSON reply per stdout line:
              {"id", "ok": true, "duration", "sample_rate", "device", "seconds"}
              {"id", "ok": false, "code", "error"}
            The model loads on the first request and stays loaded; the voice
            conditioning for each reference file is cached for the session.

Output: mono 16-bit PCM WAV at the model's rate (24 kHz), leading/trailing
silence trimmed to a short pad and loudness matched to the reference, so the
line drops into the recording without a level jump.

Reference audio and text never leave this computer.
"""
from __future__ import annotations

import json
import os
import sys
import time
import traceback
import wave
from typing import Any

ENGINE = "chatterbox-multilingual"
# Languages this engine is offered for (lib/regenerate.ts VOICE_LANGUAGE_FOR).
LANGUAGES = {"hi", "en", "es", "fr", "de", "pt", "zh", "sv"}
MAX_TEXT_CHARS = 300
EDGE_PAD_S = 0.03
SILENCE_DB = -45.0
MAX_GAIN_DB = 12.0

_model: Any = None
_device: str | None = None
_cond_for: str | None = None
# The JSON channel. Libraries that print to stdout are redirected to stderr
# in main(), so nothing else can land between replies.
_out = sys.stdout


def _emit(obj: dict[str, Any]) -> None:
    _out.write(json.dumps(obj, ensure_ascii=False) + "\n")
    _out.flush()


def pick_device() -> str:
    forced = os.environ.get("HOTSCRIPT_VOICE_DEVICE", "").strip().lower()
    if forced in {"cpu", "mps", "cuda"}:
        return forced
    import torch

    if torch.cuda.is_available():
        return "cuda"
    if getattr(torch.backends, "mps", None) and torch.backends.mps.is_available():
        return "mps"
    return "cpu"


def load_model() -> Any:
    global _model, _device
    if _model is not None:
        return _model
    from chatterbox.mtl_tts import ChatterboxMultilingualTTS

    device = pick_device()
    try:
        _model = ChatterboxMultilingualTTS.from_pretrained(device=device)
    except Exception:
        if device == "cpu":
            raise
        # Some ops still fail on MPS in some torch builds: CPU always works.
        device = "cpu"
        _model = ChatterboxMultilingualTTS.from_pretrained(device=device)
    _device = device
    return _model


def _db(x: float) -> float:
    import math

    return 20.0 * math.log10(max(x, 1e-9))


def _rms(samples: Any) -> float:
    import numpy as np

    if samples.size == 0:
        return 0.0
    return float(np.sqrt(np.mean(np.square(samples, dtype=np.float64))))


def _speech_rms(samples: Any, sr: int) -> float:
    """RMS over 20 ms frames louder than the silence floor (speech only)."""
    import numpy as np

    hop = max(1, int(sr * 0.02))
    frames = [samples[i : i + hop] for i in range(0, len(samples) - hop + 1, hop)]
    loud = [f for f in frames if _db(_rms(f)) > SILENCE_DB]
    return _rms(np.concatenate(loud)) if loud else _rms(samples)


def trim_silence(samples: Any, sr: int) -> Any:
    hop = max(1, int(sr * 0.01))
    n = len(samples)
    first, last = None, None
    for i in range(0, n, hop):
        if _db(_rms(samples[i : i + hop])) > SILENCE_DB:
            first = i
            break
    if first is None:
        return samples[:0]
    for i in range(n - hop, -1, -hop):
        if _db(_rms(samples[max(0, i) : i + hop])) > SILENCE_DB:
            last = min(n, i + hop)
            break
    pad = int(sr * EDGE_PAD_S)
    return samples[max(0, first - pad) : min(n, (last or n) + pad)]


def read_wav_mono(path: str) -> tuple[Any, int]:
    import numpy as np

    with wave.open(path, "rb") as w:
        sr = w.getframerate()
        ch = w.getnchannels()
        width = w.getsampwidth()
        raw = w.readframes(w.getnframes())
    if width != 2:
        raise ValueError("reference must be 16-bit PCM WAV")
    data = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768.0
    if ch > 1:
        data = data.reshape(-1, ch).mean(axis=1)
    return data, sr


def write_wav(path: str, samples: Any, sr: int) -> None:
    import numpy as np

    pcm = (np.clip(samples, -1.0, 1.0) * 32767.0).astype("<i2")
    with wave.open(path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes(pcm.tobytes())


def generate(req: dict[str, Any]) -> dict[str, Any]:
    global _cond_for
    text = str(req.get("text", "")).strip()
    language = str(req.get("language", ""))
    ref = str(req.get("ref", ""))
    out = str(req.get("out", ""))
    if not text or len(text) > MAX_TEXT_CHARS:
        return {"ok": False, "code": "bad-text", "error": "Text is empty or too long."}
    if language not in LANGUAGES:
        return {"ok": False, "code": "language", "error": f"Language {language!r} isn't supported."}
    if not (ref and os.path.isfile(ref) and out):
        return {"ok": False, "code": "bad-request", "error": "Missing reference or output path."}

    import numpy as np

    started = time.time()
    model = load_model()
    if _cond_for != ref:
        model.prepare_conditionals(ref, exaggeration=0.5)
        _cond_for = ref
    wav = model.generate(text, language_id=language)
    samples = wav.squeeze().detach().cpu().numpy().astype(np.float32)
    sr = int(model.sr)
    samples = trim_silence(samples, sr)
    if samples.size == 0:
        return {"ok": False, "code": "empty", "error": "The voice model produced no speech."}

    # Match the reference's speech loudness (bounded), then guard clipping.
    ref_samples, ref_sr = read_wav_mono(ref)
    target = _speech_rms(ref_samples, ref_sr)
    current = _speech_rms(samples, sr)
    if target > 0 and current > 0:
        gain_db = max(-MAX_GAIN_DB, min(MAX_GAIN_DB, _db(target) - _db(current)))
        samples = samples * (10 ** (gain_db / 20.0))
    peak = float(np.max(np.abs(samples)))
    if peak > 0.98:
        samples = samples * (0.98 / peak)

    write_wav(out, samples, sr)
    return {
        "ok": True,
        "duration": len(samples) / sr,
        "sample_rate": sr,
        "device": _device,
        "engine": ENGINE,
        "seconds": round(time.time() - started, 3),
    }


def check() -> int:
    try:
        import chatterbox  # noqa: F401
        import torch  # noqa: F401

        _emit({"ok": True, "engine": ENGINE, "device": pick_device()})
        return 0
    except Exception as exc:  # pragma: no cover - environment dependent
        _emit({"ok": False, "engine": ENGINE, "error": f"{type(exc).__name__}: {exc}"})
        return 1


def download(attempts: int = 6) -> int:
    """Fetch the weights (the hub resumes partial files between attempts)."""
    for attempt in range(1, attempts + 1):
        try:
            from chatterbox.mtl_tts import ChatterboxMultilingualTTS

            ChatterboxMultilingualTTS.from_pretrained(device="cpu")
            _emit({"ok": True, "engine": ENGINE})
            return 0
        except Exception as exc:  # pragma: no cover - network dependent
            sys.stderr.write(f"download attempt {attempt}/{attempts} failed: {exc}\n")
            time.sleep(min(30, 3 * attempt))
    _emit({"ok": False, "engine": ENGINE, "error": "Model download failed."})
    return 1


def serve() -> int:
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        rid = None
        try:
            req = json.loads(line)
            rid = req.get("id")
            reply = generate(req)
        except Exception as exc:
            traceback.print_exc(file=sys.stderr)
            reply = {"ok": False, "code": "failed", "error": f"{type(exc).__name__}: {exc}"}
        reply["id"] = rid
        _emit(reply)
    return 0


def main(argv: list[str]) -> int:
    # Progress bars and warnings go to stderr; stdout carries only JSON lines.
    os.environ.setdefault("TQDM_DISABLE", "1")
    sys.stdout = sys.stderr
    if "--check" in argv:
        return check()
    if "--download" in argv:
        return download()
    if "--serve" in argv:
        return serve()
    sys.stderr.write("usage: voice_regenerate.py --check | --serve\n")
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
