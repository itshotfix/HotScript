/**
 * Pure, dependency-free Urdu (Perso-Arabic) -> Devanagari script normalizer
 * for Hindi/Hinglish transcripts.
 *
 * Used strictly when Whisper/ASR emits Hindi speech in Urdu script even though
 * the user selected Hinglish, Hindi, or Marathi output mode. Never runs in
 * explicit Urdu (`ur`) or English (`en`) modes, never alters English Latin tokens,
 * and never invents words or alters word counts/timestamps.
 */

const URDU_SCRIPT_RE =
  /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/;

/** Diacritics / combining marks optional in unvocalized Urdu text. */
const URDU_STRIP_DIACRITICS_RE = /[\u064B-\u0652\u0654-\u065F\u0670\u0640]/g;

/** Normalize Arabic-script compatibility forms (Farsi/Arabic Yeh, Kaf, Heh) into canonical Urdu. */
function canonicalizeUrdu(text: string): string {
  return text
    .normalize("NFC")
    .replace(/\u064A|\u0649/g, "ی") // Arabic Yeh / Alef Maksura -> Farsi Yeh (U+06CC)
    .replace(/\u0643/g, "ک") // Arabic Kaf -> Keheh (U+06A9)
    .replace(/\u06C0/g, "ہ") // Heh with Yeh above -> Heh goal
    .replace(/\u0647/g, "ہ") // Arabic Heh -> Urdu Heh goal (unless followed handled separately)
    .replace(/\u0629/g, "ت") // Teh Marbuta
    .replace(/\u0623|\u0625/g, "ا"); // Alef with hamza -> Alef
}

