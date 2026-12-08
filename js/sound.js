// Suoni sintetizzati al volo: nessun file audio da scaricare.

let ctx = null;
let muted = false;

export function setMuted(m) {
  muted = m;
}

function ac() {
  if (muted) return null;
  try {
    if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  } catch {
    return null;
  }
}

function tone(freq, at, dur, { type = 'sine', gain = 0.12, to = null } = {}) {
  const a = ac();
  if (!a) return;
  const t = a.currentTime + at;
  const o = a.createOscillator();
  const g = a.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  if (to) o.frequency.exponentialRampToValueAtTime(to, t + dur);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + 0.008);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(a.destination);
  o.start(t);
  o.stop(t + dur + 0.02);
}

function noise(at, dur, freq, gain = 0.2) {
  const a = ac();
  if (!a) return;
  const t = a.currentTime + at;
  const len = Math.floor(a.sampleRate * dur);
  const buf = a.createBuffer(1, len, a.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
  const src = a.createBufferSource();
  src.buffer = buf;
  const f = a.createBiquadFilter();
  f.type = 'bandpass';
  f.frequency.value = freq;
  f.Q.value = 0.9;
  const g = a.createGain();
  g.gain.value = gain;
  src.connect(f).connect(g).connect(a.destination);
  src.start(t);
}

export const sfx = {
  card() {
    noise(0, 0.07, 3200, 0.22);
    noise(0.03, 0.05, 1500, 0.12);
  },
  flip() {
    noise(0, 0.09, 2200, 0.18);
  },
  chip() {
    tone(2350, 0, 0.06, { type: 'triangle', gain: 0.1 });
    tone(3400, 0.012, 0.05, { type: 'triangle', gain: 0.07 });
    noise(0, 0.03, 5200, 0.08);
  },
  click() {
    tone(660, 0, 0.04, { type: 'triangle', gain: 0.05 });
  },
  turn() {
    tone(880, 0, 0.12, { gain: 0.09 });
    tone(1320, 0.1, 0.18, { gain: 0.09 });
  },
  win() {
    [523, 659, 784, 1047].forEach((f, i) => tone(f, i * 0.085, 0.22, { type: 'triangle', gain: 0.1 }));
  },
  blackjack() {
    [523, 659, 784, 1047, 1319, 1568].forEach((f, i) => tone(f, i * 0.075, 0.3, { type: 'triangle', gain: 0.11 }));
    tone(2093, 0.5, 0.5, { gain: 0.07 });
  },
  lose() {
    tone(220, 0, 0.28, { type: 'sine', gain: 0.12, to: 130 });
  },
  push() {
    tone(440, 0, 0.12, { gain: 0.07 });
    tone(440, 0.14, 0.12, { gain: 0.07 });
  },
};
