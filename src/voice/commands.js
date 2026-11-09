/**
 * Voice command parser: transcript -> action.
 *
 * Matching is keyword / regex based, never exact sentences, so mixed Hindi-English works:
 * "open youtube", "youtube kholo", "volume kam karo", "यूट्यूब खोलो", "spotify pe believer chalao".
 * Devanagari is folded to the same Roman keywords first (see DEVANAGARI), so a hi-IN recognizer
 * and an en-IN recognizer reach the same rules.
 *
 * Add a command by appending { name, keywords, match?, action } to COMMANDS:
 *   keywords  words that identify it
 *   match     (text) => args | null, optional; default = any keyword appears in the text
 *   action    (ctx, args, text) => label shown on the HUD. ctx (see hooks/useVoiceCommands.js):
 *               say(text)                         Jarvis speaks (write Hindi in Devanagari)
 *               openUrl(url, label, spoken)       opens a link (through the local server, so no popup blocker)
 *               openDesktopApp(name, opts)        launches an installed Windows app, web fallback
 *               openApp(appUrl, url, label, say)  protocol link (spotify:search:..) with web fallback
 *               pc(payload, { ok, fail })         PC control (volume, media, screenshot, lock ...)
 *               confirm(question, run)            asks yes/no first (shutdown, restart)
 *               stopListening()
 * Order matters: the first entry that matches wins. System commands come first (so "volume band
 * karo" is not read as "stop listening"), then specific platform patterns, plain "open <site>",
 * general search / play / time, and last the "open <anything>" fallback. The hook logs the rule name.
 *
 * Browsers cannot start native apps, so app launching and PC control go through the local Jarvis
 * server (server/src/pc/*). If the server is down, commands fall back to web links.
 */

// Try registered app protocols (spotify:) before the web URL; the web URL is the fallback after 1.5 s.
const TRY_DESKTOP_APPS = true;

// Words that mean "open": "open youtube", "youtube kholo / khol do / chalao".
const OPEN_WORDS = ['open', 'kholo', 'khol', 'kholna', 'khulo', 'kholiye', 'kholein', 'chalao', 'chala', 'launch', 'start'];
// Polite / grammatical words ignored when deciding if the rest of the sentence is just a site name.
const FILLER = new Set([
  'karo', 'kar', 'kardo', 'do', 'de', 'dena', 'please', 'plz', 'jarvis', 'sir', 'app', 'website', 'site',
  'the', 'ko', 'zara', 'jara', 'ek', 'na', 'mera', 'meri', 'my', 'up', 'now', 'abhi', 'hey',
]);

// ---------------------------------------------------------------------------------------------
// Hindi lines Jarvis speaks. Devanagari so the voice engine pronounces them correctly.
// ---------------------------------------------------------------------------------------------
export const SAY = {
  opening: (label) => `${label} खोल दिया।`, // said once it opened (the "on it" ack came first)
  blocked: (label) => `ब्राउज़र ने पॉपअप रोक दिया है। ${label} खोलने के लिए बटन दबाइए।`,
  notFound: (name) => `${name} नहीं मिला।`,
  webFallback: (label) => `${label} ऐप नहीं मिला, वेबसाइट खोल रहा हूँ।`,
  askWeb: (label) => `${label} नाम का कोई ऐप नहीं मिला। वेब पर ढूँढ कर खोलूँ?`,
  didYouSay: (text) => `मैंने सुना, ${text}। यही करूँ?`,
  cancelled: 'ठीक है, रद्द कर दिया।',
  ok: 'जी।',
  stop: 'ठीक है, मैं चुप हो जाता हूँ।',
  pcFail: {
    offline: 'कंप्यूटर कंट्रोल सर्वर चालू नहीं है। npm run dev चलाइए।',
    unsupported: 'यह काम इस कंप्यूटर पर नहीं हो सकता।',
    forbidden: 'सुरक्षा के कारण यह काम रोक दिया गया।',
    not_found: 'वह ऐप मुझे नहीं मिला।',
    not_installed: 'वह ऐप इस कंप्यूटर पर इंस्टॉल नहीं है।',
    failed: 'यह काम नहीं हो पाया।',
    not_running: 'वह ऐप चल ही नहीं रहा।',
    protected: 'यह ऐप मैं सुरक्षा के लिए बंद नहीं कर सकता।',
    no_device: 'Arduino नहीं मिला। USB केबल और ARDUINO_PORT चेक कीजिए।',
    invalid: 'यह मैं समझ नहीं पाया।',
  },
};

const HINDI_NUMBERS = [
  'शून्य', 'एक', 'दो', 'तीन', 'चार', 'पाँच', 'छह', 'सात', 'आठ', 'नौ', 'दस', 'ग्यारह', 'बारह', 'तेरह', 'चौदह',
  'पंद्रह', 'सोलह', 'सत्रह', 'अठारह', 'उन्नीस', 'बीस', 'इक्कीस', 'बाईस', 'तेईस', 'चौबीस', 'पच्चीस', 'छब्बीस',
  'सत्ताईस', 'अट्ठाईस', 'उनतीस', 'तीस', 'इकतीस', 'बत्तीस', 'तैंतीस', 'चौंतीस', 'पैंतीस', 'छत्तीस', 'सैंतीस',
  'अड़तीस', 'उनतालीस', 'चालीस', 'इकतालीस', 'बयालीस', 'तैंतालीस', 'चवालीस', 'पैंतालीस', 'छियालीस', 'सैंतालीस',
  'अड़तालीस', 'उनचास', 'पचास', 'इक्यावन', 'बावन', 'तिरपन', 'चौवन', 'पचपन', 'छप्पन', 'सत्तावन', 'अट्ठावन', 'उनसठ',
];

/** "अभी शाम के चार बजकर सात मिनट हुए हैं।": numbers as words, because TTS reads digits unevenly. */
export function hindiTime(date = new Date()) {
  const h24 = date.getHours();
  const m = date.getMinutes();
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  const period = h24 >= 4 && h24 < 12 ? 'सुबह' : h24 >= 12 && h24 < 16 ? 'दोपहर' : h24 >= 16 && h24 < 20 ? 'शाम' : 'रात';
  const clock = m === 0 ? `${HINDI_NUMBERS[h12]} बजे हैं` : `${HINDI_NUMBERS[h12]} बजकर ${HINDI_NUMBERS[m]} मिनट हुए हैं`;
  return `अभी ${period} के ${clock}।`;
}

const WEEKDAYS = ['रविवार', 'सोमवार', 'मंगलवार', 'बुधवार', 'गुरुवार', 'शुक्रवार', 'शनिवार'];
const MONTHS = ['जनवरी', 'फ़रवरी', 'मार्च', 'अप्रैल', 'मई', 'जून', 'जुलाई', 'अगस्त', 'सितंबर', 'अक्टूबर', 'नवंबर', 'दिसंबर'];

