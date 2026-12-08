// Motore di gioco: regole, puntate, side bet e pagamenti.
// Nessuna dipendenza dal browser: gira uguale sull'host e nei test.

export const SEATS = 7;
export const SIDE_KEYS = ['pp', 't3', 'hot3', 'bust'];
export const FELTS = ['smeraldo', 'notte', 'bordeaux', 'viola', 'grafite'];
const RANKS = 'A23456789TJQK';
const SUITS = 'SHDC';

export const DEFAULT_SETTINGS = {
  startChips: 1000,
  minBet: 10,
  maxBet: 500,
  sideMax: 100,
  chips: [5, 25, 100, 500],
  decks: 6,
  hitSoft17: false,
  bjPayout: '3:2',
  double: 'any', // 'any' | '9-11' | 'off'
  das: true,
  split: true,
  maxHands: 4,
  surrender: true,
  insurance: true,
  hideSecond: false,
  side: { pp: true, t3: true, hot3: false, bust: false },
  turnTime: 30,
  betTime: 0,
  rebuy: true,
  felt: 'smeraldo',
};

export const PAYTABLES = {
  pp: [
    ['perfect', 'Coppia perfetta', 25],
    ['colored', 'Coppia dello stesso colore', 12],
    ['mixed', 'Coppia mista', 6],
  ],
  t3: [
    ['suitedTrips', 'Tris dello stesso seme', 100],
    ['straightFlush', 'Scala colore', 40],
    ['trips', 'Tris', 30],
    ['straight', 'Scala', 10],
    ['flush', 'Colore', 5],
  ],
  hot3: [
    ['777', 'Tre sette', 100],
    ['21s', '21 dello stesso seme', 20],
    ['21', '21', 4],
    ['20', '20', 2],
    ['19', '19', 1],
  ],
  bust: [
    ['b8', 'Banco sballa con 8 o più carte', 250],
    ['b7', 'Banco sballa con 7 carte', 100],
    ['b6', 'Banco sballa con 6 carte', 50],
    ['b5', 'Banco sballa con 5 carte', 9],
    ['b4', 'Banco sballa con 4 carte', 2],
    ['b3', 'Banco sballa con 3 carte', 1],
  ],
};

export const SIDE_NAMES = { pp: 'Perfect Pairs', t3: '21+3', hot3: 'Hot 3', bust: 'Bust It', ins: 'Assicurazione' };

const r2 = (n) => Math.round(n * 100) / 100;
const clampNum = (v, def, min, max) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, n));
};

export function normalizeSettings(input = {}) {
  const d = DEFAULT_SETTINGS;
  const s = { ...d, ...(input || {}) };
  const out = {};
  out.startChips = Math.round(clampNum(s.startChips, d.startChips, 1, 1e9));
  out.minBet = Math.round(clampNum(s.minBet, d.minBet, 1, 1e9));
  out.maxBet = Math.round(clampNum(s.maxBet, d.maxBet, out.minBet, 1e9));
  out.sideMax = Math.round(clampNum(s.sideMax, d.sideMax, 1, 1e9));
  let chips = Array.isArray(s.chips) ? s.chips : d.chips;
  chips = [...new Set(chips.map((n) => Math.round(Number(n))).filter((n) => Number.isFinite(n) && n >= 1 && n <= 1e9))];
  chips.sort((a, b) => a - b);
  out.chips = chips.length ? chips.slice(0, 7) : [...d.chips];
  out.decks = [1, 2, 4, 6, 8].includes(Number(s.decks)) ? Number(s.decks) : d.decks;
  out.hitSoft17 = !!s.hitSoft17;
  out.bjPayout = s.bjPayout === '6:5' ? '6:5' : '3:2';
  out.double = ['any', '9-11', 'off'].includes(s.double) ? s.double : d.double;
  out.das = !!s.das;
  out.split = !!s.split;
  out.maxHands = Math.round(clampNum(s.maxHands, d.maxHands, 2, 4));
  out.surrender = !!s.surrender;
  out.insurance = !!s.insurance;
  out.hideSecond = !!s.hideSecond;
  const side = s.side || {};
  out.side = { pp: !!side.pp, t3: !!side.t3, hot3: !!side.hot3, bust: !!side.bust };
  out.turnTime = Math.round(clampNum(s.turnTime, d.turnTime, 0, 180));
  out.betTime = Math.round(clampNum(s.betTime, d.betTime, 0, 180));
  out.rebuy = !!s.rebuy;
  out.felt = FELTS.includes(s.felt) ? s.felt : d.felt;
  return out;
}

