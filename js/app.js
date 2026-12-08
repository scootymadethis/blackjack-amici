import {
  DEFAULT_SETTINGS,
  normalizeSettings,
  handValue,
  legalActions,
  checkDraftBets,
  checkFinalBets,
  emptyBets,
  betsTotal,
  SIDE_KEYS,
  SIDE_NAMES,
  PAYTABLES,
  SEATS,
  FELTS,
} from './engine.js';
import { HostSession, ClientSession, parseRoom, loadIdentity } from './net.js';
import { sfx, setMuted } from './sound.js';
import { burst } from './fx.js';

// ---------- piccoli attrezzi ----------

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
function h(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined && text !== null) e.textContent = text;
  return e;
}
const r2 = (n) => Math.round(n * 100) / 100;
const fmt = (n) => Number(n || 0).toLocaleString('it-IT', { maximumFractionDigits: 2, useGrouping: 'always' });
const signed = (n) => (n > 0 ? '+' : n < 0 ? '−' : '') + fmt(Math.abs(n));
function chipLabel(v) {
  if (v >= 1e6) return r2(v / 1e6) + 'M';
  if (v >= 1000) return r2(v / 1000) + 'K';
  return String(v);
}

// "?u=2" separa i dati salvati: serve solo per provare più giocatori nello stesso browser.
const U = new URLSearchParams(location.search).get('u') || '';
const store = {
  get(k) {
    try {
      return JSON.parse(localStorage.getItem('bj:' + U + k));
    } catch {
      return null;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem('bj:' + U + k, JSON.stringify(v));
    } catch {
      /* spazio pieno o navigazione privata: si gioca lo stesso */
    }
  },
};

const S = {
  me: null, // identità di questo browser: una coppia di chiavi creata al primo avvio
  session: null,
  view: null,
  prev: null,
  viewAt: 0,
  draft: emptyBets(),
  history: [],
  chip: 0,
  betRound: null,
  instant: true,
  status: 'online',
  lockUntil: 0,
};

function toast(text, kind = '') {
  const t = h('div', 'toast ' + kind, text);
  $('#toasts').append(t);
  setTimeout(() => t.classList.add('out'), 2600);
  setTimeout(() => t.remove(), 3100);
}

// ---------- chip ----------

const CHIP_COLORS = {
  1: ['#efe9da', '#2a2030'],
  5: ['#cf2b3f', '#fff'],
  10: ['#2a62c9', '#fff'],
  25: ['#1d9a5f', '#fff'],
  50: ['#e2792b', '#fff'],
  100: ['#1c1a22', '#f2c96b'],
  250: ['#d6478f', '#fff'],
  500: ['#6d3bc4', '#fff'],
  1000: ['#e0a92e', '#2a2030'],
  5000: ['#7a4a2a', '#fff'],
  10000: ['#1aa3a8', '#fff'],
  25000: ['#8c8f9a', '#fff'],
  100000: ['#b3122f', '#f2c96b'],
};
const CHIP_FALLBACK = [
  ['#0f8f8a', '#fff'],
  ['#b0451f', '#fff'],
  ['#4a55c7', '#fff'],
  ['#5b7d1e', '#fff'],
  ['#9a2e8c', '#fff'],
  ['#3d4753', '#fff'],
  ['#c2a14a', '#2a2030'],
];
function chipColors(v) {
  if (CHIP_COLORS[v]) return CHIP_COLORS[v];
  let x = 0;
  for (const ch of String(v)) x = (x * 31 + ch.charCodeAt(0)) % 997;
  return CHIP_FALLBACK[x % CHIP_FALLBACK.length];
}
function makeChip(value, tag = 'span') {
  const c = h(tag, 'chip');
  const [bg, fg] = chipColors(value);
  c.style.setProperty('--c', bg);
  c.style.setProperty('--t', fg);
  c.append(h('b', '', chipLabel(value)));
  return c;
}
function chipBreakdown(amount, chips) {
  const out = [];
  let rest = amount;
  for (const c of [...chips].sort((a, b) => b - a)) {
    while (rest >= c && out.length < 30) {
      out.push(c);
      rest = r2(rest - c);
    }
  }
  if (rest > 0) out.push(chips[0]);
  return out;
}
function makeStack(amount, chips, max = 6) {
  const st = h('span', 'stack');
  if (!(amount > 0)) return st;
  // i tagli più alti stanno sotto, come su un tavolo vero
  const list = chipBreakdown(amount, chips).slice(0, max);
  list.forEach((v, i) => {
    const c = makeChip(v);
    c.style.setProperty('--i', i);
    st.append(c);
  });
  st.style.setProperty('--n', list.length);
  return st;
}

// ---------- carte ----------