/** "आज गुरुवार है, उनतीस अक्टूबर।" (works offline, from the computer's clock). */
export function hindiDate(date = new Date()) {
  return `आज ${WEEKDAYS[date.getDay()]} है, ${HINDI_NUMBERS[date.getDate()]} ${MONTHS[date.getMonth()]}।`;
}

// ---------------------------------------------------------------------------------------------
// Devanagari -> Roman keywords (what a hi-IN recognizer returns for the same commands).
// Keys are folded (no nukta, chandrabindu -> anusvara) so spelling variants collapse.
// ---------------------------------------------------------------------------------------------
const fold = (s) => s.normalize('NFD').replace(/़/g, '').replace(/ँ/g, 'ं').normalize('NFC');

const DEVANAGARI_RAW = {
  // verbs / particles
  खोलो: 'kholo', खोल: 'khol', खोलना: 'kholna', चलाओ: 'chalao', चला: 'chala', बजाओ: 'bajao', सुनाओ: 'sunao',
  ओपन: 'open', स्टार्ट: 'start', प्ले: 'play', सर्च: 'search', ढूंढो: 'dhundo', ढूँढो: 'dhundo', खोजो: 'khojo',
  करो: 'karo', कर: 'kar', दो: 'do', दे: 'de', पर: 'par', पे: 'pe', में: 'mein', के: 'ke', बारे: 'baare', बताओ: 'batao',
  // sites / apps
  यूट्यूब: 'youtube', यूट्यब: 'youtube', गूगल: 'google', व्हाट्सएप: 'whatsapp', वॉट्सऐप: 'whatsapp', व्हाट्सऐप: 'whatsapp',
  इंस्टाग्राम: 'instagram', इन्स्टाग्राम: 'instagram', स्पॉटिफाई: 'spotify', स्पोटिफाई: 'spotify', जीमेल: 'gmail',
  फेसबुक: 'facebook', टेलीग्राम: 'telegram', नेटफ्लिक्स: 'netflix', अमेज़न: 'amazon', अमेजॉन: 'amazon',
  चैटजीपीटी: 'chatgpt', गिटहब: 'github', लिंक्डइन: 'linkedin', मैप्स: 'maps', क्रोम: 'chrome', नोटपैड: 'notepad',
  कैलकुलेटर: 'calculator', सेटिंग्स: 'settings', कैमरा: 'camera', टर्मिनल: 'terminal',
  // system
  टाइम: 'time', समय: 'samay', बजे: 'baje', वॉल्यूम: 'volume', वाल्यूम: 'volume', वोल्यूम: 'volume', वॉल्युम: 'volume', वॉल्यूम्स: 'volume',
  आवाज़: 'awaaz', बढ़ाओ: 'badhao', बढ़ा: 'badha', बढ़ाइए: 'badhao', बढ़ाना: 'badhana', बढ़ादो: 'badhao', बढ़ाएं: 'badhao', बढ़ाएँ: 'badhao',
  ज्यादा: 'zyada', ज़्यादा: 'zyada', अधिक: 'adhik', तेज: 'tez', तेज़: 'tez', धीमा: 'dheema', धीरे: 'dheere', धीमी: 'dheema', घटाइए: 'ghatao',
  साउंड: 'sound', ऊँचा: 'high', ऊंचा: 'high', कमी: 'kam', कमकर: 'kam',
  कम: 'kam', घटाओ: 'ghatao', म्यूट: 'mute', अनम्यूट: 'unmute', बंद: 'band', बन्द: 'band', रुको: 'ruko', रोको: 'roko',
  पॉज़: 'pause', नेक्स्ट: 'next', अगला: 'agla', अगले: 'agle', पिछला: 'pichla', पिछले: 'pichle', स्क्रीनशॉट: 'screenshot',
  स्क्रीन: 'screen', लॉक: 'lock', शटडाउन: 'shutdown', रीस्टार्ट: 'restart', कंप्यूटर: 'computer', कम्प्यूटर: 'computer',
  लैपटॉप: 'laptop', डेस्कटॉप: 'desktop', दिखाओ: 'dikhao', मिनिमाइज़: 'minimize', स्टॉप: 'stop', लिस्निंग: 'listening',
  बस: 'bas', सब: 'sab', कैंसिल: 'cancel', रद्द: 'radd',
  क्लोज: 'close', एग्जिट: 'exit', ब्राइटनेस: 'brightness', रोशनी: 'roshni', लाइट: 'light', लाइटें: 'lights', बत्ती: 'batti',
  पंखा: 'pankha', फैन: 'fan', चालू: 'chalu', जलाओ: 'jalao', बुझाओ: 'bujhao', ऑन: 'on', ऑफ: 'off', बल्ब: 'bulb',
  टाइप: 'type', लिखो: 'likho', एंटर: 'enter', कॉपी: 'copy', पेस्ट: 'paste', सेव: 'save', अनडू: 'undo', सिलेक्ट: 'select',
  रिफ्रेश: 'refresh', स्क्रॉल: 'scroll', नीचे: 'neeche', ऊपर: 'upar', टैब: 'tab', न्यू: 'new', विंडो: 'window', स्विच: 'switch',
  // song words
  गाना: 'gaana', गाने: 'gaane', सॉन्ग: 'song', म्यूजिक: 'music', संगीत: 'music',
  // yes / no / name
  हाँ: 'haan', हां: 'haan', नहीं: 'nahi', ठीक: 'theek', है: 'hai', जार्विस: 'jarvis', जारविस: 'jarvis', जार्वस: 'jarvis',
};
const DEVANAGARI = Object.fromEntries(Object.entries(DEVANAGARI_RAW).map(([k, v]) => [fold(k), v]));

/** lowercase, trim, strip punctuation (keeps letters, combining marks of any script, digits, spaces); Devanagari -> Roman. */
export function normalize(text) {
  const cleaned = fold(String(text ?? '').toLowerCase())
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  return cleaned
    .split(' ')
    .map((w) => DEVANAGARI[w] ?? w)
    .join(' ');
}

const words = (text) => text.split(' ').filter(Boolean);
const hasWord = (text, list) => words(text).some((w) => list.includes(w));
// "youtube pe arijit" -> "arijit"; "google par weather" -> "weather"
const stripPrefix = (q, site) => q.replace(new RegExp(`^${site}\\s+(?:pe|par|per|me|mein|on)\\s+`), '').trim();