// ---------- carte ----------

export function cardPoints(c) {
  const r = c[0];
  if (r === 'A') return 11;
  if (r === 'T' || r === 'J' || r === 'Q' || r === 'K') return 10;
  return Number(r);
}

export function handValue(cards) {
  let total = 0;
  let aces = 0;
  for (const c of cards) {
    if (c === '??') continue;
    total += cardPoints(c);
    if (c[0] === 'A') aces++;
  }
  while (total > 21 && aces > 0) {
    total -= 10;
    aces--;
  }
  return { total, soft: aces > 0 };
}

export const isBlackjack = (cards) => cards.length === 2 && handValue(cards).total === 21;

function cryptoInt(n) {
  const max = Math.floor(0x100000000 / n) * n;
  const buf = new Uint32Array(1);
  let x;
  do {
    globalThis.crypto.getRandomValues(buf);
    x = buf[0];
  } while (x >= max);
  return x % n;
}

export function buildShoe(decks, randInt = cryptoInt) {
  const cards = [];
  for (let d = 0; d < decks; d++) for (const s of SUITS) for (const r of RANKS) cards.push(r + s);
  for (let i = cards.length - 1; i > 0; i--) {
    const j = randInt(i + 1);
    [cards[i], cards[j]] = [cards[j], cards[i]];
  }
  return cards;
}

// ---------- side bet ----------

const isRed = (s) => s === 'H' || s === 'D';

export function evalPerfectPairs(c1, c2) {
  if (c1[0] !== c2[0]) return null;
  if (c1[1] === c2[1]) return { key: 'perfect', mult: 25 };
  if (isRed(c1[1]) === isRed(c2[1])) return { key: 'colored', mult: 12 };
  return { key: 'mixed', mult: 6 };
}

export function eval21p3(c1, c2, d) {
  const cs = [c1, c2, d];
  const flush = cs.every((c) => c[1] === cs[0][1]);
  const trips = cs.every((c) => c[0] === cs[0][0]);
  const idx = cs.map((c) => RANKS.indexOf(c[0])).sort((a, b) => a - b);
  const distinct = idx[0] !== idx[1] && idx[1] !== idx[2];
  const straight = distinct && (idx[2] - idx[0] === 2 || (idx[0] === 0 && idx[1] === 11 && idx[2] === 12));
  if (trips && flush) return { key: 'suitedTrips', mult: 100 };
  if (straight && flush) return { key: 'straightFlush', mult: 40 };
  if (trips) return { key: 'trips', mult: 30 };
  if (straight) return { key: 'straight', mult: 10 };
  if (flush) return { key: 'flush', mult: 5 };
  return null;
}

export function evalHot3(c1, c2, d) {
  const cs = [c1, c2, d];
  if (cs.every((c) => c[0] === '7')) return { key: '777', mult: 100 };
  const total = handValue(cs).total;
  const suited = cs.every((c) => c[1] === cs[0][1]);
  if (total === 21) return suited ? { key: '21s', mult: 20 } : { key: '21', mult: 4 };
  if (total === 20) return { key: '20', mult: 2 };
  if (total === 19) return { key: '19', mult: 1 };
  return null;
}

export function evalBustIt(dealerCards) {
  if (handValue(dealerCards).total <= 21) return null;
  const n = dealerCards.length;
  if (n >= 8) return { key: 'b8', mult: 250 };
  if (n === 7) return { key: 'b7', mult: 100 };
  if (n === 6) return { key: 'b6', mult: 50 };
  if (n === 5) return { key: 'b5', mult: 9 };
  if (n === 4) return { key: 'b4', mult: 2 };
  return { key: 'b3', mult: 1 };
}

export function sideLabel(side, key) {
  const row = (PAYTABLES[side] || []).find((r) => r[0] === key);
  return row ? row[1] : '';
}

// ---------- stato ----------

