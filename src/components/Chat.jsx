import React, { useState, useEffect, useRef } from 'react';
import { Send, Mic, Square } from 'lucide-react';
import { useVoiceState } from '../context/VoiceStateContext';
import { useVoiceLevel } from '../context/VoiceLevelContext';

export default function Chat() {
  const [messages, setMessages] = useState([
    {
      id: 1,
      sender: 'jarvis',
      text: 'Online hoon. How can I help you?',
      time: new Date().toLocaleTimeString('en-US', { hour12: false, hour: '2-digit', minute: '2-digit' })
    }
  ]);
  const [input, setInput] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [listening, setListening] = useState(false);
  const [assistantState, setAssistantStateLocal] = useState('idle');
  const messagesEndRef = useRef(null);
  const { setJarvisReplying } = useVoiceState();
  const { setVoiceLevel, setAssistantState } = useVoiceLevel();
  
  const recognitionRef = useRef(null);
  const audioRef = useRef(null);
  const audioContextRef = useRef(null);
  const analyserRef = useRef(null);
  const sourceRef = useRef(null);
  const animationRef = useRef(null);

  useEffect(() => {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (SpeechRecognition) {
      recognitionRef.current = new SpeechRecognition();
      recognitionRef.current.continuous = false;
      recognitionRef.current.interimResults = false;
      recognitionRef.current.lang = 'en-US';
      
      recognitionRef.current.onresult = (event) => {
        const transcript = event.results[0][0].transcript;
        setInput(transcript);
        setListening(false);
        handleSend(transcript);
      };
      
      recognitionRef.current.onend = () => {
        setListening(false);
      };
      
      recognitionRef.current.onerror = () => {
        setListening(false);
      };
    }
  }, []);

  const startListening = () => {
    if (recognitionRef.current && !listening) {
      setListening(true);
      setAssistantStateLocal('listening');
      setAssistantState('listening');
      recognitionRef.current.start();
    }
  };

  const stopAudio = () => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
    }
    if (animationRef.current) {
      cancelAnimationFrame(animationRef.current);
    }
    setVoiceLevel(0);
    setAssistantStateLocal('idle');
    setAssistantState('idle');
    setJarvisReplying(false);
  };

  const playAudioWithAnalysis = async (audioBlob) => {
    try {
      if (!audioContextRef.current) {
        audioContextRef.current = new (window.AudioContext || window.webkitAudioContext)();
      }
      if (audioContextRef.current.state === 'suspended') {
        await audioContextRef.current.resume();
      }
      
      const arrayBuffer = await audioBlob.arrayBuffer();
      const audioBuffer = await audioContextRef.current.decodeAudioData(arrayBuffer);
      
      if (sourceRef.current) {
        sourceRef.current.disconnect();
      }
      
      sourceRef.current = audioContextRef.current.createBufferSource();
      sourceRef.current.buffer = audioBuffer;
      
      analyserRef.current = audioContextRef.current.createAnalyser();
      analyserRef.current.fftSize = 256;
      
      sourceRef.current.connect(analyserRef.current);
      analyserRef.current.connect(audioContextRef.current.destination);
      
      setAssistantStateLocal('speaking');
      setAssistantState('speaking');
      setJarvisReplying(true);
      
      const dataArray = new Uint8Array(analyserRef.current.frequencyBinCount);
      
      const updateLevel = () => {
        if (analyserRef.current) {
          analyserRef.current.getByteFrequencyData(dataArray);
          let sum = 0;
          for (let i = 0; i < dataArray.length; i++) {
            sum += dataArray[i];
          }
          const average = sum / dataArray.length / 255;
          setVoiceLevel(average);
        }
        animationRef.current = requestAnimationFrame(updateLevel);
      };
      updateLevel();
      
      sourceRef.current.onended = () => {
        if (animationRef.current) {
          cancelAnimationFrame(animationRef.current);
        }
        setVoiceLevel(0);
        setAssistantStateLocal('idle');
        setAssistantState('idle');
        setJarvisReplying(false);
      };
      
      sourceRef.current.start(0);
    } catch (error) {
      console.error('Audio playback error:', error);
      setAssistantStateLocal('idle');
      setAssistantState('idle');
      setJarvisReplying(false);
    }
  };

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages]);

  const handleSend = async (textToSend = null) => {
    const messageText = textToSend || input.trim();
    if (!messageText || isLoading) return;

    const userMessage = {
      id: Date.now(),
      sender: 'user',
      text: messageText,
      time: new Date().toLocaleTimeString('en-US', { hour12: false, hour: '2-digit', minute: '2-digit' })
    };

    setMessages(prev => [...prev, userMessage]);
    setInput('');
    setIsLoading(true);
    setAssistantStateLocal('thinking');
    setAssistantState('thinking');

    try {
      // Call backend
      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ 
          message: messageText,
          history: messages.slice(-6).map(m => ({ role: m.sender === 'user' ? 'user' : 'model', text: m.text }))
        })
      });
      
      if (!response.ok) {
        throw new Error('Chat failed');
      }
      
      const data = await response.json();
      const reply = data.reply;
      
      const jarvisMessage = {
        id: Date.now() + 1,
        sender: 'jarvis',
        text: reply,
        time: new Date().toLocaleTimeString('en-US', { hour12: false, hour: '2-digit', minute: '2-digit' })
      };
      setMessages(prev => [...prev, jarvisMessage]);
      
      // Speak
      const speakResponse = await fetch('/api/speak', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: reply })
      });
      
      if (speakResponse.ok) {
        const audioBlob = await speakResponse.blob();
        await playAudioWithAnalysis(audioBlob);
      } else {
        setAssistantStateLocal('idle');
        setAssistantState('idle');
        setJarvisReplying(false);
      }
    } catch (error) {
      console.error('Error:', error);
      setAssistantStateLocal('idle');
      setAssistantState('idle');
      setJarvisReplying(false);
    } finally {
      setIsLoading(false);
    }
  };

  const handleKeyPress = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  return (
    <div className="chat-panel">
      <div className="chat-header">
        <div className="chat-title">CHAT</div>
        <div className="chat-status">
          <div className="pulsing-dot"></div>
          JARVIS {assistantState.toUpperCase()}
        </div>
      </div>
      
      <div className="chat-messages">
        {messages.map((message) => (
          <div key={message.id} className={`message ${message.sender}`}>
            <div className="message-bubble">
              {message.text}
            </div>
            <div className="message-time">{message.time}</div>
          </div>
        ))}
        {isLoading && (
          <div className="message jarvis">
            <div className="message-bubble">
              Thinking...
            </div>
          </div>
        )}
        <div ref={messagesEndRef} />
      </div>
      
      <div className="chat-input-container">
        <button 
          className="chat-send" 
          onClick={startListening}
          disabled={listening || isLoading}
          aria-label="Voice input"
          style={{ background: listening ? '#ff4444' : 'var(--accent-orange)' }}
        >
          <Mic size={16} />
        </button>
        <input
          type="text"
          className="chat-input"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyPress={handleKeyPress}
          placeholder={listening ? "Listening..." : "Type a command..."}
          disabled={isLoading || listening}
          aria-label="Chat input"
        />
        <button 
          className="chat-send" 
          onClick={() => handleSend()}
          disabled={!input.trim() || isLoading}
          aria-label="Send message"
        >
          <Send size={16} />
        </button>
        <button 
          className="chat-send" 
          onClick={stopAudio}
          aria-label="Stop"
        >
          <Square size={16} />
        </button>
      </div>
    </div>
  );
}
