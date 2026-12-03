import { ExpoSpeechRecognitionModule, useSpeechRecognitionEvent } from "expo-speech-recognition";
import { useRef, useState } from "react";
import { Alert } from "react-native";
import { cachedItems, getKv, setKv } from "./db";

/**
 * Voice notes use the phone's own Google speech recognition: free, no API key, nothing to set
 * up on the server. The words are typed out live and sent as text, so a voice note costs the
 * same as typing.
 *
 * Android's recognizer stops by itself after a pause, so while the person is still holding the
 * mic (or hasn't tapped stop) it is restarted and the words are joined up.
 */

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
    if (wanted.current) optsRef.current.onVolume?.(e.value);
  });

  useSpeechRecognitionEvent("end", () => {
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

  function commitInterim() {
    const p = interimRef.current.trim();
    if (p) finalsRef.current = [finalsRef.current, p].filter(Boolean).join(" ");
    interimRef.current = "";
    setFinals(finalsRef.current);
    setInterim("");
  }

  function finish() {
    setListening(false);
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
    if (!ExpoSpeechRecognitionModule.isRecognitionAvailable()) {
      fail({ kind: "unavailable", message: "Install or update the Google app to talk to LifeOS. You can still type." }, "Speech recognition isn't available");
      return false;
    }
    finalsRef.current = ""; interimRef.current = ""; setFinals(""); setInterim("");
    wanted.current = true;
    setListening(true);
    setStartedAt(Date.now());
    begin();
    return true;
  }

  /** Stop and get the words. Resolves once the recognizer has delivered its last result. */
  function stop(): Promise<string> {
    wanted.current = false;
    return new Promise((resolve) => {
      done.current = resolve;
      try { ExpoSpeechRecognitionModule.stop(); } catch { finish(); }
      // Some recognizers never send "end" after stop; don't hang.
      setTimeout(() => { if (done.current === resolve) finish(); }, 2500);
    });
  }

  function cancel() {
    wanted.current = false;
    done.current = null;
    try { ExpoSpeechRecognitionModule.abort(); } catch { /* not running */ }
    setListening(false);
    finalsRef.current = ""; interimRef.current = ""; setFinals(""); setInterim("");
  }

  const live = [finals, interim].filter(Boolean).join(" ");
  return { listening, finals, interim, live, startedAt, error, clearError: () => setError(null), start, stop, cancel };
}