export const emptyBets = () => ({ main: 0, pp: 0, t3: 0, hot3: 0, bust: 0 });
export const betsTotal = (b) => r2((b.main || 0) + (b.pp || 0) + (b.t3 || 0) + (b.hot3 || 0) + (b.bust || 0));

export function createGame(settings, hostId) {
  return {
    v: 1,
    settings: normalizeSettings(settings),
    phase: 'lobby',
    round: 0,
    hostId,
    seats: Array(SEATS).fill(null),
    players: {},
    shoe: [],
    shoeSize: 0,
    shuffled: false,
    dealer: { cards: [], hidden: false },
    turn: null,
    deadline: null,
    timerTotal: 0,
    pending: [],
  };
}

function cleanName(name) {
  const n = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 16);
  return n || 'Giocatore';
}

function seatedOrder(state) {
  return state.seats.filter((id) => id && state.players[id]).map((id) => state.players[id]);
}

function participants(state) {
  return seatedOrder(state).filter((p) => p.inRound);
}

const inHandPhase = (state) => ['dealing', 'insurance', 'playing', 'dealer'].includes(state.phase);

function sanitizeBets(state, raw) {
  const out = emptyBets();
  if (!raw || typeof raw !== 'object') return out;
  for (const k of Object.keys(out)) {
    const n = Number(raw[k]);
    out[k] = Number.isFinite(n) && n > 0 ? r2(n) : 0;
  }
  for (const k of SIDE_KEYS) if (!state.settings.side[k]) out[k] = 0;
  return out;
}

// Controllo morbido mentre si appoggiano le chip (il minimo si verifica solo su "Pronto").
export function checkDraftBets(state, p, bets) {
  const s = state.settings;
  if (bets.main > s.maxBet) return `Puntata massima ${s.maxBet}`;
  for (const k of SIDE_KEYS) if (bets[k] > s.sideMax) return `Massimo ${s.sideMax} sulle side bet`;
  if (betsTotal(bets) > p.chips) return 'Non hai abbastanza fiches';
  return null;
}

export function checkFinalBets(state, p, bets) {
  const err = checkDraftBets(state, p, bets);
  if (err) return err;
  const sides = SIDE_KEYS.reduce((t, k) => t + bets[k], 0);
  if (bets.main === 0) return sides > 0 ? 'Le side bet richiedono la puntata principale' : null;
  if (bets.main < state.settings.minBet) return `Puntata minima ${state.settings.minBet}`;
  return null;
}

function draw(state) {
  if (!state.shoe.length) {
    state.shoe = buildShoe(state.settings.decks);
    state.shoeSize = state.shoe.length;
    state.shuffled = true;
  }
  return state.shoe.pop();
}

function removeNow(state, pid) {
  const p = state.players[pid];
  if (!p) return;
  if (p.seat >= 0 && state.seats[p.seat] === pid) state.seats[p.seat] = null;
  delete state.players[pid];
}

function resetForBetting(state) {
  for (const p of Object.values(state.players)) {
    if (p.leaving) {
      removeNow(state, p.id);
      continue;
    }
    p.inRound = false;
    p.hands = [];
    p.bets = emptyBets();
    p.ready = false;
    p.insurance = null;
    p.side = {};
    p.net = null;
  }
  state.dealer = { cards: [], hidden: false };
  state.turn = null;
  state.deadline = null;
  state.timerTotal = 0;
  state.pending = [];
  state.shuffled = false;
  state.phase = 'betting';
}

function setDeadline(state, now, seconds) {
  if (seconds > 0) {
    state.deadline = now + seconds * 1000;
    state.timerTotal = seconds * 1000;
  } else {
    state.deadline = null;
    state.timerTotal = 0;
  }
}