const CARD_RE = /^[A2-9TJQK][SHDC]$/;
function paintFace(card, code) {
  const r = code[0];
  const s = code[1];
  const label = r === 'T' ? '10' : r;
  const court = r === 'J' || r === 'Q' || r === 'K';
  card.classList.toggle('red', s === 'H' || s === 'D');
  card.classList.toggle('court', court);
  card.classList.toggle('ace', r === 'A');
  $('.front', card).innerHTML =
    `<span class="idx"><b>${label}</b><svg viewBox="0 0 24 24"><use href="#suit-${s}"/></svg></span>` +
    (court ? `<span class="court-l">${r}</span>` : '') +
    `<svg class="pip" viewBox="0 0 24 24"><use href="#suit-${s}"/></svg>`;
}
function makeCard(code) {
  const ok = CARD_RE.test(code);
  const c = h('div', 'card');
  c.dataset.c = ok ? code : '??';
  const inn = h('div', 'card-in');
  inn.append(h('div', 'face front'), h('div', 'face back'));
  c.append(inn);
  if (ok) paintFace(c, code);
  else c.classList.add('down');
  return c;
}
function flyIn(card) {
  const shoe = $('#shoe').getBoundingClientRect();
  const r = card.getBoundingClientRect();
  if (document.hidden || !shoe.width || !r.width || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const dx = shoe.left + shoe.width / 2 - (r.left + r.width / 2);
  const dy = shoe.top + shoe.height / 2 - (r.top + r.height / 2);
  const anims = [
    card.animate(
      [
        { transform: `translate(${dx}px, ${dy}px) rotate(-24deg) scale(.82)`, opacity: 0 },
        { opacity: 1, offset: 0.12 },
        { transform: 'none', opacity: 1 },
      ],
      { duration: 440, easing: 'cubic-bezier(.2,.75,.2,1)' },
    ),
  ];
  if (!card.classList.contains('down')) {
    anims.push(
      card.firstChild.animate([{ transform: 'rotateY(180deg)' }, { transform: 'rotateY(180deg)', offset: 0.3 }, { transform: 'rotateY(0deg)' }], {
        duration: 440,
        easing: 'ease-out',
      }),
    );
  }
  // Se il browser mette in pausa le animazioni (scheda nascosta a metà), la carta arriva comunque.
  setTimeout(() => anims.forEach((a) => a.playState !== 'finished' && a.finish()), 700);
  sfx.card();
}
// Allinea le carte mostrate con quelle dello stato: le nuove arrivano dal sabot.
function syncCards(box, cards, { instant = false, moved = -1 } = {}) {
  let kids = [...box.children];
  const mismatch = kids.length > cards.length || kids.some((k, i) => k.dataset.c !== '??' && k.dataset.c !== cards[i]);
  if (mismatch) {
    box.textContent = '';
    kids = [];
    instant = true;
  }
  cards.forEach((code, i) => {
    const kid = kids[i];
    if (kid) {
      if (kid.dataset.c === '??' && CARD_RE.test(code)) {
        kid.dataset.c = code;
        paintFace(kid, code);
        kid.classList.remove('down');
        if (!instant) sfx.flip();
      }
      return;
    }
    const c = makeCard(code);
    box.append(c);
    if (!instant && i !== moved) flyIn(c);
  });
  box.style.setProperty('--count', cards.length);
}
function totalLabel(cards, done) {
  const seen = cards.filter((c) => c !== '??');
  if (!seen.length) return '';
  const v = handValue(seen);
  if (v.soft && v.total < 21 && !done && !cards.includes('??')) return `${v.total - 10}/${v.total}`;
  return String(v.total);
}

// ---------- tavolo ----------

const SEAT_POS = [
  [89.5, 47.7],
  [76.33, 65.6],
  [63.17, 73.6],
  [50, 76],
  [36.83, 73.6],
  [23.67, 65.6],
  [10.5, 47.7],
];
const SIDE_SHORT = { pp: 'PP', t3: '21+3', hot3: 'H3', bust: 'BI', ins: 'ASSIC' };
const RESULT_TEXT = { win: 'Vince', blackjack: 'Blackjack', push: 'Pari', lose: 'Perde', bust: 'Sballa', surrender: 'Resa' };

function buildSeats() {
  const box = $('#seats');
  for (let i = 0; i < SEATS; i++) {
    const s = h('div', 'seat empty');
    s.dataset.seat = i;
    s.style.setProperty('--x', SEAT_POS[i][0] + '%');
    s.style.setProperty('--y', SEAT_POS[i][1] + '%');
    s.innerHTML =
      '<div class="above"><div class="tags"></div><div class="hands"></div></div>' +
      '<div class="spot"><div class="spot-chips"></div><div class="spot-amt"></div><div class="spot-sides"></div></div>' +
      '<div class="plate"><span class="pname"></span><span class="pchips"></span><span class="pnet"></span><i class="ptimer"><i></i></i></div>' +
      '<button class="sit" type="button">Siediti</button>';
    $('.sit', s).addEventListener('click', () => doAct({ t: 'sit', seat: i }));
    box.append(s);
  }
}

function setTimerBar(bar, key, left, total) {
  if (!bar) return;
  if (left === null || !total) {
    if (bar.dataset.k) {
      bar.dataset.k = '';
      bar.style.animation = 'none';
      bar.style.transform = 'scaleX(0)';
    }
    return;
  }
  if (bar.dataset.k === key) return;
  bar.dataset.k = key;
  bar.style.animation = 'none';
  bar.style.setProperty('--from', Math.min(1, left / total));
  void bar.offsetWidth;
  bar.style.transform = '';
  bar.style.animation = `drain ${Math.max(100, left)}ms linear forwards`;
}

function timerKey(v) {
  if (v.timeLeft === null) return '';
  const end = Math.round((S.viewAt + v.timeLeft) / 700);
  return `${v.phase}:${v.turn ? v.turn.pid + v.turn.h : ''}:${end}`;
}

function renderSeat(el, i, v, me) {
  const pid = v.seats[i];
  const p = pid ? v.players[pid] : null;
  const inHand = ['dealing', 'insurance', 'playing', 'dealer', 'payout'].includes(v.phase);
  const betting = v.phase === 'betting';
  el.classList.toggle('empty', !p);
  const canSit = !p && (!me || me.seat < 0 || !(me.inRound && inHand));
  el.classList.toggle('can-sit', canSit);
  $('.sit', el).textContent = me && me.seat >= 0 ? 'Spostati qui' : 'Siediti';
  const handsBox = $('.hands', el);
  if (!p) {
    el.classList.remove('me', 'turn', 'offline', 'ready', 'out');
    handsBox.textContent = '';
    $('.spot-chips', el).textContent = '';
    $('.spot-amt', el).textContent = '';
    $('.spot-sides', el).textContent = '';
    $('.tags', el).textContent = '';
    el.dataset.spot = '';
    return;
  }
  const isMe = pid === S.me.id;
  const myTurn = v.turn && v.turn.pid === pid;
  el.classList.toggle('me', isMe);
  el.classList.toggle('turn', !!myTurn);
  el.classList.toggle('offline', !p.online);
  el.classList.toggle('ready', betting && p.ready);
  el.classList.toggle('out', inHand && !p.inRound);
  $('.pname', el).textContent = p.name + (pid === v.hostId ? ' ◆' : '');
  $('.pchips', el).textContent = fmt(p.chips);
  const pnet = $('.pnet', el);
  if (v.phase === 'payout' && p.inRound && p.net !== null) {
    pnet.textContent = p.net === 0 ? 'Pari' : signed(p.net);
    pnet.className = 'pnet ' + (p.net > 0 ? 'up' : p.net < 0 ? 'down' : 'flat');
  } else {
    pnet.textContent = '';
    pnet.className = 'pnet';
  }
  setTimerBar($('.ptimer > i', el), myTurn ? timerKey(v) : '', myTurn ? v.timeLeft : null, v.timerTotal);

  // puntate
  const bets = isMe && betting && !p.ready ? S.draft : p.bets;
  const main = inHand && p.inRound ? r2(p.hands.reduce((t, x) => t + x.bet, 0)) : bets.main;
  // una side bet resta sul tavolo finché non viene pagata o ritirata
  const settled = p.side || {};
  const sides = SIDE_KEYS.filter((k) => bets[k] > 0 && !settled[k]).map((k) => [k, bets[k]]);
  if (p.insurance > 0 && !settled.ins) sides.push(['ins', p.insurance]);
  const spotKey = JSON.stringify([main, sides, v.settings.chips]);
  if (el.dataset.spot !== spotKey) {
    const grew = el.dataset.spot && !S.instant;
    el.dataset.spot = spotKey;
    const sc = $('.spot-chips', el);
    sc.textContent = '';
    sc.append(makeStack(main, v.settings.chips, 6));
    $('.spot-amt', el).textContent = main > 0 ? fmt(main) : '';
    const ss = $('.spot-sides', el);
    ss.textContent = '';
    for (const [k, amt] of sides) {
      const row = h('span', 'side-chip');
      row.title = `${SIDE_NAMES[k]}: ${fmt(amt)}`;
      row.append(makeChip(chipBreakdown(amt, v.settings.chips)[0] || v.settings.chips[0]), h('em', '', SIDE_SHORT[k]));
      ss.append(row);
    }
    if (grew && main > 0 && !isMe) sfx.chip();
  }

  // mani
  if (handsBox.dataset.round !== String(v.round) || handsBox.children.length > p.hands.length) {
    handsBox.textContent = '';
    handsBox.dataset.round = v.round;
  }
  handsBox.dataset.n = p.hands.length;
  p.hands.forEach((hand, hi) => {
    let he = handsBox.children[hi];
    if (!he) {
      he = h('div', 'hand');
      he.innerHTML = '<div class="hand-top"><span class="total"></span><span class="result"></span></div><div class="cards"></div><div class="hbet"></div>';
      handsBox.append(he);
    }
    syncCards($('.cards', he), hand.cards, { instant: S.instant, moved: hand.fromSplit ? 0 : -1 });
    he.classList.toggle('active', !!myTurn && v.turn.h === hi);
    const tot = $('.total', he);
    const secret = hand.cards.includes('??');
    tot.textContent = hand.bj ? 'BJ' : secret ? '' : totalLabel(hand.cards, hand.done);
    tot.classList.toggle('bj', !!hand.bj);
    const res = $('.result', he);
    const kind = hand.result || (hand.bust ? 'bust' : hand.surrendered ? 'surrender' : '');
    res.className = 'result ' + kind;
    if (!kind) res.textContent = '';
    else if (hand.result && hand.win > 0) res.textContent = `${RESULT_TEXT[kind]} ${signed(hand.win)}`;
    else res.textContent = RESULT_TEXT[kind];
    he.classList.toggle('lost', ['lose', 'bust', 'surrender'].includes(kind));
    $('.hbet', he).textContent = p.hands.length > 1 || hand.doubled ? fmt(hand.bet) + (hand.doubled ? ' ×2' : '') : '';
  });

  // side bet vinte
  const tags = $('.tags', el);
  const won = Object.entries(p.side || {}).filter(([, s]) => s.win > 0);
  const tagKey = JSON.stringify(won);
  if (tags.dataset.k !== tagKey) {
    tags.dataset.k = tagKey;
    tags.textContent = '';
    for (const [k, s] of won) tags.append(h('span', 'tag', `${SIDE_NAMES[k]} ${signed(s.win)}`));
  }
}

function statusText(v, me) {
  const host = v.players[v.hostId];
  switch (v.phase) {
    case 'lobby':
      return S.session.isHost ? 'Manda il link agli amici, poi inizia la partita' : `In attesa che ${host ? host.name : 'l’host'} inizi la partita`;
    case 'betting':
      return 'Fate le vostre puntate';
    case 'dealing':
      return v.shuffled && v.dealer.cards.length < 2 ? 'Mazzo rimescolato. Niente più puntate' : 'Niente più puntate';
    case 'insurance':
      return 'Il banco mostra un asso: assicurazione?';
    case 'playing': {
      if (!v.turn) return 'Niente più puntate';
      const p = v.players[v.turn.pid];
      return v.turn.pid === S.me.id ? 'Tocca a te' : `Tocca a ${p ? p.name : '…'}`;
    }
    case 'dealer':
      return v.dealer.cards.length === 2 && !v.dealer.hidden && handValue(v.dealer.cards).total === 21 ? 'Il banco ha blackjack' : 'Gioca il banco';
    case 'payout': {
      const d = v.dealer.cards;
      const t = handValue(d).total;
      if (d.length === 2 && t === 21) return 'Il banco ha blackjack';
      if (t > 21) return `Il banco sballa con ${t}`;
      return `Il banco ha ${t}`;
    }
  }
  return '';
}

function renderFeltArt(v) {
  const s = v.settings;
  const key = [s.bjPayout, s.hitSoft17, s.insurance, s.felt].join();
  const felt = $('#felt');
  if (felt.dataset.k === key) return;
  felt.dataset.k = key;
  document.body.dataset.felt = s.felt;
  $('#felt-text-a').textContent = `Blackjack paga ${s.bjPayout === '6:5' ? '6 a 5' : '3 a 2'}`;
  const b = [s.hitSoft17 ? 'Il banco chiede carta con 17 morbido' : 'Il banco sta su tutti i 17'];
  if (s.insurance) b.push('L’assicurazione paga 2 a 1');
  $('#felt-text-b').textContent = b.join('   ◆   ');
}

// ---------- pannello in basso ----------

function seatedPlayers(v) {
  return v.seats.filter((id) => id && v.players[id]).map((id) => v.players[id]);
}

function dockState(v, me) {
  const s = v.settings;
  const host = v.players[v.hostId];
  const iAmHost = S.session.isHost;
  if (!me) return { mode: 'watch', gone: true };
  if (me.seat < 0) return { mode: 'watch', free: v.seats.includes(null) };
  if (v.phase === 'lobby') return { mode: 'lobby', iAmHost, host: host ? host.name : '', count: seatedPlayers(v).length };
  if (v.phase === 'betting') {
    const others = seatedPlayers(v).filter((p) => p.id !== me.id && p.online);
    const canDeal = iAmHost && seatedPlayers(v).some((p) => p.online && p.bets.main >= s.minBet);
    if (me.ready) {
      const waiting = others.filter((p) => !p.ready && p.chips >= s.minBet).map((p) => p.name);
      return { mode: 'ready', total: betsTotal(me.bets), waiting, canDeal };
    }
    const total = betsTotal(S.draft);
    if (me.chips < s.minBet && total === 0) return { mode: 'broke', rebuy: s.rebuy, start: s.startChips, canDeal };
    return {
      mode: 'bet',
      draft: S.draft,
      chip: S.chip,
      chips: s.chips,
      sides: SIDE_KEYS.filter((k) => s.side[k]),
      undo: S.history.length > 0,
      last: me.lastBets && betsTotal(me.lastBets) > 0 && betsTotal(me.lastBets) <= me.chips ? betsTotal(me.lastBets) : 0,
      balance: me.chips,
      min: s.minBet,
      max: s.maxBet,
      total,
      canDeal,
    };
  }
  if (v.phase === 'insurance' && me.inRound) {
    if (me.insurance === null) return { mode: 'ins', cost: r2(me.hands[0].bet / 2) };
    return { mode: 'idle', text: 'Scelta fatta. Aspettiamo gli altri.' };
  }
  if (v.phase === 'playing' && v.turn && v.turn.pid === me.id) {
    const hand = me.hands[v.turn.h];
    return {
      mode: 'play',
      legal: legalActions(v, me.id),
      total: totalLabel(hand.cards),
      h: v.turn.h,
      n: me.hands.length,
      bet: hand.bet,
      rules: { double: s.double !== 'off', split: s.split, surrender: s.surrender },
    };
  }
  let text = '';
  if (v.phase === 'payout') {
    if (!me.inRound) text = 'Tra poco si punta di nuovo.';
    else if (me.net > 0) text = `Hai vinto ${fmt(me.net)}`;
    else if (me.net < 0) text = `Hai perso ${fmt(-me.net)}`;
    else text = 'Chiudi la mano in pari.';
  } else if (!me.inRound) text = 'Entri dalla prossima mano.';
  else if (v.phase === 'playing' && v.turn) text = `Tocca a ${v.players[v.turn.pid] ? v.players[v.turn.pid].name : '…'}`;
  else if (v.phase === 'dealer') text = 'Gioca il banco.';
  else if (v.phase === 'dealing') text = 'Carte in arrivo.';
  return { mode: 'idle', text, net: v.phase === 'payout' && me.inRound ? Math.sign(me.net) : null };
}

function btn(label, act, cls = '', extra = {}) {
  const b = h('button', 'btn ' + cls, label);
  b.type = 'button';
  b.dataset.act = act;
  for (const [k, val] of Object.entries(extra)) {
    if (k === 'disabled') b.disabled = !!val;
    else b.dataset[k] = val;
  }
  return b;
}

const SPOT_NAMES = { main: 'Puntata', ...SIDE_NAMES };

function buildDock(d) {
  const wrap = h('div', 'dock-in mode-' + d.mode);
  const say = (text, cls = 'dock-msg') => wrap.append(h('p', cls, text));
  if (d.mode === 'watch') {
    if (d.gone) say('Non sei più a questo tavolo: puoi solo guardare.');
    else say(d.free ? 'Stai guardando la partita.' : 'Il tavolo è pieno: stai guardando la partita.');
    if (d.free) wrap.append(btn('Siediti al tavolo', 'sit-any', 'primary'));
  } else if (d.mode === 'lobby') {
    if (d.iAmHost) {
      say(d.count > 1 ? `Siete in ${d.count} al tavolo.` : 'Sei solo al tavolo: copia il link invito qui sopra e mandalo agli amici.');
      const row = h('div', 'dock-row');
      row.append(btn('Copia il link invito', 'invite', 'quiet'), btn('Inizia la partita', 'start', 'primary'));
      wrap.append(row);
    } else {
      say(`Sei al tavolo. ${d.host || 'L’host'} fa partire la prima mano.`);
    }
  } else if (d.mode === 'bet') {
    const spots = h('div', 'bet-spots');
    for (const k of ['main', ...d.sides]) {
      const b = btn('', 'bet', 'bspot' + (k === 'main' ? ' main' : ''), { spot: k });
      b.append(h('span', 'bspot-name', SPOT_NAMES[k]), makeStack(d.draft[k], d.chips, 5), h('span', 'bspot-amt', d.draft[k] > 0 ? fmt(d.draft[k]) : 'Punta qui'));
      b.classList.toggle('filled', d.draft[k] > 0);
      spots.append(b);
    }
    const side = h('div', 'bet-side');
    const rack = h('div', 'rack');
    rack.setAttribute('role', 'radiogroup');
    rack.setAttribute('aria-label', 'Scegli la chip');
    for (const c of d.chips) {
      const b = makeChip(c, 'button');
      b.type = 'button';
      b.dataset.act = 'chip';
      b.dataset.v = c;
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String(c === d.chip));
      b.setAttribute('aria-label', `Chip da ${fmt(c)}`);
      b.classList.toggle('sel', c === d.chip);
      b.disabled = c > d.balance;
      rack.append(b);
    }
    const tools = h('div', 'bet-tools');
    tools.append(
      btn('Annulla', 'undo', 'quiet small', { disabled: !d.undo }),
      btn('Svuota', 'clear', 'quiet small', { disabled: d.total === 0 }),
      btn(d.last ? `Ripeti ${fmt(d.last)}` : 'Ripeti', 'repeat', 'quiet small', { disabled: !d.last }),
      btn('Raddoppia', 'x2', 'quiet small', { disabled: d.total === 0 }),
    );
    const go = h('div', 'bet-go');
    go.append(h('span', 'bet-balance', `Hai ${fmt(d.balance)} fiches. Puntata da ${fmt(d.min)} a ${fmt(d.max)}.`));
    if (d.total > 0) go.append(btn(`Punta ${fmt(d.total)}`, 'ready', 'primary big'));
    else go.append(btn('Salta questa mano', 'skip', 'quiet'));
    if (d.canDeal) go.append(btn('Distribuisci ora', 'deal', 'quiet'));
    side.append(rack, tools, go);
    wrap.append(spots, side);
  } else if (d.mode === 'broke') {
    say(d.rebuy ? 'Sei rimasto senza fiches.' : 'Sei rimasto senza fiches: guardi la partita finché l’host non azzera i conti.');
    const row = h('div', 'dock-row');
    if (d.rebuy) row.append(btn(`Ricarica ${fmt(d.start)} fiches`, 'rebuy', 'primary'));
    if (d.canDeal) row.append(btn('Distribuisci ora', 'deal', 'quiet'));
    wrap.append(row);
  } else if (d.mode === 'ready') {
    const who = d.waiting.length ? ` Aspettiamo ${d.waiting.join(', ')}.` : '';
    say(d.total > 0 ? `Hai puntato ${fmt(d.total)}.${who}` : `Salti questa mano.${who}`);
    const row = h('div', 'dock-row');
    row.append(btn('Cambia puntata', 'unready', 'quiet'));
    if (d.canDeal && d.waiting.length) row.append(btn('Distribuisci ora', 'deal', 'primary'));
    wrap.append(row);
  } else if (d.mode === 'ins') {
    say(`Il banco mostra un asso. Ti assicuri per ${fmt(d.cost)}? Paga 2 a 1 se ha blackjack.`);
    const row = h('div', 'dock-row');
    row.append(btn('No, grazie', 'ins-no', 'quiet'), btn(`Assicurami per ${fmt(d.cost)}`, 'ins-yes', 'primary'));
    wrap.append(row, timerStrip());
  } else if (d.mode === 'play') {
    say(d.n > 1 ? `Tocca a te, mano ${d.h + 1} di ${d.n}: hai ${d.total}` : `Tocca a te: hai ${d.total}`, 'dock-msg strong');
    const row = h('div', 'actions');
    row.append(btn('Carta', 'hit', 'act hit', { disabled: !d.legal.hit }), btn('Stai', 'stand', 'act stand', { disabled: !d.legal.stand }));
    if (d.rules.double) row.append(btn('Raddoppia', 'double', 'act double', { disabled: !d.legal.double }));
    if (d.rules.split) row.append(btn('Dividi', 'split', 'act split', { disabled: !d.legal.split }));
    if (d.rules.surrender) row.append(btn('Resa', 'surrender', 'act surrender', { disabled: !d.legal.surrender }));
    wrap.append(row, timerStrip());
  } else {
    say(d.text, 'dock-msg' + (d.net > 0 ? ' up' : d.net < 0 ? ' down' : ''));
  }
  return wrap;
}

