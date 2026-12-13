/**
 * English words in Latin script inside Devanagari (Hindi / Hinglish / Marathi)
 * transcripts, and switching a word between the two scripts.
 *
 * Whisper in Hindi mode writes English words the way they sound:
 * "ट्रांसक्रिप्ट", "वीडियोस". Creators expect them in English ("transcript",
 * "videos"). Two safe sources decide when a Devanagari word is English:
 *
 * 1. A curated loanword list ({@link LOANWORDS}): common English words spoken
 *    in Hinglish, one Devanagari spelling each. Spelling variants ASR produces
 *    (ी/ि, ू/ु, ॉ/ो, nukta, a written or dropped halant, ं vs न्/म्) fold to
 *    the same key, so one spelling covers them, and plural / "-ing" forms are
 *    derived ("वीडियोज़" → "videos", "शूटिंग" → "shooting").
 * 2. The transcript itself: when the speaker's own transcript already has an
 *    English word in Latin script elsewhere, a long Devanagari word with the
 *    same consonants is that word too.
 *
 * Both are blocked for {@link HINDI_PROTECTED} words, so Hindi that happens to
 * sound like English ("सर", "बस", "कम", "गोल", "सो") is never changed.
 *
 * Every switch keeps the word's other form in `Word.altText`, so Alt+click
 * (see `toggleWordScript`) restores the exact original.
 */
import type { Word } from "./types";

