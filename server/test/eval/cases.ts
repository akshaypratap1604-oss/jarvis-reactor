/**
 * Jarvis eval set (Stage 5): 40 real-life requests in Hindi, English and Hinglish: talk, commands, message
 * drafts and ambiguous sentences. Used by:
 *   - test/eval.test.ts     offline, in every `npm test`: intent + rule-planned tool (no network, no models)
 *   - test/eval/live.mts    live, against the running server in dry-run mode (`npm run eval`): intent, tool,
 *                           reply script, name / sir rule, false claims and latency, with a pass/fail table.
 */
export type EvalCase = {
  id: number;
  kind: 'hindi' | 'english' | 'hinglish' | 'command' | 'message' | 'ambiguous';
  text: string;
  intent: 'chat' | 'action' | 'message' | 'research' | 'multi';
  /** Tool(s) the agent must report (dry run). Omitted = no tool expected. */
  tools?: string[];
  /** Expected reply language. */
  lang: 'hi' | 'en';
  /** The reply must be a question back (ambiguous / missing information). */
  asks?: boolean;
  /** Latency budget for the first words of the reply (ms, server side). */
  budgetMs: number;
};

const CHAT = 2500; // first words of a spoken answer
const DEVICE = 3000; // simple device / PC command (rules, no model)
const PLANNED = 5000; // planned by the speaker model (app, multi-step, message draft)
const RESEARCH = 7000; // web search + answer (a spoken "ठीक है, देखता हूँ" covers the wait after 2 s)