function timerStrip() {
  const t = h('i', 'dock-timer');
  t.append(h('i'));
  return t;
}

function renderDock(v, me) {
  const dock = $('#dock');
  const d = dockState(v, me);
  const key = JSON.stringify(d);
  if (dock.dataset.key !== key) {
    dock.dataset.key = key;
    dock.textContent = '';
    dock.append(buildDock(d));
  }
  setTimerBar($('.dock-timer > i', dock), timerKey(v), v.timeLeft, v.timerTotal);
}

function lock(ms) {
  S.lockUntil = performance.now() + ms;
}

function doAct(a) {
  if (!S.session) return { ok: false };
  const r = S.session.act(a);
  if (r && !r.ok && r.err) toast(r.err, 'bad');
  return r;
}

let draftTimer = null;
function pushDraft() {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => {
    const me = S.view && S.view.players[S.me.id];
    if (S.view && S.view.phase === 'betting' && me && !me.ready) S.session.act({ t: 'bets', bets: S.draft });
  }, 180);
}

function setDraft(next, record) {
  const v = S.view;
  const me = v.players[S.me.id];
  const err = checkDraftBets(v, me, next);
  if (err) {
    toast(err, 'bad');
    return false;
  }
  S.draft = next;
  if (record) S.history.push(record);
  sfx.chip();
  pushDraft();
  render();
  return true;
}

