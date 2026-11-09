import { useEffect, useState, type FormEvent } from 'react';
import { AlertTriangle, Ban, Check, Crown, Lock, ShieldAlert, Trash2, UserPlus, X } from 'lucide-react';
import { api, type TgPermission, type TgUser } from '../lib/api';
import { useAccessStore } from '../store/telegramAccess';
import { errorText } from './hooks';
import Modal from './Modal';

const PERM_LABEL: Record<TgPermission, string> = {
  chat: 'Chat',
  search: 'Search',
  media: 'Media',
  reminder: 'Reminder',
  home: 'Home',
  comms: 'Comms',
  'agents-view': 'Agents',
  pc: 'PC',
  phone: 'Phone',
  coding: 'Coding',
};
const WARN: Record<string, string> = {
  pc: 'Ye user tumhare PC par kaam kar payega (apps, keyboard, shutdown...).',
  phone: 'Ye user tumhare phone par kaam kar payega (call, screenshot, apps).',
  comms: 'Ye user tumhare contacts ko call / message karwa payega.',
  coding: 'Ye user tumhare code par kaam karwa payega.',
};

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString([], { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }) : '—');

/**
 * TELEGRAM ACCESS: who may use the bot and for what. Pending requests on top, then users (role, permission
 * toggles, expiry, block / remove), "Add user", the access log and the emergency block. Data: server
 * (data/telegram-users.json), live over the activity stream. The owner row is fixed (admin, all permissions).
 */
