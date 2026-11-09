import React from 'react';
import Header from './Header';
import SideMenu from './SideMenu';
import CenterPanel from './CenterPanel';
import StatusPanel from './StatusPanel';
import Chat from './Chat';
import VoiceStrip from './VoiceStrip';
import GestureControl from './GestureControl';
import { mockDashboard } from '../data/mockDashboard';
import { useVoiceState } from '../context/VoiceStateContext';

export default function Dashboard({ onNavigateToReactor }) {
  const { isSpeaking } = useVoiceState();
  
  const handleNavigate = (item) => {
    if (item === 'Reactor') {
      onNavigateToReactor();
    }
  };

  return (
    <div className="dashboard-container">
      <Header />
      
      <main className="dashboard-main">
        <SideMenu activeItem="Dashboard" onNavigate={handleNavigate} />
        
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1px' }}>
          <CenterPanel speaking={isSpeaking} />
          <VoiceStrip />
        </div>
        
        <div className="right-column">
          <StatusPanel />
          <Chat />
        </div>
      </main>
      
      <footer className="dashboard-footer">
        <div className="footer-info">
          <span>{mockDashboard.footer.cpu}</span>
          <span>{mockDashboard.footer.ram}</span>
          <span>{mockDashboard.footer.gpu}</span>
          <span>{mockDashboard.footer.devices}</span>
        </div>
        <button className="emergency-btn" aria-label="Emergency stop">
          EMERGENCY STOP
        </button>
      </footer>
      
      <GestureControl />
    </div>
  );
}