/** Curated Hindustani/Hindi lexicon (exact forms, common inflections & nukta spelling). */
const URDU_TO_DEVANAGARI_LEXICON: Record<string, string> = {
  // Pronouns & demonstratives
  "مجھے": "मुझे",
  "مجھ": "मुझ",
  "میرا": "मेरा",
  "میری": "मेरी",
  "میرے": "मेरे",
  "ہم": "हम",
  "ہمیں": "हमें",
  "ہمارا": "हमारा",
  "ہماری": "हमारी",
  "ہمارے": "हमारे",
  "تم": "तुम",
  "تمہیں": "तुम्हें",
  "تمہارا": "तुम्हारा",
  "تمہاری": "तुम्हारी",
  "تمہارے": "तुम्हारे",
  "آپ": "आप",
  "آپکا": "आपका",
  "آپکی": "आपकी",
  "آپکے": "आपके",
  "یہ": "यह",
  "وہ": "वह",
  "اس": "इस",
  "اسے": "उसे",
  "اسکا": "इसका",
  "اسکی": "इसकी",
  "اسکے": "इसके",
  "ان": "इन",
  "انہیں": "उन्हें",
  "انکا": "उनका",
  "انکی": "उनकी",
  "انکے": "उनके",
  "اپنا": "अपना",
  "اپنی": "अपनी",
  "اپنے": "अपने",
  "خود": "ख़ुद",
  "کوئی": "कोई",
  "کچھ": "कुछ",
  "سب": "सब",
  "کون": "कौन",
  "کیا": "क्या",
  "کس": "किस",
  "کسی": "किसी",
  "کیوں": "क्यों",
  "کیونکہ": "क्योंकि",
  "کیونکہِ": "क्योंकि",
  "کیسے": "कैसे",
  "کیسا": "कैसा",
  "کیسی": "कैसी",
  "کب": "कब",
  "کہاں": "कहाँ",
  "یہاں": "यहाँ",
  "وہاں": "वहाँ",
  "جہاں": "जहाँ",
  "جو": "जो",
  "جس": "जिस",
  "جن": "जिन",
  "جب": "जब",
  "تب": "तब",

  // Postpositions, conjunctions & particles
  "کا": "का",
  "کی": "की",
  "کے": "के",
  "کو": "को",
  "سے": "से",
  "پر": "पर",
  "پہ": "पे",
  "تک": "तक",
  "نے": "ने",
  "اور": "और",
  "یا": "या",
  "تو": "तो",
  "بھی": "भी",
  "ہی": "ही",
  "نہیں": "नहीं",
  "نہ": "न",
  "مت": "मत",
  "ہاں": "हाँ",
  "جی": "जी",
  "لیکن": "लेकिन",
  "مگر": "मगर",
  "اگر": "अगर",
  "ورنہ": "वरना",
  "بلکہ": "बल्कि",
  "اسلئے": "इसलिए",
  "اسلیے": "इसलिए",
  "لیے": "लिए",
  "لئے": "लिए",
  "ساتھ": "साथ",
  "بعد": "बाद",
  "پہلے": "पहले",
  "پہلا": "पहला",
  "پہلی": "पहली",
  "بیچ": "बीच",
  "اندر": "अंदर",
  "باہر": "बाहर",
  "اوپر": "ऊपर",
  "نیچے": "नीचे",
  "آگے": "आगे",
  "پیچھے": "पीछे",
  "پاس": "पास",
  "دور": "दूर",
  "بارے": "बारे",
  "طرح": "तरह",
  "جیسے": "जैसे",
  "جیسا": "जैसा",
  "جیسی": "जैसी",
  "والا": "वाला",
  "والی": "वाली",
  "والے": "वाले",

  // Copula & core auxiliary verbs
  "ہے": "है",
  "ہیں": "हैं",
  "ہوں": "हूँ",
  "ہو": "हो",
  "تھا": "था",
  "تھی": "थी",
  "تھے": "थे",
  "تھیں": "थीं",
  "ہوگا": "होगा",
  "ہوگی": "होगी",
  "ہونگے": "होंगे",
  "ہوںگے": "होंगे",
  "ہوتا": "होता",
  "ہوتی": "होती",
  "ہوتے": "होते",
  "ہونا": "होना",
  "ہونی": "होनी",
  "ہونے": "होने",
  "ہوئی": "हुई",
  "ہوا": "हुआ",
  "ہوئے": "हुए",
  "ہوگیا": "होगया",

  // High-frequency verbs & inflections
  "کرنا": "करना",
  "کرنی": "करनी",
  "کرنے": "करने",
  "کرتا": "करता",
  "کرتی": "करती",
  "کرتے": "करते",
  "کر": "कर",
  "کرو": "करो",
  "کریں": "करें",
  "کریںگے": "करेंगे",
  "کرے": "करे",
  "کرےگا": "करेगा",
  "کرونگا": "करूँगा",
  "کرونگی": "करूँगी",
  "کیاگیا": "किया",
  "کئے": "किए",
  "کیے": "किए",
  "سیکھنا": "सीखना",
  "سیکھنی": "सीखनी",
  "سیکھنے": "सीखने",
  "سیکھتا": "सीखता",
  "سیکھتی": "सीखती",
  "سیکھتے": "सीखते",
  "سیکھ": "सीख",
  "سیکھو": "सीखो",
  "سیکھیں": "सीखें",
  "سمجھ": "समझ",
  "سمجھنا": "समझना",
  "سمجھنی": "समझनी",
  "سمجھنے": "समझने",
  "سمجھتا": "समझता",
  "سمجھتی": "समझती",
  "سمجھتے": "समझते",
  "سمجھا": "समझा",
  "سمجھی": "समझी",
  "سمجھے": "समझे",
  "دیکھ": "देख",
  "دیکھو": "देखो",
  "دیکھنا": "देखना",
  "دیکھنی": "देखनी",
  "دیکھنے": "देखने",
  "دیکھا": "देखा",
  "دیکھی": "देखी",
  "دیکھے": "देखे",
  "سن": "सुन",
  "سنو": "सुनो",
  "سننا": "सुनना",
  "سنا": "सुना",
  "بول": "बोल",
  "بولو": "बोलो",
  "بولنا": "बोलना",
  "بولا": "बोला",
  "بولی": "बोली",
  "بولے": "बोले",
  "بتا": "बता",
  "بتاو": "बताओ",
  "بتاؤ": "बताओ",
  "بتانا": "बताना",
  "بتایا": "बताया",
  "بتائی": "बताई",
  "بتائے": "बताए",
  "بن": "बन",
  "بنا": "बना",
  "بنانا": "बनाना",
  "بنانی": "बनानी",
  "بنانے": "बनाने",
  "بنایا": "बनाया",
  "بنائی": "बनाई",
  "بنائے": "बनाए",
  "جا": "जा",
  "جاو": "जाओ",
  "جاؤ": "जाओ",
  "جانا": "जाना",
  "جانی": "जानी",
  "جانے": "जाने",
  "جاتا": "जाता",
  "جاتی": "जाती",
  "جاتے": "जाते",
  "گیا": "गया",
  "گئی": "गई",
  "گئے": "गए",
  "آ": "आ",
  "آو": "आओ",
  "آؤ": "आओ",
  "آنا": "आना",
  "آنی": "आनी",
  "آنے": "आने",
  "آتا": "आता",
  "آتی": "आती",
  "آتے": "आते",
  "آیا": "आया",
  "آئی": "आई",
  "آئے": "आए",
  "لا": "ला",
  "لانا": "लाना",
  "لے": "ले",
  "لینا": "लेना",
  "لینی": "लेनी",
  "لینے": "लेने",
  "لیا": "लिया",
  "لی": "ली",
  "لئے_verb": "लिए",
  "دے": "दे",
  "دینا": "देना",
  "دینی": "देनी",
  "دینے": "देने",
  "دیا": "दिया",
  "دی": "दी",
  "دئے": "दिए",
  "دیے": "दिए",
  "رہنا": "रहना",
  "رہتا": "रहता",
  "رہتی": "रहती",
  "رہتے": "रहते",
  "رہا": "रहा",
  "رہی": "रही",
  "رہے": "रहे",
  "چاہیے": "चाहिए",
  "چاہئے": "चाहिए",
  "چاہتا": "चाहता",
  "چاہتی": "चाहती",
  "چاہتے": "चाहते",
  "چل": "चल",
  "چلو": "चलो",
  "چلنا": "चलना",
  "چلتا": "चलता",
  "چلتی": "चलती",
  "چلتے": "चलते",
  "مل": "मिल",
  "ملتا": "मिलता",
  "ملتی": "मिलती",
  "ملتے": "मिलते",
  "ملنا": "मिलना",
  "ملا": "मिला",
  "ملی": "मिली",
  "ملے": "मिले",
  "رکھ": "रख",
  "رکھنا": "रखना",
  "رکھا": "रखा",
  "رکھی": "रखी",
  "رکھے": "रखे",
  "سوچ": "सोच",
  "سوچنا": "सोचना",
  "سوچا": "सोचा",
  "سکتے": "सकते",
  "سکتا": "सकता",
  "سکتی": "सकती",
  "سکو": "सको",
  "پڑتا": "पड़ता",
  "پڑتی": "पड़ती",
  "پڑتے": "पड़ते",
  "پڑنا": "पड़ना",
  "پڑا": "पड़ा",
  "لگ": "लग",
  "لگتا": "लगता",
  "لگتی": "लगती",
  "لگتے": "लगते",
  "لگا": "लगा",
  "لگی": "लगी",
  "لگے": "लगे",
  "پتا": "पता",
  "پتہ": "पता",
  "شروع": "शुरू",
  "ختم": "ख़त्म",

  // Common nouns, adjectives, adverbs & nukta words
  "چیز": "चीज़",
  "چیزیں": "चीज़ें",
  "چیزوں": "चीज़ों",
  "بات": "बात",
  "باتیں": "बातें",
  "باتوں": "बातों",
  "کام": "काम",
  "نام": "नाम",
  "لوگ": "लोग",
  "لوگوں": "लोगों",
  "دوست": "दोस्त",
  "دوستو": "दोस्तों",
  "دوستوں": "दोस्तों",
  "یار": "यार",
  "بھائی": "भाई",
  "بہت": "बहुत",
  "زیادہ": "ज़्यादा",
  "کم": "कम",
  "تھوڑا": "थोड़ा",
  "تھوڑی": "थोड़ी",
  "تھوڑے": "थोड़े",
  "اچھا": "अच्छा",
  "اچھی": "अच्छी",
  "اچھے": "अच्छे",
  "برا": "बुरा",
  "بری": "बुरी",
  "برے": "बुरे",
  "نیا": "नया",
  "نئی": "नई",
  "نئے": "नए",
  "پرانا": "पुराना",
  "پرانی": "पुरानी",
  "پرانے": "पुराने",
  "بڑا": "बड़ा",
  "بڑی": "बड़ी",
  "بڑے": "बड़े",
  "چھوٹا": "छोटा",
  "چھوٹی": "छोटी",
  "چھوٹے": "छोटे",
  "صحیح": "सही",
  "غلط": "ग़लत",
  "بالکل": "बिल्कुल",
  "ضرور": "ज़रूर",
  "ضروری": "ज़रूरी",
  "شاید": "शायद",
  "صرف": "सिर्फ़",
  "وقت": "वक़्त",
  "آج": "आज",
  "کل": "कल",
  "اب": "अब",
  "ابھی": "अभी",
  "پھر": "फिर",
  "ہمیشہ": "हमेशा",
  "کبھی": "कभी",
  "جلدی": "जल्दी",
  "آسان": "आसान",
  "مشکل": "मुश्किल",
  "مطلب": "मतलब",
  "مسئلہ": "मसला",
  "فائدہ": "फ़ायदा",
  "فرق": "फ़र्क़",
  "فیصلہ": "फ़ैसला",
  "زندگی": "ज़िंदगी",
  "دنیا": "दुनिया",
  "ہندی": "हिंदी",
  "اردو": "उर्दू",
  "انگریزی": "अंग्रेज़ी",
  "گھر": "घर",
  "پانی": "पानी",
  "دن": "दिन",
  "رات": "रात",
  "صبح": "सुबह",
  "شام": "शाम",
  "سال": "साल",
  "مہینہ": "महीना",
  "ایک": "एक",
  "دو": "दो",
  "تین": "तीन",
  "چار": "चार",
  "پانچ": "पाँच",
  "چھ": "छह",
  "سات": "सात",
  "آٹھ": "आठ",
  "نو": "नौ",
  "دس": "दस",
  "سو": "सौ",
  "ہزار": "हज़ार",
  "لاکھ": "लाख",
  "نمستے": "नमस्ते",
  "شکریہ": "शुक्रिया",
  "ٹھیک": "ठीक",

  // Creator/tech loanwords transcribed in Urdu script (further refined by Hinglish table)
  "ویڈیو": "वीडियो",
  "ویڈیوز": "वीडियोज़",
  "آڈیو": "ऑडियो",
  "فائل": "फाइल",
  "ٹول": "टूल",
  "ٹولز": "टूल्स",
  "ایپ": "ऐप",
  "ماڈل": "मॉडल",
  "سسٹم": "सिस्टम",
  "ٹائم": "टाइम",
  "فون": "फ़ोन",
  "انٹرنیٹ": "इंटरनेट",
};

