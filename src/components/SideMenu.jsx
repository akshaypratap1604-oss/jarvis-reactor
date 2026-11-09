import React from 'react';
import { 
  LayoutDashboard, 
  MessageSquare, 
  Mic, 
  CheckSquare, 
  Database, 
  FolderOpen, 
  Zap, 
  Settings,
  Activity
} from 'lucide-react';

export default function SideMenu({ activeItem = 'Dashboard', onNavigate }) {
  const menuItems = [
    { id: 'Dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { id: 'Chat', label: 'Chat', icon: MessageSquare },
    { id: 'Voice Core', label: 'Voice Core', icon: Mic },
    { id: 'Tasks', label: 'Tasks', icon: CheckSquare },
    { id: 'Memory', label: 'Memory', icon: Database },
    { id: 'Files', label: 'Files', icon: FolderOpen },
    { id: 'Automation', label: 'Automation', icon: Zap },
    { id: 'Settings', label: 'Settings', icon: Settings },
  ];

  return (
    <div className="side-menu">
      {menuItems.map((item) => {
        const Icon = item.icon;
        return (
          <button
            key={item.id}
            className={`menu-button ${activeItem === item.id ? 'active' : ''}`}
            onClick={() => onNavigate(item.id)}
            aria-label={item.label}
          >
            <Icon className="menu-icon" />
            {item.label}
          </button>
        );
      })}
      
      <button
        className="menu-button"
        onClick={() => onNavigate('Reactor')}
        aria-label="Go to Reactor"
      >
        <Activity className="menu-icon" />
        Reactor
      </button>
      
      <div style={{ flex: 1 }}></div>
      
      <div className="next-task-card">
        <div className="next-task-label">NEXT TASK</div>
        <div className="next-task-title">SCAN PERIMETER</div>
        <div className="next-task-desc">AUTONOMOUS PATROL IN PROGRESS</div>
      </div>
    </div>
  );
}