const DEVANAGARI_RE = /[ऀ-ॿ]/;
const LATIN_WORD_RE = /^[A-Za-z][A-Za-z'.-]*$/;

/**
 * English → Devanagari spelling (as Whisper tends to write it). Extra spellings
 * that don't fold to the same key are separated by "|". Words whose Devanagari
 * form is also a common Hindi word are deliberately left out (see tests).
 */
const LOANWORD_SOURCE = `
video वीडियो|विडिओ
audio ऑडियो
transcript ट्रांसक्रिप्ट
transcription ट्रांसक्रिप्शन
edit एडिट
editing एडिटिंग
editor एडिटर
app ऐप|एप
application एप्लीकेशन|एप्लिकेशन|ऐप्लिकेशन
software सॉफ्टवेयर|सॉफ्टवेर
hardware हार्डवेयर
feature फीचर
update अपडेट
version वर्जन
setting सेटिंग
option ऑप्शन
tool टूल
project प्रोजेक्ट
file फाइल
folder फोल्डर
channel चैनल
subscribe सब्सक्राइब
subscriber सब्सक्राइबर
like लाइक
share शेयर
comment कमेंट
timeline टाइमलाइन
export एक्सपोर्ट
import इंपोर्ट
upload अपलोड
download डाउनलोड
online ऑनलाइन
offline ऑफलाइन
internet इंटरनेट
website वेबसाइट
browser ब्राउज़र
server सर्वर
data डेटा|डाटा
database डेटाबेस
text टेक्स्ट
image इमेज
camera कैमरा
mic माइक
microphone माइक्रोफोन
screen स्क्रीन
render रेंडर
quality क्वालिटी
performance परफॉर्मेंस
memory मेमोरी
process प्रोसेस
background बैकग्राउंड
frontend फ्रंटएंड
backend बैकएंड
framework फ्रेमवर्क
library लाइब्रेरी
plugin प्लगइन
terminal टर्मिनल
command कमांड
error एरर
fix फिक्स
bug बग
user यूज़र
developer डेवलपर
content कंटेंट
creator क्रिएटर
podcast पॉडकास्ट
subtitle सबटाइटल
caption कैप्शन
thanks थैंक्स
thank थैंक
sorry सॉरी
please प्लीज़
hello हेलो
OK ओके
script स्क्रिप्ट
prompt प्रॉम्प्ट
clip क्लिप
result रिजल्ट
problem प्रॉब्लम
solution सॉल्यूशन|सलूशन
tutorial ट्यूटोरियल|टुटोरियल
start स्टार्ट
check चेक
click क्लिक
open ओपन
save सेव
delete डिलीट
create क्रिएट
replace रिप्लेस
default डिफॉल्ट
auto ऑटो
manual मैनुअल
speed स्पीड
computer कंप्यूटर
laptop लैपटॉप
install इंस्टॉल
installation इंस्टॉलेशन
system सिस्टम
code कोड
coding कोडिंग
model मॉडल
local लोकल
use यूज़
test टेस्ट
language लैंग्वेज|लैंग्विज
develop डेवलप
development डेवलपमेंट
Indian इंडियन
India इंडिया
but बट
duplicate डुप्लीकेट
silence साइलेंस
filler फिलर
cut कट
remove रिमूव
add ऐड
select सेलेक्ट|सिलेक्ट
selection सेलेक्शन|सिलेक्शन
button बटन
menu मेनू
page पेज
link लिंक
description डिस्क्रिप्शन
post पोस्ट
reel रील
story स्टोरी
short शॉर्ट
live लाइव
stream स्ट्रीम
streaming स्ट्रीमिंग
view व्यू
follower फॉलोअर
follow फॉलो
trend ट्रेंड
trending ट्रेंडिंग
viral वायरल
audience ऑडियंस
brand ब्रांड
sponsor स्पॉन्सर
marketing मार्केटिंग
business बिज़नेस
company कंपनी
startup स्टार्टअप
product प्रोडक्ट
customer कस्टमर
client क्लाइंट
team टीम
office ऑफिस
meeting मीटिंग
email ईमेल
message मैसेज
phone फोन
mobile मोबाइल
call कॉल
chat चैट
group ग्रुप
account अकाउंट
password पासवर्ड
login लॉगिन
payment पेमेंट
price प्राइस
free फ्री
plan प्लान
premium प्रीमियम
offer ऑफर
discount डिस्काउंट
order ऑर्डर
delivery डिलीवरी
service सर्विस
support सपोर्ट
help हेल्प
idea आइडिया
topic टॉपिक
point पॉइंट
example एग्जांपल|एग्ज़ाम्पल|एक्ज़ाम्पल
basically बेसिकली
actually एक्चुअली
exactly एग्जैक्टली
really रियली
simple सिंपल
simply सिंपली
easy ईज़ी
important इंपॉर्टेंट
different डिफरेंट
normal नॉर्मल
special स्पेशल
perfect परफेक्ट
best बेस्ट
better बेटर
good गुड
nice नाइस
great ग्रेट
awesome ऑसम
amazing अमेज़िंग
cool कूल
super सुपर
fast फास्ट
slow स्लो
new न्यू
first फर्स्ट
last लास्ट
next नेक्स्ट
step स्टेप
level लेवल
mode मोड
type टाइप
format फॉर्मेट|फॉर्मैट
size साइज़
color कलर
font फॉन्ट
style स्टाइल
design डिज़ाइन
layout लेआउट
template टेम्पलेट
effect इफेक्ट
transition ट्रांज़िशन
filter फिल्टर
music म्यूज़िक
song सॉन्ग
sound साउंड
voice वॉइस
noise नॉइज़
volume वॉल्यूम
light लाइट
dark डार्क
theme थीम
frame फ्रेम
shot शॉट
scene सीन
take टेक
retake रीटेक
record रिकॉर्ड
recording रिकॉर्डिंग
shoot शूट
studio स्टूडियो
setup सेटअप
lens लेंस
zoom ज़ूम
crop क्रॉप
trim ट्रिम
split स्प्लिट
merge मर्ज
sync सिंक
track ट्रैक
layer लेयर
keyframe कीफ्रेम
animation एनीमेशन
motion मोशन
graphic ग्राफिक
grading ग्रेडिंग
preset प्रीसेट
preview प्रीव्यू
output आउटपुट
input इनपुट
source सोर्स
release रिलीज़
launch लॉन्च
build बिल्ड
deploy डिप्लॉय
debug डीबग
issue इश्यू
task टास्क
list लिस्ट
note नोट
document डॉक्यूमेंट
line लाइन
sentence सेंटेंस
paragraph पैराग्राफ
title टाइटल
heading हेडिंग
thumbnail थंबनेल
intro इंट्रो
outro आउट्रो
ending एंडिंग
part पार्ट
series सीरीज़
episode एपिसोड
season सीज़न
course कोर्स
class क्लास
lesson लेसन
student स्टूडेंट
teacher टीचर
school स्कूल
college कॉलेज
exam एग्ज़ाम
question क्वेश्चन
answer आंसर
doubt डाउट
practice प्रैक्टिस
skill स्किल
job जॉब
work वर्क
career करियर
salary सैलरी
income इनकम
growth ग्रोथ
success सक्सेस
target टारगेट
focus फोकस
mindset माइंडसेट
motivation मोटिवेशन
health हेल्थ
fitness फिटनेस
gym जिम
diet डाइट
travel ट्रैवल
trip ट्रिप
hotel होटल
room रूम
flight फ्लाइट
ticket टिकट
bike बाइक
road रोड
city सिटी
family फैमिली
friend फ्रेंड
guys गाइज़|गाइस
madam मैडम
bro ब्रो
brother ब्रदर
sister सिस्टर
baby बेबी
life लाइफ
love लव
happy हैप्पी
fun फन
funny फनी
game गेम
gaming गेमिंग
player प्लेयर
match मैच
score स्कोर
final फाइनल
round राउंड
total टोटल
number नंबर
percent परसेंट
minute मिनट
second सेकंड
time टाइम
date डेट
day डे
week वीक
month मंथ
year ईयर
today टुडे
morning मॉर्निंग
night नाइट
weekend वीकेंड
schedule शेड्यूल
welcome वेलकम
right राइट
wrong रॉन्ग
sure श्योर
maybe मेबी
obviously ऑब्वियसली
definitely डेफिनेटली
totally टोटली
already ऑलरेडी
because बिकॉज़
machine मशीन
learning लर्निंग
training ट्रेनिंग
network नेटवर्क
cloud क्लाउड
storage स्टोरेज
space स्पेस
chip चिप
processor प्रोसेसर
battery बैटरी
charge चार्ज
charger चार्जर
cable केबल
keyboard कीबोर्ड
mouse माउस
monitor मॉनिटर
display डिस्प्ले
pixel पिक्सल
resolution रेज़ोल्यूशन
iPhone आईफोन
Android एंड्रॉइड
Mac मैक
Microsoft माइक्रोसॉफ्ट
Adobe एडोबी
Photoshop फोटोशॉप
Canva कैनवा
CapCut कैपकट
Facebook फेसबुक
Twitter ट्विटर
LinkedIn लिंक्डइन
Netflix नेटफ्लिक्स
Amazon अमेज़न
OpenAI ओपनएआई
Claude क्लॉड
RAM रैम
GB जीबी
CPU सीपीयू
GPU जीपीयू
PDF पीडीएफ
HD एचडी
AI एआई
YouTube यूट्यूब
Instagram इंस्टाग्राम
WhatsApp व्हाट्सएप|व्हाट्सऐप
Google गूगल
Apple एप्पल
Windows विंडोज़
Linux लिनक्स
GitHub गिटहब
ChatGPT चैटजीपीटी
Gemini जेमिनी
Python पायथन
JavaScript जावास्क्रिप्ट
TypeScript टाइपस्क्रिप्ट
React रिएक्ट
Premiere प्रीमियर
Whisper व्हिस्पर|विस्पर
HotScript हॉटस्क्रिप्ट
`;

/**
 * Common Hindi words (and Marathi ones Whisper writes the same way) that must
 * never be read as English, whatever they sound like. Keys built from these
 * block both the loanword list and the same-transcript match.
 */
const HINDI_PROTECTED_SOURCE = `
है हैं था थी थे हो होगा होगी होंगे होता होती होते हूँ हूं हुआ हुई हुए
मैं में मेरा मेरी मेरे हम हमें हमारा हमारी हमारे तुम तुम्हारा तुम्हें आप आपका आपकी आपके आपको
वह वो ये यह यहाँ यहां वहाँ वहां इस इसे इसमें इसका इसकी इसके उस उसे उसका उसकी उसके उन उनका उनकी उनके इन इनका
और या कि की का के को से पर ने तक भी ही तो ना नहीं न मत जो जब तब कब अब सब कुछ कोई कौन क्या क्यों कैसे कहाँ कहां
कितना कितनी बहुत कम ज़्यादा ज्यादा थोड़ा अच्छा अच्छी अच्छे बुरा बड़ा बड़ी छोटा छोटी
एक दो तीन चार पाँच पांच छह सात आठ नौ दस सौ हज़ार लाख
करना करो करें करते करता करती कर किया किए गया गई गए गयी जाना जा जाता जाती जाते जाए जाएगा
आना आ आता आती आते आया आई आए देना दे देता दिया दी दिए लेना ले लेता लिया ली लिए
रहा रही रहे रह रहना सकता सकती सकते सके चाहिए चाहता चाहती बोल बोलो बोला बताना बताओ बता बात बातें
देख देखो देखा देखिए सुन सुनो समझ समझो समझा पता लगता लगा लगी लगे मिल मिला मिली मिलता मिलेगा
बन बना बनी बनाना बनाया चल चलो चला चली साथ बाद पहले फिर अभी आज कल परसों दिन रात समय वक़्त साल
लोग लोगों दोस्त दोस्तों भाई यार जी हाँ हां नमस्ते धन्यवाद शुक्रिया काम नाम घर पानी खाना बस
सही गलत ठीक पूरा पूरी सारा सारे अपना अपनी अपने खुद ऐसा ऐसे ऐसी वैसा जैसा जैसे लेकिन मगर
क्योंकि इसलिए अगर तभी सिर्फ केवल बिल्कुल ज़रूर शायद मतलब यानी वाला वाली वाले तरह तरफ़ बार बारे
अंदर बाहर ऊपर नीचे आगे पीछे पास दूर बीच सामने नया नई नए पुराना अलग
सर सरल मन तन धन गोल सो लो पीपल गाय पेड पेड़ मेल हाय हे सेल डाल दाल कप टप
रख रखो रखा उठ बैठ खा पी जान जानते जानता मान मानो कह कहा कहो कहना सोच सोचो सोचा
लिख लिखो लिखा पढ़ पढ़ो पढ़ा खेल शुरू पैसा पैसे चीज़ चीज़ें जगह हाथ बाल पैर गाना गाने
दिल प्यार सवाल जवाब कहानी रंग पूछ पूछो पूछा टीका कार मोड़ रन रोक
`;

const HALANT = "्";
const NUKTA = "़";

const VOWELS: Record<string, string> = {
  अ: "a",
  आ: "a",
  इ: "i",
  ई: "i",
  उ: "u",
  ऊ: "u",
  ऋ: "ri",
  ए: "e",
  ऐ: "ai",
  ओ: "o",
  औ: "au",
  ऑ: "o",
  ऍ: "e",
};
const MATRAS: Record<string, string> = {
  "ा": "a",
  "ि": "i",
  "ी": "i",
  "ु": "u",
  "ू": "u",
  "ृ": "ri",
  "े": "e",
  "ै": "ai",
  "ो": "o",
  "ौ": "au",
  "ॉ": "o",
  "ॅ": "e",
};
/** Retroflex stops get capitals so "डे" (day) and "दे" (give) stay apart. */
const CONSONANTS: Record<string, string> = {
  क: "k",
  ख: "kh",
  ग: "g",
  घ: "gh",
  ङ: "n",
  च: "ch",
  छ: "chh",
  ज: "j",
  झ: "jh",
  ञ: "n",
  ट: "T",
  ठ: "Th",
  ड: "D",
  ढ: "Dh",
  ण: "N",
  त: "t",
  थ: "th",
  द: "d",
  ध: "dh",
  न: "n",
  प: "p",
  फ: "f",
  ब: "b",
  भ: "bh",
  म: "m",
  य: "y",
  र: "r",
  ल: "l",
  व: "v",
  श: "sh",
  ष: "sh",
  स: "s",
  ह: "h",
  क़: "k",
  ख़: "kh",
  ग़: "g",
  ज़: "j",
  ड़: "R",
  ढ़: "Rh",
  फ़: "f",
  य़: "y",
};
const NUKTA_FORMS: Record<string, string> = {
  क: "k",
  ख: "kh",
  ग: "g",
  ज: "j",
  ड: "R",
  ढ: "Rh",
  फ: "f",
  य: "y",
};

/**
 * Spelling-insensitive key for a Devanagari word: every inherent "a" is
 * dropped (so a written or missing halant doesn't matter), long and short
 * vowels fold together, nukta forms fold into their base sound, and ं / न् /
 * म् before p/b are one nasal. `latin` folds retroflex into plain t/d to
 * compare with English spelling.
 */
export function devanagariKey(text: string): string {
  const chars = Array.from(text.normalize("NFC"));
  let out = "";
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (VOWELS[ch] !== undefined) out += VOWELS[ch];
    else if (CONSONANTS[ch] !== undefined) {
      if (chars[i + 1] === NUKTA && NUKTA_FORMS[ch]) {
        out += NUKTA_FORMS[ch];
        i++;
      } else out += CONSONANTS[ch];
    } else if (MATRAS[ch] !== undefined) out += MATRAS[ch];
    else if (ch === "ं" || ch === "ँ") out += "n";
    else if (ch === "ः") out += "h";
    else if (ch === HALANT || ch === NUKTA || ch === "‌" || ch === "‍") continue;
    else if (/[\p{L}\p{N}]/u.test(ch)) out += ch.toLowerCase();
  }
  return out
    .replace(/m(?=[pb])/g, "n")
    .replace(/vh/g, "v")
    .replace(/iy(?=[aeiou])/g, "i")
    .replace(/([a-zA-Z])\1+/g, "$1");
}