/** A site opens when the sentence is just its name plus open / filler words. */
function site(name, keywords, url, { app, appUrl } = {}) {
  return {
    name,
    keywords,
    match(text) {
      const rest = words(text).filter((w) => !OPEN_WORDS.includes(w) && !FILLER.has(w)).join(' ');
      return keywords.includes(rest) ? {} : null;
    },
    action: (ctx) => {
      // Sites that also have a Windows app (WhatsApp, Spotify, Telegram): the installed app first, web otherwise.
      if (app) ctx.openDesktopApp(app, { url, label: name, appUrl });
      else ctx.openUrl(url, name);
      return `Open ${name}`;
    },
  };
}

// ---- platform-aware search / play helpers ----
const CONNECTOR = '(?:pe|par|per|on|mein|me|in)';
const SEARCH_WORDS = ['search', 'dhundo', 'dhoondo', 'khojo', 'find'];
const PLAY_ANY = new Set(['play', 'chalao', 'chala', 'chalana', 'bajao', 'bajana', 'sunao', 'sunana', 'laga', 'lagao', 'lagana']);
const PLAY_FILLER = new Set(['kar', 'kr', 'karo', 'kro', 'kardo', 'krdo', 'do', 'de', 'dena', 'na', 'please', 'plz', 'jarvis', 'mujhe', 'ek', 'zara', 'jara', 'yaar', 'bhai', 'sir', 'tum', 'aap', 'hai', 'ho']);
const PLAY_LINK = new Set(['ka', 'ke', 'ki', '\u0915\u093e', '\u0915\u0947', '\u0915\u0940']);
const PLAY_CONNECT = new Set(['pe', 'pa', 'par', 'per', 'on', 'mein', 'me', 'in', 'ko', 'se']);
const PLAY_SONGW = new Set(['song', 'songs', 'gana', 'gaana', 'gane', 'gaane', 'music', 'track', 'tracks', 'video', 'videos']);
const YT_RE = /(?:\b(?:pe|pa|par|per|on|mein|me|in)\s+)?\b(?:you\s?tube|yt)\b(?:\s+(?:pe|pa|par|per|on|mein|me|in)\b)?/;
const PLAY_WORDS = ['play', 'chalao', 'chala', 'bajao', 'sunao', 'laga', 'lagao'];

/** Platforms a query can be searched on: spoken names + search URL (+ desktop protocol). */
const SEARCH_PLATFORMS = [
  { name: 'YouTube', words: ['youtube', 'you tube', 'yt'], url: (q) => `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}` },
  { name: 'Instagram', words: ['instagram', 'insta'], url: (q) => `https://www.instagram.com/explore/search/keyword/?q=${encodeURIComponent(q)}` },
  {
    name: 'Spotify',
    words: ['spotify'],
    url: (q) => `https://open.spotify.com/search/${encodeURIComponent(q)}`,
    app: (q) => `spotify:search:${encodeURIComponent(q)}`,
  },
  { name: 'Google', words: ['google'], url: (q) => `https://www.google.com/search?q=${encodeURIComponent(q)}` },
];

/**
 * Removes "<connector> <platform>" / "<platform> <connector>" ("on youtube", "youtube pe",
 * "spotify par") wherever it appears. Returns the remaining text, or null if the platform is absent.
 */
function withoutPlatform(text, platformWords) {
  const name = `(?:${platformWords.join('|')})`;
  const re = new RegExp(`(?:^|\\s)(?:${CONNECTOR}\\s+${name}|${name}\\s+${CONNECTOR}|${name})(?=\\s|$)`);
  if (!re.test(text)) return null;
  return text.replace(re, ' ').replace(/\s+/g, ' ').trim();
}

/** Trims trigger words from both ends of a query: "search lofi beats karo" -> "lofi beats". */
function trimTriggers(text, triggers) {
  const drop = new Set([...triggers, 'for', 'karo', 'kar', 'kardo', 'do', 'de', 'na', 'please', 'jarvis']);
  const w = words(text);
  while (w.length && drop.has(w[0])) w.shift();
  while (w.length && drop.has(w[w.length - 1])) w.pop();
  return w.join(' ');
}

const titleCase = (s) => s.replace(/\b\p{L}/gu, (c) => c.toUpperCase());

// Things people ask Jarvis to "sunao" (tell) that are conversation, not media: they go to the AI.
// Things you ask Jarvis to TELL (a story, a quote): never a song to search on YouTube.
const CHAT_ASKS = new Set([
  'joke', 'jokes', 'chutkula', 'chutkule', 'kahani', 'kahaani', 'story', 'stories', 'shayari', 'kavita', 'poem', 'lori', 'baat', 'khabar', 'news',
  'quote', 'quotes', 'thought', 'vichar', 'suvichar', 'fact', 'facts', 'riddle', 'paheli', 'motivational', 'motivation', 'gyaan', 'gyan',
  'कहानी', 'कविता', 'चुटकुला', 'चुटकुले', 'शायरी', 'लोरी', 'पहेली', 'विचार', 'सुविचार', 'खबर',
]);

// "chrome chalao" means launch Chrome, not "play something called chrome" (chalao also means play).
const APP_NAMES = new Set([
  'chrome', 'edge', 'notepad', 'calculator', 'paint', 'camera', 'settings', 'explorer', 'cmd', 'terminal', 'powershell',
  'task manager', 'vscode', 'vs code', 'code', 'photos', 'store', 'clock', 'whatsapp', 'telegram', 'spotify', 'steam',
]);

// ---- system-control vocabulary ----
const VOLUME_WORDS = ['volume', 'volum', 'volumes', 'awaaz', 'awaz', 'aawaz', 'avaaz', 'avaz', 'awaj', 'sound', 'sounds'];
const UP_WORDS = [
  'badhao', 'badha', 'badhaao', 'badhana', 'badhado', 'badhaiye', 'badao', 'badaao', 'bada', 'badi', 'increase', 'increased', 'up', 'upar',
  'zyada', 'jyada', 'jada', 'jaada', 'zada', 'zyaada', 'jyaada', 'adhik', 'tez', 'tej', 'loud', 'louder', 'high', 'higher', 'full', 'max', 'maximum',
];
const DOWN_WORDS = [
  'kam', 'kamm', 'kum', 'ghatao', 'ghata', 'ghatana', 'ghatado', 'decrease', 'decreased', 'down', 'neeche', 'dhima', 'dheema', 'dheere', 'dhire',
  'low', 'lower', 'halka', 'halki', 'quieter', 'softer', 'less',
];
const SONG_WORDS = ['song', 'gaana', 'gana', 'gaane', 'music', 'track', 'video'];
const MEDIA_FILLER = new Set([...FILLER, 'ka', 'ki', 'ke', 'is', 'yeh', 'ye', 'wala', 'wali', 'abhi', 'thoda']);

