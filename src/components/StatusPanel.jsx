import React from 'react';
import { mockDashboard } from '../data/mockDashboard';

export default function StatusPanel() {
  return (
    <div className="status-panel">
      <div className="panel-header">System Status</div>
      {mockDashboard.systemStatus.map((item, index) => (
        <div key={index} className="status-row">
          <span className="status-label">{item.label}</span>
          <span className="status-value">{item.value}</span>
        </div>
      ))}
    </div>
  );
}