export default function TelegramAccessModal({ onClose }: { onClose: () => void }) {
  const data = useAccessStore((s) => s.data);
  const loadError = useAccessStore((s) => s.error);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [approveRole, setApproveRole] = useState<Record<number, 'guest' | 'trusted'>>({});
  const [warn, setWarn] = useState<{ user: TgUser; perm: TgPermission } | null>(null);
  const [askEmergency, setAskEmergency] = useState(false);
  const [askRemove, setAskRemove] = useState<number | null>(null);
  const [form, setForm] = useState({ id: '', name: '', username: '', role: 'guest' as 'guest' | 'trusted', expires: 'never' as '1d' | '1w' | 'never' });

  useEffect(() => {
    void useAccessStore.getState().load();
  }, []);

  const run = async (task: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    setNotice(null);
    try {
      await task();
      await useAccessStore.getState().load(); // the stream also pushes it; this makes it instant
      setNotice({ ok: true, text: ok });
    } catch (err) {
      setNotice({ ok: false, text: errorText(err) });
    } finally {
      setBusy(false);
    }
  };

  const setPerm = (u: TgUser, perm: TgPermission, on: boolean) =>
    run(() => api.telegramAccess.update(u.id, { permissions: on ? [...u.permissions, perm] : u.permissions.filter((p) => p !== perm) }), `${u.name}: ${PERM_LABEL[perm]} ${on ? 'on' : 'off'}`);

  const togglePerm = (u: TgUser, perm: TgPermission, on: boolean) => {
    if (on && data?.sensitive.includes(perm)) setWarn({ user: u, perm }); // PC / phone / comms / coding: ask first
    else void setPerm(u, perm, on);
  };

  const onAdd = (e: FormEvent) => {
    e.preventDefault();
    const id = Number(form.id.trim());
    if (!Number.isSafeInteger(id) || id <= 0) return setNotice({ ok: false, text: 'Telegram ID sirf number hota hai (jaise 123456789).' });
    void run(() => api.telegramAccess.add({ id, name: form.name.trim(), username: form.username.trim() || undefined, role: form.role, expires: form.expires }), `${form.name} add ho gaya.`).then(() =>
      setForm({ id: '', name: '', username: '', role: 'guest', expires: 'never' }),
    );
  };

  if (!data) {
    return (
      <Modal title="Telegram Access" onClose={onClose} wide>
        <p className="dp-hint">{loadError ?? 'Loading…'}</p>
      </Modal>
    );
  }

  const owner = data.ownerId;
  const others = data.users.filter((u) => u.id !== owner);

  return (
    <Modal title="Telegram Access" onClose={onClose} wide className="dp-modal2--tga">
      <div className="tga">
        {!owner ? (
          <p className="tga__warn">
            <AlertTriangle size={14} aria-hidden="true" /> Owner set nahi hai. server/.env me TELEGRAM_ALLOWED_CHAT_ID=&lt;aapki Telegram ID&gt; daalo aur server restart karo.
          </p>
        ) : null}

        {/* Pending requests */}
        <section className={`tga__sec ${data.requests.length ? 'is-hot' : ''}`} aria-label="Pending requests">
          <h3 className="dp-dev__h">
            Pending requests {data.requests.length ? <span className="tga__badge">{data.requests.length}</span> : null}
          </h3>
          {data.requests.length ? (
            <ul className="tga__list">
              {data.requests.map((r) => (
                <li key={r.id} className="tga__req">
                  <div className="tga__who">
                    <strong>{r.name}</strong> {r.username ? <span>@{r.username}</span> : null} <code>ID {r.id}</code>
                    <span className="tga__time">
                      {when(r.at)}
                      {r.count > 1 ? ` · ${r.count} messages` : ''}
                    </span>
                    <p className="tga__first">“{r.firstMessage}”</p>
                  </div>
                  <div className="tga__btns">
                    <select value={approveRole[r.id] ?? 'guest'} onChange={(e) => setApproveRole({ ...approveRole, [r.id]: e.target.value as 'guest' | 'trusted' })} aria-label="Role">
                      <option value="guest">guest</option>
                      <option value="trusted">trusted</option>
                    </select>
                    <button type="button" className="dp-btn dp-btn--primary dp-btn--sm" disabled={busy} onClick={() => void run(() => api.telegramAccess.approve(r.id, approveRole[r.id] ?? 'guest'), `${r.name} approved.`)}>
                      <Check size={13} aria-hidden="true" /> Approve
                    </button>
                    <button type="button" className="dp-btn dp-btn--ghost dp-btn--sm" disabled={busy} onClick={() => void run(() => api.telegramAccess.deny(r.id), `${r.name} denied.`)}>
                      <X size={13} aria-hidden="true" /> Deny
                    </button>
                    <button type="button" className="dp-btn dp-btn--danger dp-btn--sm" disabled={busy} onClick={() => void run(() => api.telegramAccess.block(r.id), `${r.name} blocked.`)}>
                      <Ban size={13} aria-hidden="true" /> Block
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="dp-hint">Koi pending request nahi.</p>
          )}
        </section>

        {/* Users */}
        <section className="tga__sec" aria-label="Users">
          <h3 className="dp-dev__h">Users ({data.users.length})</h3>
          <div className="tga__table-wrap dp-cyan-scroll">
            <table className="tga__table">
              <thead>
                <tr>
                  <th>User</th>
                  <th>Role</th>
                  <th>Permissions</th>
                  <th>Last active</th>
                  <th>Expiry</th>
                  <th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {data.users.map((u) => {
                  const isOwner = u.id === owner;
                  return (
                    <tr key={u.id} className={`${u.blocked ? 'is-blocked' : ''} ${isOwner ? 'is-owner' : ''}`}>
                      <td>
                        <strong>
                          {isOwner ? <Crown size={12} aria-label="Owner" /> : null} {u.name}
                        </strong>
                        <span className="tga__sub">
                          {u.username ? `@${u.username} · ` : ''}
                          {u.id}
                        </span>
                      </td>
                      <td>
                        {isOwner ? (
                          'admin'
                        ) : (
                          <select value={u.role} disabled={busy} onChange={(e) => void run(() => api.telegramAccess.update(u.id, { role: e.target.value as 'guest' | 'trusted' }), `${u.name}: ${e.target.value}`)} aria-label={`${u.name} role`}>
                            <option value="guest">guest</option>
                            <option value="trusted">trusted</option>
                          </select>
                        )}
                      </td>
                      <td>
                        <div className="tga__perms">
                          {data.permissions.map((p) => {
                            const on = u.permissions.includes(p);
                            const risky = data.sensitive.includes(p);
                            return (
                              <label
                                key={p}
                                className={`tga__perm ${on ? 'is-on' : 'is-off'} ${risky ? 'is-risky' : ''} ${isOwner ? 'is-locked' : ''}`}
                                title={WARN[p] ?? (isOwner ? 'Owner permission (locked)' : '')}
                              >
                                <input type="checkbox" checked={on} disabled={isOwner || busy} onChange={(e) => togglePerm(u, p, e.target.checked)} />
                                <span className="tga__perm-ic" aria-hidden="true">
                                  {on ? '✓' : '✕'}
                                </span>
                                <span>{PERM_LABEL[p]}</span>
                                {isOwner ? <Lock size={9} className="tga__perm-lock" aria-hidden="true" /> : null}
                              </label>
                            );
                          })}
                        </div>
                      </td>
                      <td className="tga__mono">{when(u.lastActive)}</td>
                      <td className="tga__mono">{isOwner ? 'never' : u.expiresAt ? when(u.expiresAt) : 'never'}</td>
                      <td className="tga__acts">
                        {isOwner ? (
                          <span className="tga__sub">owner</span>
                        ) : (
                          <>
                            <button type="button" className="dp-chip-btn" disabled={busy} onClick={() => void run(() => api.telegramAccess.update(u.id, { blocked: !u.blocked }), `${u.name} ${u.blocked ? 'unblocked' : 'blocked'}.`)}>
                              {u.blocked ? 'Unblock' : 'Block'}
                            </button>
                            {askRemove === u.id ? (
                              <button type="button" className="dp-btn dp-btn--danger dp-btn--sm" onClick={() => void run(() => api.telegramAccess.remove(u.id), `${u.name} removed.`).then(() => setAskRemove(null))} onBlur={() => setAskRemove(null)} autoFocus>
                                Remove?
                              </button>
                            ) : (
                              <button type="button" className="dp-icon-btn dp-icon-btn--sm" aria-label={`Remove ${u.name}`} title="Remove" onClick={() => setAskRemove(u.id)}>
                                <Trash2 size={13} aria-hidden="true" />
                              </button>
                            )}
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {!others.length ? <p className="dp-hint">Abhi sirf owner hai. Neeche se user add karo, ya bot pe aayi request approve karo.</p> : null}
        </section>

        {/* Add user */}
        <form className="tga__sec tga__add" onSubmit={onAdd} aria-label="Add user">
          <h3 className="dp-dev__h">
            <UserPlus size={13} aria-hidden="true" /> Add user
          </h3>
          <input className="dp-input" value={form.id} onChange={(e) => setForm({ ...form, id: e.target.value.replace(/\D/g, '') })} placeholder="Telegram ID" inputMode="numeric" required maxLength={15} aria-label="Telegram ID" />
          <input className="dp-input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Naam" required maxLength={60} aria-label="Naam" />
          <input className="dp-input" value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} placeholder="@username (optional)" maxLength={40} aria-label="Username" />
          <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as 'guest' | 'trusted' })} aria-label="Role">
            <option value="guest">guest (chat, search)</option>
            <option value="trusted">trusted (+ media, reminder, agents)</option>
          </select>
          <select value={form.expires} onChange={(e) => setForm({ ...form, expires: e.target.value as '1d' | '1w' | 'never' })} aria-label="Expiry">
            <option value="never">hamesha</option>
            <option value="1d">1 din</option>
            <option value="1w">1 hafta</option>
          </select>
          <button type="submit" className="dp-btn dp-btn--primary dp-btn--sm" disabled={busy || !form.id || !form.name.trim()}>
            Add
          </button>
        </form>

        {/* Access log */}
        <section className="tga__sec" aria-label="Access log">
          <h3 className="dp-dev__h">Access log</h3>
          {data.log.length ? (
            <ol className="tga__log dp-cyan-scroll">
              {data.log.map((l, i) => (
                <li key={`${l.at}-${i}`} className={l.allowed ? 'is-ok' : 'is-no'}>
                  <time>{when(l.at)}</time>
                  <span>{l.name || `ID ${l.userId}`}</span>
                  <code>{l.command}</code>
                  <b>{l.allowed ? 'allowed' : 'denied'}</b>
                  {l.reason ? <em>{l.reason}</em> : null}
                </li>
              ))}
            </ol>
          ) : (
            <p className="dp-hint">Abhi kuch nahi.</p>
          )}
        </section>

        {/* Emergency */}
        <section className="tga__sec tga__emergency" aria-label="Emergency">
          {askEmergency ? (
            <>
              <span>Owner ke alawa SAB users block ho jayenge aur pending requests hat jayengi. Pakka?</span>
              <button type="button" className="dp-btn dp-btn--danger dp-btn--sm" onClick={() => void run(() => api.telegramAccess.blockAll(), 'Sab users block ho gaye.').then(() => setAskEmergency(false))}>
                Haan, sab block karo
              </button>
              <button type="button" className="dp-btn dp-btn--ghost dp-btn--sm" onClick={() => setAskEmergency(false)}>
                Cancel
              </button>
            </>
          ) : (
            <button type="button" className="dp-btn dp-btn--danger dp-btn--sm" onClick={() => setAskEmergency(true)} disabled={!others.some((u) => !u.blocked) && !data.requests.length}>
              <ShieldAlert size={13} aria-hidden="true" /> Emergency: sab users block karo
            </button>
          )}
        </section>

        {notice ? (
          <p className={notice.ok ? 'dp-hint dp-dev__ok' : 'dp-inline-error'} role={notice.ok ? 'status' : 'alert'}>
            {notice.text}
          </p>
        ) : null}

        {warn ? (
          <div className="dp-ct__confirm" role="presentation" onClick={() => setWarn(null)}>
            <div className="dp-ct__confirm-box" role="alertdialog" aria-modal="true" aria-labelledby="tga-warn" onClick={(e) => e.stopPropagation()}>
              <p id="tga-warn" className="dp-ct__confirm-title">
                <AlertTriangle size={15} aria-hidden="true" /> {PERM_LABEL[warn.perm]} permission on karein?
              </p>
              <p className="dp-hint">{WARN[warn.perm]} ({warn.user.name})</p>
              <div className="dp-persona__actions">
                <button type="button" className="dp-btn dp-btn--ghost dp-btn--sm" onClick={() => setWarn(null)} autoFocus>
                  Cancel
                </button>
                <button
                  type="button"
                  className="dp-btn dp-btn--danger dp-btn--sm"
                  onClick={() => {
                    const w = warn;
                    setWarn(null);
                    void setPerm(w.user, w.perm, true);
                  }}
                >
                  Haan, on karo
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
