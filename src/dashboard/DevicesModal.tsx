import { useMemo, useState } from 'react';
import { ArrowLeft, BookUser, Home, AtSign, MessageCircle, Phone, PhoneCall, PhoneOff, Plug, RefreshCw, Smartphone, Square, Wifi } from 'lucide-react';
import { api, type PhoneAction, type PhoneResult } from '../lib/api';
import { formatPhone, normalizeInstagram, normalizePhone, useContactsStore, type Contact } from '../store/contacts';
import { errorText, useResource } from './hooks';
import Modal from './Modal';
import { ErrorState } from './ui';

const APPS = ['WhatsApp', 'YouTube', 'Instagram', 'Chrome'] as const;
const INSTAGRAM_TYPEABLE = /^[A-Za-z0-9 .,!?@:;()\-_+=/]+$/;

/** What the "To" box points at: a saved contact, a typed number or a typed @username. */
type Target = { contact: Contact | null; phone: string; whatsapp: string; instagram: string; label: string } | null;

function resolveTarget(value: string, contacts: Contact[]): Target {
  const v = value.trim();
  if (!v) return null;
  const c = contacts.find((x) => x.name.toLowerCase() === v.toLowerCase()) ?? contacts.find((x) => x.aliases.some((a) => a.toLowerCase() === v.toLowerCase()));
  if (c) return { contact: c, phone: c.phone, whatsapp: c.whatsapp, instagram: c.instagram, label: c.name };
  const num = normalizePhone(v);
  if (num) return { contact: null, phone: num, whatsapp: num, instagram: '', label: formatPhone(num) };
  if (v.startsWith('@')) {
    const u = normalizeInstagram(v);
    if (u) return { contact: null, phone: '', whatsapp: '', instagram: u, label: `@${u}` };
  }
  return null;
}

/**
 * DEVICES: one status line, one "Connect Phone" button (USB phones are found on their own; Wi-Fi is
 * tucked under "advanced"), then a single quick-action card. A click on Call / Send is the user's explicit
 * go-ahead, so those actions are sent with confirm. Contacts come from store/contacts.ts (this browser only).
 */
