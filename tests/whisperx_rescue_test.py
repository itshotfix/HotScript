"""Oversized-word rescue in scripts/whisperx_transcribe.py.

Runs without the ASR stack: the heavy imports are stubbed and the slice
transcriber is a fake. Run: python3 tests/whisperx_rescue_test.py
"""
import importlib.util
import os
import sys
import types

import numpy as np

for name in ["ctranslate2", "faster_whisper", "faster_whisper.tokenizer"]:
    sys.modules.setdefault(name, types.ModuleType(name))
sys.modules["faster_whisper"].WhisperModel = getattr(sys.modules["faster_whisper"], "WhisperModel", object)
sys.modules["faster_whisper.tokenizer"].Tokenizer = getattr(sys.modules["faster_whisper.tokenizer"], "Tokenizer", object)

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
spec = importlib.util.spec_from_file_location("wx", os.path.join(ROOT, "scripts", "whisperx_transcribe.py"))
wx = importlib.util.module_from_spec(spec)
spec.loader.exec_module(wx)

audio = np.zeros(16000 * 140, dtype=np.float32)


def seg(words):
    return [{"start": words[0][1], "end": words[-1][2], "text": "", "words": [
        {"word": t, "start": s, "end": e} for t, s, e in words]}]


# 1. A 10 s "आप" is replaced by the words found in its audio; neighbours stay,
#    and a padded-slice repeat of a neighbour ("में") is not spliced in.
segs = seg([("में", 71.13, 71.21), ("आप", 71.21, 81.15), ("बेस्ट", 81.15, 81.41)])
off = (71.21 - 0.15)
warnings = []
out = wx.rescue_oversized_words(segs, audio, lambda s: [
    ("में", 71.01 - off, 71.17 - off, 0.6),
    ("आपको", 71.17 - off, 71.43 - off, 0.9),
    ("बहुत", 71.43 - off, 71.69 - off, 0.9),
    ("जो", 80.67 - off, 80.89 - off, 0.9),
    ("आपका", 80.89 - off, 81.15 - off, 0.9),
    ("बेस्ट", 81.15 - off, 81.33 - off, 0.7),
], warnings)
texts = [w["word"] for w in out[0]["words"]]
assert texts == ["में", "आपको", "बहुत", "जो", "आपका", "बेस्ट"], texts
starts = [w["start"] for w in out[0]["words"]]
assert starts == sorted(starts), starts
assert out[0]["text"] == "में आपको बहुत जो आपका बेस्ट"
assert warnings and "1 over-long" in warnings[0]

# 2. Fewer than two words found: the original word is kept untouched.
segs = seg([("हिंदी,", 38.42, 45.44)])
out = wx.rescue_oversized_words(segs, audio, lambda s: [("हिंदी", 0.3, 0.7, 0.9)], [])
assert out[0]["words"] == [{"word": "हिंदी,", "start": 38.42, "end": 45.44}]

# 3. A failing slice keeps the original word and records a warning.
def boom(_):
    raise RuntimeError("decoder error")
warnings = []
out = wx.rescue_oversized_words(seg([("चाहते", 128.75, 137.47)]), audio, boom, warnings)
assert out[0]["words"][0]["end"] == 137.47 and "failed" in warnings[0]

# 4. A last word running past the span is the next word: not duplicated.
off = 7.43 - 0.15
out = wx.rescue_oversized_words(seg([("ट्रांस्क्रिप्ट", 7.43, 12.31), ("करेगा।", 12.31, 12.77)]), audio, lambda s: [
    ("मैं", 7.5 - off, 8.0 - off, 0.7),
    ("transcript", 11.75 - off, 12.09 - off, 0.9),
    ("करेंगे।", 12.09 - off, 12.49 - off, 0.8),
], [])
assert [w["word"] for w in out[0]["words"]] == ["मैं", "transcript", "करेगा।"]

# 5. Thresholds: a word with an absorbed pause is left alone; hidden speech isn't.
assert wx.find_oversized_words(seg([("जैसे", 39.76, 42.18)])) == []
assert wx.find_oversized_words(seg([("लैंग्विज़", 48.12, 50.28)])) == []
assert wx.find_oversized_words(seg([("ट्रांस्क्रिप्ट", 7.43, 12.31)])) == [(0, 0)]

