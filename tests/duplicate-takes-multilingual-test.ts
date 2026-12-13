/**
 * Duplicate-take detection across every supported transcript language:
 * restarts, full retakes, false starts, marked self-corrections, and the
 * things that must never be cut (parallel sentences, lists, emphatic
 * repetition, far-apart intro/outro lines). Ends with a randomized run that
 * checks the safety invariants on mixed-language noise.
 *
 * Run: npx tsx tests/duplicate-takes-multilingual-test.ts
 */
import { analyzeDuplicateTakes, planDuplicateRemoval } from "../lib/duplicateTakes";
import type { Word } from "../lib/types";
import type { TranscriptLanguage } from "../lib/languages";

/** "|" marks a 0.9s pause; "~" a 0.35s pause; "||" a 200s gap. Other tokens 0.38s apart. */
function build(text: string): Word[] {
  const words: Word[] = [];
  let cursor = 0.5;
  let id = 0;
  for (const tok of text.split(/\s+/).filter(Boolean)) {
    if (tok === "|") {
      cursor += 0.9;
      continue;
    }
    if (tok === "~") {
      cursor += 0.35;
      continue;
    }
    if (tok === "||") {
      cursor += 200;
      continue;
    }
    words.push({
      id: id++,
      text: tok,
      start: +cursor.toFixed(3),
      end: +(cursor + 0.28).toFixed(3),
      speaker: 0,
      deleted: false,
    });
    cursor += 0.38 + (/[।۔。,،]$/.test(tok) ? 0.4 : 0);
  }
  return words;
}

interface Case {
  name: string;
  lang: TranscriptLanguage;
  input: string;
  expected: string;
}

function clean(c: Case) {
  const words = build(c.input);
  const analysis = analyzeDuplicateTakes(words, { language: c.lang });
  const removal = planDuplicateRemoval(words, analysis);
  const cut = new Set(removal.plan.wordIds);
  return {
    out: words
      .filter((w) => !cut.has(w.id))
      .map((w) => w.text)
      .join(" "),
    review: removal.reviewGroups.length,
    broken: removal.plan.brokenSentenceCount,
  };
}

const strip = (s: string) =>
  s
    .split(/\s+/)
    .filter((t) => t !== "|" && t !== "~" && t !== "||" && t)
    .join(" ");