function onDockClick(e) {
  const b = e.target.closest('[data-act]');
  if (!b || b.disabled) return;
  const v = S.view;
  const me = v && v.players[S.me.id];
  const act = b.dataset.act;
  if (['hit', 'stand', 'double', 'split', 'surrender', 'ins-yes', 'ins-no', 'ready', 'skip', 'start', 'deal', 'rebuy', 'unready'].includes(act)) {
    if (performance.now() < S.lockUntil) return;
    lock(S.session.isHost ? 320 : 900);
  }
  switch (act) {
    case 'chip':
      S.chip = Number(b.dataset.v);
      sfx.click();
      render();
      break;
    case 'bet': {
      const k = b.dataset.spot;
      setDraft({ ...S.draft, [k]: r2(S.draft[k] + S.chip) }, [k, S.chip]);
      break;
    }
    case 'undo': {
      const last = S.history.pop();
      if (!last) break;
      if (last[0] === 'all') S.draft = last[1];
      else S.draft = { ...S.draft, [last[0]]: Math.max(0, r2(S.draft[last[0]] - last[1])) };
      sfx.click();
      pushDraft();
      render();
      break;
    }
    case 'clear':
      S.history.push(['all', S.draft]);
      S.draft = emptyBets();
      sfx.click();
      pushDraft();
      render();
      break;
    case 'repeat': {
      if (!me.lastBets) break;
      const next = emptyBets();
      for (const k of Object.keys(next)) next[k] = k === 'main' || v.settings.side[k] ? me.lastBets[k] || 0 : 0;
      setDraft(next, ['all', S.draft]);
      break;
    }
    case 'x2': {
      const next = {};
      for (const k of Object.keys(S.draft)) next[k] = r2(S.draft[k] * 2);
      setDraft(next, ['all', S.draft]);
      break;
    }
    case 'ready': {
      const err = checkFinalBets(v, me, S.draft);
      if (err) {
        toast(err, 'bad');
        break;
      }
      clearTimeout(draftTimer);
      doAct({ t: 'ready', bets: S.draft });
      break;
    }
    case 'skip':
      clearTimeout(draftTimer);
      doAct({ t: 'ready', bets: emptyBets() });
      break;
    case 'unready':
      S.draft = { ...me.bets };
      S.history = [];
      doAct({ t: 'ready', ready: false });
      break;
    case 'rebuy':
      doAct({ t: 'rebuy' });
      break;
    case 'ins-yes':
      doAct({ t: 'insurance', take: true });
      break;
    case 'ins-no':
      doAct({ t: 'insurance', take: false });
      break;
    case 'hit':
    case 'stand':
    case 'double':
    case 'split':
    case 'surrender':
      doAct({ t: act });
      sfx.click();
      break;
    case 'start':
      doAct({ t: 'start' });
      break;
    case 'deal':
      doAct({ t: 'deal' });
      break;
    case 'invite':
      copyInvite();
      break;
    case 'sit-any': {
      const free = v.seats.indexOf(null);
      if (free >= 0) doAct({ t: 'sit', seat: free });
      break;
    }
  }
}

