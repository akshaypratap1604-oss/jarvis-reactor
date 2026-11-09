import {
  AudioLines,
  Bot,
  Brain,
  Boxes,
  Cpu,
  Gem,
  Rocket,
  Wind,
  Database,
  Ear,
  Search,
  Send,
  Shuffle,
  Smile,
  Sparkles,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import type { KeyInfo, VaultId } from '../../lib/api';

/** Display data for each key in the vault (simple local SVG icons, nothing loaded from the internet). */
export type ProviderMeta = { name: string; desc: string; required?: boolean; icon: LucideIcon; hint: string; keyUrl: string };

export const PROVIDERS: Record<VaultId, ProviderMeta> = {
  gemini: { name: 'Gemini (Google)', desc: 'AI reasoning & chat', required: true, icon: Sparkles, hint: 'AIza… or AQ.…', keyUrl: 'https://aistudio.google.com/apikey' },
  tavily: { name: 'Tavily', desc: 'Web search', icon: Search, hint: 'tvly-…', keyUrl: 'https://app.tavily.com/home' },
  elevenlabs: { name: 'ElevenLabs', desc: 'Text-to-speech voice', icon: AudioLines, hint: 'sk_…', keyUrl: 'https://elevenlabs.io/app/settings/api-keys' },
  anthropic: { name: 'Claude (Anthropic)', desc: 'Top-tier reasoning, code & analysis', icon: Brain, hint: 'sk-ant-…', keyUrl: 'https://console.anthropic.com/settings/keys' },
  mistral: { name: 'Mistral', desc: 'Free: general chat, reasoning & coding', icon: Wind, hint: 'API key', keyUrl: 'https://console.mistral.ai/api-keys' },
  nvidia: { name: 'NVIDIA', desc: 'Free: large open models', icon: Cpu, hint: 'nvapi-…', keyUrl: 'https://build.nvidia.com/settings/api-keys' },
  cerebras: { name: 'Cerebras', desc: 'Free/trial: very fast large models', icon: Rocket, hint: 'csk-…', keyUrl: 'https://cloud.cerebras.ai/platform' },
  github: { name: 'GitHub Models', desc: 'Free: needs a GitHub token with models:read', icon: Boxes, hint: 'ghp_… or github_pat_…', keyUrl: 'https://github.com/settings/personal-access-tokens' },
  zai: { name: 'Z.ai (GLM)', desc: 'Free tier: GLM models', icon: Gem, hint: 'API key', keyUrl: 'https://z.ai/manage-apikey/apikey-list' },
  openai: { name: 'OpenAI', desc: 'GPT models', icon: Bot, hint: 'sk-…', keyUrl: 'https://platform.openai.com/api-keys' },
  huggingface: { name: 'Hugging Face', desc: 'Open-source models', icon: Smile, hint: 'hf_…', keyUrl: 'https://huggingface.co/settings/tokens' },
  openrouter: { name: 'OpenRouter', desc: 'Backup chat (races Gemini)', icon: Shuffle, hint: 'sk-or-…', keyUrl: 'https://openrouter.ai/keys' },
  groq: { name: 'Groq', desc: 'Fast chat', icon: Zap, hint: 'gsk_…', keyUrl: 'https://console.groq.com/keys' },
  deepgram: { name: 'Deepgram', desc: 'Hindi + English hearing', icon: Ear, hint: 'API key', keyUrl: 'https://console.deepgram.com/' },
  telegram: { name: 'Telegram bot', desc: 'Phone messages', icon: Send, hint: '123456:ABC…', keyUrl: 'https://t.me/BotFather' },
  supabase: { name: 'Supabase', desc: 'Long-term memory (service key)', icon: Database, hint: 'service key', keyUrl: 'https://supabase.com/dashboard/project/_/settings/api-keys' },
};

export const STATUS_LABEL: Record<KeyInfo['status'], string> = { active: 'Active', inactive: 'Inactive', failed: 'Failed', not_configured: 'Not configured' };

/** "2 min ago", "3 h ago" or a date. */
export function when(iso: string | null): string {
  if (!iso) return 'Never';
  const ms = Date.now() - new Date(iso).getTime();
  if (ms < 60_000) return 'Just now';
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)} min ago`;
  if (ms < 86_400_000) return `${Math.round(ms / 3_600_000)} h ago`;
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}