const PROSE_FIRST_PERSON_NEXT = new Set([
  "بھی",
  "نے",
  "ہی",
  "تو",
  "خود",
  "اپنا",
  "اپنی",
  "اپنے",
  "اس",
  "یہ",
  "وہ",
  "آپ",
  "تم",
  "آج",
  "اب",
  "ابھی",
  "کل",
  "کچھ",
  "ایک",
  "ہوں",
  "تھا",
  "تھی",
  "کر",
  "کرتا",
  "کرتی",
  "گیا",
  "گئی",
  "آیا",
  "آئی",
  "چاہتا",
  "چاہتی",
]);

const DOCHASHMI_MAP: Record<string, string> = {
  "بھ": "भ",
  "پھ": "फ",
  "تھ": "थ",
  "ٹھ": "ठ",
  "جھ": "झ",
  "چھ": "छ",
  "دھ": "ध",
  "ڈھ": "ढ",
  "ڑھ": "ढ़",
  "کھ": "ख",
  "گھ": "घ",
  "لھ": "ल्ह",
  "مھ": "म्ह",
  "نھ": "न्ह",
  "وھ": "व्ह",
  "رھ": "र्ह",
};

const CONSONANT_MAP: Record<string, string> = {
  "ب": "ब",
  "پ": "प",
  "ت": "त",
  "ٹ": "ट",
  "ث": "स",
  "ج": "ज",
  "چ": "च",
  "ح": "ह",
  "خ": "ख़",
  "د": "द",
  "ڈ": "ड",
  "ذ": "ज़",
  "ر": "र",
  "ڑ": "ड़",
  "ز": "ज़",
  "ژ": "झ़",
  "س": "स",
  "ش": "श",
  "ص": "स",
  "ض": "ज़",
  "ط": "त",
  "ظ": "ज़",
  "ع": "अ",
  "غ": "ग़",
  "ف": "फ़",
  "ق": "क़",
  "ک": "क",
  "گ": "ग",
  "ل": "ल",
  "م": "म",
  "ن": "न",
  "ں": "ं",
  "و": "व",
  "ہ": "ह",
  "ھ": "ह",
  "ء": "",
  "ئ": "इ",
  "ی": "य",
  "ے": "ए",
};