/** Volume step count: "thoda kam" 3, default 5 (about 10 %), "bahut" 10, "full / max" 25. */
function volumeSteps(text) {
  if (hasWord(text, ['full', 'max', 'maximum'])) return 25;
  if (hasWord(text, ['thoda', 'zara', 'jara', 'little', 'bit', 'slightly'])) return 3;
  if (hasWord(text, ['bahut', 'kaafi', 'much', 'lot'])) return 10;
  return 5;
}

/** Bare media phrases only ("pause", "next song", "agla gaana", "gaana band karo"), never "play <query>". */
function mediaMatch(text) {
  const w = words(text);
  const hadSong = w.some((x) => SONG_WORDS.includes(x));
  const rest = w.filter((x) => !MEDIA_FILLER.has(x) && !SONG_WORDS.includes(x)).join(' ');
  if (['pause', 'ruko', 'ruk jao', 'ruk', 'roko', 'rok'].includes(rest)) return { command: 'play_pause', say: SAY.ok };
  if (hadSong && ['band', 'stop', 'rok'].includes(rest)) return { command: 'play_pause', say: SAY.ok };
  if (['resume', 'continue', 'play'].includes(rest) || (hadSong && ['chalao', 'chala', 'bajao', 'sunao', 'start'].includes(rest))) {
    return { command: 'play_pause', say: SAY.ok };
  }
  if (['next', 'skip', 'agla', 'agle', 'next wala', 'agla wala'].includes(rest)) return { command: 'next', say: 'अगला गाना।' };
  if (['previous', 'prev', 'back', 'pichla', 'pichle', 'peeche', 'pichla wala'].includes(rest)) return { command: 'prev', say: 'पिछला गाना।' };
  return null;
}

// ---- lights / fan (Arduino) ----
const LIGHT_WORDS = ['light', 'lights', 'lite', 'batti', 'bulb', 'led', 'lamp'];
const FAN_WORDS = ['fan', 'fans', 'pankha', 'pankhe'];
const ON_WORDS = ['on', 'chalu', 'chaalu', 'jalao', 'jala', 'roshan', 'start', 'chalao', 'chala', 'chaala', 'shuru'];
const OFF_WORDS = ['off', 'band', 'bujhao', 'bujha', 'stop'];

// ---- keyboard shortcuts by voice ----
const KEY_FILLER = new Set([...FILLER, 'press', 'dabao', 'dabana', 'key', 'button', 'ka', 'ki']);
const KEY_PHRASES = {
  enter: 'enter', 'select all': 'select_all', 'sab select': 'select_all', 'select sab': 'select_all', copy: 'copy', paste: 'paste',
  cut: 'cut', undo: 'undo', save: 'save', 'new tab': 'new_tab', 'close tab': 'close_tab', 'switch window': 'switch_window',
  'window badlo': 'switch_window', 'alt tab': 'switch_window', escape: 'escape', esc: 'escape', backspace: 'backspace',
  'back space': 'backspace', delete: 'delete', refresh: 'refresh', reload: 'refresh', 'full screen': 'fullscreen', fullscreen: 'fullscreen',
  'scroll down': 'page_down', 'scroll neeche': 'page_down', neeche: 'page_down', 'page down': 'page_down',
  'scroll up': 'page_up', 'scroll upar': 'page_up', upar: 'page_up', 'page up': 'page_up',
};
// Words that are not an app name in "<x> band karo".
const STOP_WORDS = new Set(['stop', 'listening', 'band', 'karo', 'kar', 'do', 'kardo', 'bas', 'mic', 'sunna', 'sunana', 'ab', 'please', 'jarvis', 'ji', 'sir', 'it', 'now']);

// wifi / bluetooth / internet are not apps: "wifi band karo" must not try to close a program called wifi.
const CLOSE_SKIP = new Set(['wifi', 'wi-fi', 'bluetooth', 'internet', 'data', 'hotspot', 'mic', 'sunna', 'listening', 'bas', 'ye', 'yeh', 'isko', 'ise', 'it', 'this', 'window', 'sab', 'sabhi', 'all']);

// ---- yes / no for the shutdown confirmation ----
const YES = new Set(['haan', 'han', 'ha', 'haa', 'yes', 'yeah', 'yep', 'confirm', 'confirmed', 'theek', 'ok', 'okay', 'sure', 'bilkul', 'pakka', 'kar', 'kardo', 'karo']);
const NO = new Set(['nahi', 'nahin', 'no', 'nope', 'cancel', 'mat', 'radd', 'rehne', 'rukna', 'ruko', 'stop']);
export const isNo = (norm) => words(norm).length <= 4 && hasWord(norm, [...NO]);
export const isYes = (norm) => words(norm).length <= 4 && !isNo(norm) && words(norm).some((x) => YES.has(x));

const SHUT_WORDS = ['shutdown', 'poweroff'];
const isShutdown = (text) =>
  hasWord(text, SHUT_WORDS) || text.includes('shut down') || text.includes('power off') ||
  (hasWord(text, ['computer', 'pc', 'laptop', 'system']) && hasWord(text, ['band', 'off']));
const isRestart = (text) => hasWord(text, ['restart', 'reboot']) || text.includes('re start');
const isAbort = (text) => hasWord(text, ['cancel', 'abort', 'radd', 'ruko', 'roko', 'rok']) && (isShutdown(text) || isRestart(text));

