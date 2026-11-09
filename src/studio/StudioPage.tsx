import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import Editor from './editor/Editor';
import { GOALS, GROWTH, MILESTONES, NEXT_ACTIONS, PAGES, PLANNER_CARDS, PLANNER_COLUMNS, PLATFORMS, TOP_REELS, US_SLOTS } from './mock';
import './studio.css';

/**
 * Studio shell: Progress, Instagram, Video Studio and the planned workspaces, as described in jarvis-dashboard-plan.md.
 * Progress / Instagram / Planner use mock data (clearly labelled) except the real top-reel numbers. Video Studio is a
 * real editor (editor/VideoEditor.tsx) that exports with FFmpeg on this laptop and sends exports to the approval queue.
 */
export type StudioSection = 'progress' | 'instagram' | 'video' | 'planner' | 'audio' | 'assets' | 'research';

const NAV: { group: string; items: { id: StudioSection; label: string }[] }[] = [
  { group: 'PROGRESS', items: [{ id: 'progress', label: 'Overview' }, { id: 'instagram', label: 'Instagram' }] },
  { group: 'STUDIO', items: [{ id: 'video', label: 'Video Studio' }] },
  {
    group: 'WORKSPACES',
    items: [
      { id: 'planner', label: 'Content Planner' },
      { id: 'audio', label: 'Audio / Voice Studio' },
      { id: 'assets', label: 'Asset Library' },
      { id: 'research', label: 'Research Desk' },
    ],
  },
];
const SECTIONS = NAV.flatMap((g) => g.items.map((i) => i.id));

const n = (v: number) => (v >= 1_000_000 ? `${(v / 1_000_000).toFixed(2)}M` : v >= 1000 ? `${(v / 1000).toFixed(1)}K` : String(v));
const pct = (a: number, b: number) => `${((a / b) * 100).toFixed(2)}%`;

/** Minutes a time zone is ahead of UTC right now (DST-aware). */
function tzOffsetMin(tz: string, at = new Date()): number {
  const local = new Date(at.toLocaleString('en-US', { timeZone: tz }));
  const utc = new Date(at.toLocaleString('en-US', { timeZone: 'UTC' }));
  return Math.round((local.getTime() - utc.getTime()) / 60000);
}
/** "7:00 AM ET" -> the same moment in IST, using today's real offsets. */
function etToIst(etHour: number): string {
  const diff = tzOffsetMin('Asia/Kolkata') - tzOffsetMin('America/New_York');
  const total = (((etHour * 60 + diff) % 1440) + 1440) % 1440;
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'} IST`;
}

function Head({ title, mock = true, right }: { title: string; mock?: boolean; right?: ReactNode }) {
  return (
    <div className="st-head">
      <h2>{title}</h2>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        {mock ? <span className="st-mock">Mock data</span> : null}
        {right}
      </div>
    </div>
  );
}