const URDU_DIGITS: Record<string, string> = {
  "۰": "0",
  "۱": "1",
  "۲": "2",
  "۳": "3",
  "۴": "4",
  "۵": "5",
  "۶": "6",
  "۷": "7",
  "۸": "8",
  "۹": "9",
  "٠": "0",
  "١": "1",
  "٢": "2",
  "٣": "3",
  "٤": "4",
  "٥": "5",
  "٦": "6",
  "٧": "7",
  "٨": "8",
  "٩": "9",
};

const URDU_PUNCT: Record<string, string> = {
  "۔": "।",
  "،": ",",
  "؟": "?",
  "؛": ";",
};

const UNSUPPORTED_ARABIC_LIGATURES_RE = /[\uFB50-\uFDFF\uFE70-\uFEFF\u0610-\u061E]/;
const VOWEL_LETTERS = new Set(["ا", "آ", "و", "ی", "ے", "ع", "ہ"]);

export function hasUrduScript(text: string): boolean {
  return URDU_SCRIPT_RE.test(text);
}

export function normalizeUrduDigitsAndPunct(text: string): string {
  return text
    .replace(/[۰-۹٠-٩]/g, (d) => URDU_DIGITS[d] ?? d)
    .replace(/[۔،؟؛]/g, (p) => URDU_PUNCT[p] ?? p);
}