function startRound(state, now, bettors) {
  const s = state.settings;
  const seated = seatedOrder(state).length;
  const reserve = Math.max(Math.floor(s.decks * 52 * 0.25), 12 + 6 * seated);
  state.shuffled = false;
  if (state.shoe.length < reserve || state.shoeSize !== s.decks * 52) {
    state.shoe = buildShoe(s.decks);
    state.shoeSize = state.shoe.length;
    state.shuffled = true;
  }
  state.round++;
  const ids = new Set(bettors.map((p) => p.id));
  for (const p of Object.values(state.players)) {
    p.hands = [];
    p.insurance = null;
    p.side = {};
    p.net = null;
    p.inRound = ids.has(p.id);
    if (!p.inRound) {
      p.bets = emptyBets();
      p.ready = false;
      continue;
    }
    p.chipsBefore = p.chips;
    p.chips = r2(p.chips - betsTotal(p.bets));
    p.lastBets = { ...p.bets };
    p.hands = [{ cards: [], bet: p.bets.main, done: false }];
  }
  state.dealer = { cards: [], hidden: false };
  state.turn = null;
  state.deadline = null;
  state.timerTotal = 0;
  state.phase = 'dealing';
  const order = participants(state);
  const q = [];
  order.forEach((p, i) => q.push({ op: 'card', pid: p.id, h: 0, d: i === 0 ? 700 : 330 }));
  q.push({ op: 'cardD', d: 330 });
  order.forEach((p) => q.push({ op: 'card', pid: p.id, h: 0, d: 330 }));
  q.push({ op: 'cardD', hidden: true, d: 330 });
  q.push({ op: 'afterDeal', d: 450 });
  state.pending = q;
}

function checkAutoStart(state, now) {
  if (state.phase !== 'betting') return;
  const s = state.settings;
  const seated = seatedOrder(state).filter((p) => p.online && !p.leaving);
  const bettors = seated.filter((p) => p.ready && p.bets.main > 0);
  if (!bettors.length) {
    state.deadline = null;
    state.timerTotal = 0;
    return;
  }
  if (seated.every((p) => p.ready || p.chips < s.minBet)) {
    startRound(state, now, bettors);
    return;
  }
  if (s.betTime > 0 && !state.deadline) setDeadline(state, now, s.betTime);
}

function payWin(p, bet, mult) {
  p.chips = r2(p.chips + bet * (mult + 1));
}

function afterDeal(state, now) {
  const up = state.dealer.cards[0];
  for (const p of participants(state)) {
    const [c1, c2] = p.hands[0].cards;
    const evals = { pp: () => evalPerfectPairs(c1, c2), t3: () => eval21p3(c1, c2, up), hot3: () => evalHot3(c1, c2, up) };
    for (const k of ['pp', 't3', 'hot3']) {
      const bet = p.bets[k];
      if (!bet) continue;
      const hit = evals[k]();
      if (hit) {
        payWin(p, bet, hit.mult);
        p.side[k] = { bet, key: hit.key, mult: hit.mult, win: r2(bet * hit.mult) };
      } else {
        p.side[k] = { bet, key: null, mult: 0, win: -bet };
      }
    }
    if (isBlackjack(p.hands[0].cards)) {
      p.hands[0].bj = true;
      p.hands[0].done = true;
    }
  }
  if (up[0] === 'A' && state.settings.insurance) {
    let asked = 0;
    for (const p of participants(state)) {
      if (p.chips >= p.hands[0].bet / 2) {
        p.insurance = null;
        asked++;
      } else {
        p.insurance = 0;
      }
    }
    if (asked) {
      state.phase = 'insurance';
      setDeadline(state, now, state.settings.turnTime ? Math.min(state.settings.turnTime, 20) : 0);
      return;
    }
  }
  if (cardPoints(up) >= 10) state.pending.push({ op: 'peek', d: 800 });
  else state.pending.push({ op: 'nextTurn', d: 300 });
}

function resolveInsuranceIfDone(state) {
  if (state.phase !== 'insurance') return;
  if (participants(state).some((p) => p.insurance === null)) return;
  state.deadline = null;
  state.timerTotal = 0;
  state.phase = 'dealing';
  state.pending.push({ op: 'peek', d: 800 });
}

function nextTurn(state, now) {
  state.turn = null;
  state.deadline = null;
  state.timerTotal = 0;
  for (const p of participants(state)) {
    for (let h = 0; h < p.hands.length; h++) {
      const hand = p.hands[h];
      if (hand.done) continue;
      if (hand.cards.length < 2) {
        state.phase = 'playing';
        state.pending.push({ op: 'card', pid: p.id, h, d: 380 }, { op: 'nextTurn', d: 320 });
        return;
      }
      if (hand.splitAces || handValue(hand.cards).total === 21) {
        hand.done = true;
        continue;
      }
      state.phase = 'playing';
      state.turn = { pid: p.id, h };
      setDeadline(state, now, state.settings.turnTime);
      return;
    }
  }
  state.phase = 'dealer';
  state.pending.push({ op: 'reveal', d: 650 });
}