const CASES: Case[] = [
  // ---------- English ----------
  {
    name: "en full retake, later longer",
    lang: "en",
    input:
      "So today I want to show you my new app. | So today I want to show you my new app that edits videos.",
    expected: "So today I want to show you my new app that edits videos.",
  },
  {
    name: "en inline restart",
    lang: "en",
    input: "The best way to ~ the best way to learn coding is by building projects.",
    expected: "the best way to learn coding is by building projects.",
  },
  {
    name: "en dash restart",
    lang: "en",
    input: "What I really want- what I really want is a faster editor.",
    expected: "what I really want is a faster editor.",
  },
  {
    name: "en one-word false start",
    lang: "en",
    input: "So. | So today we are going to talk about pricing.",
    expected: "So today we are going to talk about pricing.",
  },
  {
    name: "en two-word false start",
    lang: "en",
    input: "In this | in this video I will explain the setup.",
    expected: "in this video I will explain the setup.",
  },
  {
    name: "en self-correction",
    lang: "en",
    input: "Then you turn left, no, turn right at the light.",
    expected: "Then you turn right at the light.",
  },
  {
    name: "en parallel (keep)",
    lang: "en",
    input: "I will show you this and I will show you that.",
    expected: "I will show you this and I will show you that.",
  },
  {
    name: "en list (keep)",
    lang: "en",
    input: "We need eggs, we need milk, we need bread.",
    expected: "We need eggs, we need milk, we need bread.",
  },
  {
    name: "en three takes",
    lang: "en",
    input:
      "Welcome back to the channel. | Welcome back to my channel. | Welcome back to the channel everyone.",
    expected: "Welcome back to the channel everyone.",
  },
  {
    name: "en separate topics (keep)",
    lang: "en",
    input: "The camera matters a lot. | Lighting matters even more than the camera.",
    expected: "The camera matters a lot. | Lighting matters even more than the camera.",
  },
  {
    name: "en repeated span inside a run",
    lang: "en",
    input:
      "I will release the app this month and if you want I will release the app this month completely free so follow me.",
    expected: "and if you want I will release the app this month completely free so follow me.",
  },
  {
    name: "en contractions",
    lang: "en",
    input: "I'm going to show you how it works. | I am going to show you how it works.",
    expected: "I am going to show you how it works.",
  },
  {
    name: "en two years sharing an opening (keep)",
    lang: "en",
    input:
      "He worked on the accords, nineteen seventy eight; nineteen seventies relations with China.",
    expected:
      "He worked on the accords, nineteen seventy eight; nineteen seventies relations with China.",
  },
  {
    name: "en number restart said again exactly",
    lang: "en",
    input: "It costs 500 rupees ~ 500 rupees for the full course.",
    expected: "It costs 500 rupees for the full course.",
  },
  {
    name: "te 1978; 1970s (keep)",
    lang: "te",
    input: "క్యాంప్ డేవిడ్ అకార్డ్స్, పందొమ్మిది వందల డెబ్బై ఎనిమిది; పందొమ్మిది వందల డెబ్బైల చివరిలో సంబంధాలు.",
    expected: "క్యాంప్ డేవిడ్ అకార్డ్స్, పందొమ్మిది వందల డెబ్బై ఎనిమిది; పందొమ్మిది వందల డెబ్బైల చివరిలో సంబంధాలు.",
  },
  // ---------- Spanish ----------
  {
    name: "es full retake",
    lang: "es",
    input: "Bienvenidos a mi canal de cocina. | Bienvenidos a mi canal de cocina.",
    expected: "Bienvenidos a mi canal de cocina.",
  },
  {
    name: "es inline restart",
    lang: "es",
    input: "Hoy vamos a hablar de ~ hoy vamos a hablar de la inteligencia artificial.",
    expected: "hoy vamos a hablar de la inteligencia artificial.",
  },
  {
    name: "es parallel (keep)",
    lang: "es",
    input: "Quiero esto y quiero aquello.",
    expected: "Quiero esto y quiero aquello.",
  },
  {
    name: "es accents",
    lang: "es",
    input: "La edición es muy rápida. | La edicion es muy rapida y sencilla.",
    expected: "La edicion es muy rapida y sencilla.",
  },
  // ---------- French ----------
  {
    name: "fr restart",
    lang: "fr",
    input:
      "Aujourd'hui je vais vous montrer ~ aujourd'hui je vais vous montrer comment monter une vidéo.",
    expected: "aujourd'hui je vais vous montrer comment monter une vidéo.",
  },
  {
    name: "fr full retake",
    lang: "fr",
    input: "Merci d'avoir regardé cette vidéo. | Merci d'avoir regardé cette vidéo.",
    expected: "Merci d'avoir regardé cette vidéo.",
  },
  // ---------- German ----------
  {
    name: "de restart",
    lang: "de",
    input: "Heute zeige ich euch, wie man- heute zeige ich euch, wie man Videos schneidet.",
    expected: "heute zeige ich euch, wie man Videos schneidet.",
  },
  {
    name: "de full retake",
    lang: "de",
    input: "Das ist der wichtigste Schritt. | Das ist der wichtigste Schritt überhaupt.",
    expected: "Das ist der wichtigste Schritt überhaupt.",
  },
  {
    name: "de different (keep)",
    lang: "de",
    input: "Die Kamera ist wichtig. | Das Licht ist wichtiger.",
    expected: "Die Kamera ist wichtig. | Das Licht ist wichtiger.",
  },
  // ---------- Portuguese ----------
  {
    name: "pt restart",
    lang: "pt",
    input: "Neste vídeo eu vou ~ neste vídeo eu vou mostrar como editar mais rápido.",
    expected: "neste vídeo eu vou mostrar como editar mais rápido.",
  },
  // ---------- Swedish ----------
  {
    name: "sv restart",
    lang: "sv",
    input: "Idag ska jag visa er hur man ~ idag ska jag visa er hur man redigerar video.",
    expected: "idag ska jag visa er hur man redigerar video.",
  },
  {
    name: "sv full retake",
    lang: "sv",
    input: "Tack för att ni tittade. | Tack för att ni tittade.",
    expected: "Tack för att ni tittade.",
  },
  // ---------- Hindi ----------
  {
    name: "hi restart",
    lang: "hi",
    input: "आज मैं आपको दिखाऊंगा कि ~ आज मैं आपको दिखाऊंगा कि वीडियो कैसे एडिट करते हैं।",
    expected: "आज मैं आपको दिखाऊंगा कि वीडियो कैसे एडिट करते हैं।",
  },
  {
    name: "hi full retake",
    lang: "hi",
    input: "मेरे चैनल पर आपका स्वागत है। | मेरे चैनल पर आपका स्वागत है।",
    expected: "मेरे चैनल पर आपका स्वागत है।",
  },
  {
    name: "hi parallel (keep)",
    lang: "hi",
    input: "मैं आपको ये दिखाऊंगा और मैं आपको वो दिखाऊंगा।",
    expected: "मैं आपको ये दिखाऊंगा और मैं आपको वो दिखाऊंगा।",
  },
  // ---------- Hinglish ----------
  {
    name: "hinglish cross-script retake",
    lang: "hinglish",
    input: "aaj main aapko ek naya feature dikhaunga. | आज मैं आपको एक नया feature दिखाऊंगा।",
    expected: "आज मैं आपको एक नया feature दिखाऊंगा।",
  },
  // ---------- Marathi ----------
  {
    name: "mr restart",
    lang: "mr",
    input: "आज मी तुम्हाला दाखवणार आहे की ~ आज मी तुम्हाला दाखवणार आहे की व्हिडिओ कसा एडिट करायचा.",
    expected: "आज मी तुम्हाला दाखवणार आहे की व्हिडिओ कसा एडिट करायचा.",
  },
  {
    name: "mr full retake",
    lang: "mr",
    input: "माझ्या चॅनेलवर तुमचं स्वागत आहे. | माझ्या चॅनेलवर तुमचं स्वागत आहे.",
    expected: "माझ्या चॅनेलवर तुमचं स्वागत आहे.",
  },
  // ---------- Urdu ----------
  {
    name: "ur restart",
    lang: "ur",
    input: "آج میں آپ کو دکھاؤں گا کہ ~ آج میں آپ کو دکھاؤں گا کہ ویڈیو کیسے ایڈٹ کرتے ہیں۔",
    expected: "آج میں آپ کو دکھاؤں گا کہ ویڈیو کیسے ایڈٹ کرتے ہیں۔",
  },
  {
    name: "ur full retake",
    lang: "ur",
    input: "میرے چینل پر آپ کا خوش آمدید۔ | میرے چینل پر آپ کا خوش آمدید۔",
    expected: "میرے چینل پر آپ کا خوش آمدید۔",
  },
  // ---------- Chinese ----------
  {
    name: "zh restart",
    lang: "zh",
    input: "今天 我 想 给 大家 ~ 今天 我 想 给 大家 介绍 一个 新 的 应用。",
    expected: "今天 我 想 给 大家 介绍 一个 新 的 应用。",
  },
  {
    name: "zh full retake",
    lang: "zh",
    input: "欢迎 来到 我 的 频道。 | 欢迎 来到 我 的 频道。",
    expected: "欢迎 来到 我 的 频道。",
  },
  {
    name: "zh different (keep)",
    lang: "zh",
    input: "这个 相机 很 好。 | 这个 灯光 更 重要。",
    expected: "这个 相机 很 好。 | 这个 灯光 更 重要。",
  },
  // ---------- Things that must NOT be cut ----------
  {
    name: "en emphatic no (keep)",
    lang: "en",
    input: "No, no, that is wrong.",
    expected: "No, no, that is wrong.",
  },
  {
    name: "en very very (keep)",
    lang: "en",
    input: "That was very very good.",
    expected: "That was very very good.",
  },
  {
    name: "hi bahut bahut (keep)",
    lang: "hi",
    input: "आपका बहुत बहुत धन्यवाद।",
    expected: "आपका बहुत बहुत धन्यवाद।",
  },
  {
    name: "en said no (keep)",
    lang: "en",
    input: "I said no, I said it twice.",
    expected: "I said no, I said it twice.",
  },
  {
    name: "en steps (keep)",
    lang: "en",
    input: "Step one is to open the app. | Step two is to open the editor.",
    expected: "Step one is to open the app. | Step two is to open the editor.",
  },
  {
    name: "en sequence list (keep)",
    lang: "en",
    input: "First we cut, then we color, then we export.",
    expected: "First we cut, then we color, then we export.",
  },
  {
    name: "en intro and outro far apart (keep)",
    lang: "en",
    input: "Hey guys welcome back to my channel. || Hey guys welcome back to my channel.",
    expected: "Hey guys welcome back to my channel. || Hey guys welcome back to my channel.",
  },
  // ---------- More languages: corrections and false starts ----------
  {
    name: "es marked correction",
    lang: "es",
    input: "Gira a la izquierda, perdón, gira a la derecha.",
    expected: "gira a la derecha.",
  },
  {
    name: "de marked correction",
    lang: "de",
    input: "Wir treffen uns am Montag, nein, wir treffen uns am Dienstag.",
    expected: "wir treffen uns am Dienstag.",
  },
  {
    name: "hi marked correction",
    lang: "hi",
    input: "हम कल चलेंगे, नहीं, हम परसों चलेंगे।",
    expected: "हम परसों चलेंगे।",
  },
  {
    name: "zh marked correction",
    lang: "zh",
    input: "我们 明天 见, 不对, 我们 后天 见。",
    expected: "我们 后天 见。",
  },
  {
    name: "mr false start",
    lang: "mr",
    input: "तर | तर आज आपण बघूया व्हिडिओ कसा बनवायचा.",
    expected: "तर आज आपण बघूया व्हिडिओ कसा बनवायचा.",
  },
  {
    name: "ur false start",
    lang: "ur",
    input: "تو | تو آج ہم ویڈیو ایڈیٹنگ کے بارے میں بات کریں گے۔",
    expected: "تو آج ہم ویڈیو ایڈیٹنگ کے بارے میں بات کریں گے۔",
  },
  {
    name: "fr false start",
    lang: "fr",
    input: "Alors... | Alors aujourd'hui on parle de montage.",
    expected: "Alors aujourd'hui on parle de montage.",
  },
  {
    name: "pt full retake",
    lang: "pt",
    input: "Obrigado por assistir este vídeo. | Obrigado por assistir este vídeo.",
    expected: "Obrigado por assistir este vídeo.",
  },
  {
    name: "sv parallel (keep)",
    lang: "sv",
    input: "Jag gillar kaffe och jag gillar te.",
    expected: "Jag gillar kaffe och jag gillar te.",
  },
  // ---------- Indian languages in their own scripts ----------
  {
    name: "bn restart",
    lang: "bn",
    input: "আজ আমি তোমাদের দেখাবো ~ আজ আমি তোমাদের দেখাবো কীভাবে ভিডিও এডিট করতে হয়।",
    expected: "আজ আমি তোমাদের দেখাবো কীভাবে ভিডিও এডিট করতে হয়।",
  },
  {
    name: "bn full retake",
    lang: "bn",
    input: "আমার চ্যানেলে আপনাদের স্বাগতম। | আমার চ্যানেলে আপনাদের স্বাগতম।",
    expected: "আমার চ্যানেলে আপনাদের স্বাগতম।",
  },
  {
    name: "bn parallel (keep)",
    lang: "bn",
    input: "আমি তোমাকে এটা দেখাবো আর আমি তোমাকে ওটা দেখাবো।",
    expected: "আমি তোমাকে এটা দেখাবো আর আমি তোমাকে ওটা দেখাবো।",
  },
  {
    name: "ta restart",
    lang: "ta",
    input:
      "இன்று நான் உங்களுக்கு காட்டப் போகிறேன் ~ இன்று நான் உங்களுக்கு காட்டப் போகிறேன் வீடியோ எப்படி எடிட் செய்வது.",
    expected: "இன்று நான் உங்களுக்கு காட்டப் போகிறேன் வீடியோ எப்படி எடிட் செய்வது.",
  },
  {
    name: "ta full retake",
    lang: "ta",
    input: "என் சேனலுக்கு உங்களை அன்புடன் வரவேற்கிறேன். | என் சேனலுக்கு உங்களை அன்புடன் வரவேற்கிறேன்.",
    expected: "என் சேனலுக்கு உங்களை அன்புடன் வரவேற்கிறேன்.",
  },
  {
    name: "te restart",
    lang: "te",
    input: "ఈ రోజు నేను మీకు చూపిస్తాను ~ ఈ రోజు నేను మీకు చూపిస్తాను వీడియో ఎలా ఎడిట్ చేయాలో.",
    expected: "ఈ రోజు నేను మీకు చూపిస్తాను వీడియో ఎలా ఎడిట్ చేయాలో.",
  },
  {
    name: "te full retake (ZWNJ)",
    lang: "te",
    input: "అందరికీ నమస్కారం, నా ఛానెల్\u200Cకి మీకు స్వాగతం. | అందరికీ నమస్కారం, నా ఛానెల్కి మీకు స్వాగతం.",
    expected: "అందరికీ నమస్కారం, నా ఛానెల్కి మీకు స్వాగతం.",
  },
  {
    name: "kn restart",
    lang: "kn",
    input: "ಇವತ್ತು ನಾನು ನಿಮಗೆ ತೋರಿಸುತ್ತೇನೆ ~ ಇವತ್ತು ನಾನು ನಿಮಗೆ ತೋರಿಸುತ್ತೇನೆ ವೀಡಿಯೊ ಹೇಗೆ ಎಡಿಟ್ ಮಾಡುವುದು.",
    expected: "ಇವತ್ತು ನಾನು ನಿಮಗೆ ತೋರಿಸುತ್ತೇನೆ ವೀಡಿಯೊ ಹೇಗೆ ಎಡಿಟ್ ಮಾಡುವುದು.",
  },
  {
    name: "kn parallel (keep)",
    lang: "kn",
    input: "ನಾನು ನಿಮಗೆ ಇದನ್ನು ತೋರಿಸುತ್ತೇನೆ ಮತ್ತು ನಾನು ನಿಮಗೆ ಅದನ್ನು ತೋರಿಸುತ್ತೇನೆ.",
    expected: "ನಾನು ನಿಮಗೆ ಇದನ್ನು ತೋರಿಸುತ್ತೇನೆ ಮತ್ತು ನಾನು ನಿಮಗೆ ಅದನ್ನು ತೋರಿಸುತ್ತೇನೆ.",
  },
  {
    name: "ml restart",
    lang: "ml",
    input: "ഇന്ന് ഞാൻ നിങ്ങളെ കാണിക്കാം ~ ഇന്ന് ഞാൻ നിങ്ങളെ കാണിക്കാം വീഡിയോ എങ്ങനെ എഡിറ്റ് ചെയ്യാം.",
    expected: "ഇന്ന് ഞാൻ നിങ്ങളെ കാണിക്കാം വീഡിയോ എങ്ങനെ എഡിറ്റ് ചെയ്യാം.",
  },
  {
    name: "ml full retake (two chillu encodings)",
    lang: "ml",
    input: "എന്റെ ചാനലിലേക്ക് എല്ലാവർക്കും സ്വാഗതം. | എന്റെ ചാനലിലേക്ക് എല്ലാവര്\u200Dക്കും സ്വാഗതം.",
    expected: "എന്റെ ചാനലിലേക്ക് എല്ലാവര്\u200Dക്കും സ്വാഗതം.",
  },
  {
    name: "gu restart",
    lang: "gu",
    input: "આજે હું તમને બતાવીશ કે ~ આજે હું તમને બતાવીશ કે વીડિયો કેવી રીતે એડિટ કરવો.",
    expected: "આજે હું તમને બતાવીશ કે વીડિયો કેવી રીતે એડિટ કરવો.",
  },
  {
    name: "gu full retake",
    lang: "gu",
    input: "મારી ચેનલમાં તમારું સ્વાગત છે. | મારી ચેનલમાં તમારું સ્વાગત છે.",
    expected: "મારી ચેનલમાં તમારું સ્વાગત છે.",
  },
  {
    name: "pa restart",
    lang: "pa",
    input: "ਅੱਜ ਮੈਂ ਤੁਹਾਨੂੰ ਦਿਖਾਵਾਂਗਾ ਕਿ ~ ਅੱਜ ਮੈਂ ਤੁਹਾਨੂੰ ਦਿਖਾਵਾਂਗਾ ਕਿ ਵੀਡੀਓ ਕਿਵੇਂ ਐਡਿਟ ਕਰਨੀ ਹੈ।",
    expected: "ਅੱਜ ਮੈਂ ਤੁਹਾਨੂੰ ਦਿਖਾਵਾਂਗਾ ਕਿ ਵੀਡੀਓ ਕਿਵੇਂ ਐਡਿਟ ਕਰਨੀ ਹੈ।",
  },
  {
    name: "pa full retake",
    lang: "pa",
    input: "ਮੇਰੇ ਚੈਨਲ ਤੇ ਤੁਹਾਡਾ ਸਵਾਗਤ ਹੈ। | ਮੇਰੇ ਚੈਨਲ ਤੇ ਤੁਹਾਡਾ ਸਵਾਗਤ ਹੈ।",
    expected: "ਮੇਰੇ ਚੈਨਲ ਤੇ ਤੁਹਾਡਾ ਸਵਾਗਤ ਹੈ।",
  },
  {
    name: "or restart",
    lang: "or",
    input: "ଆଜି ମୁଁ ଆପଣଙ୍କୁ ଦେଖାଇବି ~ ଆଜି ମୁଁ ଆପଣଙ୍କୁ ଦେଖାଇବି କିପରି ଭିଡିଓ ଏଡିଟ୍ କରିବେ।",
    expected: "ଆଜି ମୁଁ ଆପଣଙ୍କୁ ଦେଖାଇବି କିପରି ଭିଡିଓ ଏଡିଟ୍ କରିବେ।",
  },
  {
    name: "or full retake",
    lang: "or",
    input: "ମୋ ଚ୍ୟାନେଲକୁ ଆପଣଙ୍କୁ ସ୍ୱାଗତ। | ମୋ ଚ୍ୟାନେଲକୁ ଆପଣଙ୍କୁ ସ୍ୱାଗତ।",
    expected: "ମୋ ଚ୍ୟାନେଲକୁ ଆପଣଙ୍କୁ ସ୍ୱାଗତ।",
  },
  {
    name: "or parallel (keep)",
    lang: "or",
    input: "ମୁଁ ଏହା ଦେଖାଇବି ଏବଂ ମୁଁ ସେହା ଦେଖାଇବି।",
    expected: "ମୁଁ ଏହା ଦେଖାଇବି ଏବଂ ମୁଁ ସେହା ଦେଖାଇବି।",
  },
  {
    name: "as restart",
    lang: "as",
    input: "আজি মই আপোনালোকক দেখুৱাম ~ আজি মই আপোনালোকক দেখুৱাম কেনেকৈ ভিডিঅ এডিট কৰিব লাগে।",
    expected: "আজি মই আপোনালোকক দেখুৱাম কেনেকৈ ভিডিঅ এডিট কৰিব লাগে।",
  },
  {
    name: "as full retake",
    lang: "as",
    input: "মোৰ চেনেললৈ আপোনালোকক স্বাগতম। | মোৰ চেনেললৈ আপোনালোকক স্বাগতম।",
    expected: "মোৰ চেনেললৈ আপোনালোকক স্বাগতম।",
  },
  {
    name: "auto mixed retake",
    lang: "auto",
    input: "Today I will show you the timeline. | Today I will show you the new timeline.",
    expected: "Today I will show you the new timeline.",
  },
];

