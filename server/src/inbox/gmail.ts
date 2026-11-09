import type { InboxMessage, InboxProvider } from './types.js';

/**
 * ============================================================================
 * STUB: future Gmail provider. NOT IMPLEMENTED, and intentionally not wired up.
 * ============================================================================
 * To implement:
 *  1. Create an OAuth client in Google Cloud Console (Gmail API, scope
 *     https://www.googleapis.com/auth/gmail.readonly) and keep the client
 *     secret and refresh token in server/.env only. Never send them to the client.
 *  2. Add `googleapis` (or call the REST API with fetch) and exchange the refresh
 *     token for an access token on the server.
 *  3. list(): users.messages.list({ userId: 'me', maxResults: limit, labelIds: ['INBOX'] }),
 *     then users.messages.get({ format: 'metadata', metadataHeaders: ['From','Subject','Date'] })
 *     for each id, and map to InboxMessage (unread = labelIds includes 'UNREAD').
 *  4. Select it in ./index.ts when the Gmail env vars are present.
 * Do not log message subjects or bodies at info level.
 */
export class GmailInboxProvider implements InboxProvider {
  readonly name = 'gmail';
  readonly mock = false;

  async list(_limit: number): Promise<InboxMessage[]> {
    throw new Error('GmailInboxProvider is not implemented yet');
  }
}
