import { MockInboxProvider } from './mock.js';
import type { InboxProvider } from './types.js';

export type { InboxMessage, InboxProvider, InboxSummary } from './types.js';

/** Picks the inbox backend. Only the mock exists today; see ./gmail.ts for the planned real one. */
export function createInboxProvider(): InboxProvider {
  return new MockInboxProvider();
}
