"""IndicConformer glue in scripts/indic_engine.py, without the model.

Run: python3 tests/indic_engine_test.py
"""
import os
import sys
import types

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "scripts"))
import indic_engine as ie  # noqa: E402

SR = ie.SAMPLE_RATE

# 1. Tokens: a leading space starts a word; times are offset by the chunk start.
words = ie.tokens_to_words(
    [" இன்", "று", " நான்", " வீடியோ"],
    [0.0, 0.16, 0.48, 0.96],
    [0.12, 0.32, 0.80, 1.40],
    10.0,
    12.0,
)
assert [w["word"] for w in words] == ["இன்று", "நான்", "வீடியோ"], words
assert words[0]["start"] == 10.0 and words[0]["end"] == 10.32, words[0]
assert words[2]["start"] == 10.96 and words[2]["end"] == 11.4, words[2]
assert all(w["end"] > w["start"] for w in words)

# 2. Single-frame tokens get a usable length, never past the next word.
words = ie.tokens_to_words([" அ", " ஆ"], [0.0, 0.08], None, 0.0, 5.0)
assert words[0]["end"] <= words[1]["start"] and words[1]["end"] <= 0.68, words

# 3. Chunks never exceed MAX_CHUNK_S and cover every speech span.
audio = (np.random.default_rng(0).standard_normal(SR * 70) * 0.1).astype(np.float32)
audio[SR * 20 : SR * 21] = 0.0  # a quiet second inside a long span
spans = [(0.5, 40.0), (41.0, 44.0), (60.0, 69.0)]
chunks = ie.plan_chunks(audio, spans)
assert all(e - s <= ie.MAX_CHUNK_S + 1e-6 for s, e in chunks), chunks
for s, e in spans:
    covered = sum(max(0.0, min(e, ce) - max(s, cs)) for cs, ce in chunks)
    assert covered >= (e - s) - 0.01, (s, e, chunks)
assert any(abs(e - 20.5) < 0.6 for _, e in chunks), f"cut should land in the quiet second: {chunks}"

# 3b. Spans are merged across gaps under MAX_MERGE_GAP_S only: a 2-3 s pause
# inside one chunk makes the model drop speech.
chunks = ie.plan_chunks(audio, [(1.0, 5.0), (5.5, 9.0), (11.5, 15.0)])
assert len(chunks) == 2, chunks
assert chunks[0][0] < 1.0 and 9.0 < chunks[0][1] < 9.5 and 11.0 < chunks[1][0] < 11.5, chunks

# 4. Whole pipeline with a fake onnx_asr model: words, segments, speech spans.
class FakeResult:
    def __init__(self, n):
        self.tokens = [" ம்ம்", " இது", " சரி"][:n]
        self.timestamps = [0.2, 0.6, 1.0][:n]
        self.end_timestamps = [0.4, 0.9, 1.3][:n]
        self.text = "".join(self.tokens).strip()

class FakeModel:
    def with_timestamps(self):
        return self
    def recognize(self, wave, sample_rate=16000):
        return FakeResult(3)

fake = types.ModuleType("onnx_asr")
loaded = {}
def load_model(repo, quantization=None):
    loaded["repo"], loaded["q"] = repo, quantization
    return FakeModel()
fake.load_model = load_model
sys.modules["onnx_asr"] = fake
events = []
segs, speech, model_id = ie.run_indic_pipeline(
    audio[: SR * 5], "ta", lambda *a: events.append(a), []
)
assert loaded == {"repo": "OpenVoiceOS/ai4bharat-indicconformer-ta-onnx", "q": "int8"}, loaded
assert model_id == loaded["repo"]
assert segs and segs[0]["words"][0]["word"] == "ம்ம்" and segs[0]["language"] == "ta"
assert speech and events[0][0] == "loading"

# 5. Every new language has a model; the override env var wins.
assert set(ie.INDIC_MODEL_REPOS) == {"bn", "ta", "te", "kn", "ml", "gu", "pa", "as", "or"}
os.environ["HOTSCRIPT_INDIC_MODEL_TA"] = "me/custom"
assert ie.model_repo_for("ta") == "me/custom"
assert ie.model_repo_for("hi") is None

print("ALL INDIC ENGINE TESTS PASSED")
