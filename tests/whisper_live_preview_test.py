"""Live transcript preview in scripts/whisperx_transcribe.py.

The faster-whisper path must send each finished segment on a progress line,
and tell the app to drop them when a failed Apple GPU run starts over on the
CPU. Runs without the ASR stack: heavy imports are stubbed and the model is a
fake. Run: python3 tests/whisper_live_preview_test.py
"""
import importlib.util
import io
import json
import os
import sys
import types

for name in ["ctranslate2", "faster_whisper", "faster_whisper.tokenizer"]:
    sys.modules.setdefault(name, types.ModuleType(name))
sys.modules["faster_whisper"].WhisperModel = getattr(sys.modules["faster_whisper"], "WhisperModel", object)
sys.modules["faster_whisper.tokenizer"].Tokenizer = getattr(sys.modules["faster_whisper.tokenizer"], "Tokenizer", object)

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
spec = importlib.util.spec_from_file_location("wx", os.path.join(ROOT, "scripts", "whisperx_transcribe.py"))
wx = importlib.util.module_from_spec(spec)
spec.loader.exec_module(wx)

wx.PROGRESS_ENABLED = True


def W(word, start, end):
    return types.SimpleNamespace(word=word, start=start, end=end, probability=0.9)


def S(start, end, text, words):
    return types.SimpleNamespace(start=start, end=end, text=text, words=words)


SEGMENTS = [
    S(0.0, 2.0, " नमस्ते दोस्तों", [W(" नमस्ते", 0.0, 0.8), W(" दोस्तों", 0.8, 2.0)]),
    S(3.0, 5.0, " आज हम", [W(" आज", 3.0, 3.6), W(" हम", 3.6, 5.0)]),
]
INFO = types.SimpleNamespace(language="hi", duration=6.0)


class FakeModel:
    fail_on = None  # device whose decode breaks after the first segment

    def __init__(self, model_name, device, **_):
        self.device = device

    def transcribe(self, *_args, **_kwargs):
        def gen():
            for i, seg in enumerate(SEGMENTS):
                if i == 1 and self.device == FakeModel.fail_on:
                    raise RuntimeError("metal went away")
                yield seg

        return gen(), INFO


wx.WhisperModel = FakeModel


def run(device):
    buf = io.StringIO()
    real = sys.stderr
    sys.stderr = buf
    try:
        out = wx.run_faster_whisper_pipeline(
            input_file="unused.wav",
            model_name="large-v3",
            mode="hinglish",
            asr_device=device,
            beam_size=5,
            cpu_threads=4,
            warnings_out=[],
        )
    finally:
        sys.stderr = real
    events = [
        json.loads(line[len("HOTSCRIPT_PROGRESS:"):])
        for line in buf.getvalue().splitlines()
        if line.startswith("HOTSCRIPT_PROGRESS:")
    ]
    return out, events


# 1. Every finished segment goes out once, in order, shaped like the final JSON.
(segments, _lang, _speech, dev), events = run("cpu")
sent = [e["segment"] for e in events if "segment" in e]
assert len(sent) == 2, events
assert sent == segments, (sent, segments)
assert [w["word"] for w in sent[0]["words"]] == ["नमस्ते", "दोस्तों"], sent[0]
assert not any(e.get("reset_segments") for e in events), events

# 2. A GPU failure mid-run: the app is told to drop what it showed, then the
#    CPU pass sends every segment again from the start.
FakeModel.fail_on = "mps"
(segments, _lang, _speech, dev), events = run("mps")
assert dev == "cpu", dev
kinds = [("reset" if e.get("reset_segments") else "seg" if "segment" in e else None) for e in events]
kinds = [k for k in kinds if k]
assert kinds == ["seg", "reset", "seg", "seg"], kinds
assert len(segments) == 2, segments

# 3. A stretched word is re-checked as its segment streams: the segment sent
#    to the app already holds the recovered words, and limits are shared.
import numpy as np  # noqa: E402

audio_mod = types.ModuleType("faster_whisper.audio")
audio_mod.decode_audio = lambda *_a, **_k: np.zeros(16000 * 40, dtype=np.float32)
sys.modules["faster_whisper.audio"] = audio_mod

SLICE_CALLS = []


class RescueModel(FakeModel):
    def transcribe(self, audio, *_args, **kwargs):
        if isinstance(audio, np.ndarray):  # a long-word re-check slice
            SLICE_CALLS.append(kwargs.get("initial_prompt"))
            words = [W("मैंने", 0.3, 0.8), W("मम्मी", 0.9, 1.5), W("को", 1.6, 1.9)]
            return iter([S(0.0, 2.0, " मैंने मम्मी को", words)]), INFO
        return iter([
            S(0.0, 2.0, " नमस्ते दोस्तों", [W(" नमस्ते", 0.0, 0.8), W(" दोस्तों", 0.8, 2.0)]),
            # "guys" stretched over 9 s of retakes the first pass skipped.
            S(3.0, 12.5, " guys आज", [W(" guys", 3.0, 12.0), W(" आज", 12.0, 12.5)]),
        ]), INFO


wx.WhisperModel = RescueModel
(segments, _lang, _speech, dev), events = run("cpu")
sent = [e["segment"] for e in events if "segment" in e]
assert [w["word"] for w in sent[1]["words"]] == ["मैंने", "मम्मी", "को", "आज"], sent[1]
assert sent == segments, "the streamed segments are the final segments"
assert len(SLICE_CALLS) == 1, SLICE_CALLS
assert not any(e.get("stage") == "align" for e in events), "no separate re-check pass at the end"

state = wx.new_inline_rescue_state()
state["budget"]["spans"] = 1
slice_fn = lambda _s: [("एक", 0.3, 0.8, 0.9), ("दो", 0.9, 1.5, 0.9)]
segs = [
    {"start": 0.0, "end": 9.0, "text": "", "words": [{"word": "हाँ", "start": 0.0, "end": 9.0}]},
    {"start": 10.0, "end": 19.0, "text": "", "words": [{"word": "ठीक", "start": 10.0, "end": 19.0}]},
]
for sg in segs:
    wx.rescue_segment_inline(sg, np.zeros(16000 * 20, dtype=np.float32), slice_fn, None, None, "hinglish", state, [])
assert [w["word"] for w in segs[0]["words"]] == ["एक", "दो"], segs[0]
assert [w["word"] for w in segs[1]["words"]] == ["ठीक"], "the shared span limit holds across segments"
assert state["budget"]["rescued"] == 1, state

# 4. With progress off nothing is written.
wx.PROGRESS_ENABLED = False
wx.WhisperModel = FakeModel
FakeModel.fail_on = None
_, events = run("cpu")
assert events == [], events

print("whisper live preview: ok")
