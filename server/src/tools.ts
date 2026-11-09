/**
 * QUICK TOOLS whitelist (server/tools.json). Each entry says WHAT to open, never a command line:
 *   { app: "calculator" }   an app name for the existing launcher (pc/apps.ts: built-in map,
 *                           data/apps.json, or a Start Menu shortcut with that name)
 *   { url: "https://…" }    a web page in the default browser
 *   { power: "shutdown" }   shut down in 30 s (always asks for confirmation; can be cancelled)
 * The browser only ever sends a tool id; unknown ids are rejected.
 */
import fs from 'node:fs';
import { z } from 'zod';

export const ToolOpen = z.union([
  z.object({ app: z.string().trim().min(1).max(40).regex(/^[\p{L}\p{N} .+_-]+$/u, 'app names may only use letters, digits, spaces and . + _ -') }).strict(),
  z.object({ url: z.string().trim().max(500).regex(/^https?:\/\/[^\s"'<>]+$/i, 'only http(s) links') }).strict(),
  z.object({ power: z.literal('shutdown') }).strict(),
]);

export const Tool = z.object({
  id: z.string().trim().min(1).max(32).regex(/^[a-z0-9][a-z0-9-]*$/, 'id: lowercase letters, digits and -'),
  label: z.string().trim().min(1).max(24),
  /** Icon name the dashboard knows (globe, calculator, music, code, file, power, app). */
  icon: z.enum(['globe', 'calculator', 'music', 'code', 'file', 'power', 'app']).default('app'),
  open: ToolOpen,
});
export const ToolList = z.array(Tool).max(16).refine((list) => new Set(list.map((t) => t.id)).size === list.length, 'tool ids must be unique');

export type ToolEntry = z.infer<typeof Tool>;

export const DEFAULT_TOOLS: ToolEntry[] = [
  { id: 'browser', label: 'Open Browser', icon: 'globe', open: { url: 'https://www.google.com' } },
  { id: 'calculator', label: 'Calculator', icon: 'calculator', open: { app: 'calculator' } },
  { id: 'spotify', label: 'Spotify', icon: 'music', open: { app: 'spotify' } },
  { id: 'vscode', label: 'VS Code', icon: 'code', open: { app: 'vscode' } },
  { id: 'notepad', label: 'Notepad', icon: 'file', open: { app: 'notepad' } },
  { id: 'power', label: 'Power', icon: 'power', open: { power: 'shutdown' } },
];

export class ToolStore {
  private tools: ToolEntry[];

  constructor(private readonly file: string | null) {
    this.tools = DEFAULT_TOOLS;
    if (!file) return;
    try {
      this.tools = ToolList.parse(JSON.parse(fs.readFileSync(file, 'utf8')));
    } catch (err) {
      // Missing file: write the defaults so the whitelist can be read and edited by hand.
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') this.save();
    }
  }

  list(): ToolEntry[] {
    return this.tools;
  }

  get(id: string): ToolEntry | undefined {
    return this.tools.find((t) => t.id === id);
  }

  replace(tools: ToolEntry[]): ToolEntry[] {
    this.tools = ToolList.parse(tools);
    this.save();
    return this.tools;
  }

  private save() {
    if (!this.file) return;
    try {
      fs.writeFileSync(this.file, `${JSON.stringify(this.tools, null, 2)}\n`, 'utf8');
    } catch {
      /* read-only folder: the list still applies until restart */
    }
  }
}