// ---------- render ----------

function effects(prev, v, me) {
  if (!prev || S.instant) return;
  if (v.turn && v.turn.pid === S.me.id && !(prev.turn && prev.turn.pid === S.me.id && prev.turn.h === v.turn.h)) {
    sfx.turn();
    if (navigator.vibrate && navigator.userActivation && navigator.userActivation.hasBeenActive) navigator.vibrate(60);
  }
  if (v.phase === 'payout' && prev.phase !== 'payout' && me && me.inRound) {
    const bj = me.hands.some((x) => x.result === 'blackjack');
    if (bj) sfx.blackjack();
    else if (me.net > 0) sfx.win();
    else if (me.net < 0) sfx.lose();
    else sfx.push();
    if (bj || me.net >= v.settings.minBet * 10) burst($('#fx'), bj ? 1 : 1.4);
  }
  // side bet pagata subito dopo la distribuzione
  if (me && me.inRound && prev.players[S.me.id]) {
    const before = Object.values(prev.players[S.me.id].side || {}).filter((s) => s.win > 0).length;
    const now = Object.values(me.side || {}).filter((s) => s.win > 0);
    if (now.length > before && v.phase !== 'payout') {
      sfx.win();
      if (now.some((s) => s.mult >= 10)) burst($('#fx'), 1.2);
    }
  }
}

