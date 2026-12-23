// PATH: StudyPath/frontend/src/Voice.tsx  (new file)
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from './icons';
import { MAX_VOICE_SECONDS, mmss, pickRecorderMime, voiceFileName, voiceSecondsOf } from './chatMedia';

/* =====================================================================================
   Voice messages
   - useVoiceRecorder : record from the microphone (MediaRecorder) and give back a File
   - VoiceRecorderBar : the bar that replaces the message box while recording
   - VoiceBubble      : the player inside a chat bubble (play / pause, wave, speed)
   ===================================================================================== */

export type Recorded = { file: File; seconds: number };

export function useVoiceRecorder(onLimit: () => void) {
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [levels, setLevels] = useState<number[]>([]);
  const rec = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const stream = useRef<MediaStream | null>(null);
  const ctx = useRef<AudioContext | null>(null);
  const timer = useRef<any>(0);
  const raf = useRef<number>(0);
  const t0 = useRef(0);
  const mime = useRef('');
  const fired = useRef(false);
  const limitCb = useRef(onLimit);
  limitCb.current = onLimit;

  const cleanup = useCallback(() => {
    clearInterval(timer.current);
    cancelAnimationFrame(raf.current);
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    ctx.current?.close().catch((): void => undefined);
    ctx.current = null;
    rec.current = null;
    setRecording(false);
    setSeconds(0);
    setLevels([]);
  }, []);

  useEffect(() => {
    return () => cleanup();
  }, [cleanup]);

  /** Starts recording. Throws an Error with a plain message when the microphone cannot be used. */
  const start = async () => {
    if (!navigator.mediaDevices?.getUserMedia || !(window as any).MediaRecorder)
      throw new Error('Voice messages are not supported in this browser.');
    let s: MediaStream;
    try {
      s = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (e: any) {
      throw new Error(
        e?.name === 'NotAllowedError'
          ? 'Microphone access is blocked. Allow the microphone for this site in your browser settings.'
          : 'No microphone was found.',
      );
    }
    stream.current = s;
    mime.current = pickRecorderMime();
    const r = new MediaRecorder(s, mime.current ? { mimeType: mime.current } : undefined);
    mime.current = r.mimeType || mime.current || 'audio/webm';
    chunks.current = [];
    r.ondataavailable = (e) => { if (e.data.size) chunks.current.push(e.data); };
    r.start(250);
    rec.current = r;
    t0.current = Date.now();
    fired.current = false;
    setRecording(true);
    setSeconds(0);
    timer.current = setInterval(() => {
      const sec = (Date.now() - t0.current) / 1000;
      setSeconds(sec);
      if (sec >= MAX_VOICE_SECONDS && !fired.current) {
        fired.current = true;
        limitCb.current();
      }
    }, 200);

    // live level meter
    try {
      const AC = window.AudioContext || (window as any).webkitAudioContext;
      const c: AudioContext = new AC();
      ctx.current = c;
      const an = c.createAnalyser();
      an.fftSize = 256;
      c.createMediaStreamSource(s).connect(an);
      const buf = new Uint8Array(an.fftSize);
      let last = 0;
      const tick = (now: number) => {
        raf.current = requestAnimationFrame(tick);
        if (now - last < 90) return;
        last = now;
        an.getByteTimeDomainData(buf);
        let peak = 0;
        for (let i = 0; i < buf.length; i++) peak = Math.max(peak, Math.abs(buf[i] - 128));
        setLevels((l) => [...l.slice(-47), Math.min(1, peak / 90)]);
      };
      raf.current = requestAnimationFrame(tick);
    } catch { /* the meter is optional */ }
  };

  /** Stops and returns the recording as a File (null when it was too short). */
  const stop = (): Promise<Recorded | null> =>
    new Promise((resolve) => {
      const r = rec.current;
      if (!r) return resolve(null);
      const secs = (Date.now() - t0.current) / 1000;
      const type = mime.current;
      r.onstop = () => {
        const blob = new Blob(chunks.current, { type });
        cleanup();
        if (secs < 1 || blob.size < 500) return resolve(null);
        resolve({ file: new File([blob], voiceFileName(secs, type), { type: type.split(';')[0] }), seconds: secs });
      };
      try { r.stop(); } catch { cleanup(); resolve(null); }
    });

  const cancel = () => {
    const r = rec.current;
    if (r) { r.onstop = null; try { r.stop(); } catch { /* already stopped */ } }
    cleanup();
  };

  return { recording, seconds, levels, start, stop, cancel };
}

export function VoiceRecorderBar({
  seconds, levels, onCancel, onSend,
}: { seconds: number; levels: number[]; onCancel: () => void; onSend: () => void }) {
  return (
    <div className="m-rec" role="group" aria-label="Recording a voice message">
      <button className="m-iconbtn m-rec__cancel" aria-label="Delete recording" title="Delete" onClick={onCancel}>
        <Icon n="trash" s={20} />
      </button>
      <span className="m-rec__dot" aria-hidden="true" />
      <span className="m-rec__time" aria-live="off">{mmss(seconds)}</span>
      <div className="m-rec__wave" aria-hidden="true">
        {Array.from({ length: 48 }, (_, i) => {
          const v = levels[levels.length - 48 + i];
          return <i key={i} style={{ height: 4 + Math.round((v ?? 0.04) * 26) + 'px' }} />;
        })}
      </div>
      <button className="m-send" aria-label="Send voice message" title="Send" onClick={onSend}>
        <Icon n="send" s={20} />
      </button>
    </div>
  );
}

/* ---------------- player ---------------- */
const blobCache = new Map<string, { url: string; peaks: number[] }>();
const blobJobs = new Map<string, Promise<{ url: string; peaks: number[] }>>();
const BARS = 34;

const seeded = (seed: string, n: number) => {
  let h = 2166136261;
  for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return Array.from({ length: n }, () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507) >>> 0;
    return 0.25 + ((h % 1000) / 1000) * 0.75;
  });
};