function dealerMustDraw(state) {
  const v = handValue(state.dealer.cards);
  return v.total < 17 || (v.total === 17 && v.soft && state.settings.hitSoft17);
}

function settle(state) {
  const dealer = state.dealer.cards;
  const dv = handValue(dealer).total;
  const dBJ = isBlackjack(dealer);
  const dBust = dv > 21;
  const bjMult = state.settings.bjPayout === '6:5' ? 1.2 : 1.5;
  for (const p of participants(state)) {
    for (const hand of p.hands) {
      const pv = handValue(hand.cards).total;
      let ret = 0;
      let result;
      if (hand.surrendered) {
        ret = hand.bet / 2;
        result = 'surrender';
      } else if (hand.bust) {
        result = 'bust';
      } else if (hand.bj) {
        if (dBJ) {
          ret = hand.bet;
          result = 'push';
        } else {
          ret = hand.bet * (1 + bjMult);
          result = 'blackjack';
        }
      } else if (dBJ) {
        result = 'lose';
      } else if (dBust || pv > dv) {
        ret = hand.bet * 2;
        result = 'win';
      } else if (pv === dv) {
        ret = hand.bet;
        result = 'push';
      } else {
        result = 'lose';
      }
      hand.result = result;
      hand.win = r2(ret - hand.bet);
      hand.done = true;
      p.chips = r2(p.chips + ret);
    }
    if (p.insurance > 0) {
      if (dBJ) payWin(p, p.insurance, 2);
      p.side.ins = { bet: p.insurance, key: dBJ ? 'ins' : null, mult: dBJ ? 2 : 0, win: dBJ ? r2(p.insurance * 2) : -p.insurance };
    }
    if (p.bets.bust > 0) {
      const hit = evalBustIt(dealer);
      if (hit) {
        payWin(p, p.bets.bust, hit.mult);
        p.side.bust = { bet: p.bets.bust, key: hit.key, mult: hit.mult, win: r2(p.bets.bust * hit.mult) };
      } else {
        p.side.bust = { bet: p.bets.bust, key: null, mult: 0, win: -p.bets.bust };
      }
    }
    p.net = r2(p.chips - p.chipsBefore);
  }
  state.turn = null;
  state.deadline = null;
  state.timerTotal = 0;
  state.phase = 'payout';
  const n = participants(state).length;
  state.pending.push({ op: 'newRound', d: 4500 + 350 * n });
}

// Esegue il prossimo passo automatico (una carta, il banco che pesca, i pagamenti…).
export function runPending(state, now = Date.now()) {
  const op = state.pending.shift();
  if (!op) return;
  switch (op.op) {
    case 'card': {
      const p = state.players[op.pid];
      const hand = p && p.hands[op.h];
      if (hand) hand.cards.push(draw(state));
      break;
    }
    case 'cardD':
      state.dealer.cards.push(draw(state));
      if (op.hidden) state.dealer.hidden = true;
      break;
    case 'afterDeal':
      afterDeal(state, now);
      break;
    case 'peek':
      if (isBlackjack(state.dealer.cards)) {
        state.dealer.hidden = false;
        state.phase = 'dealer';
        state.pending.push({ op: 'settle', d: 1100 });
      } else {
        state.pending.push({ op: 'nextTurn', d: 300 });
      }
      break;
    case 'nextTurn':
      nextTurn(state, now);
      break;
    case 'reveal': {
      state.dealer.hidden = false;
      const ps = participants(state);
      const live = ps.some((p) => p.hands.some((h) => !h.bust && !h.surrendered && !h.bj));
      const bustBets = ps.some((p) => p.bets.bust > 0);
      state.pending.push(live || bustBets ? { op: 'dealerDraw', d: 950 } : { op: 'settle', d: 900 });
      break;
    }
    case 'dealerDraw':
      if (dealerMustDraw(state)) {
        state.dealer.cards.push(draw(state));
        state.pending.push({ op: 'dealerDraw', d: 950 });
      } else {
        state.pending.push({ op: 'settle', d: 700 });
      }
      break;
    case 'settle':
      settle(state);
      break;
    case 'newRound':
      resetForBetting(state);
      break;
  }
}

