import { useAudioStream, type AudioStreamBuffer } from "expo-audio";
import { ExpoSpeechRecognitionModule, useSpeechRecognitionEvent } from "expo-speech-recognition";
import { useRef, useState } from "react";
import { Alert } from "react-native";
import { api } from "./api";
import { cachedItems, getKv, setKv } from "./db";
import { pcm16Level, sonioxConfig, type SonioxMessage, TokenJoiner, type VoiceKey } from "./soniox";

/**
 * Two engines, words typed out live either way and sent as text:
 *
 * - Live (Soniox): when the server has SONIOX_API_KEY and the phone is online, the mic is
 *   streamed straight to Soniox's real-time model with a one-stream key the server hands out.
 *   Much better at Hinglish, names and amounts. Hindi words come out in Devanagari.
 * - Phone (Google's on-device recognizer): free, works offline. Used when live voice isn't set up,
 *   the key can't be fetched, he picked "Phone only", or live voice drops mid-note (the words so far
 *   are kept and the phone recognizer carries on).
 *
 * Android's recognizer stops by itself after a pause, so while the person is still holding the
 * mic (or hasn't tapped stop) it is restarted and the words are joined up.
 */

export type VoiceEngine = "auto" | "phone";
export const voiceEngine = (): VoiceEngine => getKv<VoiceEngine>("voice.engine") ?? "auto";
export const setVoiceEngine = (e: VoiceEngine) => setKv("voice.engine", e);

export const VOICE_LANGS = [
  { code: "en-IN", label: "English and Hinglish" },
  { code: "hi-IN", label: "हिन्दी" },
] as const;
export type VoiceLang = (typeof VOICE_LANGS)[number]["code"];

export const voiceLang = (): VoiceLang => getKv<VoiceLang>("voice.lang") ?? "en-IN";
export const setVoiceLang = (l: VoiceLang) => setKv("voice.lang", l);

/**
 * Words the recognizer should expect (Android 13+ biasing). Hinglish words it otherwise turns
 * into English look-alikes ("parso", "baje"), the app's own names, and the
 * people and places already in his items. Free: it only nudges Google's recognizer.
 */
const HINGLISH = [
  "Magnus", "LifeOS", "aaj", "parso", "subah", "shaam", "raat", "baje", "karna", "karna hai", "nahi",
  "yaad rakhna", "yaad dilana", "Mummy", "Papa", "bhaiya", "didi", "ghar", "dukaan", "sabzi", "doodh", "atta",
  "imli", "amrud", "kela", "chai", "khana", "theek hai", "accha", "bahut", "thoda", "jaldi", "kaam", "paise",
];
export function biasWords(items = safeItems()): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (w: string | null | undefined) => {
    const v = w?.trim();
    if (!v || v.length > 40 || seen.has(v.toLowerCase())) return;
    seen.add(v.toLowerCase());
    out.push(v);
  };
  HINGLISH.forEach(add);
  for (const i of items) { add(i.person); add(i.place); }
  return out.slice(0, 100);
}
function safeItems() { try { return cachedItems(); } catch { return []; } }

export type DictationError = { kind: "permission" | "unavailable" | "language" | "network" | "other"; message: string };

/**
 * `quiet` puts problems in `error` (for an inline note) instead of an Alert; `onVolume` gets the
 * mic level (about -2 to 10, below 0 is silence) ten times a second for a live level ring.
 */