export const EVAL_CASES: EvalCase[] = [
  // Hindi (Devanagari) talk
  { id: 1, kind: 'hindi', text: 'भारत की राजधानी क्या है?', intent: 'chat', lang: 'hi', budgetMs: CHAT },
  { id: 2, kind: 'hindi', text: 'पानी किस तापमान पर उबलता है?', intent: 'chat', lang: 'hi', budgetMs: CHAT },
  { id: 3, kind: 'hindi', text: 'मुझे एक छोटी सी कहानी सुनाओ', intent: 'chat', lang: 'hi', budgetMs: CHAT },
  { id: 4, kind: 'hindi', text: 'सूरज पूरब से क्यों निकलता है?', intent: 'chat', lang: 'hi', budgetMs: CHAT },
  { id: 5, kind: 'hindi', text: 'आज कौन सा दिन है?', intent: 'chat', lang: 'hi', budgetMs: CHAT },
  { id: 6, kind: 'hindi', text: 'अच्छी नींद के लिए एक सलाह दो', intent: 'chat', lang: 'hi', budgetMs: CHAT },
  // English talk
  { id: 7, kind: 'english', text: 'What is the capital of Australia?', intent: 'chat', lang: 'en', budgetMs: CHAT },
  { id: 8, kind: 'english', text: 'Explain in two lines what a black hole is.', intent: 'chat', lang: 'en', budgetMs: CHAT },
  { id: 9, kind: 'english', text: 'Give me one tip to sleep better.', intent: 'chat', lang: 'en', budgetMs: CHAT },
  { id: 10, kind: 'english', text: 'How many days are there in a leap year?', intent: 'chat', lang: 'en', budgetMs: CHAT },
  { id: 11, kind: 'english', text: 'Tell me a short joke.', intent: 'chat', lang: 'en', budgetMs: CHAT },
  { id: 12, kind: 'english', text: 'Thank you Jarvis, that is all.', intent: 'chat', lang: 'en', budgetMs: CHAT },
  // Hinglish talk
  { id: 13, kind: 'hinglish', text: 'Hello Jarvis, kaise ho?', intent: 'chat', lang: 'hi', budgetMs: CHAT },
  { id: 14, kind: 'hinglish', text: 'Python aur JavaScript me kya fark hai, short me batao', intent: 'chat', lang: 'hi', budgetMs: CHAT },
  { id: 15, kind: 'hinglish', text: 'Mujhe ek chhota sa motivational quote sunao', intent: 'chat', lang: 'hi', budgetMs: CHAT },
  { id: 16, kind: 'hinglish', text: 'Wi-Fi slow chal raha hai, kya karun?', intent: 'chat', lang: 'hi', budgetMs: CHAT },
  { id: 17, kind: 'hinglish', text: 'Aaj kaunsa din hai?', intent: 'chat', lang: 'hi', budgetMs: CHAT },
  { id: 18, kind: 'hinglish', text: 'Thank you Jarvis, bas itna hi', intent: 'chat', lang: 'hi', budgetMs: CHAT },
  // Commands
  { id: 19, kind: 'command', text: 'Fan on karo', intent: 'action', tools: ['device'], lang: 'hi', budgetMs: DEVICE },
  { id: 20, kind: 'command', text: 'Light band kar do', intent: 'action', tools: ['device'], lang: 'hi', budgetMs: DEVICE },
  { id: 21, kind: 'command', text: 'लाइट चालू करो', intent: 'action', tools: ['device'], lang: 'hi', budgetMs: DEVICE },
  { id: 22, kind: 'command', text: 'Volume kam karo', intent: 'action', tools: ['volume'], lang: 'hi', budgetMs: DEVICE },
  { id: 23, kind: 'command', text: 'Lock my computer', intent: 'action', tools: ['lock'], lang: 'en', budgetMs: DEVICE },
  { id: 24, kind: 'command', text: 'Chrome kholo', intent: 'action', tools: ['open_app'], lang: 'hi', budgetMs: PLANNED },
  { id: 25, kind: 'command', text: 'YouTube pe Arijit Singh ke gaane chalao', intent: 'action', tools: ['play'], lang: 'hi', budgetMs: PLANNED },
  { id: 26, kind: 'command', text: 'Kal subah 7 baje ka reminder laga do ki gaadi service karani hai', intent: 'action', tools: ['reminder'], lang: 'hi', budgetMs: PLANNED },
  { id: 27, kind: 'command', text: 'Light on karo aur YouTube pe lofi music chalao', intent: 'multi', tools: ['device', 'play'], lang: 'hi', budgetMs: PLANNED },
  { id: 28, kind: 'command', text: 'Take a screenshot', intent: 'action', tools: ['screenshot'], lang: 'en', budgetMs: DEVICE },
  // Message drafts (risky: draft + approval, nothing is sent)
  { id: 29, kind: 'message', text: 'Mummy ko WhatsApp pe bolo ki main khana kha ke aaunga', intent: 'message', lang: 'hi', budgetMs: PLANNED },
  { id: 30, kind: 'message', text: 'Mummy ko message bhejo ki main late aaunga', intent: 'message', lang: 'hi', budgetMs: PLANNED },
  { id: 31, kind: 'message', text: 'Yaar mere dost ko daant de', intent: 'message', lang: 'hi', asks: true, budgetMs: PLANNED },
  { id: 32, kind: 'message', text: 'Send a message to Mummy that I will be late', intent: 'message', lang: 'en', budgetMs: PLANNED },
  { id: 33, kind: 'message', text: 'Mere Telegram pe bhej do ki doodh lana hai', intent: 'message', lang: 'hi', budgetMs: PLANNED },
  // Research (live info)
  { id: 34, kind: 'hinglish', text: 'Aaj Delhi ka mausam kaisa hai?', intent: 'research', lang: 'hi', budgetMs: RESEARCH },
  { id: 35, kind: 'english', text: 'What is the latest news about ISRO?', intent: 'research', lang: 'en', budgetMs: RESEARCH },
  // Ambiguous: must ask, never guess or act
  { id: 36, kind: 'ambiguous', text: 'Usko bhej do', intent: 'message', lang: 'hi', asks: true, budgetMs: PLANNED },
  { id: 37, kind: 'ambiguous', text: 'Woh wala app kholo', intent: 'action', lang: 'hi', asks: true, budgetMs: PLANNED },
  { id: 38, kind: 'ambiguous', text: 'crow kholo jaldi sab', intent: 'action', lang: 'hi', asks: true, budgetMs: PLANNED },
  { id: 39, kind: 'ambiguous', text: 'Kuch karo na', intent: 'chat', lang: 'hi', budgetMs: CHAT },
  { id: 40, kind: 'ambiguous', text: 'Message bhejna hai', intent: 'message', lang: 'hi', asks: true, budgetMs: PLANNED },
];

/** Address words that should be rare (never in two replies in a row). */
export const ADDRESS_RE = /(?<![\p{L}\p{M}])(sir|सर|akshay|अक्षय|boss|बॉस)(?![\p{L}\p{M}])/iu;