async function peaksOf(blob: Blob, key: string): Promise<number[]> {
  try {
    const AC = window.AudioContext || (window as any).webkitAudioContext;
    const c: AudioContext = new AC();
    const audio = await c.decodeAudioData(await blob.arrayBuffer());
    c.close().catch((): void => undefined);
    const ch = audio.getChannelData(0), step = Math.max(1, Math.floor(ch.length / BARS));
    const out: number[] = [];
    for (let b = 0; b < BARS; b++) {
      let m = 0;
      for (let i = b * step; i < Math.min(ch.length, (b + 1) * step); i += 16) m = Math.max(m, Math.abs(ch[i]));
      out.push(m);
    }
    const top = Math.max(...out, 0.001);
    return out.map((v) => 0.18 + (v / top) * 0.82);
  } catch {
    return seeded(key, BARS); // the browser cannot decode this file: show a neutral wave instead
  }
}

function loadVoice(key: string, getUrl: () => Promise<string>) {
  const hit = blobCache.get(key);
  if (hit) return Promise.resolve(hit);
  const running = blobJobs.get(key);
  if (running) return running;
  const job = (async (): Promise<{ url: string; peaks: number[] }> => {
    let lastErr: unknown;
    for (let i = 0; i < 3; i++) {
      try {
        const res = await fetch(await getUrl()); // a fresh link each try: signed links expire
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const blob = await res.blob();
        const out = { url: URL.createObjectURL(blob), peaks: await peaksOf(blob, key) };
        blobCache.set(key, out);
        return out;
      } catch (e) {
        lastErr = e;
        await new Promise((ok) => setTimeout(ok, 600 * (i + 1)));
      }
    }
    throw lastErr;
  })().finally(() => blobJobs.delete(key));
  blobJobs.set(key, job);
  return job;
}

const SPEEDS = [1, 1.5, 2];

export function VoiceBubble({ id, name, getUrl, mine }: { id: string; name?: string | null; getUrl: () => Promise<string>; mine: boolean }) {
  const [data, setData] = useState(blobCache.get(id) || null);
  const [failed, setFailed] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [pos, setPos] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [dur, setDur] = useState(voiceSecondsOf(name));
  const audio = useRef<HTMLAudioElement | null>(null);

  const load = () => {
    setFailed(false);
    loadVoice(id, getUrl).then(setData).catch(() => setFailed(true));
  };
  useEffect(() => { if (!blobCache.has(id)) load(); }, [id]);
  useEffect(() => () => { audio.current?.pause(); }, []);

  const toggle = async () => {
    if (!data) return load();
    if (!audio.current) {
      const a = new Audio(data.url);
      a.preload = 'auto';
      a.ontimeupdate = () => setPos(a.currentTime);
      a.onended = () => { setPlaying(false); setPos(0); };
      a.onloadedmetadata = () => { if (!dur && isFinite(a.duration)) setDur(a.duration); };
      audio.current = a;
    }
    const a = audio.current;
    a.playbackRate = speed;
    if (a.paused) {
      // only one voice message plays at a time
      window.dispatchEvent(new CustomEvent('sp-voice-play', { detail: id }));
      try { await a.play(); setPlaying(true); } catch { setFailed(true); }
    } else { a.pause(); setPlaying(false); }
  };
  useEffect(() => {
    const other = (e: Event) => {
      if ((e as CustomEvent).detail !== id && audio.current && !audio.current.paused) { audio.current.pause(); setPlaying(false); }
    };
    window.addEventListener('sp-voice-play', other);
    return () => window.removeEventListener('sp-voice-play', other);
  }, [id]);

  const cycle = () => {
    const n = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length];
    setSpeed(n);
    if (audio.current) audio.current.playbackRate = n;
  };
  const seek = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!data || !dur) return;
    if (!audio.current) { void toggle(); return; }
    const r = e.currentTarget.getBoundingClientRect();
    audio.current.currentTime = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * dur;
    setPos(audio.current.currentTime);
  };

  const peaks = data?.peaks ?? seeded(id, BARS);
  const progress = dur ? Math.min(1, pos / dur) : 0;
  return (
    <div className={'m-voice' + (mine ? ' me' : '')}>
      <button className="m-voice__play" onClick={toggle} aria-label={playing ? 'Pause voice message' : 'Play voice message'}>
        <Icon n={playing ? 'pause' : 'play'} s={20} />
      </button>
      <div className="m-voice__body">
        <div className="m-voice__wave" onClick={seek} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)}>
          {peaks.map((p, i) => (
            <i key={i} className={i / peaks.length < progress ? 'on' : ''} style={{ height: Math.round(5 + p * 17) + 'px' }} />
          ))}
        </div>
        <span className="m-voice__time">{failed ? 'Retry' : mmss(playing || pos > 0 ? pos : dur)}</span>
      </div>
      {data && <button className="m-voice__speed" onClick={cycle} aria-label="Playback speed">{speed}x</button>}
    </div>
  );
}