interface Loanword {
  english: string;
  devanagari: string;
}

function parseLoanwords(): { byKey: Map<string, Loanword>; byEnglish: Map<string, string> } {
  const byKey = new Map<string, Loanword>();
  const byEnglish = new Map<string, string>();
  for (const line of LOANWORD_SOURCE.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const [english, spellings] = trimmed.split(/\s+/);
    const forms = spellings.split("|");
    byEnglish.set(english.toLowerCase(), forms[0]);
    for (const dev of forms) {
      const key = devanagariKey(dev);
      if (!byKey.has(key)) byKey.set(key, { english, devanagari: forms[0] });
    }
  }
  return { byKey, byEnglish };
}

const { byKey: LOANWORDS, byEnglish: ENGLISH_TO_DEVANAGARI } = parseLoanwords();

export const HINDI_PROTECTED: ReadonlySet<string> = new Set(
  HINDI_PROTECTED_SOURCE.split(/\s+/).filter(Boolean).map(devanagariKey)
);

/** Loanword list entries, for tests. */
export function loanwordEntries(): Array<{ key: string; english: string }> {
  return [...LOANWORDS.entries()].map(([key, v]) => ({ key, english: v.english }));
}

function ingForm(english: string): string {
  const lower = english.toLowerCase();
  if (/[^aeiou]e$/.test(lower) && !/ee$/.test(lower)) return `${english.slice(0, -1)}ing`;
  // Short consonant-vowel-consonant words double the consonant: cut → cutting.
  if (/^[^aeiou]*[aeiou][^aeiouwxy]$/.test(lower) && lower.length <= 4) {
    return `${english}${english.slice(-1)}ing`;
  }
  return `${english}ing`;
}

