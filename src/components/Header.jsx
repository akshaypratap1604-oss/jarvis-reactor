import React from 'react';

export default function Header() {
  const currentTime = new Date().toLocaleString();
  
  return (
    <header className="dashboard-header">
      <div className="header-left">
        <div className="logo-ring"></div>
        <div>
          <div className="header-title">JARVIS</div>
          <div className="header-subtitle">MARK VII · COMMAND CENTER</div>
        </div>
      </div>
      
      <div className="header-status">
        <div className="status-chip">
          <div className="pulsing-dot"></div>
          SYSTEM ONLINE
        </div>
        <div className="status-chip">
          AI CORE: ONLINE
        </div>
        <div className="status-chip">
          {currentTime}
        </div>
        <div className="user-badge">
          Akshay · Owner
        </div>
      </div>
    </header>
  );
}
