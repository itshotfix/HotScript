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

os.environ["HOTSCRIPT_RESCUE_LONG_WORDS"] = "0"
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

# 3. With progress off nothing is written.
wx.PROGRESS_ENABLED = False
FakeModel.fail_on = None
_, events = run("cpu")
assert events == [], events

print("whisper live preview: ok")
