import React, { useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { mockEmails } from '../../data/mock.js';
import Panel from './Panel';

export default function InboxPanel({ order }) {
  const [emails, setEmails] = useState(() => mockEmails.map((email) => ({ ...email })));
  const [refreshing, setRefreshing] = useState(false);
  const [lastSync, setLastSync] = useState('');
  const timerRef = useRef(null);

  const unread = useMemo(() => emails.filter((email) => email.unread).length, [emails]);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const handleRefresh = () => {
    if (refreshing) return;
    setRefreshing(true);
    timerRef.current = setTimeout(() => {
      setEmails((current) => current.map((email) => ({ ...email })));
      setRefreshing(false);
      setLastSync(new Date().toLocaleTimeString('en-GB', { hour12: false }));
    }, 550);
  };

  const markRead = (id) => {
    setEmails((current) =>
      current.map((email) => (email.id === id ? { ...email, unread: false } : email))
    );
  };

  return (
    <Panel
      title="Inbox"
      subtitle={lastSync ? `Synced ${lastSync}` : 'Message queue'}
      order={order}
      className="hud-inbox"
      actions={
        <div className="hud-action-group">
          <span className="hud-badge">{unread > 0 ? `${unread} UNREAD` : 'CLEAR'}</span>
          <button
            type="button"
            className="hud-icon-btn hud-icon-btn--ghost"
            onClick={handleRefresh}
            aria-label="Refresh inbox"
            disabled={refreshing}
          >
            <RefreshCw size={14} className={refreshing ? 'is-spinning' : ''} aria-hidden="true" />
          </button>
        </div>
      }
    >
      <ul className="hud-list hud-scroll hud-list--inbox" aria-label="Inbox messages">
        {emails.map((email) => (
          <li key={email.id}>
            <button
              type="button"
              className={`mail-row ${email.unread ? 'is-unread' : ''}`.trim()}
              onClick={() => markRead(email.id)}
              aria-label={`Email from ${email.sender}: ${email.subject}, ${email.time}${
                email.unread ? ', unread. Mark as read.' : ', read.'
              }`}
            >
              <span className={`mail-dot ${email.unread ? 'is-unread' : ''}`.trim()} aria-hidden="true" />
              <span className="mail-main">
                <span className="mail-top">
                  <span className="mail-sender">{email.sender}</span>
                  <span className="hud-time">{email.time}</span>
                </span>
                <span className="mail-subject">{email.subject}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </Panel>
  );
}