export function legalActions(state, pid) {
  const none = { hit: false, stand: false, double: false, split: false, surrender: false };
  if (state.phase !== 'playing' || !state.turn || state.turn.pid !== pid) return none;
  const p = state.players[pid];
  const hand = p && p.hands[state.turn.h];
  if (!hand || hand.done || hand.cards.length < 2) return none;
  const s = state.settings;
  const two = hand.cards.length === 2;
  const total = handValue(hand.cards).total;
  const canPay = p.chips >= hand.bet;
  return {
    hit: true,
    stand: true,
    double:
      two && canPay && !hand.splitAces && s.double !== 'off' && (s.double === 'any' || (total >= 9 && total <= 11)) && (!hand.fromSplit || s.das),
    split:
      s.split && two && canPay && !hand.splitAces && p.hands.length < s.maxHands && cardPoints(hand.cards[0]) === cardPoints(hand.cards[1]),
    surrender: s.surrender && two && !hand.fromSplit && p.hands.length === 1,
  };
}

function endHand(state, d) {
  state.turn = null;
  state.deadline = null;
  state.timerTotal = 0;
  state.pending.push({ op: 'nextTurn', d });
}

function play(state, pid, type, now) {
  const legal = legalActions(state, pid);
  if (!legal[type]) return { ok: false, err: 'Mossa non disponibile' };
  const p = state.players[pid];
  const h = state.turn.h;
  const hand = p.hands[h];
  if (type === 'hit') {
    hand.cards.push(draw(state));
    const total = handValue(hand.cards).total;
    if (total > 21) {
      hand.bust = true;
      hand.done = true;
      endHand(state, 900);
    } else if (total === 21) {
      hand.done = true;
      endHand(state, 700);
    } else {
      setDeadline(state, now, state.settings.turnTime);
    }
  } else if (type === 'stand') {
    hand.done = true;
    endHand(state, 350);
  } else if (type === 'double') {
    p.chips = r2(p.chips - hand.bet);
    hand.bet = r2(hand.bet * 2);
    hand.doubled = true;
    hand.cards.push(draw(state));
    if (handValue(hand.cards).total > 21) hand.bust = true;
    hand.done = true;
    endHand(state, 900);
  } else if (type === 'split') {
    const [c1, c2] = hand.cards;
    const aces = c1[0] === 'A';
    p.chips = r2(p.chips - hand.bet);
    hand.cards = [c1];
    hand.fromSplit = true;
    const other = { cards: [c2], bet: hand.bet, done: false, fromSplit: true };
    if (aces) {
      hand.splitAces = true;
      other.splitAces = true;
    }
    p.hands.splice(h + 1, 0, other);
    endHand(state, 450);
  } else if (type === 'surrender') {
    hand.surrendered = true;
    hand.done = true;
    endHand(state, 500);
  }
  return { ok: true };
}

function leave(state, pid) {
  const p = state.players[pid];
  if (!p) return;
  if (p.inRound && inHandPhase(state)) {
    p.leaving = true;
    p.online = false;
  } else {
    removeNow(state, pid);
  }
}