function pluralForm(english: string): string {
  const lower = english.toLowerCase();
  if (/(s|x|ch|sh)$/.test(lower)) return `${english}es`;
  if (/[^aeiou]y$/.test(lower)) return `${english.slice(0, -1)}ies`;
  return `${english}s`;
}

/**
 * The English word a Devanagari token spells, from the loanword list, or
 * null. `core` must be a bare word (no punctuation).
 */
export function lookupLoanword(core: string): string | null {
  if (!DEVANAGARI_RE.test(core)) return null;
  const key = devanagariKey(core);
  if (!key || HINDI_PROTECTED.has(key)) return null;
  const direct = LOANWORDS.get(key);
  if (direct) return direct.english;
  // Plurals: "वीडियोज़" / "वीडियोस" / "क्लिप्स".
  const plural = key.match(/^(.{3,}?)(?:e?s|j)$/);
  if (plural) {
    const stem = LOANWORDS.get(plural[1]);
    if (stem && !/^[A-Z]/.test(stem.english)) return pluralForm(stem.english);
  }
  // "-ing": "शूटिंग", "कटिंग".
  const ing = key.match(/^(.{2,}?)ing$/);
  if (ing) {
    const stem = LOANWORDS.get(ing[1]);
    if (stem && !/^[A-Z]/.test(stem.english)) return ingForm(stem.english);
  }
  return null;
}