function fuzzInvariants() {
  const vocab =
    "I will show you the app today we are going to edit video so और मैं आपको ये वो दिखाऊंगा आज वीडियो আজ আমি ভিডিও இன்று நான் வீடியோ ఈ రోజు నేను ಇವತ್ತು ನಾನು ഇന്ന് ഞാൻ નમસ્તે હું ਅੱਜ ਮੈਂ মই hoy vamos a ver el vídeo heute zeige ich euch das 今天 我 想 给 大家 介绍 آج میں آپ کو دکھاؤں گا no नहीं, perdón, nein, .".split(
      " "
    );
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const langs: TranscriptLanguage[] = [
    "hinglish",
    "hi",
    "mr",
    "en",
    "ur",
    "auto",
    "es",
    "fr",
    "de",
    "pt",
    "zh",
    "sv",
    "bn",
    "ta",
    "te",
    "kn",
    "ml",
    "gu",
    "pa",
    "as",
    "or",
  ];
  for (let t = 0; t < 300; t++) {
    const n = 20 + Math.floor(rnd() * 300);
    const words: Word[] = [];
    const said: string[] = [];
    let cur = 0;
    for (let i = 0; i < n; i++) {
      const tok =
        said.length > 4 && rnd() < 0.15
          ? said[Math.floor(rnd() * said.length)]
          : vocab[Math.floor(rnd() * vocab.length)] +
            (rnd() < 0.08 ? "." : rnd() < 0.05 ? "," : "");
      said.push(tok);
      words.push({
        id: i,
        text: tok,
        start: cur,
        end: cur + 0.25,
        speaker: rnd() < 0.02 ? 1 : 0,
        deleted: rnd() < 0.03,
      });
      cur += 0.3 + (rnd() < 0.1 ? 0.8 : 0);
    }
    const removal = planDuplicateRemoval(
      words,
      analyzeDuplicateTakes(words, { language: langs[t % langs.length] })
    );
    const cut = new Set(removal.plan.wordIds);
    for (const g of removal.confirmedGroups) {
      if (g.bestTake.wordIds.some((id) => cut.has(id)))
        throw new Error(`Run ${t}: a best take would be cut`);
    }
    for (const g of removal.reviewGroups) {
      for (const take of g.takes) {
        if (take.wordIds.some((id) => cut.has(id)))
          throw new Error(`Run ${t}: a take waiting for review would be cut`);
      }
    }
    for (const w of words) {
      if (w.deleted && cut.has(w.id))
        throw new Error(`Run ${t}: an already-deleted word was planned again`);
    }
  }
}

let pass = 0;
for (const c of CASES) {
  const r = clean(c);
  const ok = r.out === strip(c.expected) && r.broken === 0;
  if (ok) pass++;
  console.log(
    `${ok ? "PASS" : "FAIL"}: [${c.lang}] ${c.name}${ok ? "" : `\n      got: ${r.out}\n      exp: ${strip(c.expected)}  (review=${r.review}, broken=${r.broken})`}`
  );
}
fuzzInvariants();
console.log("PASS: randomized mixed-language safety invariants (300 runs)");
if (pass !== CASES.length) {
  console.error(`${CASES.length - pass} of ${CASES.length} multilingual cases failed`);
  process.exit(1);
}
console.log(`All ${CASES.length} multilingual duplicate-take cases passed!`);
