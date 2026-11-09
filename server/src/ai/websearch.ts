/**
 * Decides whether a question needs the live web (news, prices, scores, weather, "search karo ...").
 * Deliberately narrow: ordinary chat and general knowledge never pay for a web search.
 */
const EN = /\b(news|latest|headlines?|today'?s|current(?:ly)?|right now|price of|price|rate of|stock|share price|score|live score|who won|weather|forecast|trending|release date|released|search (?:the )?(?:web|internet|google)|look up|google it)\b/i;
const HI = /\b(aaj ki|aaj ka|abhi ka|taaza|taja|khabar|khabrein|samachar|bhav|mausam|kitne ka|kitna hai|kaun jeeta|kaun jita|score kya|search karo|search kar|dhundo|dhoondo|web par|internet par|google par)\b/i;
const DEVANAGARI = /(समाचार|खबर|ताज़ा|ताजा|आज की|आज का|मौसम|भाव|कीमत|स्कोर|सर्च|ढूंढ)/;

export function needsWebSearch(message: string): boolean {
  const text = message.trim();
  if (text.length < 6 || text.length > 300) return false;
  return EN.test(text) || HI.test(text) || DEVANAGARI.test(text);
}

/** The user's question with the web results attached, in a form every chat model understands. */
export function withWebContext(message: string, results: string): string {
  return (
    `${message}\n\n[Live web search results. Use them to answer in the user's language, in one or two short spoken sentences. ` +
    `Do not read links aloud. If they do not answer the question, say so briefly.]\n${results}`
  );
}