/** Consonant skeleton of a Latin word as Hindi ears write it. */
function latinSkeleton(word: string): string {
  return word
    .toLowerCase()
    .replace(/[^a-z]/g, "")
    .replace(/ph/g, "f")
    .replace(/ck/g, "k")
    .replace(/c(?=[eiy])/g, "s")
    .replace(/c/g, "k")
    .replace(/q/g, "k")
    .replace(/x/g, "ks")
    .replace(/w/g, "v")
    .replace(/z/g, "j")
    .replace(/th/g, "t")
    .replace(/sh/g, "s")
    .replace(/([^aeiouy])h/g, "$1")
    .replace(/[aeiouy]/g, "")
    .replace(/(.)\1+/g, "$1");
}

function devanagariSkeleton(word: string): string {
  return devanagariKey(word)
    .replace(/sh/g, "s")
    .toLowerCase()
    .replace(/([^aeiouy])h/g, "$1")
    .replace(/[aeiouy]/g, "")
    .replace(/(.)\1+/g, "$1");
}

/** Latin words that look English but are common Roman Hindi. */
const ROMAN_HINDI = new Set([
  "aaj",
  "abhi",
  "accha",
  "achha",
  "apne",
  "aur",
  "bahut",
  "bilkul",
  "dekho",
  "dosto",
  "hain",
  "hamara",
  "karenge",
  "karna",
  "karne",
  "kiya",
  "kuch",
  "lekin",
  "matlab",
  "mein",
  "nahi",
  "nahin",
  "phir",
  "raha",
  "rahe",
  "rahi",
  "samajh",
  "shayad",
  "toh",
  "wala",
  "wale",
  "wali",
  "yaar",
  "zaroor",
  "kyunki",
  "kaise",
  "banane",
  "chalo",
]);

