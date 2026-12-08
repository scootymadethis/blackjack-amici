// Collegamento tra i giocatori.
// Il browser di chi crea la stanza tiene la partita (mazzo e regole) e pubblica
// lo stato; gli altri mandano solo le proprie mosse. I messaggi passano da un
// relay MQTT pubblico e gratuito, quindi non serve nessun server nostro.
// Il relay è pubblico: tutto ciò che ci passa è cifrato e autenticato (secure.js).

import { createGame, applyAction, runPending, publicView, onTimeout, skipOffline, setOnline } from './engine.js';
import * as sec from './secure.js';

export const BROKERS = ['wss://broker.hivemq.com:8884/mqtt', 'wss://test.mosquitto.org:8081/mqtt', 'wss://broker.emqx.io:8084/mqtt'];

const ALPHA = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function randomCode(n) {
  const a = new Uint32Array(n);
  crypto.getRandomValues(a);
  return [...a].map((x) => ALPHA[x % ALPHA.length]).join('');
}

// Link invito: "#<relay><codice stanza>.<chiave pubblica dell'host>".
// La chiave resta nel link (dopo il #) e non viene mai mandata a nessun server.
export function parseRoom(hash) {
  const m = /^#?([0-9])([A-Za-z0-9]{6})\.([A-Za-z0-9_-]{44})$/.exec(String(hash || '').trim());
  if (!m || !BROKERS[Number(m[1])]) return null;
  const id = m[1] + m[2].toUpperCase();
  return { id, broker: Number(m[1]), hostKey: m[3], link: `${id}.${m[3]}` };
}

export async function loadIdentity(store) {
  let me = store.get('me');
  if (!me || !me.jwk || !me.pub || !/^[a-f0-9]{32}$/.test(me.id || '')) {
    me = await sec.newPlayerKeys();
    store.set('me', me);
  }
  return me;
}

const topic = (room, t) => `bjamici/v2/${room}/${t}`;
const OFFLINE_AFTER = 15000;
const GRACE_AFTER_BYE = 8000;
const MAX_PLAYERS = 24;
const HOST_ONLY = ['start', 'settings', 'deal', 'kick', 'reset'];
const HAND_PHASES = ['dealing', 'insurance', 'playing', 'dealer'];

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

// Le operazioni di cifratura sono asincrone: una coda le tiene in ordine.
function makeQueue() {
  let tail = Promise.resolve();
  return (job) => {
    tail = tail.then(job).catch(() => {});
    return tail;
  };
}

export class HostSession {
  constructor({ me, store, onView, onStatus }) {
    this.isHost = true;
    this.me = me;
    this.store = store;
    this.onView = onView;
    this.onStatus = onStatus;
    this.pubs = {}; // id giocatore -> chiave pubblica
    this.peers = {}; // id giocatore -> chiave privata condivisa con lui
    this.lastSeen = {};
    this.lastN = {};
    this.sess = {}; // id giocatore -> connessione in corso (per il suo "esco")
    this.banned = {}; // chi è stato tolto dal tavolo non rientra con lo stesso browser
    this.seq = 0;
    this.sid = randomCode(8);
    this.timer = makeTimer();
    this.armed = null;
    this.armedId = null;
    this.inq = makeQueue();
    this.outq = makeQueue();
  }

  static saved(store, roomId, meId) {
    const s = store.get('host:' + roomId);
    return s && s.hostJwk && s.state && s.state.hostId === meId ? s : null;
  }

  async create(name, settings) {
    this.hostJwk = await sec.newHostKeys();
    this.sec = await sec.hostSide(this.hostJwk);
    const code = randomCode(6);
    let lastErr;
    for (let i = 0; i < BROKERS.length; i++) {
      try {
        this.onStatus('connecting');
        const room = String(i) + code;
        this.client = await connect(BROKERS[i], await this.willFor(room));
        this.room = room;
        break;
      } catch (e) {
        lastErr = e;
      }
    }
    if (!this.client) throw lastErr || new Error('Nessun relay raggiungibile');
    this.link = `${this.room}.${this.sec.linkKey}`;
    this.state = createGame(settings, this.me.id);
    applyAction(this.state, this.me.id, { t: 'join', name });
    this.begin();
  }

  async resume(saved, name) {
    const room = parseRoom(saved.link);
    this.hostJwk = saved.hostJwk;
    this.sec = await sec.hostSide(this.hostJwk);
    this.onStatus('connecting');
    this.client = await connect(BROKERS[room.broker], await this.willFor(room.id));
    this.room = room.id;
    this.link = room.link;
    this.state = saved.state;
    this.pubs = saved.pubs || {};
    this.banned = saved.banned || {};
    this.lastN = saved.lastN || {};
    this.seq = (saved.seq || 0) + 1;
    for (const [pid, pub] of Object.entries(this.pubs)) {
      try {
        this.peers[pid] = await this.sec.pairKey(sec.b64u.dec(pub));
      } catch {
        delete this.pubs[pid];
      }
    }
    applyAction(this.state, this.me.id, { t: 'join', name });
    const now = Date.now();
    for (const id of Object.keys(this.state.players)) this.lastSeen[id] = now;
    this.begin();
  }