export default function DevicesModal({ onClose, onContacts }: { onClose: () => void; onContacts?: () => void }) {
  const devices = useResource((signal) => api.devices.list(signal), 5000);
  const contacts = useContactsStore((s) => s.contacts);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [address, setAddress] = useState('');
  const [to, setTo] = useState('');
  const [text, setText] = useState('');

  const listing = devices.data;
  const ready = listing?.devices.filter((d) => d.state === 'device') ?? [];
  const active = listing?.devices.find((d) => d.active && d.state === 'device') ?? null;
  const unauthorized = listing?.devices.some((d) => d.state === 'unauthorized') ?? false;
  const target = useMemo(() => resolveTarget(to, contacts), [to, contacts]);

  async function run(key: string, task: () => Promise<PhoneResult>) {
    setBusy(key);
    setNotice(null);
    try {
      const res = await task();
      setNotice({ ok: res.ok, text: res.message });
    } catch (err) {
      setNotice({ ok: false, text: errorText(err) });
    } finally {
      setBusy(null);
      devices.reload();
    }
  }
  const act = (key: string, action: PhoneAction) => run(key, () => api.devices.act(action));

  // "Connect Phone": look again now; with one ready phone and none active, make it the active one.
  const connect = () =>
    run('scan', async () => {
      const next = await api.devices.list();
      devices.setData(() => next);
      if (!next.adb) return { ok: false, code: 'failed', message: 'adb was not found on this PC. Install Android platform-tools or set ADB_PATH in server/.env.' };
      const ok = next.devices.filter((d) => d.state === 'device');
      if (next.devices.some((d) => d.state === 'unauthorized')) return { ok: false, code: 'failed', message: 'Unlock the phone and tap “Allow” on the USB debugging prompt.' };
      if (!ok.length) return { ok: false, code: 'failed', message: 'No phone found. Plug it in with a USB cable (USB debugging on), or use Wi-Fi below.' };
      const current = ok.find((d) => d.active);
      if (current) return { ok: true, code: 'ok', message: `Connected: ${current.model ?? 'Android phone'}` };
      if (ok.length > 1) return { ok: true, code: 'ok', message: 'More than one phone found: pick the one to use.' };
      const picked = await api.devices.select(ok[0]!.serial);
      devices.setData(() => picked);
      return { ok: true, code: 'ok', message: `Connected: ${ok[0]!.model ?? 'Android phone'}` };
    });

  const select = (serial: string) =>
    run(`select:${serial}`, async () => {
      const next = await api.devices.select(serial);
      devices.setData(() => next);
      return { ok: true, code: 'ok', message: 'This phone will now do the work.' };
    });

  const off = !active || busy !== null;
  const msg = text.trim();
  const igText = msg && INSTAGRAM_TYPEABLE.test(msg);

  return (
    <Modal title="Devices" onClose={onClose} wide>
      <div className="dp-dev">
        {/* Status */}
        <section className="dp-dev__status" aria-label="Phone status" aria-live="polite">
          <span className={`dp-dev__dot ${active ? 'is-on' : unauthorized ? 'is-warn' : ''}`} aria-hidden="true" />
          <span className="dp-dev__status-text">
            {devices.loading && !listing
              ? 'Looking for a phone…'
              : active
                ? (
                    <>
                      Phone connected: <strong>{active.model ?? 'Android phone'}</strong>
                      <span className="dp-dev__via">{active.transport === 'wifi' ? <Wifi size={11} aria-hidden="true" /> : <Plug size={11} aria-hidden="true" />} {active.transport === 'wifi' ? 'Wi-Fi' : 'USB'}</span>
                    </>
                  )
                : unauthorized
                  ? 'Allow USB debugging on the phone'
                  : 'No phone connected'}
          </span>
          {active?.transport === 'wifi' ? (
            <button type="button" className="dp-chip-btn" disabled={busy !== null} onClick={() => void run('disconnect', () => api.devices.disconnect(active.serial))}>
              Disconnect
            </button>
          ) : null}
          {!active ? (
            <button type="button" className="dp-btn dp-btn--primary dp-btn--sm" disabled={busy !== null} onClick={() => void connect()}>
              {busy === 'scan' ? <RefreshCw size={13} aria-hidden="true" className="dp-spin" /> : <Smartphone size={13} aria-hidden="true" />} Connect Phone
            </button>
          ) : null}
        </section>
        {devices.error && !listing ? <ErrorState message={devices.error} onRetry={devices.reload} /> : null}
        {listing && !listing.adb ? <ErrorState message="adb was not found on this PC. Install Android platform-tools or set ADB_PATH in server/.env." onRetry={devices.reload} /> : null}
        {ready.length > 1 ? (
          <div className="dp-dev__actions" role="group" aria-label="Choose the phone">
            {ready.map((d) => (
              <button key={d.serial} type="button" className={`dp-chip-btn ${d.active ? 'is-on' : ''}`} aria-pressed={d.active} disabled={busy !== null || d.active} onClick={() => void select(d.serial)}>
                {d.model ?? d.serial} {d.transport === 'wifi' ? '· Wi-Fi' : '· USB'}
              </button>
            ))}
          </div>
        ) : null}

        <details className="dp-dev__wifi">
          <summary>Wi-Fi connect (advanced)</summary>
          <form
            className="dp-dev__form"
            onSubmit={(e) => {
              e.preventDefault();
              if (address.trim()) void run('connect', () => api.devices.connect(address.trim()));
            }}
          >
            <input className="dp-input" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="192.168.1.20:5555" inputMode="decimal" aria-label="Phone IP and port" maxLength={30} />
            <button type="submit" className="dp-btn dp-btn--outline dp-btn--sm" disabled={busy !== null || !address.trim()}>
              <Plug size={13} aria-hidden="true" /> Connect
            </button>
            <button
              type="button"
              className="dp-btn dp-btn--ghost dp-btn--sm"
              title="Phone plugged in by USB: switch it to Wi-Fi, then unplug"
              disabled={busy !== null || active?.transport !== 'usb'}
              onClick={() => active && void run('wireless', () => api.devices.wireless(active.serial))}
            >
              <Wifi size={13} aria-hidden="true" /> {busy === 'wireless' ? 'Switching…' : 'Go wireless'}
            </button>
          </form>
        </details>

        {/* Quick actions */}
        <section className={`dp-dev__card ${active ? '' : 'is-off'}`} aria-label="Quick actions">
          <div className="dp-dev__form">
            <input
              className="dp-input"
              list="dp-dev-contacts"
              value={to}
              onChange={(e) => setTo(e.target.value)}
              placeholder={contacts.length ? 'Contact, number or @instagram' : 'Number or @instagram'}
              aria-label="To: contact, number or Instagram username"
              maxLength={40}
              autoComplete="off"
            />
            <datalist id="dp-dev-contacts">
              {contacts.map((c) => (
                <option key={c.id} value={c.name}>
                  {c.aliases.join(', ')}
                </option>
              ))}
            </datalist>
            {onContacts ? (
              <button type="button" className="dp-icon-btn" title="Manage contacts" aria-label="Manage contacts" onClick={onContacts}>
                <BookUser size={16} aria-hidden="true" />
              </button>
            ) : null}
          </div>
          <p className="dp-dev__to" aria-live="polite">
            {!to.trim() ? (contacts.length ? `${contacts.length} saved contact${contacts.length === 1 ? '' : 's'}: start typing a name.` : 'No saved contacts yet: type a number, or add contacts.') : target ? (
              <>
                → <strong>{target.label}</strong>
                {target.contact && target.phone ? ` · ${formatPhone(target.phone)}` : ''}
                {target.contact && target.instagram ? ` · @${target.instagram}` : ''}
              </>
            ) : (
              <span className="dp-dev__bad">Not a saved contact, a valid number or an @username.</span>
            )}
          </p>
          <input className="dp-input" value={text} onChange={(e) => setText(e.target.value)} placeholder="Message (WhatsApp / Instagram)" aria-label="Message" maxLength={1000} />
          <div className="dp-dev__actions">
            <button type="button" className="dp-btn dp-btn--outline dp-btn--sm" disabled={off || !target?.phone} onClick={() => target && void act('call', { action: 'call', number: target.phone, confirm: true })}>
              <Phone size={13} aria-hidden="true" /> Call
            </button>
            <button type="button" className="dp-btn dp-btn--danger dp-btn--sm" disabled={off} onClick={() => void act('end', { action: 'end_call' })}>
              <PhoneOff size={13} aria-hidden="true" /> End Call
            </button>
            <button type="button" className="dp-btn dp-btn--primary dp-btn--sm" disabled={off || !target?.whatsapp || !msg} onClick={() => target && void act('wamsg', { action: 'whatsapp_message', number: target.whatsapp, text: msg, confirm: true })}>
              <MessageCircle size={13} aria-hidden="true" /> WhatsApp Message
            </button>
            <button type="button" className="dp-btn dp-btn--outline dp-btn--sm" disabled={off || !target?.whatsapp} onClick={() => target && void act('wacall', { action: 'whatsapp_call', number: target.whatsapp, confirm: true })}>
              <PhoneCall size={13} aria-hidden="true" /> WhatsApp Call
            </button>
            <button
              type="button"
              className="dp-btn dp-btn--outline dp-btn--sm"
              disabled={off || !target?.instagram || !igText}
              title={msg && !igText ? 'Instagram messages: English letters, numbers and simple punctuation only' : undefined}
              onClick={() => target && void act('igdm', { action: 'instagram_message', username: target.instagram, text: msg, confirm: true })}
            >
              <AtSign size={13} aria-hidden="true" /> Instagram DM
            </button>
          </div>
          <div className="dp-dev__actions dp-dev__mini" role="group" aria-label="Apps and navigation">
            {APPS.map((app) => (
              <button key={app} type="button" className="dp-chip-btn" disabled={off} onClick={() => void act(`app:${app}`, { action: 'open_app', name: app.toLowerCase() })}>
                {app}
              </button>
            ))}
            <span className="dp-dev__sep" aria-hidden="true" />
            <button type="button" className="dp-chip-btn" aria-label="Back" disabled={off} onClick={() => void act('back', { action: 'key', key: 'back' })}>
              <ArrowLeft size={12} aria-hidden="true" /> Back
            </button>
            <button type="button" className="dp-chip-btn" aria-label="Home" disabled={off} onClick={() => void act('home', { action: 'key', key: 'home' })}>
              <Home size={12} aria-hidden="true" /> Home
            </button>
            <button type="button" className="dp-chip-btn" aria-label="Recent apps" disabled={off} onClick={() => void act('recent', { action: 'key', key: 'recent' })}>
              <Square size={12} aria-hidden="true" /> Recent
            </button>
          </div>
          {!active ? <p className="dp-hint">Connect a phone first.</p> : null}
        </section>

        {busy && busy !== 'scan' ? (
          <p className="dp-hint" role="status">
            Working on the phone…
          </p>
        ) : null}
        {notice ? (
          <p className={notice.ok ? 'dp-hint dp-dev__ok' : 'dp-inline-error'} role={notice.ok ? 'status' : 'alert'}>
            {notice.text}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