export const COMMANDS = [
  // ---------- system control (first: "volume band karo" must not be "stop listening") ----------
  {
    name: 'cancel-shutdown',
    keywords: ['cancel shutdown'],
    match: (text) => (isAbort(text) ? {} : null),
    action: (ctx) => {
      ctx.pc({ action: 'cancel_shutdown' }, { ok: 'ठीक है, शटडाउन रद्द कर दिया।' });
      return 'Cancel shutdown';
    },
  },
  {
    name: 'shutdown',
    keywords: ['shutdown', 'restart'],
    match(text) {
      if (isRestart(text)) return { kind: 'restart' };
      return isShutdown(text) ? { kind: 'shutdown' } : null;
    },
    action: (ctx, { kind }) => {
      const word = kind === 'restart' ? 'रीस्टार्ट' : 'बंद';
      // Destructive: asks first (haan / nahi). The server then waits 30 s so it can still be cancelled.
      ctx.confirm(`क्या आप सच में कंप्यूटर ${word} करना चाहते हैं? हाँ या नहीं बोलिए।`, () =>
        ctx.pc(
          { action: kind, confirm: true },
          { ok: `ठीक है, तीस सेकंड में कंप्यूटर ${word} हो जाएगा। रोकने के लिए शटडाउन कैंसिल बोलिए।` },
        ),
      );
      return `Confirm ${kind}?`;
    },
  },
  {
    name: 'volume',
    keywords: ['volume'],
    match(text) {
      if (hasWord(text, ['mute', 'unmute', 'silent', 'khamosh'])) return { direction: 'mute' };
      const loudQuiet = hasWord(text, ['louder', 'quieter']);
      if (!hasWord(text, VOLUME_WORDS) && !loudQuiet) return null;
      if (hasWord(text, DOWN_WORDS)) return { direction: 'down', steps: volumeSteps(text) };
      if (hasWord(text, UP_WORDS)) return { direction: 'up', steps: volumeSteps(text) };
      if (hasWord(text, ['band', 'off'])) return { direction: 'mute' };
      return null;
    },
    action: (ctx, { direction, steps }) => {
      const line = direction === 'up' ? 'आवाज़ बढ़ा दी।' : direction === 'down' ? 'आवाज़ कम कर दी।' : SAY.ok;
      ctx.pc({ action: 'volume', direction, steps }, { ok: line });
      return `Volume ${direction}`;
    },
  },
  {
    name: 'media',
    keywords: ['pause', 'next'],
    match: mediaMatch,
    action: (ctx, { command, say }) => {
      ctx.pc({ action: 'media', command }, { ok: say });
      return `Media ${command}`;
    },
  },

  {
    // "light on karo", "pankha band karo", "sab lights off", "batti jalao" -> Arduino over USB serial.
    // Before close-app / stop so "light band karo" is not read as closing an app named light.
    name: 'device',
    keywords: ['light', 'fan'],
    match(text) {
      const light = hasWord(text, LIGHT_WORDS);
      const fan = hasWord(text, FAN_WORDS);
      if (!light && !fan) return null;
      const on = hasWord(text, ON_WORDS);
      const off = hasWord(text, OFF_WORDS);
      if (on === off) return null; // neither, or contradictory
      const everything = hasWord(text, ['sab', 'sabhi', 'all', 'everything']) || (light && fan);
      return { target: everything ? 'all' : light ? 'light' : 'fan', state: on ? 'on' : 'off' };
    },
    action: (ctx, { target, state }) => {
      const what = target === 'light' ? 'लाइट' : target === 'fan' ? 'पंखा' : 'लाइट और पंखा';
      ctx.pc({ action: 'device', target, state }, { ok: `${what} ${state === 'on' ? 'चालू' : 'बंद'} कर दिया।` });
      return `${target} ${state}`;
    },
  },
  {
    name: 'brightness',
    keywords: ['brightness'],
    match(text) {
      if (!hasWord(text, ['brightness', 'roshni', 'birghtness'])) return null;
      const num = text.match(/\b(\d{1,3})\b/);
      if (num) return { level: Math.min(100, Number(num[1])) };
      if (hasWord(text, ['full', 'max', 'maximum', 'sabse'])) return { level: hasWord(text, ['kam', 'low', 'min']) ? 10 : 100 };
      if (hasWord(text, ['min', 'minimum'])) return { level: 10 };
      if (hasWord(text, DOWN_WORDS)) return { direction: 'down' };
      if (hasWord(text, UP_WORDS)) return { direction: 'up' };
      return null;
    },
    action: (ctx, args) => {
      const line = args.level !== undefined ? `ब्राइटनेस ${args.level} प्रतिशत कर दी।` : args.direction === 'up' ? 'ब्राइटनेस बढ़ा दी।' : 'ब्राइटनेस कम कर दी।';
      ctx.pc({ action: 'brightness', ...args }, { ok: line, fail: { unsupported: 'इस स्क्रीन की ब्राइटनेस सॉफ़्टवेयर से नहीं बदल सकती।' } });
      return 'Brightness';
    },
  },
  {
    // "telegram pe bhej do download ho gaya", "phone par message bhejo kaam ho gaya", "send message to my phone hello",
    // "download ho gaya phone pe bhej do". Uses the RAW transcript. Sends one text to the owner's phone (Telegram bot).
    name: 'phone-message',
    keywords: ['telegram', 'phone'],
    match(text, raw) {
      const r = String(raw ?? '').replace(/\s+/g, ' ').trim();
      const dev = '(?:telegram|telegraam|phone|mobile|\\u091f\\u0947\\u0932\\u0940\\u0917\\u094d\\u0930\\u093e\\u092e|\\u092b\\u094b\\u0928|\\u092e\\u094b\\u092c\\u093e\\u0907\\u0932)';
      const at = '(?:par|pe|per|me|mein|ko|\\u092a\\u0930|\\u092a\\u0947|\\u092e\\u0947\\u0902|\\u0915\\u094b)';
      const msgw = '(?:message|msg|massage|\\u092e\\u0948\\u0938\\u0947\\u091c|\\u0938\\u0902\\u0926\\u0947\\u0936)';
      const send = '(?:bhej(?:o|na|do)?|send|likh(?:o)?|\\u092d\\u0947\\u091c(?:\\u094b|\\u0928\\u093e|\\s*\\u0926\\u094b)?|\\u0932\\u093f\\u0916\\u094b)';
      const tail = '(?:\\s+(?:do|dena|karo|kar do|kardo|\\u0926\\u094b|\\u0926\\u0947\\u0928\\u093e|\\u0915\\u0930\\u094b))?';
      const m =
        // "telegram pe (message) bhej do <text>"
        r.match(new RegExp(`^(?:jarvis[, ]+)?(?:mujhe\\s+|mere\\s+|\\u092e\\u0941\\u091d\\u0947\\s+)?${dev}\\s+${at}\\s+(?:ek\\s+)?(?:${msgw}\\s+)?${send}${tail}[:,]?\\s+(.+)$`, 'i')) ||
        // "send (a) message to (my) phone <text>"
        r.match(new RegExp(`^(?:jarvis[, ]+)?send\\s+(?:me\\s+)?(?:a\\s+)?(?:${msgw}\\s+)?(?:to\\s+)?(?:my\\s+)?${dev}[:,]?\\s+(.+)$`, 'i')) ||
        // "<text> telegram pe bhej do"
        r.match(new RegExp(`^(.+?)\\s+${dev}\\s+${at}\\s+${send}${tail}\\s*$`, 'i'));
      const body = m?.[1]?.replace(/^(?:ki|ye|yeh)\s+/i, '').trim();
      return body ? { body } : null;
    },
    action: (ctx, { body }) => {
      ctx.pc(
        { action: 'phone_message', text: body },
        {
          timeoutMs: 12000,
          ok: '\u092d\u0947\u091c \u0926\u093f\u092f\u093e, \u0938\u0930',
          fail: {
            no_key: '\u0938\u0930, \u092a\u0939\u0932\u0947 \u0921\u0948\u0936\u092c\u094b\u0930\u094d\u0921 \u092e\u0947\u0902 \u091f\u0947\u0932\u0940\u0917\u094d\u0930\u093e\u092e \u0915\u0940 \u0921\u093e\u0932\u093f\u090f',
            not_linked: '\u0938\u0930, \u092a\u0939\u0932\u0947 \u0905\u092a\u0928\u0947 \u092c\u0949\u091f \u092e\u0947\u0902 \u0938\u094d\u091f\u093e\u0930\u094d\u091f \u0926\u092c\u093e\u0907\u090f',
            failed: '\u092d\u0947\u091c \u0928\u0939\u0940\u0902 \u092a\u093e\u092f\u093e, \u0938\u0930',
          },
        },
      );
      return `Phone message "${body.slice(0, 30)}"`;
    },
  },  {
    // "type hello world", "likho mera naam akshay hai", "hello world type karo". Uses the RAW transcript
    // (not the normalised one) so Hindi / English letters are typed exactly as heard.
    name: 'type-text',
    keywords: ['type', 'likho'],
    match(text, raw) {
      const r = String(raw ?? '').replace(/\s+/g, ' ').trim();
      const trigger = '(?:type|typing|likho|likh|लिखो|लिख|टाइप)';
      const tail = '(?:\\s+(?:karo|kar do|kardo|kar|do|करो|कर दो|कीजिए))';
      // "type hello" (trigger first), or "hello type karo" (trigger last, only with karo: a bare trailing
      // "type" is usually just a word in a sentence).
      const m =
        r.match(new RegExp(`^(?:jarvis[, ]+)?${trigger}${tail}?\\s+(?!(?:of|a|an|the|is|means)\\b)(.+)$`, 'i')) ||
        r.match(new RegExp(`^(.+?)\\s+${trigger}${tail}\\s*$`, 'i'));
      const body = m?.[1]?.replace(/^(?:ki|ye|yeh|ki\s+)\s+/i, '').trim();
      if (!body) return null;
      return { body, enter: /\b(?:and|aur|फिर)\s+(?:enter|send)\s*$/i.test(body), clean: body.replace(/\s+(?:and|aur|फिर)\s+(?:enter|send)\s*$/i, '').trim() };
    },
    action: (ctx, { clean, enter }) => {
      ctx.pc({ action: 'type_text', text: clean, enter }, { ok: 'लिख दिया।' });
      return `Type "${clean.slice(0, 30)}"`;
    },
  },
  {
    // "enter dabao", "select all", "copy", "paste", "new tab", "scroll down", "switch window"...
    name: 'key',
    keywords: ['enter', 'copy', 'paste'],
    match(text) {
      const rest = words(text).filter((w) => !KEY_FILLER.has(w)).join(' ');
      const key = KEY_PHRASES[rest];
      return key ? { key } : null;
    },
    action: (ctx, { key }) => {
      ctx.pc({ action: 'key', key }, { ok: SAY.ok });
      return `Key ${key}`;
    },
  },
  {
    // "chrome band karo", "close notepad", "spotify close kar do". After device / volume / media so those win.
    name: 'close-app',
    keywords: ['close', 'band'],
    match(text) {
      const m =
        text.match(/^(?:close|exit|quit|kill)\s+(.+)$/) ||
        text.match(/^(.+?)\s+(?:band|close|exit|quit)(?:\s+(?:karo|kar do|kardo|kar|do|na))?$/);
      const name = m && words(m[1]).filter((w) => !FILLER.has(w) && !CLOSE_SKIP.has(w)).join(' ');
      return name ? { name } : null;
    },
    action: (ctx, { name }) => {
      const shown = titleCase(name);
      ctx.pc({ action: 'close_app', name }, { ok: `${shown} बंद कर दिया।`, fail: { not_running: `${shown} चल ही नहीं रहा।` } });
      return `Close ${shown}`;
    },
  },

  {
    name: 'stop',
    keywords: ['stop listening', 'band karo', 'band kar do', 'bas karo', 'mic band', 'sunna band'],
    // Only when the WHOLE sentence is a stop request: "wifi band karo" or "music band karo" must not mute Jarvis.
    match(text) {
      const w = words(text);
      const ok = w.length > 0 && w.every((x) => STOP_WORDS.has(x));
      return ok && w.some((x) => ['stop', 'band', 'bas'].includes(x)) ? {} : null;
    },
    action: (ctx) => {
      ctx.say(SAY.stop);
      ctx.stopListening();
      return 'Stop listening';
    },
  },

  {
    // SPECIFIC FIRST: "play believer on spotify", "spotify pe believer chalao", "believer spotify par bajao".
    // A browser cannot auto-play a specific track: that needs the Spotify Web API + a logged-in
    // Premium user. So the search page (or the desktop app's search) opens and the user taps play.
    name: 'spotify-play',
    keywords: ['spotify'],
    match(text) {
      if (!hasWord(text, PLAY_WORDS)) return null;
      const rest = withoutPlatform(text, ['spotify']);
      const query = rest && trimTriggers(rest, PLAY_WORDS);
      return query ? { query } : null;
    },
    action: (ctx, { query }) => {
      // The server finds the track (Spotify API keys in server/.env) and tells the desktop app to PLAY it.
      // Without keys / without a match it opens the search page, and says so.
      const url = `https://open.spotify.com/search/${encodeURIComponent(query)}`;
      ctx.pc(
        { action: 'spotify_play', query },
        {
          timeoutMs: 15000,
          ok: (res) =>
            res.code === 'no_keys'
              ? `Spotify पर ${query} खोज दिया। सीधे चलाने के लिए server dot env में Spotify की key डालिए।`
              : res.code === 'search_only'
              ? `${query} का सटीक गाना नहीं मिला। Spotify में खोज खोल दी है।`
              : `${res.label ?? query} चला रहा हूँ।`,
          fail: {
            not_installed: 'Spotify ऐप इंस्टॉल नहीं है। वेबसाइट खोल रहा हूँ।',
            offline: 'कंप्यूटर कंट्रोल सर्वर चालू नहीं है। npm run dev चलाइए।',
          },
          onFail: (res) => {
            if (res.code === 'not_installed') ctx.openUrl(url, 'Spotify', 'Spotify वेबसाइट पर खोज रहा हूँ।');
          },
        },
      );
      return `Spotify play: "${query}"`;
    },
  },

  {
    // "youtube pe lofi search karo", "instagram pe virat search karo", "search believer on spotify",
    // "google par weather dhundo". The platform name and its connector (pe / par / on) are removed.
    name: 'platform-search',
    keywords: SEARCH_WORDS,
    match(text) {
      if (!hasWord(text, SEARCH_WORDS)) return null;
      for (const platform of SEARCH_PLATFORMS) {
        const rest = withoutPlatform(text, platform.words);
        const query = rest && trimTriggers(rest, [...SEARCH_WORDS, ...OPEN_WORDS]);
        if (query) return { platform, query };
      }
      return null;
    },
    action: (ctx, { platform, query }) => {
      const spoken = `${platform.name} पर ${query} खोज रहा हूँ।`;
      if (platform.app && TRY_DESKTOP_APPS) ctx.openApp(platform.app(query), platform.url(query), platform.name, spoken);
      else ctx.openUrl(platform.url(query), platform.name, spoken);
      return `${platform.name} search: "${query}"`;
    },
  },

  {
    name: 'screenshot',
    keywords: ['screenshot'],
    match: (text) => (hasWord(text, ['screenshot']) || (hasWord(text, ['screen']) && hasWord(text, ['shot', 'capture'])) ? {} : null),
    action: (ctx) => {
      ctx.pc({ action: 'screenshot' }, { ok: 'स्क्रीनशॉट ले लिया। वो Pictures के Jarvis फ़ोल्डर में है।' });
      return 'Screenshot';
    },
  },
  {
    name: 'lock',
    keywords: ['lock'],
    match: (text) => (hasWord(text, ['lock']) ? {} : null),
    action: (ctx) => {
      ctx.pc({ action: 'lock' }, {});
      ctx.say('कंप्यूटर लॉक कर रहा हूँ।');
      return 'Lock screen';
    },
  },
  {
    name: 'show-desktop',
    keywords: ['minimize', 'desktop'],
    match: (text) =>
      (hasWord(text, ['minimize']) && hasWord(text, ['all', 'sab', 'sabhi', 'everything'])) ||
      (hasWord(text, ['desktop']) && hasWord(text, ['dikhao', 'show', 'dikha']))
        ? {}
        : null,
    action: (ctx) => {
      ctx.pc({ action: 'minimize_all' }, { ok: 'सब कुछ छोटा कर दिया।' });
      return 'Show desktop';
    },
  },

  site('YouTube', ['youtube', 'you tube', 'yt'], 'https://www.youtube.com'),
  site('Google', ['google'], 'https://www.google.com'),
  site('WhatsApp', ['whatsapp', 'whats app', 'whatsapp web'], 'https://web.whatsapp.com', { app: 'whatsapp' }),
  site('Gmail', ['gmail', 'g mail', 'mail', 'email'], 'https://mail.google.com'),
  site('Instagram', ['instagram', 'insta'], 'https://www.instagram.com'),
  site('Spotify', ['spotify'], 'https://open.spotify.com', { app: 'spotify', appUrl: 'spotify:' }),
  site('Facebook', ['facebook', 'fb'], 'https://www.facebook.com'),
  site('X', ['twitter', 'x', 'x com'], 'https://x.com'),
  site('LinkedIn', ['linkedin', 'linked in'], 'https://www.linkedin.com'),
  site('GitHub', ['github', 'git hub'], 'https://github.com'),
  site('ChatGPT', ['chatgpt', 'chat gpt', 'chat g p t'], 'https://chatgpt.com'),
  site('Netflix', ['netflix'], 'https://www.netflix.com'),
  site('Amazon', ['amazon'], 'https://www.amazon.in'),
  site('Google Maps', ['maps', 'map', 'google maps', 'google map'], 'https://maps.google.com'),
  site('Telegram', ['telegram'], 'https://web.telegram.org', { app: 'telegram' }),

  {
    // Plain search defaults to Google: "search best laptops" / "best laptops search karo" /
    // "best laptops dhundo" / "black holes ke baare mein batao"
    name: 'search',
    keywords: ['search', 'dhundo', 'khojo', 'find', 'ke baare mein batao'],
    match(text) {
      const m =
        text.match(/^(?:google\s+)?(?:search|dhundo|dhoondo|khojo|find)\s+(?:for\s+|karo\s+)?(.+)$/) ||
        text.match(/^(.+?)\s+(?:google\s+)?(?:search|dhundo|dhoondo|khojo|find)(?:\s+(?:karo|kar|kar do|karo na|do))?$/) ||
        text.match(/^(.+?)\s+(?:ke|ki|ka)\s+(?:baare|bare)\s+(?:mein|me|main)\s+(?:batao|bataiye|bata do|bata)$/);
      const query = m && stripPrefix(m[1].trim(), 'google');
      return query ? { query } : null;
    },
    action: (ctx, { query }) => {
      ctx.openUrl(`https://www.google.com/search?q=${encodeURIComponent(query)}`, `Google: ${query}`, `${query} के बारे में खोज रहा हूँ।`);
      return `Search "${query}"`;
    },
  },

  {
    // "play believer" / "arijit singh ke gaane chalao" / "youtube pe lofi bajao"
    name: 'play',
    keywords: ['play', 'chalao', 'chala', 'bajao', 'sunao', 'laga', 'lagao'],
    match(text) {
      // "alan walker ka song play kr youtube pa" / "youtube pe lofi bajao" / "play believer".
      // The play word can sit anywhere; the platform (youtube / yt) and its connector are removed;
      // loose spellings from speech recognition (kr, kro, pa) are tolerated.
      const ws = words(text);
      const i = ws.findIndex((w) => PLAY_ANY.has(w));
      if (i < 0) return null;
      const playWord = ws[i];
      let rest = ws.filter((_, j) => j !== i).join(' ');
      const hadYoutube = YT_RE.test(rest);
      rest = rest.replace(YT_RE, ' ');
      let q = rest.split(' ').filter((w) => w && !PLAY_FILLER.has(w));
      // "ka / ke / ki" before song, gana: "alan walker ka song" -> "alan walker song"
      q = q.filter((w, j) => !(PLAY_LINK.has(w) && PLAY_SONGW.has(q[j + 1] ?? '')));
      while (q.length && PLAY_CONNECT.has(q[0])) q.shift();
      while (q.length && PLAY_CONNECT.has(q[q.length - 1])) q.pop();
      const query = q.join(' ').trim();
      if (!query || q.every((w) => PLAY_SONGW.has(w))) return null;
      // "laga" is also "ac laga do" / "light laga do": only a song request with a song word or youtube.
      if ((playWord === 'laga' || playWord === 'lagao') && !hadYoutube && !q.some((w) => PLAY_SONGW.has(w))) return null;
      // "mujhe ek joke sunao" is a chat request, not a song to search on YouTube.
      // "pankha chala do" switches the fan on: a room device is never a song to search.
      if (words(query).every((w) => LIGHT_WORDS.includes(w) || FAN_WORDS.includes(w))) return null;
      const chatty = words(query).some((w) => CHAT_ASKS.has(w));
      if (chatty || APP_NAMES.has(query)) return null;
      return { query };
    },
    action: (ctx, { query }) => {
      // The server finds the first YouTube result and opens it, so the song starts by itself (no API key).
      const searchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
      ctx.pc(
        { action: 'youtube_play', query },
        {
          timeoutMs: 12000,
          ok: (res) =>
            res.code === 'search_only'
              ? `${query} का वीडियो अपने आप नहीं मिला, YouTube पर सर्च खोल दिया है`
              : `${query} YouTube पर चला रहा हूँ`,
          fail: { offline: 'बैकएंड कनेक्ट नहीं हो रहा, npm run dev चलाइए' },
          onFail: () => ctx.openUrl(searchUrl, `YouTube: ${query}`, `YouTube पर ${query} सर्च खोल रहा हूँ, सर`),
        },
      );
      return `Play "${query}"`;
    },
  },

  {
    // "aaj kya tareekh hai", "what is the date": answered from the computer's clock, no AI needed.
    name: 'date',
    keywords: ['date', 'tareekh', 'tarikh', 'din'],
    match: (text) => (hasWord(text, ['date', 'tareekh', 'tarikh', 'taareekh']) || /aaj (?:kaun sa|konsa|kya) din/.test(text) ? {} : null),
    action: (ctx) => {
      const now = new Date();
      ctx.say(hindiDate(now));
      return `Date: ${now.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })}`;
    },
  },

  {
    name: 'time',
    keywords: ['time', 'samay', 'baje', 'kitne baje', 'waqt'],
    // "7 baje ka reminder laga do" is a reminder (the server's agent sets it), not "what time is it".
    match: (text) => (hasWord(text, ['time', 'samay', 'baje', 'waqt']) && !hasWord(text, ['reminder', 'remind', 'alarm', 'timer', 'yaad', 'set', 'laga', 'lagao']) ? {} : null),
    action: (ctx) => {
      const now = new Date();
      ctx.say(hindiTime(now));
      return `Time: ${now.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true })}`;
    },
  },

  {
    // LAST: "open notepad" / "chrome kholo" / "notion kholo". Tries an installed Windows app first
    // (built-in list, apps.json, Start Menu shortcuts). Only if nothing matches it falls back to Google
    // "I'm Feeling Lucky", which usually lands straight on the official site instead of failing.
    name: 'open-anything',
    keywords: ['open', 'kholo', 'khulo', 'kholiye', 'kholein', 'khol', 'launch'],
    match(text) {
      const m =
        text.match(/^(?:open|launch|start|kholo)\s+(.+)$/) ||
        text.match(/^(.+?)\s+(?:kholo|khulo|kholiye|kholein|khol do|khol|kholna|chalao|chala do|chalu karo|open karo|open kar do|open|launch karo|launch|start karo)(?:\s+(?:na|please|jarvis))?$/);
      const name = m && words(m[1]).filter((w) => !FILLER.has(w) && !OPEN_WORDS.includes(w)).join(' ');
      return name ? { name } : null;
    },
    action: (ctx, { name }) => {
      const label = titleCase(name);
      ctx.openDesktopApp(name, {
        url: `https://www.google.com/search?q=${encodeURIComponent(name)}&btnI`,
        label,
        fallbackSpoken: SAY.webFallback(label),
        askFirst: true, // unknown app: the web link is only a guess (maybe a misheard name), so ask first
      });
      return `Open ${label}`;
    },
  },
];

