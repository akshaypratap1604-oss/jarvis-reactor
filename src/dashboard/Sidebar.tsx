import { memo } from 'react';
import { Activity, BookUser, Boxes, Bot, Rocket, Send, Sparkles, Camera, Database, Home, KeyRound, ListChecks, MessageSquare, Settings, Smartphone, StickyNote, UserCog, type LucideIcon } from 'lucide-react';
import { useSettingsStore } from '../store/settings';
import { useAccessStore } from '../store/telegramAccess';
import { ReactorLogo } from './HeaderBar';

export type NavId = 'home' | 'camera' | 'chat' | 'tasks' | 'notes' | 'performance' | 'storage' | 'devices' | 'agents' | 'progress' | 'studio' | 'workspaces' | 'telegram' | 'contacts' | 'keys' | 'custom' | 'settings';

const ITEMS: { id: NavId; label: string; icon: LucideIcon }[] = [
  { id: 'home', label: 'Home', icon: Home },
  { id: 'camera', label: 'Camera', icon: Camera },
  { id: 'chat', label: 'Chat', icon: MessageSquare },
  { id: 'tasks', label: 'Tasks', icon: ListChecks },
  { id: 'notes', label: 'Notes', icon: StickyNote },
  { id: 'performance', label: 'System', icon: Activity },
  { id: 'storage', label: 'Storage', icon: Database },
  { id: 'devices', label: 'Devices', icon: Smartphone },
  { id: 'contacts', label: 'Contacts', icon: BookUser },
  { id: 'agents', label: 'Agents', icon: Bot },
  { id: 'progress', label: 'Progress', icon: Rocket },
  { id: 'studio', label: 'Video Studio', icon: Sparkles },
  { id: 'workspaces', label: 'Workspaces', icon: Boxes },
  { id: 'telegram', label: 'Telegram', icon: Send },
  { id: 'keys', label: 'API Keys', icon: KeyRound },
  { id: 'custom', label: 'Custom', icon: UserCog },
  { id: 'settings', label: 'Settings', icon: Settings },
];

function Sidebar({ active, onNav }: { active: NavId; onNav: (id: NavId) => void }) {
  const assistantName = useSettingsStore((s) => s.assistantName);
  const pending = useAccessStore((s) => s.data?.requests.length ?? 0);
  return (
    <nav className="dp-side" aria-label="Dashboard">
      <ul className="dp-side__list">
        {ITEMS.map(({ id, label, icon: Icon }) => (
          <li key={id}>
            <button type="button" className={`dp-side__item ${active === id ? 'is-active' : ''}`} aria-current={active === id ? 'true' : undefined} onClick={() => onNav(id)} title={label}>
              <Icon size={18} aria-hidden="true" />
              <span className="dp-side__label">{label}</span>
              {id === 'telegram' && pending ? (
                <span className="dp-side__badge" aria-label={`${pending} pending access requests`}>
                  {pending}
                </span>
              ) : null}
            </button>
          </li>
        ))}
      </ul>
      <div className="dp-side__foot">
        <ReactorLogo size="lg" />
        <strong className="dp-side__ver">{assistantName.toUpperCase()} v1.0</strong>
        <p className="dp-side__quote">“I am not just an AI, I am your assistant.”</p>
      </div>
    </nav>
  );
}

export default memo(Sidebar);