/**
 * Orthographic fallback transliterator for Urdu-script Hindustani tokens not in
 * the curated lexicon. Preserves aspirates, nukta consonants, and final vowels.
 */
function transliterateUrduOrthographic(rawCore: string): string | null {
  const cleaned = canonicalizeUrdu(rawCore).replace(URDU_STRIP_DIACRITICS_RE, "");
  if (!cleaned) return null;

  // Guard: refuse Arabic presentation ligatures or overly ambiguous long
  // consonantal skeletons (>= 5 letters without any mater lectionis vowel).
  if (UNSUPPORTED_ARABIC_LIGATURES_RE.test(cleaned)) return null;
  const chars = [...cleaned];
  const hasAnyVowelLetter = chars.some((ch) => VOWEL_LETTERS.has(ch));
  if (!hasAnyVowelLetter && chars.length >= 5) {
    return null;
  }

  // Ensure every remaining non-ASCII char is within our known Urdu alphabet.
  for (const ch of chars) {
    if (
      ch === "ا" ||
      ch === "آ" ||
      ch === "أ" ||
      ch === "إ" ||
      ch === "ؤ" ||
      ch === "ّ" ||
      ch === "\u200C" ||
      ch === "\u200D" ||
      ch in CONSONANT_MAP
    ) {
      continue;
    }
    return null;
  }

  let out = "";
  let i = 0;

  // Initial vowel carrier handling
  if (chars[0] === "آ") {
    out += "आ";
    i = 1;
  } else if (chars[0] === "ا") {
    if (chars[1] === "و") {
      out += "ओ";
      i = 2;
    } else if (chars[1] === "ی") {
      out += "ई";
      i = 2;
    } else {
      out += "अ";
      i = 1;
    }
  }

  while (i < chars.length) {
    const ch = chars[i];
    const next = chars[i + 1];
    const isLast = i === chars.length - 1;

    if (ch === "\u200C" || ch === "\u200D") {
      i += 1;
      continue;
    }

    // Aspirated digraphs (consonant + دو چشمی ھ)
    if (next === "ھ") {
      const digraph = ch + next;
      if (digraph in DOCHASHMI_MAP) {
        out += DOCHASHMI_MAP[digraph];
        i += 2;
        continue;
      }
    }

    // Plural/nasalized endings: ی + ں -> ें (after consonant) / ईं (if vowel-only)
    if (ch === "ی" && next === "ں" && i + 2 === chars.length) {
      out += out.length > 0 ? "ें" : "ईं";
      i += 2;
      continue;
    }
    if (ch === "و" && next === "ں" && i + 2 === chars.length) {
      out += "ों";
      i += 2;
      continue;
    }
    if (ch === "ا" && next === "ں" && i + 2 === chars.length) {
      out += "ाँ";
      i += 2;
      continue;
    }

    // Medial/final long vowels
    if (ch === "آ" || ch === "ا") {
      out += isLast && out.length === 0 ? "आ" : "ा";
      i += 1;
      continue;
    }
    if (ch === "و") {
      // Medial/final و is usually 'ो' or 'ू' after consonant; initial was handled or 'व'
      out += i === 0 ? "व" : "ो";
      i += 1;
      continue;
    }
    if (ch === "ی") {
      out += i === 0 ? "य" : "ी";
      i += 1;
      continue;
    }
    if (ch === "ے") {
      out += isLast ? "े" : "े";
      i += 1;
      continue;
    }
    if (ch === "ہ" && isLast && out.length >= 1) {
      // Final silent/a-ending heh goal (e.g. جگہ / پتہ)
      out += "ा";
      i += 1;
      continue;
    }
    if (ch === "ع") {
      out += i === 0 ? "अ" : "ा";
      i += 1;
      continue;
    }

    if (ch in CONSONANT_MAP) {
      out += CONSONANT_MAP[ch];
      i += 1;
      continue;
    }

    return null;
  }

  return out.length > 0 ? out.normalize("NFC") : null;
}

