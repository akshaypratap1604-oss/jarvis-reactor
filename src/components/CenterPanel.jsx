import React from 'react';
import {
  CheckSquare,
  Activity,
  Users,
  Wrench,
  Database,
  FolderOpen
} from 'lucide-react';

const iconMap = {
  'check-square': CheckSquare,
  'activity': Activity,
  'users': Users,
  'wrench': Wrench,
  'database': Database,
  'folder': FolderOpen
};

export default function CenterPanel({ speaking = false }) {
  const nodes = [
    { icon: 'check-square', label: 'Tasks', value: '7 pending', top: '13%', left: '12%' },
    { icon: 'activity', label: 'Systems', value: 'Optimal', top: '6%', left: '50%' },
    { icon: 'users', label: 'Agents', value: '7 active', top: '13%', left: '88%' },
    { icon: 'wrench', label: 'Tools', value: 'Ready', top: '87%', left: '12%' },
    { icon: 'database', label: 'Memory', value: 'Loaded', top: '94%', left: '50%' },
    { icon: 'folder', label: 'Files', value: 'Synced', top: '87%', left: '88%' }
  ];

  return (
    <div className="center-panel">
      <div className="reactor-section" style={{ position: 'relative' }}>
        {/* Simple SVG rings as fallback */}
        <svg width="300" height="300" viewBox="0 0 300 300" style={{ position: 'absolute' }}>
          <circle cx="150" cy="150" r="80" fill="none" stroke="var(--accent-orange)" strokeWidth="2" opacity="0.6">
            <animateTransform attributeName="transform" type="rotate" values="0 150 150; 360 150 150" dur="20s" repeatCount="indefinite" />
          </circle>
          <circle cx="150" cy="150" r="60" fill="none" stroke="var(--accent-orange)" strokeWidth="1.5" opacity="0.4">
            <animateTransform attributeName="transform" type="rotate" values="360 150 150; 0 150 150" dur="15s" repeatCount="indefinite" />
          </circle>
          <circle cx="150" cy="150" r="40" fill="none" stroke="var(--accent-orange)" strokeWidth="1" opacity="0.3">
            <animateTransform attributeName="transform" type="rotate" values="0 150 150; 360 150 150" dur="10s" repeatCount="indefinite" />
          </circle>
          <circle cx="150" cy="150" r="15" fill="var(--accent-orange)" opacity={speaking ? 1 : 0.6}>
            <animate attributeName="opacity" values={speaking ? "1;0.7;1" : "0.6;0.4;0.6"} dur="2s" repeatCount="indefinite" />
          </circle>
        </svg>
        
        {nodes.map((node, index) => {
          const Icon = iconMap[node.icon];
          return (
            <div
              key={index}
              className="node"
              style={{ top: node.top, left: node.left }}
              aria-label={`${node.label}: ${node.value}`}
            >
              <Icon className="node-icon" />
              <div className="node-label">{node.label}</div>
              <div className="node-value">{node.value}</div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