function render() {
  const v = S.view;
  if (!v) return;
  const me = v.players[S.me.id] || null;

  // nuova fase di puntate: si riparte da zero
  const betRound = v.phase === 'betting' ? v.round + JSON.stringify(v.settings) : null;
  if (betRound !== S.betRound) {
    S.betRound = betRound;
    S.draft = me && v.phase === 'betting' && !me.ready ? { ...emptyBets(), ...me.bets } : emptyBets();
    S.history = [];
  }
  if (!v.settings.chips.includes(S.chip)) {
    S.chip = v.settings.chips.find((c) => c >= v.settings.minBet) || v.settings.chips[v.settings.chips.length - 1];
    if (S.chip > v.settings.maxBet) S.chip = v.settings.chips[0];
  }

  renderFeltArt(v);
  $('#room-code').textContent = v.room || '';
  $('#btn-settings').hidden = !S.session.isHost;
  $('#game').dataset.phase = v.phase;

  syncCards($('#dealer-cards'), v.dealer.cards, { instant: S.instant });
  const dt = $('#dealer-total');
  const dLabel = totalLabel(v.dealer.cards, true);
  dt.hidden = !dLabel;
  dt.textContent = dLabel;
  dt.classList.toggle('bust', handValue(v.dealer.cards.filter((c) => c !== '??')).total > 21);
  $('#shoe-count').textContent = v.shoeSize ? `${v.shoeLeft} carte` : '';

  const st = $('#status');
  const text = statusText(v, me);
  if (st.dataset.t !== text) {
    st.dataset.t = text;
    st.textContent = text;
    st.classList.remove('pop');
    void st.offsetWidth;
    st.classList.add('pop');
  }

  $('#seats').classList.toggle('seated', !!me && me.seat >= 0);
  $$('#seats .seat').forEach((el, i) => renderSeat(el, i, v, me));
  renderDock(v, me);
  effects(S.prev, v, me);
  S.prev = v;
  S.instant = false;
}

function onView(view) {
  S.view = view;
  S.viewAt = performance.now();
  if ($('#game').hidden) return;
  render();
}

function onStatus(s) {
  S.status = s;
  const el = $('#conn');
  const host = S.view && S.view.players[S.view.hostId];
  const text =
    s === 'reconnecting'
      ? 'Connessione persa, riprovo…'
      : s === 'host-away'
        ? `${host ? host.name : 'Chi ha creato la stanza'} si è scollegato: la partita riprende quando torna`
        : '';
  el.textContent = text;
  el.hidden = !text;
}

// ---------- invito ----------

function inviteLink() {
  return location.origin + location.pathname + '#' + S.session.link;
}
async function copyInvite() {
  const link = inviteLink();
  try {
    await navigator.clipboard.writeText(link);
    toast('Link copiato: incollalo nella chat con gli amici', 'good');
  } catch {
    window.prompt('Copia questo link e mandalo agli amici', link);
  }
  const cta = $('#invite-cta');
  cta.textContent = 'Link copiato';
  setTimeout(() => (cta.textContent = 'Copia il link invito'), 2200);
}

// ---------- impostazioni ----------

const PRESET_CHIPS = [1, 5, 10, 25, 50, 100, 250, 500, 1000, 5000, 10000, 25000, 100000];
const FELT_NAMES = { smeraldo: 'Smeraldo', notte: 'Blu notte', bordeaux: 'Bordeaux', viola: 'Viola', grafite: 'Grafite' };
const F = { chips: [], felt: 'smeraldo', mode: 'create' };

