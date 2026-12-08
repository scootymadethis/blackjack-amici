// Collegamento tra i giocatori.
// Il browser di chi crea la stanza tiene la partita (mazzo e regole) e pubblica
// lo stato; gli altri mandano solo le proprie mosse. I messaggi passano da un
// relay MQTT pubblico e gratuito, quindi non serve nessun server nostro.

import { createGame, applyAction, runPending, publicView, onTimeout, skipOffline, setOnline } from './engine.js';

export const BROKERS = ['wss://broker.hivemq.com:8884/mqtt', 'wss://test.mosquitto.org:8081/mqtt', 'wss://broker.emqx.io:8084/mqtt'];

const ALPHA = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export function randomCode(n) {
  const a = new Uint32Array(n);
  crypto.getRandomValues(a);
  return [...a].map((x) => ALPHA[x % ALPHA.length]).join('');
}

export function parseRoom(hash) {
  const m = /^#?([0-9])([A-Z0-9]{6})$/.exec(String(hash || '').trim().toUpperCase());
  if (!m || !BROKERS[Number(m[1])]) return null;
  return { id: m[1] + m[2], broker: Number(m[1]) };
}

const topic = (room, t) => `bjamici/v1/${room}/${t}`;
const OFFLINE_AFTER = 15000;
const GRACE_AFTER_BYE = 8000;

function connect(url, opts = {}) {
  return new Promise((resolve, reject) => {
    const c = globalThis.mqtt.connect(url, { keepalive: 30, connectTimeout: 7000, reconnectPeriod: 0, clean: true, ...opts });
    c.on('error', () => {});
    let settled = false;
    const timer = setTimeout(() => fail(new Error('timeout')), 8000);
    function fail(e) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      c.end(true);
      reject(e);
    }
    c.once('connect', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      c.options.reconnectPeriod = 2000;
      resolve(c);
    });
    c.once('error', fail);
    c.once('close', () => fail(new Error('closed')));
  });
}

// Timer in un worker: il browser rallenta i timer delle schede in secondo piano,
// e il banco non deve addormentarsi se l'host cambia scheda.
function makeTimer() {
  try {
    const src =
      'const t={};onmessage=e=>{const[id,ms]=e.data;if(ms<0){clearTimeout(t[id]);delete t[id]}else t[id]=setTimeout(()=>{delete t[id];postMessage(id)},ms)}';
    const w = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
    let n = 0;
    const cbs = new Map();
    w.onmessage = (e) => {
      const cb = cbs.get(e.data);
      cbs.delete(e.data);
      if (cb) cb();
    };
    return {
      set(fn, ms) {
        const id = ++n;
        cbs.set(id, fn);
        w.postMessage([id, Math.max(0, ms)]);
        return id;
      },
      clear(id) {
        if (cbs.delete(id)) w.postMessage([id, -1]);
      },
    };
  } catch {
    return { set: (fn, ms) => setTimeout(fn, ms), clear: (id) => clearTimeout(id) };
  }
}

export class HostSession {
  constructor({ me, store, onView, onStatus }) {
    this.isHost = true;
    this.me = me;
    this.store = store;
    this.onView = onView;
    this.onStatus = onStatus;
    this.keys = {};
    this.lastSeen = {};
    this.lastN = {};
    this.seq = 0;
    this.timer = makeTimer();
    this.armed = null;
    this.armedId = null;
  }

  static saved(store, roomId, meId) {
    const s = store.get('host:' + roomId);
    return s && s.state && s.state.hostId === meId ? s : null;
  }

  async create(name, settings) {
    let lastErr;
    for (let i = 0; i < BROKERS.length; i++) {
      try {
        this.onStatus('connecting');
        const room = String(i) + randomCode(6);
        this.client = await connect(BROKERS[i], this.willFor(room));
        this.room = room;
        break;
      } catch (e) {
        lastErr = e;
      }
    }
    if (!this.client) throw lastErr || new Error('Nessun relay raggiungibile');
    this.state = createGame(settings, this.me.id);
    applyAction(this.state, this.me.id, { t: 'join', name });
    this.begin();
  }

  async resume(saved, name) {
    const room = parseRoom(saved.room);
    this.onStatus('connecting');
    this.client = await connect(BROKERS[room.broker], this.willFor(room.id));
    this.room = room.id;
    this.state = saved.state;
    this.keys = saved.keys || {};
    this.seq = (saved.seq || 0) + 1;
    applyAction(this.state, this.me.id, { t: 'join', name });
    const now = Date.now();
    for (const id of Object.keys(this.state.players)) this.lastSeen[id] = now;
    this.begin();
  }