const MIN_SKELETON = 4;

/**
 * English words the transcript already has in Latin script, by consonant
 * skeleton, for the same-transcript match. Skeletons two different words
 * share are dropped.
 */
function latinVocabulary(cores: string[]): Map<string, string> {
  const out = new Map<string, string>();
  const ambiguous = new Set<string>();
  for (const core of cores) {
    if (!LATIN_WORD_RE.test(core) || core.length < 4) continue;
    if (ROMAN_HINDI.has(core.toLowerCase())) continue;
    const skel = latinSkeleton(core);
    if (skel.length < MIN_SKELETON) continue;
    const prev = out.get(skel);
    if (prev && prev.toLowerCase() !== core.toLowerCase()) ambiguous.add(skel);
    else if (!prev) out.set(skel, core);
  }
  for (const skel of ambiguous) out.delete(skel);
  return out;
}

export interface ScriptSplit {
  lead: string;
  core: string;
  trail: string;
}

export function splitWordPunctuation(token: string): ScriptSplit {
  const leadMatch = token.match(/^([^\p{L}\p{M}\p{N}]+)/u);
  const lead = leadMatch ? leadMatch[1] : "";
  const rest = token.slice(lead.length);
  const trailMatch = rest.match(/([^\p{L}\p{M}\p{N}]+)$/u);
  const trail = trailMatch ? trailMatch[1] : "";
  const core = trail ? rest.slice(0, rest.length - trail.length) : rest;
  return { lead, core, trail };
}

export interface LatinScriptChange {
  id: number;
  before: string;
  after: string;
  source: "loanword" | "transcript";
}

/**
 * Write the English words of a Devanagari transcript in Latin script. Word
 * count, ids and timings never change; each changed word keeps its
 * Devanagari form in `altText`. A word that already has an `altText` (it was
 * switched before, automatically or by the user) is left alone.
 */
export function applyLatinForEnglish(words: Word[]): {
  words: Word[];
  changes: LatinScriptChange[];
} {
  if (!words.some((w) => DEVANAGARI_RE.test(w.text))) return { words, changes: [] };
  const parts = words.map((w) => splitWordPunctuation(w.text));
  const vocab = latinVocabulary(parts.map((p) => p.core));
  const changes: LatinScriptChange[] = [];
  const out = words.map((word, i) => {
    const { lead, core, trail } = parts[i];
    if (!core || !DEVANAGARI_RE.test(core) || word.altText) return word;
    let english = lookupLoanword(core);
    let source: LatinScriptChange["source"] = "loanword";
    if (!english && vocab.size > 0) {
      const key = devanagariKey(core);
      const skel = devanagariSkeleton(core);
      if (!HINDI_PROTECTED.has(key) && skel.length >= MIN_SKELETON) {
        english = vocab.get(skel) ?? null;
        source = "transcript";
      }
    }
    if (!english) return word;
    const after = `${lead}${english}${trail}`;
    if (after === word.text) return word;
    changes.push({ id: word.id, before: word.text, after, source });
    return { ...word, text: after, altText: word.text };
  });
  return { words: out, changes };
}

// ---------------------------------------------------------------------------
// Switching one word's script by hand (Alt+click)
// ---------------------------------------------------------------------------

/** Readable Hinglish spellings for the commonest words. */
const COMMON_ROMAN: Record<string, string> = {
  है: "hai",
  हैं: "hain",
  में: "mein",
  मैं: "main",
  नहीं: "nahi",
  हूँ: "hoon",
  हूं: "hoon",
  क्या: "kya",
  यह: "yeh",
  वह: "woh",
  ये: "ye",
  वो: "wo",
  और: "aur",
  भी: "bhi",
  तो: "toh",
  को: "ko",
  की: "ki",
  का: "ka",
  के: "ke",
  से: "se",
  पर: "par",
  कि: "ki",
  हाँ: "haan",
  हां: "haan",
  आप: "aap",
  अच्छा: "accha",
  क्यों: "kyun",
  क्योंकि: "kyunki",
  कैसे: "kaise",
};