/**
 * Sentences for the server's work agents (Files / Coder / Library: server/src/agents/work-agents.ts). They must
 * reach the chat server instead of a PC rule here ("travel agent chalao" is not a song, "code likh ke chalao" is
 * not Spotify, "resume pdf dhoondo" is a file on this PC, not a web search).
 */
export function isWorkAgentText(transcript) {
  const t = ` ${normalize(transcript)} `;
  const raw = String(transcript ?? '').toLowerCase();
  const agentWord = / (?:agent|agents) /.test(t) || /एजेंट/.test(raw);
  const verb = / (?:chalao|chala do|chalado|chalu karo|chalu kar do|kholo|khol do|start|launch|open|run|band karo|band kar do|band|stop|close|chal rahe) /.test(t);
  if (agentWord && verb) return true;
  if (/ (?:code|script|program|coding) /.test(t) && / (?:likh|likho|likh do|likhke|bana|banao|bana do|write|create|generate) /.test(t)) return true;
  if (/ (?:files?|pdfs?|photos?|documents?|resume|cv|folders?|screenshots?|excel|ppt) /.test(t) && / (?:dhoondo|dhundo|dhundho|dhoondho|khojo|find|locate|kahan hai|kaha hai|kidhar hai) /.test(t)) return true;
  if (/ (?:downloads?|desktop|documents) /.test(t) && / (?:organi[sz]e|arrange|saaf karo|kya hai|me kya|mein kya|kholo|khol do|open) /.test(t) && !/ (?:app|youtube|chrome) /.test(t)) return true;
  if (/ pdf (?:se|ke saath|ke sath) (?:baat|chat) /.test(t) || / scrap(?:e|ing) /.test(t)) return true;
  return false;
}