  willFor(room) {
    return { will: { topic: topic(room, 'hb'), payload: JSON.stringify({ off: 1 }), qos: 0, retain: false } };
  }

  begin() {
    const c = this.client;
    c.subscribe(topic(this.room, 'act/+'), { qos: 1 });
    c.on('connect', () => {
      this.onStatus('online');
      this.publish();
    });
    c.on('close', () => this.onStatus('reconnecting'));
    c.on('message', (t, payload) => this.onMessage(t, payload));
    this.hb = setInterval(() => {
      if (c.connected) c.publish(topic(this.room, 'hb'), JSON.stringify({ seq: this.seq }));
      this.sweep();
    }, 4000);
    this.onStatus('online');
    this.pump();
  }

  onMessage(t, payload) {
    const pid = t.split('/').pop();
    let a;
    try {
      a = JSON.parse(payload.toString());
    } catch {
      return;
    }
    if (!a || typeof a !== 'object' || pid === this.me.id || !/^[a-z0-9]{6,16}$/.test(pid)) return;
    if (this.keys[pid] === undefined) {
      if (a.t !== 'join' || typeof a.k !== 'string') return;
      this.keys[pid] = a.k;
    } else if (this.keys[pid] !== a.k) {
      return;
    }
    if (a.t === 'bye') {
      // Chi ricarica la pagina ha qualche secondo per tornare prima di perdere il turno.
      this.lastSeen[pid] = Math.min(this.lastSeen[pid] || 0, Date.now() - OFFLINE_AFTER + GRACE_AFTER_BYE);
      return;
    }
    if (typeof a.n !== 'number' || a.n <= (this.lastN[pid] || 0)) return;
    this.lastN[pid] = a.n;
    this.lastSeen[pid] = Date.now();
    const back = setOnline(this.state, pid, true);
    if (a.t === 'ping') {
      if (back) this.pump();
      return;
    }
    if (a.t === 'hello') {
      this.pump();
      return;
    }
    if (['start', 'settings', 'deal', 'kick', 'reset'].includes(a.t)) return;
    const r = applyAction(this.state, pid, a, Date.now());
    if (r.ok || back) this.pump();
  }

  sweep() {
    const now = Date.now();
    let changed = false;
    for (const id of Object.keys(this.state.players)) {
      if (id === this.me.id) continue;
      if (now - (this.lastSeen[id] || 0) > OFFLINE_AFTER && setOnline(this.state, id, false)) changed = true;
    }
    if (changed) this.pump();
  }

  act(a) {
    const r = applyAction(this.state, this.me.id, a, Date.now());
    if (r.ok) this.pump();
    return r;
  }

  pump() {
    const now = Date.now();
    skipOffline(this.state, now);
    this.publish();
    this.store.set('host:' + this.room, { room: this.room, state: this.state, keys: this.keys, seq: this.seq, at: now });
    this.schedule();
  }

  schedule() {
    const s = this.state;
    const head = s.pending[0] || (s.deadline ? s.deadline : null);
    if (head === this.armed) return;
    if (this.armedId !== null) this.timer.clear(this.armedId);
    this.armed = head;
    this.armedId = null;
    if (head === null) return;
    const delay = typeof head === 'number' ? head - Date.now() : head.d;
    this.armedId = this.timer.set(() => this.tick(), delay);
  }

  tick() {
    this.armed = null;
    this.armedId = null;
    const now = Date.now();
    if (this.state.pending.length) runPending(this.state, now);
    else onTimeout(this.state, now);
    this.pump();
  }

  publish() {
    const now = Date.now();
    const seq = ++this.seq;
    const stamp = (v) => Object.assign(v, { seq, room: this.room });
    const s = this.state;
    const live = this.client.connected;
    const secret = s.settings.hideSecond && ['dealing', 'insurance', 'playing', 'dealer'].includes(s.phase);
    // Con la seconda carta coperta ognuno riceve la propria vista su un canale suo,
    // prima di quella comune: così le sue carte non compaiono mai nei messaggi degli altri.
    if (secret && live) {
      for (const p of Object.values(s.players)) {
        if (p.id === this.me.id || !p.inRound || !this.keys[p.id]) continue;
        this.client.publish(topic(this.room, `view/${p.id}/${this.keys[p.id]}`), JSON.stringify(stamp(publicView(s, now, p.id))), { qos: 1 });
      }
    }
    const shared = stamp(publicView(s, now));
    if (live) this.client.publish(topic(this.room, 'state'), JSON.stringify(shared), { qos: 1, retain: true });
    this.view = secret ? stamp(publicView(s, now, this.me.id)) : shared;
    this.onView(this.view);
  }