export function useDictation(opts: { quiet?: boolean; onVolume?: (v: number) => void } = {}) {
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<DictationError | null>(null);
  /** Which engine is running right now ("live" or "phone"), for a small label. */
  const [engine, setEngine] = useState<"live" | "phone" | null>(null);
  const optsRef = useRef(opts);
  optsRef.current = opts;
  const fail = (e: DictationError, title: string) => {
    setError(e);
    if (!optsRef.current.quiet) Alert.alert(title, e.message);
  };
  const [finals, setFinals] = useState("");
  const [interim, setInterim] = useState("");
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const finalsRef = useRef("");
  const interimRef = useRef("");
  const wanted = useRef(false);
  const done = useRef<((text: string) => void) | null>(null);
  const engineRef = useRef<"live" | "phone" | null>(null);
  /** Bumped on every start/cancel so callbacks from an old session are ignored. */
  const session = useRef(0);

  // ---- Live (Soniox) ----
  const live = useRef<{ ws: WebSocket; joiner: TokenJoiner; base: string; ready: boolean; queue: ArrayBuffer[]; ended: boolean } | null>(null);
  const { stream } = useAudioStream({ sampleRate: 16000, channels: 1, encoding: "int16", onBuffer: (b: AudioStreamBuffer) => onAudio(b) });

  function onAudio(b: AudioStreamBuffer) {
    const l = live.current;
    if (!l || l.ended) return;
    if (wanted.current) optsRef.current.onVolume?.(pcm16Level(b.data));
    if (l.ready && l.ws.readyState === WebSocket.OPEN) l.ws.send(b.data);
    else if (l.queue.length < 100) l.queue.push(b.data); // ~10 s while the socket opens
  }

  function showLive() {
    const l = live.current;
    if (!l) return;
    const v = l.joiner.view();
    finalsRef.current = [l.base, v.finals].filter(Boolean).join(" ");
    interimRef.current = v.interim;
    setFinals(finalsRef.current);
    setInterim(v.interim);
  }

  function stopMic() { try { stream.stop(); } catch { /* not running */ } }

  function closeLive() {
    const l = live.current;
    live.current = null;
    stopMic();
    if (l) {
      l.ended = true;
      l.ws.onopen = null; l.ws.onmessage = null; l.ws.onerror = null; l.ws.onclose = null;
      try { l.ws.close(); } catch { /* already closed */ }
    }
  }

  /** Live voice broke: keep the words, and carry on with the phone recognizer if he's still talking. */
  function liveFailed(sess: number) {
    if (sess !== session.current || !live.current) return;
    showLive();
    commitInterim();
    closeLive();
    if (wanted.current) {
      engineRef.current = "phone"; setEngine("phone");
      try { begin(); } catch { finish(); }
    } else {
      finish();
    }
  }

  async function startLive(key: VoiceKey, sess: number): Promise<boolean> {
    let ws: WebSocket;
    try {
      // React Native's WebSocket takes headers (the DOM type doesn't know); the key never goes in the URL.
      const RNWebSocket = WebSocket as unknown as new (url: string, protocols: null, options: { headers: Record<string, string> }) => WebSocket;
      ws = new RNWebSocket(key.url, null, { headers: { Authorization: `Bearer ${key.apiKey}` } });
    } catch { return false; }
    const l = { ws, joiner: new TokenJoiner(), base: finalsRef.current, ready: false, queue: [] as ArrayBuffer[], ended: false };
    live.current = l;
    ws.binaryType = "arraybuffer";
    let rate = 16000;
    let micOn = false;
    let open = false;
    const sendConfig = () => {
      if (!micOn || !open || l.ready || l.ended) return;
      ws.send(JSON.stringify(sonioxConfig({ model: key.model, sampleRate: rate, lang: voiceLang(), terms: biasWords() })));
      l.ready = true;
      for (const q of l.queue.splice(0)) ws.send(q);
      if (!wanted.current) ws.send(""); // he let go before the socket opened: end the stream now
    };
    ws.onopen = () => { open = true; sendConfig(); };
    ws.onmessage = (e) => {
      if (sess !== session.current) return;
      let m: SonioxMessage;
      try { m = JSON.parse(String(e.data)) as SonioxMessage; } catch { return; }
      if (m.error_code) { liveFailed(sess); return; }
      if (m.tokens?.length) { l.joiner.apply(m.tokens); showLive(); }
      if (m.finished) {
        l.joiner.apply([]); showLive(); commitInterim();
        closeLive();
        finish();
      }
    };
    ws.onerror = () => liveFailed(sess);
    ws.onclose = () => { if (live.current === l && !l.ended) liveFailed(sess); };
    try {
      await stream.start();
      // Cancelled, or the socket already failed and the phone recognizer took over: release the mic.
      if (sess !== session.current || live.current !== l) { stopMic(); return true; }
      rate = stream.sampleRate || 16000;
      micOn = true;
      if (!wanted.current) stopMic(); // let go while the mic was starting
      sendConfig();
      return true;
    } catch {
      if (live.current !== l) return true; // the socket failure already handed over to the phone recognizer
      closeLive();
      return false;
    }
  }

  /** A key within ~4 s, or null (not set up, offline, over budget): then the phone recognizer is used. */
  async function liveKey(): Promise<VoiceKey | null> {
    if (voiceEngine() === "phone") return null;
    try { return await api.voiceKey(); } catch { return null; }
  }

  // ---- Phone (Google) ----
  const begin = () => ExpoSpeechRecognitionModule.start({
    lang: voiceLang(),
    interimResults: true,
    continuous: true,
    addsPunctuation: true,
    volumeChangeEventOptions: { enabled: !!optsRef.current.onVolume, intervalMillis: 100 },
    contextualStrings: biasWords(),
    androidIntentOptions: {
      // Google otherwise stars out words it thinks are rude, which catches some Hindi words.
      EXTRA_MASK_OFFENSIVE_WORDS: false,
      EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS: 4000,
      EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS: 4000,
    },
  });

  useSpeechRecognitionEvent("result", (e) => {
    if (engineRef.current !== "phone") return;
    const t = e.results[0]?.transcript?.trim() ?? "";
    if (e.isFinal) {
      // Google sometimes sends an empty final for a segment it already showed as partial: keep the partial.
      const seg = t || interimRef.current.trim();
      if (seg) finalsRef.current = [finalsRef.current, seg].filter(Boolean).join(" ");
      interimRef.current = "";
      setFinals(finalsRef.current);
      setInterim("");
    } else {
      interimRef.current = t;
      setInterim(t);
    }
  });

  useSpeechRecognitionEvent("volumechange", (e) => {
    if (engineRef.current === "phone" && wanted.current) optsRef.current.onVolume?.(e.value);
  });

  useSpeechRecognitionEvent("end", () => {
    if (engineRef.current !== "phone") return;
    if (wanted.current) {
      // Stopped on its own after a pause (Android 12 and older can't listen continuously). Words
      // still showing as partial would be lost on restart, so keep them first.
      commitInterim();
      try { begin(); } catch { finish(); }
      return;
    }
    finish();
  });

  useSpeechRecognitionEvent("error", (e) => {
    if (engineRef.current !== "phone") return;
    // "no-speech" after a pause just means silence; the end handler restarts or finishes.
    if (e.error === "no-speech" || e.error === "aborted") return;
    wanted.current = false;
    if (e.error === "language-not-supported") {
      fail({ kind: "language", message: "This voice language isn't on your phone. Download it in Android Settings → Google → Voice, or switch it in LifeOS Settings." }, "Language not available");
    } else if (e.error === "service-not-allowed" || e.error === "not-allowed") {
      fail({ kind: "permission", message: "LifeOS uses Google's speech recognition on your phone. Check the Google app is installed and the microphone is allowed." }, "Speech recognition is off");
    } else if (e.error === "network") {
      fail({ kind: "network", message: "Voice needs a connection. Download the offline speech pack in Android Settings → Google → Voice to talk without internet." }, "No connection for voice");
    } else {
      setError({ kind: "other", message: "Voice stopped unexpectedly. Your words so far are kept." });
    }
  });

  // ---- Shared ----
  function commitInterim() {
    const p = interimRef.current.trim();
    if (p) finalsRef.current = [finalsRef.current, p].filter(Boolean).join(" ");
    interimRef.current = "";
    setFinals(finalsRef.current);
    setInterim("");
  }

  function finish() {
    setListening(false);
    engineRef.current = null; setEngine(null);
    const text = [finalsRef.current, interimRef.current].filter(Boolean).join(" ").trim();
    const cb = done.current;
    done.current = null;
    cb?.(text);
  }

  async function start(): Promise<boolean> {
    const perm = await ExpoSpeechRecognitionModule.requestPermissionsAsync();
    setError(null);
    if (!perm.granted) {
      fail({ kind: "permission", message: "Allow the microphone for LifeOS to use voice." }, "Microphone is off");
      return false;
    }
    const sess = ++session.current;
    finalsRef.current = ""; interimRef.current = ""; setFinals(""); setInterim("");
    wanted.current = true;
    setListening(true);
    setStartedAt(Date.now());
    // The mic shows as on straight away; the key request (≤4 s, usually far less) happens behind it.
    const key = await liveKey();
    if (sess !== session.current) return true; // cancelled meanwhile
    if (!wanted.current) { finish(); return true; } // let go before anything was heard
    if (key) {
      engineRef.current = "live"; setEngine("live");
      if (await startLive(key, sess)) return true;
    }
    if (sess !== session.current) return true;
    if (!ExpoSpeechRecognitionModule.isRecognitionAvailable()) {
      wanted.current = false;
      setListening(false);
      engineRef.current = null; setEngine(null);
      fail({ kind: "unavailable", message: "Install or update the Google app to talk to LifeOS. You can still type." }, "Speech recognition isn't available");
      done.current?.("");
      done.current = null;
      return false;
    }
    engineRef.current = "phone"; setEngine("phone");
    if (!wanted.current) { finish(); return true; }
    begin();
    return true;
  }

  /** Stop and get the words. Resolves once the engine has delivered its last result. */
  function stop(): Promise<string> {
    wanted.current = false;
    return new Promise((resolve) => {
      done.current = resolve;
      const l = live.current;
      if (engineRef.current === "live" && l) {
        stopMic();
        // An empty text frame ends the stream; Soniox finalizes everything and sends "finished".
        if (l.ready && l.ws.readyState === WebSocket.OPEN) { try { l.ws.send(""); } catch { /* closed */ } }
      } else if (engineRef.current === "phone") {
        try { ExpoSpeechRecognitionModule.stop(); } catch { finish(); }
      }
      // Still fetching the key: start() finishes once it knows the engine.
      // Some recognizers never send "end" after stop, and a slow network can hold "finished"; don't hang.
      setTimeout(() => {
        if (done.current !== resolve) return;
        if (live.current) { showLive(); commitInterim(); closeLive(); }
        finish();
      }, 3000);
    });
  }

  function cancel() {
    session.current++;
    wanted.current = false;
    done.current = null;
    closeLive();
    try { ExpoSpeechRecognitionModule.abort(); } catch { /* not running */ }
    engineRef.current = null; setEngine(null);
    setListening(false);
    finalsRef.current = ""; interimRef.current = ""; setFinals(""); setInterim("");
  }

  const liveText = [finals, interim].filter(Boolean).join(" ");
  return { listening, engine, finals, interim, live: liveText, startedAt, error, clearError: () => setError(null), start, stop, cancel };
}
