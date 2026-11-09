/**
 * Privacy check for the task router. A conversation that looks private (passwords, OTPs, bank or card details,
 * phone numbers, e-mail addresses, API keys, health or money talk, "my messages / contacts") is only sent to
 * providers listed as trusted (default: Groq + Claude, plus the local model). The free fallbacks (OpenRouter,
 * Mistral, NVIDIA, Cerebras, GitHub Models, Z.ai) may log or train on prompts, so they never see such a conversation.
 *
 * It is a cheap rule list, not a promise: it errs towards "private" for the obvious cases and misses subtle ones.
 * The cost of a false alarm is small (the answer comes from a trusted provider or the local model instead).
 */
import { TEXT_CHAT_MARK } from './language.js';
import type { ChatTurn } from './types.js';

/** Providers that may see private conversations (override with PRIVATE_TRUSTED_PROVIDERS="groq,anthropic,gemini"). */
export const DEFAULT_PRIVATE_TRUSTED = ['groq', 'anthropic'] as const;

export function trustedForPrivate(env: string | undefined = process.env.PRIVATE_TRUSTED_PROVIDERS): ReadonlySet<string> {
  const list = env
    ?.split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return new Set(list?.length ? list : DEFAULT_PRIVATE_TRUSTED);
}

const RULES: RegExp[] = [
  // credentials and identity
  /\b(password|passcode|passwd|otp|one[- ]time (password|code)|pin code|cvv|cvc|security code|secret key|api[- ]?key|private key|seed phrase)\b/i,
  /\b(aadhaar|aadhar|pan card|passport|driving licen[sc]e|voter id|ssn|social security)\b/i,
  // money
  /\b(bank account|account number|ifsc|upi|credit card|debit card|net ?banking|demat|portfolio|salary|tankhwah|udhaar|udhar|emi|loan|khata|balance)\b/i,
  /(?:₹|rs\.?|inr)\s?\d[\d,]*|\b\d[\d,]*\s?(?:rupees?|rupaye|lakh|crore)\b/i,
  // health
  /\b(prescription|diagnos\w*|symptoms?|blood (?:test|report|pressure|sugar)|therapy|dawai|dawa|bimari|medical report)\b/i,
  // personal data and comms
  /\b(my|mera|meri|mere)\s+(?:private\s+)?(messages?|chats?|contacts?|emails?|mails?|photos?|diary|notes|address|number|location|files?)\b/i,
  /\b(ghar ka pata|home address|my address)\b/i,
  // things that look like secrets or identifiers
  /[\w.+-]+@[\w-]+\.[\w.-]+/, // e-mail address
  /(?:\+?\d[\s-]?){10,}/, // phone / card / account style digit runs
  /\b(?:sk-[\w-]{16,}|AIza[\w-]{20,}|gsk_\w{16,}|nvapi-\w{16,}|csk-\w{16,}|ghp_\w{16,}|github_pat_\w{16,}|xox[bp]-[\w-]{10,}|\d{6,}:[A-Za-z0-9_-]{20,})\b/, // API keys / bot tokens
];

/**
 * The Telegram chat prepends a long instruction block (with example phone numbers) to the user's message. That text is
 * ours, not the user's, so it is cut off before the rules run; otherwise every Telegram message would look private.
 */
export function withoutAppHint(text: string): string {
  if (!text.startsWith(TEXT_CHAT_MARK)) return text;
  const end = text.indexOf(']\n');
  return end >= 0 ? text.slice(end + 2) : text;
}

/** True when the text trips any privacy rule. */
export function looksPrivate(text: string): boolean {
  const own = withoutAppHint(text);
  return RULES.some((re) => re.test(own));
}

/** How many recent turns count: private details stay in the context for the next few questions. */
const RECENT_TURNS = 6;

/** True when a recent turn (either side) looks private, because the next provider would receive that context too. */
export function isPrivateConversation(turns: readonly ChatTurn[]): boolean {
  return turns.slice(-RECENT_TURNS).some((t) => looksPrivate(t.content));
}