/** First command whose matcher accepts the transcript, with its parsed args; null if none. */
export function matchCommand(transcript) {
  const text = normalize(transcript);
  if (!text) return null;
  if (isWorkAgentText(transcript)) return null; // the chat server's work agents take it
  // "phone me youtube kholo" is about the phone, not this PC: only the Telegram "phone-message" command may answer
  // it here, everything else goes to the chat server, whose phone assistant opens the app over adb.
  const aboutPhone = /(?:^| )(?:phone|mobile|mob|fone|mobail)(?: |$)/.test(text) || /फ[़]?ोन|फ़ोन|मोबाइल/.test(String(transcript ?? ''));
  // Reels on the phone have no PC twin, so they never stay with the PC commands.
  const rawText = String(transcript ?? '').toLowerCase();
  const phoneReels = /instagram|insta|इंस्टा/.test(rawText) && /reels?|रील|रिल/.test(rawText);
  const opensSomething = phoneReels || /(?:^| )(?:play|laga|lagao|bajao)(?: |$)/.test(text) || OPEN_WORDS.some((w) => ` ${text} `.includes(` ${w} `)) || /\bcall$/.test(text) || /कॉल\s*।?$/.test(String(transcript ?? '').trim());
  for (const command of COMMANDS) {
    if (((aboutPhone && opensSomething) || phoneReels) && command.name !== 'phone-message') continue;
    const args = command.match
      ? command.match(text, String(transcript ?? ''))
      : command.keywords.some((k) => ` ${text} `.includes(` ${k} `))
      ? {}
      : null;
    if (args) return { command, args, text };
  }
  return null;
}
