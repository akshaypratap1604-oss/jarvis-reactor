import { memo, useMemo, useState } from 'react';
import { AlertTriangle, CircleAlert, Info, LayoutDashboard, Mic, ScrollText, Send } from 'lucide-react';
import { api, type Activity, type LogEvent } from '../../lib/api';
import { useActivityStore } from '../../store/activity';
import { useLogStore } from '../../store/log';
import { pad2 } from '../hooks';
import Modal from '../Modal';
import Panel from '../Panel';

const SHOWN = 6;
const ICON = { info: Info, warn: AlertTriangle, error: CircleAlert };
const SOURCE = { telegram: { icon: Send, label: 'Telegram' }, dashboard: { icon: LayoutDashboard, label: 'Dashboard' }, voice: { icon: Mic, label: 'Voice' } };
const STATUS_LABEL = { pending: 'waiting', running: 'running', done: 'done', failed: 'failed' };

const hhmm = (iso: string) => {
  const d = new Date(iso);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
};
const longTime = (iso: string) => new Date(iso).toLocaleString([], { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });

type Item = { kind: 'event'; at: string; key: string; e: LogEvent } | { kind: 'activity'; at: string; key: string; a: Activity };

function Row({ e, full = false }: { e: LogEvent; full?: boolean }) {
  const Icon = ICON[e.level];
  return (
    <li className={`dp-log__row is-${e.level}`}>
      <time className="dp-log__time dp-num" dateTime={e.at} title={new Date(e.at).toLocaleString()}>
        {full ? longTime(e.at) : hhmm(e.at)}
      </time>
      <Icon size={13} className="dp-log__icon" aria-hidden="true" />
      <span className="dp-log__msg">{e.message}</span>
    </li>
  );
}

/** One entry of the shared activity log: source, what was asked, live status, result and a screenshot thumbnail. */
function ActivityRow({ a, full = false }: { a: Activity; full?: boolean }) {
  const src = SOURCE[a.source];
  const Icon = src.icon;
  const level = a.status === 'failed' ? 'warn' : 'info';
  return (
    <li className={`dp-log__row dp-log__row--act is-${level} is-${a.source}`}>
      <time className="dp-log__time dp-num" dateTime={a.at} title={new Date(a.at).toLocaleString()}>
        {full ? longTime(a.at) : hhmm(a.at)}
      </time>
      <Icon size={13} className="dp-log__icon dp-log__src" aria-label={src.label} />
      <span className="dp-log__msg">
        <span className="dp-log__tag">{src.label}</span> {a.text}
        <span className={`dp-log__status is-${a.status}`}>{STATUS_LABEL[a.status]}</span>
        {a.result ? <span className="dp-log__result">→ {a.result}</span> : null}
      </span>
      {a.image ? (
        <a className="dp-log__thumb" href={api.activity.imageUrl(a.id)} target="_blank" rel="noreferrer" title="Open the screenshot">
          <img src={api.activity.imageUrl(a.id)} alt={`Screenshot: ${a.text}`} loading="lazy" />
        </a>
      ) : null}
    </li>
  );
}

/** System events and activity entries, newest first. */
function useMerged(): Item[] {
  const events = useLogStore((s) => s.events);
  const activity = useActivityStore((s) => s.items);
  return useMemo(
    () =>
      [
        ...events.map((e): Item => ({ kind: 'event', at: e.at, key: `e${e.id}`, e })),
        ...activity.map((a): Item => ({ kind: 'activity', at: a.at, key: `a${a.id}`, a })),
      ].sort((x, y) => (x.at < y.at ? 1 : x.at > y.at ? -1 : 0)),
    [events, activity],
  );
}

const render = (item: Item, full = false) => (item.kind === 'event' ? <Row key={item.key} e={item.e} full={full} /> : <ActivityRow key={item.key} a={item.a} full={full} />);

/** SYSTEM LOG: server / dashboard events plus the Telegram bot's and voice activity, all live. */
function LogPanel({ order, onViewAll }: { order: number; onViewAll: () => void }) {
  const items = useMerged();
  const loaded = useLogStore((s) => s.loaded);
  return (
    <Panel
      id="log"
      icon={ScrollText}
      title="System Log"
      order={order}
      area="log"
      className="dp-logcard"
      badge={
        <button type="button" className="dp-chip-btn" onClick={onViewAll}>
          View all
        </button>
      }
    >
      {items.length ? (
        <ol className="dp-log dp-cyan-scroll" aria-label="Latest events">
          {items.slice(0, SHOWN).map((item) => render(item))}
        </ol>
      ) : (
        <p className="dp-empty2">{loaded ? 'No events yet.' : 'Reading the log…'}</p>
      )}
    </Panel>
  );
}

export default memo(LogPanel);

type Filter = 'all' | 'telegram' | 'warn';

export function LogModal({ onClose }: { onClose: () => void }) {
  const items = useMerged();
  const [filter, setFilter] = useState<Filter>('all');
  const isWarn = (i: Item) => (i.kind === 'event' ? i.e.level !== 'info' : i.a.status === 'failed');
  const isTelegram = (i: Item) => i.kind === 'activity' && i.a.source === 'telegram';
  const shown = filter === 'all' ? items : items.filter(filter === 'warn' ? isWarn : isTelegram);
  const tab = (id: Filter, label: string, count: number) => (
    <button type="button" role="radio" aria-checked={filter === id} className="dp-seg__btn" onClick={() => setFilter(id)}>
      {label} ({count})
    </button>
  );
  return (
    <Modal title="System log" onClose={onClose} wide>
      <div className="dp-seg dp-log__filter" role="radiogroup" aria-label="Show">
        {tab('all', 'All', items.length)}
        {tab('telegram', 'Telegram', items.filter(isTelegram).length)}
        {tab('warn', 'Warnings & errors', items.filter(isWarn).length)}
      </div>
      {shown.length ? <ol className="dp-log dp-log--full">{shown.map((item) => render(item, true))}</ol> : <p className="dp-empty2">Nothing to show.</p>}
    </Modal>
  );
}