// Applica una mossa di un giocatore (o un comando dell'host).
export function applyAction(state, pid, a, now = Date.now()) {
  const fail = (err) => ({ ok: false, err });
  if (!a || typeof a.t !== 'string') return fail('Azione non valida');
  const isHost = pid === state.hostId;
  let p = state.players[pid];

  if (a.t === 'join') {
    if (!p) {
      p = state.players[pid] = {
        id: pid,
        name: cleanName(a.name),
        chips: state.settings.startChips,
        bought: state.settings.startChips,
        seat: -1,
        online: true,
        bets: emptyBets(),
        ready: false,
        lastBets: null,
        inRound: false,
        hands: [],
        insurance: null,
        side: {},
        net: null,
      };
      // i primi arrivati si siedono al centro del tavolo
      const free = [3, 2, 4, 1, 5, 0, 6].find((i) => state.seats[i] === null);
      if (free !== undefined) {
        state.seats[free] = pid;
        p.seat = free;
      }
    } else {
      if (a.name) p.name = cleanName(a.name);
      p.online = true;
      p.leaving = false;
    }
    return { ok: true };
  }
  if (!p) return fail('Non sei al tavolo');

  switch (a.t) {
    case 'sit': {
      const seat = Number(a.seat);
      if (!Number.isInteger(seat) || seat < 0 || seat >= SEATS) return fail('Posto non valido');
      if (state.seats[seat]) return fail('Posto occupato');
      if (p.inRound && inHandPhase(state)) return fail('Aspetta la fine della mano');
      if (p.seat >= 0) state.seats[p.seat] = null;
      state.seats[seat] = pid;
      p.seat = seat;
      return { ok: true };
    }
    case 'leave':
      leave(state, pid);
      checkAutoStart(state, now);
      return { ok: true };
    case 'bets': {
      if (state.phase !== 'betting' || p.seat < 0) return fail('Puntate chiuse');
      if (p.ready) return fail('Hai già confermato');
      const bets = sanitizeBets(state, a.bets);
      const err = checkDraftBets(state, p, bets);
      if (err) return fail(err);
      p.bets = bets;
      return { ok: true };
    }
    case 'ready': {
      if (state.phase !== 'betting' || p.seat < 0) return fail('Puntate chiuse');
      if (a.ready === false) {
        p.ready = false;
        checkAutoStart(state, now);
        return { ok: true };
      }
      const bets = a.bets ? sanitizeBets(state, a.bets) : p.bets;
      const err = checkFinalBets(state, p, bets);
      if (err) return fail(err);
      p.bets = bets;
      p.ready = true;
      checkAutoStart(state, now);
      return { ok: true };
    }
    case 'rebuy': {
      if (!state.settings.rebuy) return fail('Ricarica disattivata');
      if (p.inRound && inHandPhase(state)) return fail('Aspetta la fine della mano');
      if (p.chips >= state.settings.minBet) return fail('Hai ancora fiches');
      p.chips = r2(p.chips + state.settings.startChips);
      p.bought = r2(p.bought + state.settings.startChips);
      return { ok: true };
    }
    case 'insurance': {
      if (state.phase !== 'insurance' || !p.inRound || p.insurance !== null) return fail('Assicurazione non disponibile');
      if (a.take) {
        const cost = r2(p.hands[0].bet / 2);
        if (p.chips < cost) return fail('Non hai abbastanza fiches');
        p.chips = r2(p.chips - cost);
        p.insurance = cost;
      } else {
        p.insurance = 0;
      }
      resolveInsuranceIfDone(state);
      return { ok: true };
    }
    case 'hit':
    case 'stand':
    case 'double':
    case 'split':
    case 'surrender':
      return play(state, pid, a.t, now);
  }

  if (!isHost) return fail('Solo chi ha creato la stanza può farlo');
  switch (a.t) {
    case 'start':
      if (state.phase !== 'lobby') return fail('Partita già iniziata');
      resetForBetting(state);
      return { ok: true };
    case 'settings': {
      if (state.phase !== 'lobby' && state.phase !== 'betting') return fail('Cambia le impostazioni tra una mano e l’altra');
      state.settings = normalizeSettings(a.settings);
      if (state.phase === 'betting') resetForBetting(state);
      return { ok: true };
    }
    case 'deal': {
      if (state.phase !== 'betting') return fail('Non ora');
      const bettors = seatedOrder(state).filter(
        (q) => q.online && !q.leaving && q.bets.main > 0 && !checkFinalBets(state, q, q.bets),
      );
      if (!bettors.length) return fail('Nessuno ha puntato');
      startRound(state, now, bettors);
      return { ok: true };
    }
    case 'kick':
      if (a.pid === state.hostId || !state.players[a.pid]) return fail('Giocatore non trovato');
      leave(state, a.pid);
      checkAutoStart(state, now);
      return { ok: true };
    case 'reset':
      if (state.phase !== 'lobby' && state.phase !== 'betting') return fail('Aspetta la fine della mano');
      for (const q of Object.values(state.players)) {
        q.chips = state.settings.startChips;
        q.bought = state.settings.startChips;
        q.lastBets = null;
      }
      if (state.phase === 'betting') resetForBetting(state);
      return { ok: true };
  }
  return fail('Azione sconosciuta');
}