const ROMAN_TO_COMMON = new Map(Object.entries(COMMON_ROMAN).map(([dev, roman]) => [roman, dev]));

const ROMAN_VOWEL: Record<string, string> = {
  अ: "a",
  आ: "aa",
  इ: "i",
  ई: "ee",
  उ: "u",
  ऊ: "oo",
  ऋ: "ri",
  ए: "e",
  ऐ: "ai",
  ओ: "o",
  औ: "au",
  ऑ: "o",
  ऍ: "e",
};
const ROMAN_MATRA: Record<string, string> = {
  "ा": "a",
  "ि": "i",
  "ी": "i",
  "ु": "u",
  "ू": "u",
  "ृ": "ri",
  "े": "e",
  "ै": "ai",
  "ो": "o",
  "ौ": "au",
  "ॉ": "o",
  "ॅ": "e",
};
const ROMAN_CONSONANT: Record<string, string> = {
  क: "k",
  ख: "kh",
  ग: "g",
  घ: "gh",
  ङ: "n",
  च: "ch",
  छ: "chh",
  ज: "j",
  झ: "jh",
  ञ: "n",
  ट: "t",
  ठ: "th",
  ड: "d",
  ढ: "dh",
  ण: "n",
  त: "t",
  थ: "th",
  द: "d",
  ध: "dh",
  न: "n",
  प: "p",
  फ: "ph",
  ब: "b",
  भ: "bh",
  म: "m",
  य: "y",
  र: "r",
  ल: "l",
  व: "v",
  श: "sh",
  ष: "sh",
  स: "s",
  ह: "h",
};
const ROMAN_NUKTA: Record<string, string> = {
  क: "q",
  ख: "kh",
  ग: "gh",
  ज: "z",
  ड: "d",
  ढ: "dh",
  फ: "f",
  य: "y",
};

/**
 * Devanagari → readable Roman Hinglish ("करना" → "karna", "समझ" → "samajh").
 * Inherent "a" is dropped at the end of a word and between a vowel and a
 * consonant that carries a vowel (the usual Hindi schwa deletion).
 */
export function romanizeDevanagari(core: string): string {
  const common = COMMON_ROMAN[core.normalize("NFC")];
  if (common) return common;
  const chars = Array.from(core.normalize("NFC"));
  // Syllables: consonant cluster + vowel (null = inherent a, "" = none).
  type Unit = { cons: string; vowel: string | null; nasal: boolean };
  const units: Unit[] = [];
  let cons = "";
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (ROMAN_CONSONANT[ch] !== undefined) {
      let c = ROMAN_CONSONANT[ch];
      if (chars[i + 1] === NUKTA) {
        c = ROMAN_NUKTA[ch] ?? c;
        i++;
      }
      if (chars[i + 1] === HALANT) {
        cons += c;
        i++;
        continue;
      }
      if (ROMAN_MATRA[chars[i + 1]] !== undefined) {
        units.push({ cons: cons + c, vowel: ROMAN_MATRA[chars[i + 1]], nasal: false });
        i++;
      } else units.push({ cons: cons + c, vowel: null, nasal: false });
      cons = "";
    } else if (ROMAN_VOWEL[ch] !== undefined) {
      units.push({ cons, vowel: ROMAN_VOWEL[ch], nasal: false });
      cons = "";
    } else if (ch === "ं" || ch === "ँ") {
      if (units.length) units[units.length - 1].nasal = true;
    } else if (ch === "ः") {
      if (units.length) units[units.length - 1].cons += "";
    } else if (/[\p{L}\p{N}]/u.test(ch)) {
      units.push({ cons: cons + ch, vowel: "", nasal: false });
      cons = "";
    }
  }
  // Schwa deletion, right to left: drop an inherent "a" at the end of the
  // word, and between a vowel and a consonant that carries a vowel
  // ("करना" → "karna"), never twice in a row.
  const resolved: string[] = new Array(units.length);
  for (let k = units.length - 1; k >= 0; k--) {
    const u = units[k];
    if (u.vowel !== null) {
      resolved[k] = u.vowel;
      continue;
    }
    const last = k === units.length - 1;
    const drop =
      (last && units.length > 1) ||
      (k > 0 &&
        !last &&
        !u.nasal &&
        resolved[k + 1] !== "" &&
        units[k + 1].cons !== "" &&
        units[k - 1].vowel !== "");
    resolved[k] = drop ? "" : "a";
  }
  let out = "";
  units.forEach((u, k) => {
    out += u.cons + resolved[k] + (u.nasal ? "n" : "");
  });
  if (cons) out += cons;
  // Nasal before p/b reads as m: "कंपनी" → "kampani".
  return out.replace(/n(?=[pb])/g, "m");
}