export interface UrduConversionResult {
  text: string;
  converted: boolean;
  needsReview: boolean;
}

/**
 * Convert a single Urdu-script token (excluding surrounding punctuation) into
 * Devanagari while preserving context sensitivity for `میں` (मैं vs में).
 */
export function convertUrduTokenToDevanagari(
  core: string,
  context?: { prevCore?: string; nextCore?: string; afterSentenceBreak?: boolean }
): UrduConversionResult {
  if (!core || !hasUrduScript(core)) {
    return { text: core, converted: false, needsReview: false };
  }

  const normalizedDigits = normalizeUrduDigitsAndPunct(core);
  if (!hasUrduScript(normalizedDigits)) {
    return { text: normalizedDigits, converted: true, needsReview: false };
  }

  const canonical = canonicalizeUrdu(normalizedDigits).replace(
    URDU_STRIP_DIACRITICS_RE,
    ""
  );

  // Context-sensitive disambiguation of `میں` ("मैं" subject pronoun vs "में" locative postposition)
  if (canonical === "میں") {
    const nextCanon = context?.nextCore
      ? canonicalizeUrdu(context.nextCore).replace(URDU_STRIP_DIACRITICS_RE, "")
      : "";
    const prevEmpty = !context?.prevCore || context.afterSentenceBreak;
    if (prevEmpty || (nextCanon && PROSE_FIRST_PERSON_NEXT.has(nextCanon))) {
      return { text: "मैं", converted: true, needsReview: false };
    }
    return { text: "में", converted: true, needsReview: false };
  }

  const exact = URDU_TO_DEVANAGARI_LEXICON[canonical];
  if (exact) {
    return { text: exact.normalize("NFC"), converted: true, needsReview: false };
  }

  const fallback = transliterateUrduOrthographic(canonical);
  if (fallback) {
    return { text: fallback, converted: true, needsReview: false };
  }

  return { text: core, converted: false, needsReview: true };
}