export function setOnline(state, pid, online) {
  const p = state.players[pid];
  if (!p || p.online === online) return false;
  if (online && p.leaving) return false;
  p.online = online;
  return true;
}

// Scadenza del timer: chi non decide sta, chi non risponde all'assicurazione la rifiuta.
export function onTimeout(state, now = Date.now()) {
  if (!state.deadline || now < state.deadline) return false;
  if (state.phase === 'betting') {
    const bettors = seatedOrder(state).filter((p) => p.online && !p.leaving && p.ready && p.bets.main > 0);
    state.deadline = null;
    state.timerTotal = 0;
    if (bettors.length) startRound(state, now, bettors);
  } else if (state.phase === 'insurance') {
    for (const p of participants(state)) if (p.insurance === null) p.insurance = 0;
    resolveInsuranceIfDone(state);
  } else if (state.phase === 'playing' && state.turn) {
    play(state, state.turn.pid, 'stand', now);
  } else {
    state.deadline = null;
  }
  return true;
}

// Chi è scollegato non blocca il tavolo.
export function skipOffline(state, now = Date.now()) {
  if (state.phase === 'insurance') {
    for (const p of participants(state)) if (p.insurance === null && !p.online) p.insurance = 0;
    resolveInsuranceIfDone(state);
  } else if (state.phase === 'playing' && state.turn) {
    const p = state.players[state.turn.pid];
    if (p && !p.online) play(state, p.id, 'stand', now);
  } else if (state.phase === 'betting') {
    checkAutoStart(state, now);
  }
}

// Con "seconda carta coperta" gli altri non vedono la tua seconda carta finché la
// mano non finisce o non sballi. Nascondiamo anche ciò che la tradirebbe: il
// blackjack e le side bet già pagate (con le relative fiches).
const HIDDEN_SIDES = ['pp', 't3', 'hot3'];
function maskedForOthers(p) {
  const hands = p.hands.map((hand) => {
    if (hand.bust || hand.cards.length < 2) return hand;
    const { bj, ...rest } = hand;
    return { ...rest, cards: hand.cards.map((c, i) => (i === 1 ? '??' : c)) };
  });
  const side = {};
  let chips = p.chips;
  for (const [k, s] of Object.entries(p.side || {})) {
    if (!HIDDEN_SIDES.includes(k)) side[k] = s;
    else if (s.win > 0) chips = r2(chips - s.bet - s.win);
  }
  return { hands, side, chips };
}

// Quello che vede un giocatore: niente sabot e niente carta coperta del banco.
// Senza "viewer" è la vista comune, uguale per tutti.
export function publicView(state, now = Date.now(), viewer = null) {
  const players = {};
  const masking = state.settings.hideSecond && inHandPhase(state);
  for (const p of Object.values(state.players)) {
    const shown = masking && p.inRound && p.id !== viewer ? maskedForOthers(p) : p;
    players[p.id] = {
      id: p.id,
      name: p.name,
      chips: shown.chips,
      bought: p.bought,
      seat: p.seat,
      online: p.online,
      bets: p.bets,
      ready: p.ready,
      lastBets: p.lastBets,
      inRound: p.inRound,
      hands: shown.hands,
      insurance: p.insurance,
      side: shown.side,
      net: p.net,
    };
  }
  const cards = state.dealer.cards.map((c, i) => (state.dealer.hidden && i === 1 ? '??' : c));
  return {
    v: state.v,
    settings: state.settings,
    phase: state.phase,
    round: state.round,
    hostId: state.hostId,
    seats: state.seats,
    players,
    dealer: { cards, hidden: state.dealer.hidden },
    turn: state.turn,
    timeLeft: state.deadline ? Math.max(0, state.deadline - now) : null,
    timerTotal: state.timerTotal,
    shoeLeft: state.shoe.length,
    shoeSize: state.shoeSize,
    shuffled: state.shuffled,
  };
}
