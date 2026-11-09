import React from 'react';
import { Mic } from 'lucide-react';

export default function VoiceStrip() {
  return (
    <div className="voice-strip">
      <div className="mic-circle">
        <Mic className="mic-icon" />
      </div>
      <div className="voice-text">Idle. Say something.</div>
      <div className="waveform">
        {[...Array(6)].map((_, i) => (
          <div key={i} className="wave-bar" style={{ height: '4px' }}></div>
        ))}
      </div>
    </div>
  );
}
