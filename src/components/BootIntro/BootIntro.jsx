import { useEffect, useRef } from 'react';
import { startBootEngine, LOG, STATS } from './bootEngine';
import './BootIntro.css';

/**
 * J.A.R.V.I.S. V6.5 boot intro.
 * Full-screen black overlay with a floating HUD window. Plays the boot sequence,
 * Jarvis speaks, the window zooms into its core, a flash fires, the overlay fades
 * out and onComplete() is called. Render your reactor underneath it.
 *
 * Props:
 *   onComplete   () => void   called when the overlay has faded out
 *   greeting     string       line Jarvis speaks at the end
 *   requireClick boolean      show the "INITIALIZE" button first (needed for sound). Default true.
 *   onInitialize () => void   called when the user clicks INITIALIZE (or presses Enter on it)
 */
export default function BootIntro({
  onComplete,
  greeting = 'All systems nominal. Awaiting your command.',
  requireClick = true,
  onInitialize,
}) {
  const rootRef = useRef(null);
  const doneRef = useRef(onComplete);
  doneRef.current = onComplete;
  const initRef = useRef(onInitialize);
  initRef.current = onInitialize;

  useEffect(() => {
    const destroy = startBootEngine(rootRef.current, {
      onComplete: () => doneRef.current && doneRef.current(),
      greeting,
      requireClick,
      onInitialize: () => initRef.current && initRef.current(),
    });
    return destroy;
    // engine runs once per mount; props are read at start
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="jb" ref={rootRef}>
      <div className="jb-win">
        <div className="hud">
          <svg className="frame rv" viewBox="0 0 1500 985" aria-hidden="true">
            <rect pathLength="1" x="6" y="6" width="1488" height="973" rx="36" ry="36" />
            <path className="thin" pathLength="1" d="M33,167 V552 L48,566 V690" />
            <path className="thin" pathLength="1" d="M1467,512 V749" />
          </svg>
          <div className="ruler rv" aria-hidden="true" />
          <div className="chev rv" aria-hidden="true"><span /><span /><span /></div>
          <div className="gridbg rv" aria-hidden="true" />
          <div className="scan" aria-hidden="true" />

          <header className="head">
            <h1 className="jb-title" aria-label="J.A.R.V.I.S. V6.5" />
            <p className="sub rv">JUST A RATHER VERY INTELLIGENT SYSTEM</p>
            <div className="rule rv" />
          </header>

          <section className="log" aria-label="Boot log">
            <div>
              {LOG.map((t, i) => (
                <div key={t} className={'ln rv' + (i === LOG.length - 1 ? ' last' : '')}>
                  <span>&gt; {t}</span><span className="dots" /><span className="ok">[OK]</span>
                </div>
              ))}
            </div>
            <div className="divider rv" />
            <p className="quote rv">
              “THE FUTURE IS BUILT BY THOSE WHO NEVER STOP EXPLORING.”<cite>— J.A.R.V.I.S.</cite>
            </p>
          </section>

          <div className="core" aria-label="Arc reactor"><canvas className="jb-cv" /></div>

          <div className="status">
            <div className="online rv"><span className="dot" />AI ONLINE</div>
            <div className="mini rv" aria-hidden="true" />
            <div className="ctl">
              <button className="jb-reboot" type="button">REBOOT</button>
              <button className="jb-mute" type="button" aria-pressed="false">SOUND: ON</button>
            </div>
          </div>

          <nav className="menu cut" aria-label="Modules">
            <button className="rv" type="button"><svg viewBox="0 0 32 32"><path d="M4 10h6l2-3h8l2 3h6v15H4z" /><circle cx="16" cy="17" r="5" /></svg>CAMERA<span className="arr">›</span></button>
            <button className="rv" type="button"><svg viewBox="0 0 32 32"><path d="M16 5c-4 0-6 2-6 4-3 0-5 3-4 6-2 2-1 6 2 7 0 3 3 5 6 4l2 1V5z" /><path d="M16 5c4 0 6 2 6 4 3 0 5 3 4 6 2 2 1 6-2 7 0 3-3 5-6 4l-2 1" /><path d="M11 13h3m4 0h3M11 19h3m4 0h3" /></svg>AI BRAIN<span className="arr">›</span></button>
            <button className="rv" type="button"><svg viewBox="0 0 32 32"><path d="M4 6h24v16H13l-6 5v-5H4z" /><path d="M11 14h.5M16 14h.5M21 14h.5" strokeWidth="2.6" strokeLinecap="round" /></svg>CHAT<span className="arr">›</span></button>
            <button className="rv" type="button"><svg viewBox="0 0 32 32"><rect x="5" y="5" width="22" height="22" /><path d="M10 16l4 4 8-9" /></svg>TASKS<span className="arr">›</span></button>
            <button className="rv" type="button"><svg viewBox="0 0 32 32"><path d="M7 4h14l5 5v19H7z" /><path d="M11 12h10M11 17h10M11 22h6" /></svg>NOTES<span className="arr">›</span></button>
          </nav>

          <section className="stats cut" aria-label="System load">
            {STATS.map((s) => (
              <div key={s.k} className="st rv">
                <b>{s.k}</b><span className="st-val">{s.v}{s.u}</span>
                <div className="bar"><div style={{ width: s.v + '%' }} /></div>
              </div>
            ))}
          </section>

          <section className="info cut panel rv" aria-label="Real-time info">
            <div className="ph">
              <h2><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18" /></svg>REAL-TIME INFO</h2>
              <span className="when">--:--</span>
            </div>
            <div className="trio">
              <div className="cell"><svg className="icon big" viewBox="0 0 36 36"><path d="M10 27h17a6 6 0 0 0 0-12 8 8 0 0 0-15-2 7 7 0 0 0-2 14z" /><path d="M24 7a5 5 0 0 0 6 6" /></svg><div><strong>22°C</strong>Partly Cloudy</div></div>
              <div className="cell"><svg className="icon big" viewBox="0 0 36 36"><path d="M18 32s10-10 10-17a10 10 0 0 0-20 0c0 7 10 17 10 17z" /><circle cx="18" cy="15" r="4" /></svg><div>Your Location<br />India</div></div>
              <div className="cell"><svg className="icon big" viewBox="0 0 36 36"><path d="M5 14a19 19 0 0 1 26 0M9 19a13 13 0 0 1 18 0M13 24a7 7 0 0 1 10 0" /><circle cx="18" cy="28" r="1.6" fill="currentColor" /></svg><div>Network<br /><span className="jb-net">Connected</span></div></div>
            </div>
          </section>

          <section className="store cut panel rv" aria-label="Storage">
            <div className="srow">
              <svg className="icon" viewBox="0 0 24 24"><ellipse cx="12" cy="5" rx="8" ry="3" /><path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3" /></svg>
              <h2>STORAGE</h2>
              <span className="sval">342 GB / 1 TB</span>
              <div className="sbar"><div style={{ width: '34%' }} /></div>
              <span className="sval jb-spct">34%</span>
            </div>
          </section>

          <div className="wave rv" aria-hidden="true" />
          <div className="stable rv"><span className="dot" />SYSTEM STABLE</div>
        </div>
        <div className="crt" aria-hidden="true"><i /><b /></div>
      </div>

      <div className="jb-flash" aria-hidden="true" />

      <div className="jb-mark" aria-hidden="true">by Ansizopart</div>

      <div className="jb-gate" hidden>
        <div className="gbox">
          <button className="jb-start" type="button">INITIALIZE J.A.R.V.I.S.</button>
          <p>SOUND ON · ENTER TO START · ESC TO SKIP</p>
        </div>
      </div>
    </div>
  );
}