  close() {
    clearInterval(this.hb);
    if (this.armedId !== null) this.timer.clear(this.armedId);
    if (this.client) this.client.end(true);
  }
}

export class ClientSession {
  constructor({ me, room, onView, onStatus }) {
    this.isHost = false;
    this.me = me;
    this.room = room;
    this.onView = onView;
    this.onStatus = onStatus;
    this.n = Date.now();
    this.seq = -1;
    this.hostSeen = 0;
    this.hostAway = false;
  }

  async open(name) {
    this.name = name;
    this.onStatus('connecting');
    const will = { topic: topic(this.room.id, 'act/' + this.me.id), payload: JSON.stringify({ t: 'bye', k: this.me.key }), qos: 0, retain: false };
    this.client = await connect(BROKERS[this.room.broker], { will });
    const c = this.client;
    c.on('message', (t, payload) => this.onMessage(t, payload));
    c.on('connect', () => {
      c.subscribe(this.topics(), { qos: 1 });
      this.send({ t: 'join', name: this.name });
      this.onStatus(this.hostAway ? 'host-away' : 'online');
    });
    c.on('close', () => this.onStatus('reconnecting'));
    await new Promise((res, rej) => c.subscribe(this.topics(), { qos: 1 }, (e) => (e ? rej(e) : res())));
    this.send({ t: 'join', name });
    this.hostSeen = Date.now();
    this.pinger = setInterval(() => {
      this.send({ t: 'ping' });
      const away = Date.now() - this.hostSeen > 13000;
      if (away !== this.hostAway) {
        this.hostAway = away;
        this.onStatus(away ? 'host-away' : 'online');
      }
    }, 5000);
    this.onStatus('online');
  }

  topics() {
    const r = this.room.id;
    return [topic(r, 'state'), topic(r, 'hb'), topic(r, `view/${this.me.id}/${this.me.key}`)];
  }

  onMessage(t, payload) {
    let m;
    try {
      m = JSON.parse(payload.toString());
    } catch {
      return;
    }
    if (!m || typeof m !== 'object') return;
    if (t.endsWith('/hb')) {
      if (m.off) {
        this.hostSeen = 0;
        this.hostAway = true;
        this.onStatus('host-away');
        return;
      }
      this.sawHost();
      if (typeof m.seq === 'number' && m.seq !== this.seq) this.send({ t: 'hello' });
      return;
    }
    if (typeof m.seq !== 'number' || !m.players || !m.settings) return;
    // Lo stato conservato dal relay può essere vecchio: vale come "host presente" solo se è fresco.
    if (this.seq !== -1) this.sawHost();
    if (t.includes('/view/')) {
      // la mia vista personale, con le mie carte scoperte
      if (m.seq < this.seq) return;
      clearTimeout(this.holdTimer);
      this.held = null;
      this.show(m);
      return;
    }
    if (m.seq === this.seq) return;
    clearTimeout(this.holdTimer);
    this.held = null;
    if (this.needsOwnView(m)) {
      // la vista comune nasconde anche le mie carte: aspetto un attimo quella personale
      this.held = m;
      this.holdTimer = setTimeout(() => {
        if (this.held !== m) return;
        this.held = null;
        this.show(m);
        this.send({ t: 'hello' });
      }, 700);
      return;
    }
    this.show(m);
  }

  needsOwnView(m) {
    const me = m.players[this.me.id];
    return !!(m.settings.hideSecond && m.phase !== 'payout' && me && me.inRound && me.hands.some((x) => x.cards.includes('??')));
  }

  show(m) {
    this.seq = m.seq;
    this.view = m;
    this.onView(m);
  }

  sawHost() {
    this.hostSeen = Date.now();
    if (this.hostAway) {
      this.hostAway = false;
      this.onStatus('online');
    }
  }

  send(a) {
    if (!this.client) return;
    this.n = Math.max(this.n + 1, Date.now());
    this.client.publish(topic(this.room.id, 'act/' + this.me.id), JSON.stringify({ ...a, k: this.me.key, n: this.n }), { qos: 1 });
  }

  act(a) {
    this.send(a);
    return { ok: true };
  }

  close() {
    clearInterval(this.pinger);
    if (this.client) {
      this.send({ t: 'bye' });
      this.client.end();
    }
  }
}