function drawChipPicker() {
  const box = $('#chip-picker');
  box.textContent = '';
  const all = [...new Set([...PRESET_CHIPS, ...F.chips])].sort((a, b) => a - b);
  for (const v of all) {
    const b = makeChip(v, 'button');
    b.type = 'button';
    b.setAttribute('aria-pressed', String(F.chips.includes(v)));
    b.setAttribute('aria-label', `Chip da ${fmt(v)}`);
    b.classList.toggle('sel', F.chips.includes(v));
    b.addEventListener('click', () => {
      if (F.chips.includes(v)) F.chips = F.chips.filter((x) => x !== v);
      else if (F.chips.length >= 7) return settingsError('Al massimo 7 tagli di chip: togline uno prima di aggiungerne un altro.');
      else F.chips = [...F.chips, v].sort((a, b) => a - b);
      settingsError('');
      drawChipPicker();
    });
    box.append(b);
  }
}
function drawFeltPicker() {
  const box = $('#felt-picker');
  box.textContent = '';
  for (const f of FELTS) {
    const b = h('button', 'felt-sw', FELT_NAMES[f]);
    b.type = 'button';
    b.dataset.felt = f;
    b.setAttribute('aria-pressed', String(F.felt === f));
    b.addEventListener('click', () => {
      F.felt = f;
      drawFeltPicker();
    });
    box.append(b);
  }
}
function settingsError(text) {
  $('#settings-error').textContent = text;
}
function fillSettings(s) {
  const f = $('#settings-form');
  for (const k of ['startChips', 'minBet', 'maxBet', 'sideMax', 'decks', 'bjPayout', 'double', 'maxHands', 'turnTime', 'betTime']) f.elements[k].value = s[k];
  for (const k of ['rebuy', 'hitSoft17', 'split', 'das', 'surrender', 'insurance', 'hideSecond']) f.elements[k].checked = !!s[k];
  for (const k of SIDE_KEYS) f.elements['side.' + k].checked = !!s.side[k];
  F.chips = [...s.chips];
  F.felt = s.felt;
  drawChipPicker();
  drawFeltPicker();
  settingsError('');
}
function readSettings() {
  const f = $('#settings-form');
  const raw = { chips: F.chips, felt: F.felt, side: {} };
  for (const k of ['startChips', 'minBet', 'maxBet', 'sideMax', 'decks', 'maxHands', 'turnTime', 'betTime']) raw[k] = Number(f.elements[k].value);
  for (const k of ['bjPayout', 'double']) raw[k] = f.elements[k].value;
  for (const k of ['rebuy', 'hitSoft17', 'split', 'das', 'surrender', 'insurance', 'hideSecond']) raw[k] = f.elements[k].checked;
  for (const k of SIDE_KEYS) raw.side[k] = f.elements['side.' + k].checked;
  if (!F.chips.length) return { err: 'Scegli almeno un taglio di chip.' };
  if (!(raw.startChips >= 1) || !(raw.minBet >= 1) || !(raw.maxBet >= 1) || !(raw.sideMax >= 1)) return { err: 'Fiches e puntate devono essere numeri da 1 in su.' };
  if (raw.maxBet < raw.minBet) return { err: 'La puntata massima deve essere almeno pari alla minima.' };
  if (raw.startChips < raw.minBet) return { err: 'Le fiches iniziali devono bastare almeno per una puntata minima.' };
  if (Math.min(...F.chips) > raw.maxBet) return { err: 'La chip più piccola supera la puntata massima: aggiungi un taglio più basso.' };
  return { settings: normalizeSettings(raw) };
}
function openSettings(mode) {
  F.mode = mode;
  const creating = mode === 'create';
  $('#settings-title').textContent = creating ? 'Apparecchia il tavolo' : 'Impostazioni del tavolo';
  $('#settings-sub').textContent = creating
    ? 'Scegli con quanto si parte, le chip e le regole. Potrai cambiarle tra una mano e l’altra.'
    : 'Le modifiche valgono dalla prossima mano. Le puntate già sul tavolo vengono tolte.';
  $('#settings-save').textContent = creating ? 'Apri la stanza' : 'Salva le impostazioni';
  fillSettings(creating ? normalizeSettings(store.get('settings') || DEFAULT_SETTINGS) : S.view.settings);
  $('#dlg-settings').showModal();
}

// ---------- regole e classifica ----------

function openRules() {
  const s = S.view.settings;
  const body = $('#rules-body');
  body.textContent = '';
  const list = h('ul', 'rules');
  const add = (t) => list.append(h('li', '', t));
  add(`Si parte con ${fmt(s.startChips)} fiches. Puntata da ${fmt(s.minBet)} a ${fmt(s.maxBet)}.`);
  add(`${s.decks === 1 ? 'Un mazzo' : s.decks + ' mazzi'} nel sabot. Il blackjack paga ${s.bjPayout === '6:5' ? '6 a 5' : '3 a 2'}.`);
  add(s.hitSoft17 ? 'Il banco chiede carta con 17 morbido e sta dal 17 duro in su.' : 'Il banco sta su tutti i 17.');
  add(s.double === 'off' ? 'Il raddoppio non è permesso.' : s.double === 'any' ? 'Puoi raddoppiare con qualsiasi mano di due carte.' : 'Puoi raddoppiare solo con 9, 10 o 11.');
  add(s.split ? `Puoi dividere le coppie fino a ${s.maxHands} mani${s.das ? ' e raddoppiare dopo lo split' : ''}. Gli assi divisi ricevono una sola carta.` : 'Lo split non è permesso.');
  if (s.surrender) add('Resa: con le prime due carte puoi ritirarti e recuperare metà puntata.');
  if (s.insurance) add('Assicurazione: se il banco mostra un asso puoi puntare metà della puntata, pagata 2 a 1 se ha blackjack.');
  if (s.hideSecond) add('Seconda carta coperta: vedi solo la tua. Quelle degli altri si scoprono a fine mano, o subito se sballano.');
  if (s.turnTime) add(`Hai ${s.turnTime} secondi per ogni mossa: scaduto il tempo, stai.`);
  add(s.rebuy ? `Chi resta senza fiches può ricaricarne ${fmt(s.startChips)}.` : 'Niente ricariche: finite le fiches si guarda.');
  body.append(list);
  for (const k of SIDE_KEYS) {
    if (!s.side[k]) continue;
    body.append(h('h3', '', SIDE_NAMES[k]));
    const t = h('table', 'pay');
    for (const [, label, mult] of PAYTABLES[k]) {
      const tr = h('tr');
      tr.append(h('td', '', label), h('td', 'num', `${mult} a 1`));
      t.append(tr);
    }
    body.append(t);
  }
  $('#dlg-rules').showModal();
}

function openBoard() {
  const v = S.view;
  const body = $('#board-body');
  body.textContent = '';
  const rows = Object.values(v.players).sort((a, b) => b.chips - b.bought - (a.chips - a.bought));
  const t = h('table', 'board');
  const head = h('tr');
  head.append(h('th', '', 'Giocatore'), h('th', 'num', 'Fiches'), h('th', 'num', 'Ricevute'), h('th', 'num', 'Risultato'));
  if (S.session.isHost) head.append(h('th', '', ''));
  t.append(head);
  rows.forEach((p, i) => {
    const tr = h('tr', p.id === S.me.id ? 'me' : '');
    const net = r2(p.chips - p.bought);
    tr.append(h('td', '', `${i + 1}. ${p.name}${p.online ? '' : ' (scollegato)'}`), h('td', 'num', fmt(p.chips)), h('td', 'num', fmt(p.bought)), h('td', 'num ' + (net > 0 ? 'up' : net < 0 ? 'down' : ''), net === 0 ? '0' : signed(net)));
    if (S.session.isHost) {
      const td = h('td', 'num');
      if (p.id !== S.me.id) {
        const k = h('button', 'btn quiet small', 'Togli dal tavolo');
        k.type = 'button';
        k.addEventListener('click', () => {
          if (doAct({ t: 'kick', pid: p.id }).ok) openBoard();
        });
        td.append(k);
      }
      tr.append(td);
    }
    t.append(tr);
  });
  body.append(t);
  const foot = $('#board-foot');
  $$('.reset', foot).forEach((x) => x.remove());
  if (S.session.isHost) {
    const b = h('button', 'btn quiet reset', 'Azzera i conti di tutti');
    b.type = 'button';
    b.addEventListener('click', () => {
      if (!confirm(`Tutti ripartono da ${fmt(v.settings.startChips)} fiches. Confermi?`)) return;
      if (doAct({ t: 'reset' }).ok) {
        toast('Conti azzerati', 'good');
        openBoard();
      }
    });
    foot.prepend(b);
  }
  if (!$('#dlg-board').open) $('#dlg-board').showModal();
}

