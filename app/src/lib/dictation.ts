import { ExpoSpeechRecognitionModule, useSpeechRecognitionEvent } from "expo-speech-recognition";
import { useRef, useState } from "react";
import { Alert } from "react-native";
import { getKv, setKv } from "./db";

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

export function useDictation() {
  const [listening, setListening] = useState(false);
  const [finals, setFinals] = useState("");
  const [interim, setInterim] = useState("");
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const finalsRef = useRef("");
  const wanted = useRef(false);
  const done = useRef<((text: string) => void) | null>(null);

  const begin = () => ExpoSpeechRecognitionModule.start({
    lang: voiceLang(),
    interimResults: true,
    continuous: true,
    addsPunctuation: true,
    androidIntentOptions: {
      EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS: 4000,
      EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS: 4000,
    },
  });

  useSpeechRecognitionEvent("result", (e) => {
    const t = e.results[0]?.transcript?.trim() ?? "";
    if (e.isFinal) {
      if (t) finalsRef.current = [finalsRef.current, t].filter(Boolean).join(" ");
      setFinals(finalsRef.current);
      setInterim("");
    } else {
      setInterim(t);
    }
  });

  useSpeechRecognitionEvent("end", () => {
    if (wanted.current) {
      // Stopped on its own after a pause: keep listening.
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
      Alert.alert("Language not available", "Download it in Android Settings → Google → Voice, or switch the voice language in LifeOS Settings.");
    } else if (e.error === "service-not-allowed" || e.error === "not-allowed") {
      Alert.alert("Speech recognition is off", "LifeOS uses Google's speech recognition on your phone. Check the Google app is installed and the microphone is allowed.");
    } else if (e.error === "network") {
      Alert.alert("No connection for voice", "Download the offline speech pack in Android Settings → Google → Voice to talk without internet.");
    }
  });

  function finish() {
    setListening(false);
    const text = [finalsRef.current, interimRef.current].filter(Boolean).join(" ").trim();
    const cb = done.current;
    done.current = null;
    cb?.(text);
  }
  const interimRef = useRef("");
  interimRef.current = interim;

  async function start(): Promise<boolean> {
    const perm = await ExpoSpeechRecognitionModule.requestPermissionsAsync();
    if (!perm.granted) {
      Alert.alert("Microphone is off", "Allow the microphone in Settings to use voice.");
      return false;
    }
    if (!ExpoSpeechRecognitionModule.isRecognitionAvailable()) {
      Alert.alert("Speech recognition isn't available", "Install or update the Google app to talk to LifeOS. You can still type.");
      return false;
    }
    finalsRef.current = ""; setFinals(""); setInterim("");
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
    finalsRef.current = ""; setFinals(""); setInterim("");
  }

  const live = [finals, interim].filter(Boolean).join(" ");
  return { listening, live, startedAt, start, stop, cancel };
}