# 6. Real IMG_9723 failure: the prompted re-check echoed the initial prompt
#    ("आज हम बात करेंगे।", last word stretched over the slice). That output is
#    rejected and the no-prompt fallback's words are spliced in instead.
PROMPT = wx.PROMPTS["hinglish"]
off = 14.83 - 0.15
echo = lambda s: [("आज", 0.0, 0.98, 0.5), ("हम", 0.98, 1.02, 0.5), ("बात", 1.02, 2.7, 0.5), ("करेंगे।", 2.7, 13.78, 0.5)]
plain = lambda s: [
    ("और", 19.3 - off, 19.8 - off, 0.9),
    ("ट्रांसक्रिप्ट", 19.8 - off, 20.3 - off, 0.9),
    ("करने", 20.3 - off, 20.6 - off, 0.9),
]
warnings = []
out = wx.rescue_oversized_words(seg([("हूँ।", 14.83, 30.73)]), audio, echo, warnings, fallback_slice=plain, prompt=PROMPT)
assert [w["word"] for w in out[0]["words"]] == ["और", "ट्रांसक्रिप्ट", "करने"], out
assert warnings and "1 over-long" in warnings[0]

# 7. Foreign-script / dotted hallucinations are rejected; with no usable
#    fallback the original word stays (and is flagged for review in the app).
garbage = lambda s: [("आप", 0.1, 0.5, 0.5), ("Besch기", 0.5, 0.9, 0.1), ("युद्धि.......", 1.0, 2.0, 0.1)]
out = wx.rescue_oversized_words(seg([("हूं", 97.72, 111.2)]), audio, garbage, [], fallback_slice=garbage, prompt=PROMPT)
assert out[0]["words"] == [{"word": "हूं", "start": 97.72, "end": 111.2}], out
assert wx.slice_output_problem([("नमस्ते", 0, 1, None), ("दोस्तों", 1, 2, None)], {"LATIN", "DEVANAGARI"}, PROMPT) is None

# 8. A spliced word that is still oversized gets a second pass on its own audio.
off1 = 20.0 - 0.15
calls = []
def two_pass(s):
    calls.append(len(s))
    if len(calls) == 1:
        return [("और", 20.2 - off1, 20.6 - off1, 0.9), ("सिर्फ", 20.6 - off1, 29.0 - off1, 0.9)]
    off2 = 20.6 - 0.15
    return [("सिर्फ", 20.6 - off2, 21.0 - off2, 0.9), ("इतना", 27.0 - off2, 27.4 - off2, 0.9), ("ही", 27.4 - off2, 27.6 - off2, 0.9)]
out = wx.rescue_oversized_words(seg([("कि", 20.0, 29.0)]), audio, two_pass, [])
assert [w["word"] for w in out[0]["words"]] == ["और", "सिर्फ", "इतना", "ही"], out
assert len(calls) == 2

# 9. Decoder loops are rejected: a phrase repeated back to back with words a
#    few ms long (real IMG_9723 re-check output). Two or three real retakes pass.
loop = [w for k in range(6) for w in (
    ("आपको", 0.1 + k * 0.08, 0.12 + k * 0.08, 0.3), ("बात", 0.12 + k * 0.08, 0.14 + k * 0.08, 0.3),
    ("करते", 0.14 + k * 0.08, 0.16 + k * 0.08, 0.3), ("हैं,", 0.16 + k * 0.08, 0.18 + k * 0.08, 0.3))]
assert wx.slice_output_problem(loop, {"LATIN", "DEVANAGARI"}, None) == "repetition loop"
retakes = [("इसमें", 0, 0.4, .9), ("crazy", 0.4, 0.7, .9), ("feature", 0.7, 1.0, .9),
           ("इसमें", 1.5, 1.9, .9), ("crazy", 1.9, 2.2, .9), ("feature", 2.2, 2.5, .9),
           ("इसमें", 3.0, 3.4, .9), ("crazy", 3.4, 3.7, .9), ("feature", 3.7, 4.0, .9), ("जो", 4.0, 4.2, .9)]
assert wx.slice_output_problem(retakes, {"LATIN", "DEVANAGARI"}, None) is None
tiny = [("मैं", 0, 0.02, .5), ("aim", 0.02, 0.04, .5), ("कर", 0.04, 0.06, .5), ("रहा", 0.06, 0.08, .5), ("हूँ", 0.08, 0.5, .5)]
assert wx.slice_output_problem(tiny, {"LATIN", "DEVANAGARI"}, None) == "degenerate word timings"

# Aligner language for Indian languages in their own script: native-script
# segments use the mode's aligner, Latin (spoken English) segments use English.
assert wx.pick_align_language("இன்று நான் video காட்டுவேன்", "ta", "ta") == "ta"
assert wx.pick_align_language("today I will show you", "ta", "ta") == "en"
assert wx.pick_align_language("আজ আমি দেখাবো", "bn", "bn") == "bn"
assert wx.pick_align_language("ਅੱਜ ਮੈਂ", "pa", "pa") == "pa"
assert wx.pick_align_language("आज मैं", "hi", "hinglish") == "hi"
assert wx.pick_align_language("hello there", "hi", "hinglish") == "en"
assert wx.resolve_mode_language("ml") == "ml"

