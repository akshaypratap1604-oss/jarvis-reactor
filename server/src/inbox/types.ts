export type InboxMessage = {
  id: string;
  from: string;
  subject: string;
  snippet: string;
  receivedAt: string;
  unread: boolean;
};

export type InboxSummary = {
  provider: string;
  /** True when the data is sample data, so the UI can label it. */
  mock: boolean;
  unreadCount: number;
  messages: InboxMessage[];
};

/**
 * Adapter for any mailbox. Implement this to plug in a real provider
 * (see GmailInboxProvider in ./gmail.ts) and select it in ./index.ts.
 */
export interface InboxProvider {
  readonly name: string;
  readonly mock: boolean;
  list(limit: number): Promise<InboxMessage[]>;
}