function Growth() {
  const max = Math.max(...GROWTH);
  const pts = GROWTH.map((v, i) => `${(i / (GROWTH.length - 1)) * 100},${40 - (v / max) * 38}`).join(' ');
  return (
    <svg viewBox="0 0 100 42" preserveAspectRatio="none" style={{ width: '100%', height: 160 }} role="img" aria-label="Followers over time (example)">
      <polyline points={pts} fill="none" stroke="#38bdf8" strokeWidth="0.8" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function Progress() {
  return (
    <>
      <Head title="PROGRESS · OVERVIEW" />
      <div className="st-grid">
        {PLATFORMS.map((p) => (
          <div className="st-card" key={p.id}>
            <h3>
              {p.name} {p.note ? <span className="st-mock">{p.note}</span> : null}
            </h3>
            <span className="st-big">{n(p.value)}</span>
            <span className="st-sub">
              {p.unit} · today {p.today >= 0 ? '+' : ''}
              {p.today}
            </span>
            {p.goal ? (
              <>
                <div className="st-bar">
                  <span style={{ width: `${Math.min(100, (p.value / p.goal) * 100)}%` }} />
                </div>
                <span className="st-sub">Goal {n(p.goal)} (example)</span>
              </>
            ) : (
              <span className="st-sub">No goal set</span>
            )}
          </div>
        ))}
      </div>
      <div className="st-two">
        <div className="st-card">
          <h3>Growth over time (Instagram, example curve)</h3>
          <Growth />
        </div>
        <div className="st-card">
          <h3>Goals (examples, set your own)</h3>
          {GOALS.map((g) => (
            <div key={g.text} style={{ display: 'grid', gap: 4 }}>
              <span style={{ fontSize: 13 }}>{g.text}</span>
              <div className="st-bar">
                <span style={{ width: `${g.pct}%` }} />
              </div>
              <span className="st-sub">{g.due}</span>
            </div>
          ))}
        </div>
      </div>
      <div className="st-grid">
        <div className="st-card">
          <h3>Weekly summary (from Jarvis)</h3>
          <p className="st-sub" style={{ margin: 0 }}>
            Will be written by Jarvis every week once Instagram insights are connected.
          </p>
        </div>
        <div className="st-card">
          <h3>Milestones</h3>
          <ul className="st-list">
            {MILESTONES.map((m) => (
              <li key={m.text}>
                <b>{m.when}</b> · {m.text}
              </li>
            ))}
          </ul>
        </div>
        <div className="st-card">
          <h3>Next actions</h3>
          <ul className="st-list">
            {NEXT_ACTIONS.map((a) => (
              <li key={a}>{a}</li>
            ))}
          </ul>
        </div>
      </div>
    </>
  );
}

function Instagram() {
  const [mode, setMode] = useState<'approval' | 'auto'>('approval');
  return (
    <>
      <Head
        title="PROGRESS · INSTAGRAM"
        right={
          <button type="button" className="st-btn" onClick={() => setMode((m) => (m === 'approval' ? 'auto' : 'approval'))} title="Auto mode comes after a few weeks of approval mode (plan)" disabled>
            Mode: {mode === 'approval' ? 'Approval' : 'Auto'}
          </button>
        }
      />
      <div className="st-grid">
        {PAGES.map((p) => (
          <div className="st-card" key={p.name}>
            <h3>{p.name}</h3>
            <span className="st-big">{n(p.followers)}</span>
            <span className="st-sub">
              today +{p.today} · 7d reach {p.reach7d ?? '—'} · posts today {p.postsToday}
            </span>
          </div>
        ))}
      </div>
      <div className="st-card" style={{ overflowX: 'auto' }}>
        <h3>Top reels (real numbers from your insights, Sep 23 - Oct 16)</h3>
        <table className="st-table">
          <thead>
            <tr>
              <th>Reel</th>
              <th>Views</th>
              <th>Avg watch</th>
              <th>Shares</th>
              <th>Saves</th>
              <th>Follows</th>
              <th>Follows/views</th>
            </tr>
          </thead>
          <tbody>
            {TOP_REELS.map((r) => (
              <tr key={r.title}>
                <td>{r.title}</td>
                <td>{n(r.views)}</td>
                <td>{r.avgWatch}s</td>
                <td>{n(r.shares)}</td>
                <td>{n(r.saves)}</td>
                <td>{n(r.follows)}</td>
                <td>{pct(r.follows, r.views)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="st-grid">
        <div className="st-card">
          <h3>Needs your attention</h3>
          <ul className="st-list">
            <li>Instagram Graph API token not connected yet (Business/Creator account needed).</li>
            <li>Approvals: see the Agents page or Telegram /approvals.</li>
          </ul>
        </div>
        <div className="st-card">
          <h3>Daily report</h3>
          <p className="st-sub" style={{ margin: 0 }}>
            Planned: every morning (IST) on Telegram, page-wise + total. Needs the Graph API token.
          </p>
        </div>
        <div className="st-card">
          <h3>Page health</h3>
          <p className="st-sub" style={{ margin: 0 }}>
            Strike / claim monitor and reach-drop alerts arrive with the Graph API.
          </p>
        </div>
      </div>
    </>
  );
}

function Planner() {
  const slots = useMemo(() => US_SLOTS.map((s) => ({ ...s, ist: etToIst(s.etHour) })), []);
  return (
    <>
      <Head title="CONTENT PLANNER" />
      <div className="st-card">
        <h3>US posting slots (live ET → IST, DST-aware)</h3>
        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', fontSize: 13 }}>
          {slots.map((s) => (
            <span key={s.label}>
              {s.label}: {((s.etHour + 11) % 12) + 1}:00 {s.etHour < 12 ? 'AM' : 'PM'} ET = <b>{s.ist}</b>
            </span>
          ))}
        </div>
      </div>
      <div className="st-kanban">
        {PLANNER_COLUMNS.map((col) => (
          <div className="st-col" key={col}>
            <h3>{col.toUpperCase()}</h3>
            {PLANNER_CARDS.filter((c) => c.col === col).map((c) => (
              <div className="st-ticket" key={c.title}>
                <b>{c.page}</b>
                <div>{c.title}</div>
              </div>
            ))}
          </div>
        ))}
      </div>
    </>
  );
}

const PLANNED: Record<'audio' | 'assets' | 'research', { title: string; items: string[] }> = {
  audio: { title: 'AUDIO / VOICE STUDIO', items: ['ElevenLabs English TTS (key already saved)', 'Royalty-free beat library', 'Noise cleanup', 'Licence tracker per track'] },
  assets: { title: 'ASSET LIBRARY (VAULT)', items: ['All media with source + licence', 'Creator permission screenshots', 'Proof for takedowns / claims', 'Search by page, artist, licence'] },
  research: { title: 'RESEARCH DESK', items: ['Trends and hooks (Tavily)', 'Competitor public stats', 'Indie talent finder + permission messages', 'Hook library'] },
};

function Planned({ id }: { id: 'audio' | 'assets' | 'research' }) {
  const p = PLANNED[id];
  return (
    <>
      <Head title={p.title} mock={false} right={<span className="st-mock">Planned</span>} />
      <div className="st-card">
        <h3>What this workspace will do</h3>
        <ul className="st-list">
          {p.items.map((i) => (
            <li key={i}>{i}</li>
          ))}
        </ul>
        <span className="st-sub">Build order: after Video Studio + Instagram (see the project plan).</span>
      </div>
    </>
  );
}

export default function StudioPage() {
  const navigate = useNavigate();
  const params = useParams();
  const section: StudioSection = (SECTIONS as string[]).includes(params.section ?? '') ? (params.section as StudioSection) : 'progress';

  useEffect(() => {
    const prev = document.title;
    document.title = 'JARVIS Studio';
    return () => {
      document.title = prev;
    };
  }, []);

  return (
    <div className="st">
      <nav className="st-nav" aria-label="Studio">
        <h1>JARVIS</h1>
        {NAV.map((g) => (
          <div key={g.group} style={{ display: 'grid', gap: 2 }}>
            <span className="st-nav__group">{g.group}</span>
            {g.items.map((i) => (
              <button key={i.id} type="button" className={section === i.id ? 'is-active' : ''} aria-current={section === i.id ? 'page' : undefined} onClick={() => navigate(`/studio/${i.id}`)}>
                {i.label}
              </button>
            ))}
          </div>
        ))}
        <button type="button" className="st-nav__back" onClick={() => navigate('/dashboard')}>
          ← Dashboard
        </button>
        <button type="button" className="st-nav__back" style={{ marginTop: 0 }} onClick={() => navigate('/agents')}>
          Agents & approvals
        </button>
      </nav>
      <main className={`st-main ${section === 'video' ? 'st-main--editor' : ''}`}>
        {section === 'progress' ? <Progress /> : null}
        {section === 'instagram' ? <Instagram /> : null}
        {section === 'video' ? <Editor /> : null}
        {section === 'planner' ? <Planner /> : null}
        {section === 'audio' || section === 'assets' || section === 'research' ? <Planned id={section} /> : null}
      </main>
    </div>
  );
}