  // Messaggio dell'host per tutti: cifrato con la chiave di stanza e firmato.
  async signed(obj) {
    const body = await sec.seal(this.sec.roomKey, obj);
    return sec.b64u.enc(sec.concat(await this.sec.sign(body), body));
  }

  async willFor(room) {
    return { will: { topic: topic(room, 'hb'), payload: await this.signed({ off: 1, sid: this.sid }), qos: 0, retain: false } };
  }

  begin() {
    const c = this.client;
    c.subscribe(topic(this.room, 'a/+'), { qos: 1 });
    c.on('connect', () => {
      this.onStatus('online');
      this.publish();
    });
    c.on('close', () => this.onStatus('reconnecting'));
    c.on('message', (t, payload) => this.inq(() => this.onMessage(t, payload)));
    this.hb = setInterval(() => {
      const seq = this.seq;
      this.outq(async () => {
        if (c.connected) c.publish(topic(this.room, 'hb'), await this.signed({ seq, sid: this.sid }));
      });
      this.sweep();
    }, 4000);
    this.onStatus('online');
    this.pump();
  }

  async onMessage(t, payload) {
    const pid = t.split('/').pop();
    if (pid === this.me.id || this.banned[pid] || !/^[a-f0-9]{32}$/.test(pid)) return;
    let a;
    try {
      const raw = sec.b64u.dec(payload.toString());
      const pub = raw.subarray(0, sec.PUB_LEN);
      let key = this.peers[pid];
      if (!key) {
        // l'identità di un giocatore è l'impronta della sua chiave: non si può prendere quella di un altro
        if ((await sec.playerId(pub)) !== pid) return;
        key = await this.sec.pairKey(pub);
      }
      a = await sec.open(key, raw.subarray(sec.PUB_LEN));
      if (!a || typeof a !== 'object') return;
      if (!this.peers[pid]) {
        // Registrato solo ora che il messaggio si è decifrato (cioè viene da chi ha il link),
        // solo se è un ingresso e solo se c'è posto: chi non ha il link non può occupare la stanza.
        if (a.t !== 'join' || Object.keys(this.peers).length >= MAX_PLAYERS) return;
        this.peers[pid] = key;
        this.pubs[pid] = sec.b64u.enc(pub);
      }
    } catch {
      return; // non decifrabile: non viene da quel giocatore
    }
    if (a.t === 'bye') {
      // Vale una volta sola e solo per la connessione in corso: ritrasmetterlo non serve a niente.
      if (typeof a.s !== 'number' || a.s !== this.sess[pid]) return;
      this.sess[pid] = null;
      // Chi ricarica la pagina ha qualche secondo per tornare prima di perdere il turno.
      this.lastSeen[pid] = Math.min(this.lastSeen[pid] || 0, Date.now() - OFFLINE_AFTER + GRACE_AFTER_BYE);
      return;
    }
    // il contatore blocca chi ritrasmette un vecchio messaggio registrato
    if (typeof a.n !== 'number' || a.n <= (this.lastN[pid] || 0)) return;
    this.lastN[pid] = a.n;
    this.lastSeen[pid] = Date.now();
    if (a.t === 'join' && typeof a.s === 'number') this.sess[pid] = a.s;
    const back = setOnline(this.state, pid, true);
    if (a.t === 'ping') {
      if (back) this.pump();
      return;
    }
    if (a.t === 'hello') {
      this.pump();
      return;
    }
    if (HOST_ONLY.includes(a.t)) return;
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
    if (r.ok && a.t === 'kick') this.banned[a.pid] = true;
    if (r.ok) this.pump();
    return r;
  }

  pump() {
    const now = Date.now();
    skipOffline(this.state, now);
    this.publish();
    this.store.set('host:' + this.room, {
      link: this.link,
      hostJwk: this.hostJwk,
      state: this.state,
      pubs: this.pubs,
      banned: this.banned,
      lastN: this.lastN,
      seq: this.seq,
      at: now,
    });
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
    const c = this.client;
    const secret = s.settings.hideSecond && HAND_PHASES.includes(s.phase);
    // Con la seconda carta coperta ognuno riceve la propria vista, cifrata solo per lui,
    // prima di quella comune: le sue carte non compaiono mai nei messaggi degli altri.
    const personal = [];
    if (secret) {
      for (const p of Object.values(s.players)) {
        if (p.id === this.me.id || !p.inRound || !this.peers[p.id]) continue;
        personal.push([p.id, this.peers[p.id], stamp(publicView(s, now, p.id))]);
      }
    }
    const shared = stamp(publicView(s, now));
    this.outq(async () => {
      if (!c.connected) return;
      for (const [pid, key, view] of personal) c.publish(topic(this.room, 'v/' + pid), sec.b64u.enc(await sec.seal(key, view)), { qos: 1 });
      c.publish(topic(this.room, 's'), await this.signed(shared), { qos: 1, retain: true });
    });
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
    this.link = room.link;
    this.onView = onView;
    this.onStatus = onStatus;
    this.n = Date.now();
    this.session = this.n; // identifica questa connessione
    this.seq = -1;
    this.sid = null;
    this.hostSeen = 0;
    this.hostAway = false;
    this.inq = makeQueue();
    this.outq = makeQueue();
  }

