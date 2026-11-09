import { z } from 'zod';

export const IdParam = z.object({ id: z.coerce.number().int().positive() });

export const TaskStatus = z.enum(['pending', 'in_progress', 'completed']);
/** Short duration estimate such as "30m", "2h" or "1d". */
export const Estimate = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^\d{1,3}(m|h|d)$/, 'estimate must look like 30m, 2h or 1d');

export const TaskPriority = z.enum(['high', 'medium', 'low']);
/** Due date/time as an ISO timestamp (the browser sends its local time converted to ISO). */
export const TaskDue = z.string().datetime({ offset: true });

export const TaskCreate = z.object({
  title: z.string().trim().min(1, 'title is required').max(200),
  status: TaskStatus.default('pending'),
  estimate: Estimate.nullish(),
  due: TaskDue.nullish(),
  priority: TaskPriority.default('medium'),
});
export const TaskUpdate = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    done: z.boolean().optional(),
    status: TaskStatus.optional(),
    estimate: Estimate.nullable().optional(),
    due: TaskDue.nullable().optional(),
    priority: TaskPriority.optional(),
  })
  .strict()
  .refine((v) => Object.values(v).some((x) => x !== undefined), { message: 'Provide at least one field' });

const noteFields = {
  title: z.string().trim().max(120),
  text: z.string().trim().max(4000),
};
export const NoteCreate = z
  .object({ title: noteFields.title.default(''), text: noteFields.text.default('') })
  .refine((v) => v.title || v.text, { message: 'title or text is required' });
export const NoteUpdate = z
  .object({ title: noteFields.title.optional(), text: noteFields.text.optional() })
  .strict()
  .refine((v) => v.title !== undefined || v.text !== undefined, { message: 'Provide title or text' });
export const NoteQuery = z.object({ q: z.string().trim().max(100).optional() });

/** base64 chars of a chat image: ~3 MB of JPEG, so a request stays under the 4 MB body limit. */
export const MAX_CHAT_IMAGE_CHARS = 4_000_000;
/** Body limit for POST /api/chat (other routes keep the small global limit). */
export const CHAT_BODY_LIMIT = 4 * 1024 * 1024 + 256 * 1024;

export const ChatHistoryTurn = z.object({
  role: z.enum(['user', 'model']),
  text: z.string().trim().min(1).max(8000),
});

/** A name from Personalization: letters (any script), digits, spaces, . ' - only; it goes into the system prompt. */
const PersonaName = z.string().trim().min(1).max(24).regex(/^[\p{L}\p{M}\p{N} .'-]+$/u, 'Use letters, digits and spaces only.');

export const ChatRequest = z.object({
  /** Assistant / user names from the dashboard's Personalization (default Jarvis / Akshay). */
  persona: z
    .object({
      assistantName: PersonaName,
      userName: PersonaName,
      /** Saved contacts: names and aliases only (numbers stay in the browser). Cleaned again in ai/prompts.ts. */
      contacts: z.array(z.object({ name: z.string().max(80), aliases: z.array(z.string().max(80)).max(12).default([]) })).max(200).optional(),
    })
    .optional(),
  message: z.string().trim().min(1, 'message is required').max(4000),
  /** Conversation so far, oldest first (the client keeps it). Only the last few turns are used (routes/chat.ts). */
  history: z.array(ChatHistoryTurn).max(200).optional(),
  /** Optional screen frame (base64, no data: prefix). Used for this one reply, never stored. */
  image: z
    .object({
      mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp']),
      data: z
        .string()
        .max(MAX_CHAT_IMAGE_CHARS, 'The image is too large (keep it under ~3 MB).')
        .regex(/^[A-Za-z0-9+/]+={0,2}$/, 'The image must be base64.'),
    })
    .optional(),
});

export const FileNameParam = z.object({ name: z.string().min(1).max(255) });

/** Browser voice-latency beacon (POST /api/latency): only timings in ms and the voice kind, never content. */
const Ms = z.number().int().min(0).max(120_000).optional();
export const LatencyReport = z.object({
  wait: Ms, // last words heard -> question sent
  ai: Ms, // question sent -> first AI word
  split: Ms, // first AI word -> first sentence to the voice
  voice: Ms, // first sentence -> first sound
  ack: Ms, // "ji" filler started (ms after the last words)
  total: Ms, // last words heard -> first sound of the answer
  kind: z.string().trim().max(60).regex(/^[\w .:()+-]*$/).optional(),
});

export type TaskStatusValue = z.infer<typeof TaskStatus>;
export type TaskPriorityValue = z.infer<typeof TaskPriority>;
export type Task = {
  id: number;
  title: string;
  done: boolean;
  status: TaskStatusValue;
  estimate: string | null;
  due: string | null;
  priority: TaskPriorityValue;
  createdAt: string;
};
export type Note = { id: number; title: string; text: string; createdAt: string; updatedAt: string };
export type ChatMessage = {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  /** Provider id that produced an assistant reply ('gemini'); users/mock: null. */
  provider: string | null;
  createdAt: string;
};