const LATIN_TO_DEV_CONS: Array<[string, string]> = [
  ["chh", "छ"],
  ["kh", "ख"],
  ["gh", "घ"],
  ["ch", "च"],
  ["jh", "झ"],
  ["th", "थ"],
  ["dh", "ध"],
  ["ph", "फ"],
  ["bh", "भ"],
  ["sh", "श"],
  ["k", "क"],
  ["g", "ग"],
  ["j", "ज"],
  ["t", "ट"],
  ["d", "ड"],
  ["n", "न"],
  ["p", "प"],
  ["f", "फ़"],
  ["b", "ब"],
  ["m", "म"],
  ["y", "य"],
  ["r", "र"],
  ["l", "ल"],
  ["v", "व"],
  ["w", "व"],
  ["s", "स"],
  ["h", "ह"],
  ["z", "ज़"],
  ["q", "क"],
  ["c", "क"],
  ["x", "क्स"],
];
const LATIN_TO_DEV_VOWEL: Array<[string, string, string]> = [
  // [latin, independent, matra]
  ["aa", "आ", "ा"],
  ["ee", "ई", "ी"],
  ["oo", "ऊ", "ू"],
  ["ai", "ऐ", "ै"],
  ["au", "औ", "ौ"],
  ["a", "अ", ""],
  ["i", "इ", "ि"],
  ["u", "उ", "ु"],
  ["e", "ए", "े"],
  ["o", "ओ", "ो"],
];

/**
 * Latin → Devanagari for a word the user switches to Hindi script: the
 * loanword list's spelling when known, otherwise a phonetic Roman-Hindi
 * reading (which the user can correct like any word).
 */
export function devanagariFor(core: string): string {
  const lower = core.toLowerCase();
  const known = ENGLISH_TO_DEVANAGARI.get(lower) ?? ROMAN_TO_COMMON.get(lower);
  if (known) return known;
  const pluralStem = lower.match(/^(.+?)(?:es|s)$/);
  const stemDev = pluralStem ? ENGLISH_TO_DEVANAGARI.get(pluralStem[1]) : undefined;
  if (stemDev) {
    // "वीडियो" + "ज़", "क्लिप" + "्स".
    return /[\u0915-\u0939\u0958-\u095F]$/.test(stemDev) ? `${stemDev}${HALANT}स` : `${stemDev}ज़`;
  }
  let out = "";
  let i = 0;
  let pendingConsonant = false;
  while (i < lower.length) {
    if (lower.startsWith("cch", i)) {
      if (pendingConsonant) out += HALANT;
      out += "च्छ";
      pendingConsonant = true;
      i += 3;
      continue;
    }
    // A word-final "a" after a consonant is long in Roman Hindi: "karna".
    if (pendingConsonant && lower[i] === "a" && i === lower.length - 1) {
      out += "ा";
      pendingConsonant = false;
      i++;
      continue;
    }
    const vowel = LATIN_TO_DEV_VOWEL.find(([l]) => lower.startsWith(l, i));
    if (vowel) {
      out += pendingConsonant ? vowel[2] : vowel[1];
      pendingConsonant = false;
      i += vowel[0].length;
      continue;
    }
    const consonant = LATIN_TO_DEV_CONS.find(([l]) => lower.startsWith(l, i));
    if (consonant) {
      if (pendingConsonant) out += HALANT;
      out += consonant[1];
      pendingConsonant = true;
      i += consonant[0].length;
      continue;
    }
    if (pendingConsonant) pendingConsonant = false;
    out += lower[i];
    i++;
  }
  return out;
}

/** The word's text in the other script (Devanagari ↔ Latin), or null. */
export function otherScriptText(word: Pick<Word, "text" | "altText">): string | null {
  if (word.altText) return word.altText;
  const { lead, core, trail } = splitWordPunctuation(word.text);
  if (!core) return null;
  if (DEVANAGARI_RE.test(core)) {
    const english = lookupLoanword(core);
    return `${lead}${english ?? romanizeDevanagari(core)}${trail}`;
  }
  if (/^[A-Za-z]+$/.test(core)) return `${lead}${devanagariFor(core)}${trail}`;
  return null;
}

export function isDevanagariWord(text: string): boolean {
  return DEVANAGARI_RE.test(text);
}