  topics() {
    const r = this.room.id;
    return [topic(r, 's'), topic(r, 'hb'), topic(r, 'v/' + this.me.id)];
  }

  // Le mie mosse: cifrate con la chiave che condivido solo con l'host.
  async packet(a) {
    return sec.b64u.enc(sec.concat(this.sec.pub, await sec.seal(this.sec.pairKey, a)));
  }

  async open(name) {
    this.name = name;
    this.sec = await sec.clientSide(this.me, this.room.hostKey);
    this.onStatus('connecting');
    const will = { topic: topic(this.room.id, 'a/' + this.me.id), payload: await this.packet({ t: 'bye', s: this.session }), qos: 0, retain: false };
    this.client = await connect(BROKERS[this.room.broker], { will });
    const c = this.client;
    c.on('message', (t, payload) => this.inq(() => this.onMessage(t, payload)));
    c.on('connect', () => {
      c.subscribe(this.topics(), { qos: 1 });
      this.send({ t: 'join', name: this.name, s: this.session });
      this.onStatus(this.hostAway ? 'host-away' : 'online');
    });
    c.on('close', () => this.onStatus('reconnecting'));
    await new Promise((res, rej) => c.subscribe(this.topics(), { qos: 1 }, (e) => (e ? rej(e) : res())));
    this.send({ t: 'join', name, s: this.session });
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

  // Dall'host a tutti: accetto solo ciò che porta la sua firma.
  async fromHost(payload) {
    const raw = sec.b64u.dec(payload.toString());
    const sig = raw.subarray(0, sec.SIG_LEN);
    const body = raw.subarray(sec.SIG_LEN);
    if (!(await this.sec.verify(sig, body))) throw new Error('firma non valida');
    return sec.open(this.sec.roomKey, body);
  }

  async onMessage(t, payload) {
    let m;
    const mine = t.includes('/v/');
    try {
      m = mine ? await sec.open(this.sec.pairKey, sec.b64u.dec(payload.toString())) : await this.fromHost(payload);
    } catch {
      return; // falso o corrotto: ignorato
    }
    if (!m || typeof m !== 'object') return;
    if (t.endsWith('/hb')) {
      if (m.off) {
        if (m.sid !== this.sid) return; // "host uscito" di una vecchia sessione
        // Solo un indizio: accorcia l'attesa. Se l'host c'è ancora, il suo prossimo segnale lo smentisce.
        this.hostSeen = Math.min(this.hostSeen, Date.now() - 8000);
        return;
      }
      if (typeof m.seq !== 'number' || m.seq < this.seq) return;
      this.sid = m.sid;
      this.sawHost();
      if (m.seq > this.seq) this.send({ t: 'hello' });
      return;
    }
    if (typeof m.seq !== 'number' || !m.players || !m.settings) return;
    // Uno stato più vecchio di quello che ho già visto è una ritrasmissione: lo scarto.
    if (m.seq < this.seq || (!mine && m.seq === this.seq)) return;
    // Lo stato conservato dal relay può essere vecchio: vale come "host presente" solo se è fresco.
    if (this.seq !== -1) this.sawHost();
    clearTimeout(this.holdTimer);
    this.held = null;
    if (!mine && this.needsOwnView(m)) {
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
    // L'host non mi conosce (per esempio è ripartito proprio mentre entravo): mi ripresento, poche volte.
    if (!m.players[this.me.id] && (this.rejoins || 0) < 3 && Date.now() - (this.rejoinAt || 0) > 3000) {
      this.rejoins = (this.rejoins || 0) + 1;
      this.rejoinAt = Date.now();
      this.send({ t: 'join', name: this.name, s: this.session });
    }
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
    const msg = { ...a, n: this.n };
    const c = this.client;
    this.outq(async () => c.publish(topic(this.room.id, 'a/' + this.me.id), await this.packet(msg), { qos: 1 }));
  }

  act(a) {
    this.send(a);
    return { ok: true };
  }

  close() {
    clearInterval(this.pinger);
    clearTimeout(this.holdTimer);
    if (this.client) {
      this.send({ t: 'bye', s: this.session });
      const c = this.client;
      this.outq(async () => c.end());
    }
  }
}