# Native-script Indian modes fall back to Whisper, with a clear warning, when
# the IndicConformer runtime is not installed in the Python environment.
import argparse  # noqa: E402
import importlib.util as _ilu  # noqa: E402
sys.path.insert(0, os.path.join(ROOT, "scripts"))
if _ilu.find_spec("onnx_asr") is None:
    _w = []
    assert wx.try_indic_engine(argparse.Namespace(input_file="x.wav"), "ta", "transcribe", _w) is None
    assert any("onnx-asr" in m for m in _w), _w
assert "ta" in wx.NATIVE_INDIC_MODES and "hi" not in wx.NATIVE_INDIC_MODES
if _ilu.find_spec("onnx_asr") is None:
    _w = []
    assert wx.try_indic_engine(argparse.Namespace(input_file="x.wav"), "or", "transcribe", _w) is None
    assert _w and not any("Whisper" in m for m in _w), _w

# Odia has no Whisper model: when the Indian-language engine can't run, the
# script fails with a clear message instead of decoding with Whisper.
assert "or" in wx.INDIC_ONLY_MODES and "or" in wx.NATIVE_INDIC_MODES
import io  # noqa: E402
import tempfile  # noqa: E402
_orig_try, _orig_argv, _orig_err = wx.try_indic_engine, sys.argv, sys.stderr
try:
    wx.try_indic_engine = lambda a, m, t, w: (w.append("onnx-asr missing."), None)[1]
    with tempfile.TemporaryDirectory() as _d:
        _out = os.path.join(_d, "out.json")
        sys.argv = ["whisperx_transcribe.py", os.path.join(_d, "in.wav"), "--output-json", _out, "--mode", "or", "--device", "cpu"]
        sys.stderr = io.StringIO()
        _rc = wx.main()
        _msg = sys.stderr.getvalue()
        sys.stderr = _orig_err
        assert _rc == 3 and "Indian-language engine" in _msg and "onnx-asr missing." in _msg, (_rc, _msg)
        assert "internet" in _msg, _msg  # a load failure, not a missing package: hint at the download
        assert not os.path.exists(_out)
finally:
    wx.try_indic_engine, sys.argv, sys.stderr = _orig_try, _orig_argv, _orig_err

# Apple GPU (MPS) is picked only on Apple Silicon with a CTranslate2 that has it,
# only for "auto"/"mps", and never overrides CUDA or an explicit "cpu".
_orig = (wx.sys.platform, wx.platform.machine, getattr(wx.ctranslate2, "get_supported_compute_types", None), os.environ.get("HOTSCRIPT_WHISPER_MPS"))
try:
    os.environ.pop("HOTSCRIPT_WHISPER_MPS", None)
    wx.sys.platform, wx.platform.machine = "darwin", lambda: "arm64"
    wx.ctranslate2.get_supported_compute_types = lambda dev: {"float16", "float32"} if dev == "mps" else {"int8"}
    assert wx.resolve_fw_device("auto", "cpu") == "mps"
    assert wx.resolve_fw_device("mps", "cpu") == "mps"
    assert wx.resolve_fw_device("cpu", "cpu") == "cpu"
    assert wx.resolve_fw_device("auto", "cuda") == "cuda"
    os.environ["HOTSCRIPT_WHISPER_MPS"] = "0"
    assert wx.resolve_fw_device("auto", "cpu") == "cpu"
    os.environ.pop("HOTSCRIPT_WHISPER_MPS")
    def _no_mps(dev):
        raise ValueError("unsupported device mps")
    wx.ctranslate2.get_supported_compute_types = _no_mps  # older CTranslate2
    assert wx.resolve_fw_device("auto", "cpu") == "cpu"
    wx.ctranslate2.get_supported_compute_types = lambda dev: {"float16"}
    for plat, mach in (("darwin", "x86_64"), ("linux", "aarch64"), ("win32", "AMD64")):
        wx.sys.platform, wx.platform.machine = plat, (lambda m=mach: m)
        assert wx.resolve_fw_device("auto", "cpu") == "cpu", plat
finally:
    wx.sys.platform, wx.platform.machine = _orig[0], _orig[1]
    if _orig[2] is None:
        del wx.ctranslate2.get_supported_compute_types
    else:
        wx.ctranslate2.get_supported_compute_types = _orig[2]
    if _orig[3] is not None:
        os.environ["HOTSCRIPT_WHISPER_MPS"] = _orig[3]

print("ALL WHISPERX RESCUE TESTS PASSED")