// ---------- ingresso ----------

function enterGame() {
  $('#home').hidden = true;
  $('#game').hidden = false;
  S.instant = true;
  render();
}

function homeNote(text, bad) {
  const n = $('#home-note');
  n.textContent = text;
  n.classList.toggle('bad', !!bad);
}

function waitForView(ms) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    (function poll() {
      if (S.view) return resolve(true);
      if (Date.now() - t0 > ms) return resolve(false);
      setTimeout(poll, 120);
    })();
  });
}

async function createRoom(settings, name) {
  const go = $('#settings-save');
  go.disabled = true;
  settingsError('');
  try {
    const session = new HostSession({ me: S.me, store, onView, onStatus });
    S.session = session;
    await session.create(name, settings);
    store.set('settings', settings);
    history.replaceState(null, '', location.pathname + location.search + '#' + session.link);
    $('#dlg-settings').close();
    enterGame();
  } catch {
    S.session = null;
    settingsError('Non riesco a collegarmi al servizio che fa parlare i giocatori. Controlla la connessione e riprova.');
  } finally {
    go.disabled = false;
  }
}

async function resumeRoom(saved, name) {
  const session = new HostSession({ me: S.me, store, onView, onStatus });
  S.session = session;
  await session.resume(saved, name);
  enterGame();
}

async function joinRoom(room, name) {
  const session = new ClientSession({ me: S.me, room, onView, onStatus });
  S.session = session;
  await session.open(name);
  const found = await waitForView(9000);
  if (!found) {
    session.close();
    S.session = null;
    throw new Error('nostate');
  }
  enterGame();
}

function buildHomeArt() {
  const cards = $('#home-cards');
  cards.append(makeCard('AS'), makeCard('KH'));
  const chips = $('#home-chips');
  [
    [500, 3],
    [100, 5],
    [25, 4],
  ].forEach(([v, n]) => {
    const st = h('span', 'stack');
    for (let i = 0; i < n; i++) {
      const c = makeChip(v);
      c.style.setProperty('--i', i);
      st.append(c);
    }
    chips.append(st);
  });
}

async function boot() {
  buildSeats();
  buildHomeArt();
  if (!globalThis.crypto || !crypto.subtle) {
    homeNote('Questo browser non permette di proteggere la partita. Apri il sito in https con un browser aggiornato.', true);
    $('#home-go').disabled = true;
    return;
  }
  S.me = await loadIdentity(store);
  const room = parseRoom(location.hash);
  const saved = room ? HostSession.saved(store, room.id, S.me.id) : null;
  const name = $('#name');
  name.value = store.get('name') || '';
  const go = $('#home-go');
  if (location.hash.length > 1 && !room) homeNote('Questo link non è valido. Chiedi un nuovo link o crea tu una stanza.', true);
  if (room) {
    go.textContent = saved ? 'Riprendi la tua stanza' : 'Entra al tavolo';
    homeNote(saved ? `La stanza ${room.id} è tua: la partita riprende da dove era rimasta.` : `Ti hanno invitato nella stanza ${room.id}.`);
  }

  $('#home-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const n = name.value.trim();
    if (!n) return name.focus();
    store.set('name', n);
    sfx.click();
    if (!room) return openSettings('create');
    go.disabled = true;
    homeNote('Mi collego al tavolo…');
    try {
      if (saved) await resumeRoom(saved, n);
      else await joinRoom(room, n);
    } catch (err) {
      homeNote(
        err && err.message === 'nostate'
          ? 'Non trovo questa stanza. Forse chi l’ha creata l’ha chiusa: chiedi un nuovo link.'
          : 'Non riesco a collegarmi. Controlla la connessione e riprova.',
        true,
      );
    } finally {
      go.disabled = false;
    }
  });

  $('#settings-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const r = readSettings();
    if (r.err) return settingsError(r.err);
    if (F.mode === 'create') return createRoom(r.settings, name.value.trim());
    const res = doAct({ t: 'settings', settings: r.settings });
    if (res.ok) {
      store.set('settings', r.settings);
      $('#dlg-settings').close();
      toast('Impostazioni aggiornate', 'good');
    } else settingsError(res.err || 'Non posso cambiare le impostazioni adesso.');
  });
  $('#settings-cancel').addEventListener('click', () => $('#dlg-settings').close());
  $('#chip-add').addEventListener('click', () => {
    const inp = $('#chip-custom');
    const v = Math.round(Number(inp.value));
    if (!(v >= 1) || v > 1e9) return settingsError('Scrivi un valore da 1 in su per la nuova chip.');
    if (F.chips.includes(v)) return settingsError('Questa chip è già sul tavolo.');
    if (F.chips.length >= 7) return settingsError('Al massimo 7 tagli di chip: togline uno prima di aggiungerne un altro.');
    F.chips = [...F.chips, v].sort((a, b) => a - b);
    inp.value = '';
    settingsError('');
    drawChipPicker();
  });

  $('#dock').addEventListener('click', onDockClick);
  $('#btn-invite').addEventListener('click', copyInvite);
  $('#btn-rules').addEventListener('click', openRules);
  $('#btn-board').addEventListener('click', openBoard);
  $('#btn-settings').addEventListener('click', () => openSettings('edit'));
  const snd = $('#btn-sound');
  const applySound = (on) => {
    setMuted(!on);
    snd.setAttribute('aria-pressed', String(on));
    snd.textContent = on ? 'Audio sì' : 'Audio no';
  };
  applySound(store.get('sound') !== false);
  snd.addEventListener('click', () => {
    const on = snd.getAttribute('aria-pressed') !== 'true';
    store.set('sound', on);
    applySound(on);
    if (on) sfx.chip();
  });
  $$('[data-close]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close()));
  $$('dialog').forEach((d) =>
    d.addEventListener('click', (e) => {
      if (e.target === d) d.close();
    }),
  );
  addEventListener('hashchange', () => location.reload());
  if (!name.value) name.focus();
}

boot().catch(() => homeNote('Qualcosa è andato storto in avvio. Ricarica la pagina.', true));
