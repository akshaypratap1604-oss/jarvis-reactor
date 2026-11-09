import { memo } from 'react';
import { useNavigate } from 'react-router-dom';
import { KeyRound } from 'lucide-react';
import type { KeyInfo } from '../../lib/api';
import { useKeysStore } from '../../store/keys';
import { PROVIDERS } from '../keys/providers';
import Panel from '../Panel';

const STATUS: Record<KeyInfo['status'], { text: string; tone: string }> = {
  active: { text: 'Connected', tone: 'ok' },
  failed: { text: 'Failed', tone: 'warn' },
  inactive: { text: 'Off', tone: 'muted' },
  not_configured: { text: 'Not configured', tone: 'muted' },
};

/**
 * API KEYS (compact): every provider with its status and masked key ("AIza…9f3k" — the server
 * never sends more). No reveal, no copy. MANAGE opens the API Key Manager page.
 */
function KeysPanel({ order }: { order: number }) {
  const navigate = useNavigate();
  const listing = useKeysStore((s) => s.listing);
  const error = useKeysStore((s) => s.error);
  // Configured keys first (in the manager's order), then the rest.
  const rows = listing ? [...listing.keys, ...listing.others].sort((a, b) => Number(b.configured) - Number(a.configured)) : [];

  return (
    <Panel
      id="keys"
      icon={KeyRound}
      title="API Keys"
      order={order}
      area="keys"
      className="dp-keys2"
      badge={
        <button type="button" className="dp-chip-btn dp-keys2__manage" onClick={() => navigate('/api-keys', { state: { fromDashboard: true } })}>
          Manage
        </button>
      }
    >
      {rows.length ? (
        <ul className="dp-keys2__list dp-cyan-scroll">
          {rows.map((row) => {
            const meta = PROVIDERS[row.provider];
            const Icon = meta.icon;
            const st = STATUS[row.status];
            return (
              <li key={row.provider} className={`dp-keys2__row is-${st.tone}`}>
                <span className="dp-keys2__icon" aria-hidden="true">
                  <Icon size={14} />
                </span>
                <span className="dp-keys2__name">{meta.name.replace(/ \(.*\)$/, '')}</span>
                <span className={`dp-keys2__status is-${st.tone}`}>
                  {row.status === 'not_configured' ? null : <span className="dp-dot" aria-hidden="true" />}
                  {st.text}
                </span>
                <code className="dp-keys2__mask dp-num">{row.masked ?? '—'}</code>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="dp-empty2">{error ? 'Key vault unreachable.' : 'Reading key vault…'}</p>
      )}
    </Panel>
  );
}

export default memo(KeysPanel);
