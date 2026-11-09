/** Routing settings persisted in server/data/settings.json (git-ignored). */
import fs from 'node:fs';
import path from 'node:path';
import { supportsTask } from './registry.js';
import type { AiTaskId } from './models.js';

export type RouteConfig = { primary: string; fallbacks: string[] };

export type AiSettings = {
  updatedAt: string;
  /** AUTO mode for chat: route long / code-like / analytical prompts to the reasoning provider. */
  chatAuto: boolean;
  routing: Record<AiTaskId, RouteConfig>;
};

// Gemini is the only provider: every task goes to it, with no fallbacks (a failure is reported
// right away instead of after slow attempts on other providers).
export const DEFAULT_ROUTING: Record<AiTaskId, RouteConfig> = {
  chat: { primary: 'gemini', fallbacks: [] },
  reasoning: { primary: 'gemini', fallbacks: [] },
  voice_stt: { primary: 'gemini', fallbacks: [] },
  voice_tts: { primary: 'gemini', fallbacks: [] },
  image: { primary: 'gemini', fallbacks: [] },
};

type ProviderLookup = (id: string) => { capabilities: readonly string[]; label: string } | undefined;

export class SettingsStore {
  private data: AiSettings;

  constructor(
    private readonly filePath: string,
    providers: ProviderLookup,
  ) {
    this.data = SettingsStore.load(filePath);
    // Drop providers/tasks that no longer exist; defaults re-apply on next load.
    for (const task of Object.keys(this.data.routing) as AiTaskId[]) {
      this.data.routing[task] = this.sanitizeRoute(this.data.routing[task], task, providers);
    }
  }

  static load(filePath: string): AiSettings {
    const base: AiSettings = { updatedAt: '', chatAuto: false, routing: structuredClone(DEFAULT_ROUTING) };
    try {
      const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<AiSettings>;
      if (typeof raw.chatAuto === 'boolean') base.chatAuto = raw.chatAuto;
      if (raw.routing && typeof raw.routing === 'object') {
        for (const task of Object.keys(DEFAULT_ROUTING) as AiTaskId[]) {
          const route = (raw.routing as Record<string, RouteConfig>)[task];
          if (route && typeof route.primary === 'string' && Array.isArray(route.fallbacks)) {
            base.routing[task] = {
              primary: route.primary,
              fallbacks: route.fallbacks.filter((f) => typeof f === 'string'),
            };
          }
        }
      }
    } catch {
      // Missing or corrupt file: defaults.
    }
    return base;
  }

  private sanitizeRoute(route: RouteConfig, task: AiTaskId, providers: ProviderLookup): RouteConfig {
    const ok = (id: string) => Boolean(providers(id) && supportsTask(providers(id) as never, task));
    const list = [route.primary, ...route.fallbacks].filter(ok);
    const unique = [...new Set(list)];
    return { primary: unique[0] ?? DEFAULT_ROUTING[task].primary, fallbacks: unique.slice(1) };
  }

  get(): AiSettings {
    return structuredClone(this.data);
  }

  update(
    patch: Partial<Pick<AiSettings, 'chatAuto'>> & { routing?: Partial<Record<AiTaskId, RouteConfig>> },
    providers: ProviderLookup,
  ): AiSettings {
    if (typeof patch.chatAuto === 'boolean') this.data.chatAuto = patch.chatAuto;
    if (patch.routing) {
      for (const task of Object.keys(patch.routing) as AiTaskId[]) {
        const route = patch.routing[task];
        if (route) this.data.routing[task] = this.sanitizeRoute(route, task, providers);
      }
    }
    this.data.updatedAt = new Date().toISOString();
    this.save();
    return this.get();
  }

  private save() {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.writeFileSync(this.filePath, JSON.stringify(this.data, null, 2));
  }
}
