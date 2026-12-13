import {
  DEFAULT_TRANSCRIPT_LANGUAGE,
  isTranscriptLanguage,
  INDIAN_TRANSCRIPT_LANGUAGE_ORDER,
  INTERNATIONAL_TRANSCRIPT_LANGUAGE_ORDER,
  requiresIndicEngine,
  resolveWhisperLanguage,
  TRANSCRIPT_LANGUAGE_ORDER,
  TRANSCRIPT_LANGUAGES,
} from "../lib/languages";

{
  if (DEFAULT_TRANSCRIPT_LANGUAGE !== "hinglish") {
    throw new Error("expected default language to be hinglish");
  }
  if (!isTranscriptLanguage("hinglish")) throw new Error("expected hinglish to be valid");
  if (!isTranscriptLanguage("hi")) throw new Error("expected hi to be valid");
  if (!isTranscriptLanguage("mr")) throw new Error("expected mr to be valid");
  if (!isTranscriptLanguage("en")) throw new Error("expected en to be valid");
  if (!isTranscriptLanguage("ur")) throw new Error("expected ur to be valid");
  if (!isTranscriptLanguage("auto")) throw new Error("expected auto to be valid");
  if (!isTranscriptLanguage("es")) throw new Error("expected es to be valid");
  if (!isTranscriptLanguage("fr")) throw new Error("expected fr to be valid");
  if (!isTranscriptLanguage("de")) throw new Error("expected de to be valid");
  if (!isTranscriptLanguage("pt")) throw new Error("expected pt to be valid");
  if (!isTranscriptLanguage("sv")) throw new Error("expected sv to be valid");
  if (!isTranscriptLanguage("zh")) throw new Error("expected zh to be valid");
  for (const id of ["bn", "ta", "te", "kn", "ml", "gu", "pa", "as", "or"]) {
    if (!isTranscriptLanguage(id)) throw new Error(`expected ${id} to be valid`);
    if (id !== "or" && resolveWhisperLanguage(id as never) !== id)
      throw new Error(`${id} must decode with Whisper language ${id}`);
  }
  // Odia decodes only with the Indic engine: Whisper has no Odia decoder.
  if (!requiresIndicEngine("or") || requiresIndicEngine("bn")) {
    throw new Error("only Odia must require the Indian-language engine");
  }
  if (resolveWhisperLanguage("or") !== undefined) {
    throw new Error("Odia must not map to a Whisper language");
  }
  if (isTranscriptLanguage("it")) throw new Error("did not expect it to be valid");
}

{
  // Indian languages lead; everything else is "International languages";
  // auto-detect comes last, on its own.
  if (
    INDIAN_TRANSCRIPT_LANGUAGE_ORDER.join(",") !==
    "hinglish,hi,marathish,mr,ur,telugish,te,tanglish,ta,kannadish,kn,manglish,ml,bengalish,bn,gujaratish,gu,punjabish,pa,as,odish,or"
  ) {
    throw new Error(
      `unexpected Indian language order: ${INDIAN_TRANSCRIPT_LANGUAGE_ORDER.join(",")}`
    );
  }
  if (INTERNATIONAL_TRANSCRIPT_LANGUAGE_ORDER.join(",") !== "en,es,fr,de,pt,zh,sv") {
    throw new Error(
      `unexpected international language order: ${INTERNATIONAL_TRANSCRIPT_LANGUAGE_ORDER.join(",")}`
    );
  }
  for (const id of INDIAN_TRANSCRIPT_LANGUAGE_ORDER) {
    if (TRANSCRIPT_LANGUAGES[id].group !== "indian")
      throw new Error(`${id} must be grouped as Indian`);
  }
  for (const id of INTERNATIONAL_TRANSCRIPT_LANGUAGE_ORDER) {
    if (TRANSCRIPT_LANGUAGES[id].group !== "international") {
      throw new Error(`${id} must be grouped as international`);
    }
  }
  const labels = TRANSCRIPT_LANGUAGE_ORDER.map((id) => TRANSCRIPT_LANGUAGES[id].nativeLabel);
  if (
    labels.join(",") !==
    "Hinglish (हिन्दी + English),हिन्दी (Hindi),Marathish (मराठी + English),मराठी (Marathi),اردو (Urdu),Telugish (తెలుగు + English),తెలుగు (Telugu),Tanglish (தமிழ் + English),தமிழ் (Tamil),Kannadish (ಕನ್ನಡ + English),ಕನ್ನಡ (Kannada),Manglish (മലയാളം + English),മലയാളം (Malayalam),Bengalish (বাংলা + English),বাংলা (Bengali),Gujaratish (ગુજરાતી + English),ગુજરાતી (Gujarati),Punjabish (ਪੰਜਾਬੀ + English),ਪੰਜਾਬੀ (Punjabi),অসমীয়া (Assamese),Odish (ଓଡ଼ିଆ + English),ଓଡ଼ିଆ (Odia),English,Español,Français,Deutsch,Português,中文,Svenska,Auto Detect"
  ) {
    throw new Error(`unexpected language order: ${labels.join(",")}`);
  }
}

{
  if (resolveWhisperLanguage("hinglish") !== "hi") {
    throw new Error("hinglish must decode with Whisper language hi");
  }
  if (resolveWhisperLanguage("hi") !== "hi") {
    throw new Error("hi must decode with Whisper language hi");
  }
  if (resolveWhisperLanguage("mr") !== "mr") {
    throw new Error("mr must decode with Whisper language mr");
  }
  if (resolveWhisperLanguage("ur") !== "ur") {
    throw new Error("ur must decode with Whisper language ur");
  }
  if (resolveWhisperLanguage("en") !== "en") {
    throw new Error("en must decode with Whisper language en");
  }
  if (resolveWhisperLanguage("auto") !== undefined) {
    throw new Error("auto must map to undefined for auto-detection");
  }
}

{
  for (const id of TRANSCRIPT_LANGUAGE_ORDER) {
    const info = TRANSCRIPT_LANGUAGES[id];
    // Tiles show a script sample, never an emoji flag; only auto has none.
    if (id !== "auto" && !info.glyph) throw new Error(`expected glyph for ${id}`);
    if (/\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(info.glyph)) {
      throw new Error(`glyph for ${id} must not be an emoji`);
    }
    if (!info.code) throw new Error(`expected code for ${id}`);
    if (!info.description) throw new Error(`expected description for ${id}`);
  }
}

console.log("ALL LANGUAGE TESTS PASSED");
