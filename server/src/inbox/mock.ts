import type { InboxMessage, InboxProvider } from './types.js';

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();

/** Static sample mailbox so the dashboard has something to render without any account access. */
export class MockInboxProvider implements InboxProvider {
  readonly name = 'mock';
  readonly mock = true;

  async list(limit: number): Promise<InboxMessage[]> {
    const messages: InboxMessage[] = [
      {
        id: 'm1',
        from: 'Pepper Potts',
        subject: 'Board meeting moved to 4 PM',
        snippet: 'Quick heads-up: the quarterly review now starts at 4. Slides are in the shared drive.',
        receivedAt: minutesAgo(12),
        unread: true,
      },
      {
        id: 'm2',
        from: 'Lab Diagnostics',
        subject: 'Nightly build report: all green',
        snippet: '42 suites passed, 0 failed. Reactor telemetry within tolerance.',
        receivedAt: minutesAgo(95),
        unread: true,
      },
      {
        id: 'm3',
        from: 'Happy Hogan',
        subject: 'Car is ready',
        snippet: 'Downstairs whenever you are. Traffic looks light.',
        receivedAt: minutesAgo(240),
        unread: false,
      },
      {
        id: 'm4',
        from: 'Calendar',
        subject: 'Tomorrow: 3 events',
        snippet: 'Standup 9:30, design review 13:00, gym 18:30.',
        receivedAt: minutesAgo(600),
        unread: false,
      },
    ];
    return messages.slice(0, limit);
  }
}
