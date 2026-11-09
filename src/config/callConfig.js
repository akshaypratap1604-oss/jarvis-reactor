// CALL MODE timings and thresholds (src/hooks/useCallMode.js).
export const CALL_CONFIG = {
  END_SILENCE_MS: 1200, // this long without new words after speaking = the user has finished (short pauses no longer cut a sentence)
  SHORT_WORDS: 2, // a final transcript this short ("Fan.", "Ben.") is probably cut off...
  SHORT_EXTRA_MS: 700, // ...so wait this much longer for the rest before answering
  RESUME_DELAY_MS: 600, // after Jarvis stops talking, wait this long before listening again (echo tail)
  SILENCE_PROMPT_MS: 2 * 60 * 1000, // no speech this long -> Jarvis asks once if you are still there
  SILENCE_END_MS: 30 * 1000, // ...and this much more silence after asking -> the call ends
  FAREWELL_MAX_MS: 6000, // longest wait for the goodbye line before the call closes anyway
  BARGE_IN_LEVEL: 0.08, // mic RMS (0..1) that counts as the user talking over Jarvis
  BARGE_IN_HOLD_MS: 220, // ...held this long (filters short clicks and echo spikes)
  ACK_AFTER_MS: 0, // a tool (open app / site / PC action) says a short "on it" line at once, then one line when done
  ACK_LINES: ['जी, अभी।', 'अभी करता हूँ।', 'ठीक है, अभी।'], // short lines, said often: no name, no "sir"
  // No first AI word yet after [ms since the question was sent] -> say this line, so Jarvis is never silent.
  // Gemini usually answers in 0.9-1.5 s; the first line is very short so a reply arriving right after it waits
  // only a moment. With END_SILENCE_MS this puts the first sound about 1.4 s after the user stops talking.
  THINK_FILLERS: [
    [700, 'जी।'],
    [2500, 'बस एक सेकंड।'],
  ],
  // Speech recognition confidence (0..1, Chrome gives it on final results; 0 = unknown, never blocks):
  COMMAND_CONFIDENCE: 0.5, // below this, a command that DOES something is confirmed first ("yahi karun?")
  UNCLEAR_CONFIDENCE: 0.6, // below this, a non-command is not sent to the AI to guess; Jarvis asks again
  UNCLEAR_LINE: 'मैं ठीक से सुन नहीं पाया, दोबारा बोलेंगे?',
  FAREWELL: 'ठीक है, बाय!',
  PRESENCE_CHECK: 'क्या आप वहाँ हैं?',
};

// Hands-free wake (src/hooks/useWakeTrigger.js): double clap + "hey jarvis".
export const WAKE_CONFIG = {
  CLAP_MIN_PEAK: 0.25, // a clap must peak above this (0..1 mic level)...
  CLAP_FLOOR_FACTOR: 8, // ...and this many times above the room's noise floor
  CLAP_MIN_GAP_MS: 200, // two claps closer than this = one clap's echo
  CLAP_MAX_GAP_MS: 600, // further apart than this = not a double clap
  CLAP_COOLDOWN_MS: 1500, // after a double clap, ignore claps this long
  ECHO_GUARD_MS: 600, // after Jarvis stops talking, ignore the mic this long (his voice still in the room)
  WAKE_REPEAT_MS: 3000, // one wake per this long at most
};

// Speech-to-text engine for the call (src/voice/whisperRecognition.js).
export const STT_CONFIG = {
  ENGINE_KEY: 'jarvis-stt-engine', // localStorage: 'auto' (local Whisper, then Deepgram/Chrome) or 'chrome'
  VAD_END_SILENCE_MS: 1200, // this much quiet after speech = end of the sentence (Whisper)
  VAD_MIN_SPEECH_MS: 250, // shorter sounds (a click, a cough) are not sent
  VAD_MAX_SPEECH_MS: 15000, // a sentence is cut and sent after this long
  VAD_PREROLL_MS: 300, // audio kept from just before the voice started (first syllable)
  VAD_MIN_LEVEL: 0.012, // speech must be louder than this RMS...
  VAD_SEND_LEVEL: 0.03, // ...and a segment whose loudest frame stays below this (TV in the next room, a fan) is never sent
  VAD_FLOOR_FACTOR: 3, // ...and this many times the room's noise floor
  REQUEST_TIMEOUT_MS: 12000, // no answer from Whisper in this long -> use the browser recognizer
  RETRY_AFTER_MS: 60000, // Whisper failed: browser recognizer for this long, then try Whisper again
  SHORT_WORDS: 2, // a transcript this short...
  SHORT_MIN_CONFIDENCE: 0.75, // ...needs at least this confidence, else Jarvis asks again
};
