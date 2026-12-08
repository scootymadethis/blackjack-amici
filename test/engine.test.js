import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createGame,
  applyAction,
  runPending,
  publicView,
  legalActions,
  handValue,
  isBlackjack,
  buildShoe,
  evalPerfectPairs,
  eval21p3,
  evalHot3,
  evalBustIt,
  normalizeSettings,
  onTimeout,
  setOnline,
  skipOffline,
} from '../js/engine.js';

const NOW = 1_000_000;

function table(n, settings = {}) {
  const g = createGame({ startChips: 1000, minBet: 10, maxBet: 500, betTime: 0, ...settings }, 'p1');
  // p1 nel posto 0, p2 nel posto 1…: così l'ordine dei turni segue i nomi
  for (let i = 1; i <= n; i++) {
    assert.ok(applyAction(g, 'p' + i, { t: 'join', name: 'P' + i }, NOW).ok);
    if (g.players['p' + i].seat !== i - 1) assert.ok(applyAction(g, 'p' + i, { t: 'sit', seat: i - 1 }, NOW).ok);
  }
  assert.ok(applyAction(g, 'p1', { t: 'start' }, NOW).ok);
  return g;
}
// Le carte elencate escono in quest'ordine dal sabot.
function rig(g, cards) {
  g.shoe = [...buildShoe(g.settings.decks), ...cards.split(' ').reverse()];
  g.shoeSize = g.settings.decks * 52;
}
function run(g) {
  let guard = 0;
  while (g.pending.length && g.phase !== 'payout') {
    runPending(g, NOW);
    assert.ok(++guard < 500, 'loop');
  }
}
function finish(g) {
  let guard = 0;
  while (g.pending.length) {
    runPending(g, NOW);
    assert.ok(++guard < 500, 'loop');
  }
}
const act = (g, pid, a) => {
  const r = applyAction(g, pid, a, NOW);
  assert.ok(r.ok, `${pid} ${a.t}: ${r.err}`);
};
const bet = (g, pid, bets) => act(g, pid, { t: 'ready', bets: { main: 0, pp: 0, t3: 0, hot3: 0, bust: 0, ...bets } });

test('valore delle mani', () => {
  assert.deepEqual(handValue(['AS', '6D']), { total: 17, soft: true });
  assert.deepEqual(handValue(['AS', '6D', 'TC']), { total: 17, soft: false });
  assert.deepEqual(handValue(['AS', 'AD', '9C']), { total: 21, soft: true });
  assert.deepEqual(handValue(['KS', 'QD', '5C']), { total: 25, soft: false });
  assert.equal(isBlackjack(['AS', 'KD']), true);
  assert.equal(isBlackjack(['7S', '7D', '7C']), false);
});

test('side bet: tabelle dei pagamenti', () => {
  assert.equal(evalPerfectPairs('8H', '8H').mult, 25);
  assert.equal(evalPerfectPairs('8H', '8D').mult, 12);
  assert.equal(evalPerfectPairs('8H', '8S').mult, 6);
  assert.equal(evalPerfectPairs('8H', '9H'), null);
  assert.equal(evalPerfectPairs('KH', 'QH'), null);

  assert.equal(eval21p3('7H', '7H', '7H').mult, 100);
  assert.equal(eval21p3('5S', '6S', '7S').mult, 40);
  assert.equal(eval21p3('7H', '7S', '7D').mult, 30);
  assert.equal(eval21p3('QS', 'KD', 'AH').mult, 10);
  assert.equal(eval21p3('AS', '2D', '3H').mult, 10);
  assert.equal(eval21p3('2S', '9S', 'KS').mult, 5);
  assert.equal(eval21p3('KS', 'AD', '2H'), null);
  assert.equal(eval21p3('7S', '7D', '8H'), null);

  assert.equal(evalHot3('7S', '7D', '7H').mult, 100);
  assert.equal(evalHot3('AS', '4S', '6S').mult, 20);
  assert.equal(evalHot3('AS', 'KD', 'QH').mult, 4);
  assert.equal(evalHot3('TS', '4D', '6H').mult, 2);
  assert.equal(evalHot3('TS', '4D', '5H').mult, 1);
  assert.equal(evalHot3('TS', 'KD', '5H'), null);

  assert.equal(evalBustIt(['TS', '6D', 'KH']).mult, 1);
  assert.equal(evalBustIt(['6S', '6D', '2H', 'KH']).mult, 2);
  assert.equal(evalBustIt(['2S', '3D', '4H', '5C', 'TS']).mult, 9);
  assert.equal(evalBustIt(['TS', '7D']), null);
});

test('mano semplice: vincita, pari e sconfitta', () => {
  const g = table(3);
  // p1: T+9=19, p2: T+8=18, p3: T+7=17 ; banco 9 + 9 = 18
  rig(g, 'TS TD TH 9C 9S 8D 7H 9D');
  bet(g, 'p1', { main: 100 });
  bet(g, 'p2', { main: 50 });
  bet(g, 'p3', { main: 20 });
  assert.equal(g.phase, 'dealing');
  run(g);
  assert.deepEqual(g.turn, { pid: 'p1', h: 0 });
  act(g, 'p1', { t: 'stand' });
  run(g);
  act(g, 'p2', { t: 'stand' });
  run(g);
  act(g, 'p3', { t: 'stand' });
  run(g);
  assert.equal(g.phase, 'payout');
  assert.equal(g.players.p1.chips, 1100);
  assert.equal(g.players.p2.chips, 1000);
  assert.equal(g.players.p3.chips, 980);
  assert.equal(g.players.p1.hands[0].result, 'win');
  assert.equal(g.players.p2.hands[0].result, 'push');
  assert.equal(g.players.p3.hands[0].result, 'lose');
  assert.equal(g.players.p1.net, 100);
  finish(g);
  assert.equal(g.phase, 'betting');
  assert.equal(g.players.p1.hands.length, 0);
});

test('blackjack paga 3:2 oppure 6:5', () => {
  let g = table(1);
  rig(g, 'AS 9C KD 8D');
  bet(g, 'p1', { main: 100 });
  run(g);
  assert.equal(g.players.p1.hands[0].result, 'blackjack');
  assert.equal(g.players.p1.chips, 1150);

  g = table(1, { bjPayout: '6:5' });
  rig(g, 'AS 9C KD 8D');
  bet(g, 'p1', { main: 100 });
  run(g);
  assert.equal(g.players.p1.chips, 1120);
});

test('assicurazione: paga 2:1 se il banco ha blackjack', () => {
  const g = table(2);
  // p1 20, p2 blackjack, banco A + K
  rig(g, 'TS AH AC TD KH KS');
  bet(g, 'p1', { main: 100 });
  bet(g, 'p2', { main: 100 });
  run(g);
  assert.equal(g.phase, 'insurance');
  assert.equal(publicView(g, NOW).dealer.cards[1], '??');
  act(g, 'p1', { t: 'insurance', take: true });
  assert.equal(g.players.p1.chips, 850);
  act(g, 'p2', { t: 'insurance', take: false });
  run(g);
  assert.equal(g.phase, 'payout');
  assert.equal(g.players.p1.chips, 1000); // perde 100, vince 100 dall'assicurazione
  assert.equal(g.players.p2.chips, 1000); // blackjack contro blackjack: pari
  assert.equal(g.players.p2.hands[0].result, 'push');
});

test('assicurazione persa e mano continuata', () => {
  const g = table(1);
  rig(g, 'TS AC 9D 7H');
  bet(g, 'p1', { main: 100 });
  run(g);
  act(g, 'p1', { t: 'insurance', take: true });
  run(g);
  assert.equal(g.phase, 'playing');
  act(g, 'p1', { t: 'stand' });
  run(g);
  // banco A+7 = 18 morbido, sta. 19 batte 18: +100, assicurazione -50
  assert.equal(g.players.p1.chips, 1050);
});

test('raddoppio e sballo', () => {
  const g = table(1);
  rig(g, '6S 5C 5D TH KD 9S');
  bet(g, 'p1', { main: 100 });
  run(g);
  assert.equal(legalActions(g, 'p1').double, true);
  act(g, 'p1', { t: 'double' });
  assert.equal(g.players.p1.chips, 800);
  run(g);
  // 6+5+K = 21 contro banco 5+T+9 = 24 sballato
  assert.equal(g.players.p1.chips, 1200);
});

test('split, raddoppio dopo lo split e assi divisi', () => {
  let g = table(1);
  // 8 8 contro 6; prima mano 8+3 raddoppia con T = 21; seconda 8+T sta; banco 6+T+9 sballa
  rig(g, '8S 6C 8D TH 3D TS TC 9H');
  bet(g, 'p1', { main: 100 });
  run(g);
  assert.equal(legalActions(g, 'p1').split, true);
  assert.equal(legalActions(g, 'p1').surrender, true);
  act(g, 'p1', { t: 'split' });
  run(g);
  assert.equal(g.players.p1.hands.length, 2);
  assert.deepEqual(g.players.p1.hands[0].cards, ['8S', '3D']);
  assert.equal(legalActions(g, 'p1').surrender, false);
  act(g, 'p1', { t: 'double' });
  run(g);
  assert.deepEqual(g.turn, { pid: 'p1', h: 1 });
  assert.deepEqual(g.players.p1.hands[1].cards, ['8D', 'TC']);
  act(g, 'p1', { t: 'stand' });
  run(g);
  assert.equal(g.players.p1.chips, 1300);

  g = table(1);
  // A A contro 9: ogni asso riceve una sola carta, 21 non è blackjack
  rig(g, 'AS 9C AD 8H KD 5S');
  bet(g, 'p1', { main: 100 });
  run(g);
  act(g, 'p1', { t: 'split' });
  run(g);
  assert.equal(g.phase, 'payout');
  assert.deepEqual(g.players.p1.hands.map((h) => h.result), ['win', 'lose']);
  assert.equal(g.players.p1.chips, 1000);
});

test('resa restituisce metà puntata', () => {
  const g = table(1);
  rig(g, 'TS 9C 6D TH');
  bet(g, 'p1', { main: 100 });
  run(g);
  act(g, 'p1', { t: 'surrender' });
  run(g);
  assert.equal(g.players.p1.chips, 950);
  assert.equal(g.dealer.cards.length, 2, 'il banco non pesca se nessuno è in gioco');
});

test('17 morbido: il banco sta o chiede secondo le impostazioni', () => {
  let g = table(1);
  rig(g, 'TS AC 8D 6H 5S');
  bet(g, 'p1', { main: 100 });
  run(g);
  act(g, 'p1', { t: 'insurance', take: false });
  run(g);
  act(g, 'p1', { t: 'stand' });
  run(g);
  assert.equal(g.dealer.cards.length, 2);
  assert.equal(g.players.p1.chips, 1100);

  g = table(1, { hitSoft17: true, insurance: false });
  rig(g, 'TS AC 8D 6H 4S');
  bet(g, 'p1', { main: 100 });
  run(g);
  act(g, 'p1', { t: 'stand' });
  run(g);
  assert.equal(g.dealer.cards.length, 3);
  assert.equal(g.players.p1.chips, 900); // banco 21
});

test('side bet pagate insieme alla mano', () => {
  const g = table(1, { side: { pp: true, t3: true, hot3: true, bust: true } });
  // 7H 7D contro 7S: coppia dello stesso colore 12:1, tris 30:1, tre sette 100:1
  // poi il banco 7+5+T sballa con 3 carte: bust it 1:1
  rig(g, '7H 7S 7D 5C TC');
  bet(g, 'p1', { main: 10, pp: 10, t3: 10, hot3: 10, bust: 10 });
  assert.equal(g.players.p1.chips, 950);
  run(g);
  assert.equal(g.players.p1.side.pp.win, 120);
  assert.equal(g.players.p1.side.t3.win, 300);
  assert.equal(g.players.p1.side.hot3.win, 1000);
  act(g, 'p1', { t: 'stand' });
  run(g);
  assert.equal(g.players.p1.side.bust.win, 10);
  assert.equal(g.players.p1.chips, 1000 + 120 + 300 + 1000 + 10 + 10);
  assert.equal(g.players.p1.net, 1440);
});

test('bust it fa pescare il banco anche se tutti hanno sballato', () => {
  const g = table(1, { side: { pp: false, t3: false, hot3: false, bust: true } });
  rig(g, 'TS 6C 6D TH KD 9S');
  bet(g, 'p1', { main: 10, bust: 10 });
  run(g);
  act(g, 'p1', { t: 'hit' });
  run(g);
  assert.equal(g.players.p1.hands[0].result, 'bust');
  assert.equal(g.dealer.cards.length, 3);
  assert.equal(g.players.p1.chips, 1000 - 10 + 10);
});

test('puntate: limiti, side bet disattivate e partenza quando tutti sono pronti', () => {
  const g = table(2, { side: { pp: true, t3: false, hot3: false, bust: false } });
  assert.equal(applyAction(g, 'p1', { t: 'ready', bets: { main: 5 } }, NOW).ok, false);
  assert.equal(applyAction(g, 'p1', { t: 'ready', bets: { main: 600 } }, NOW).ok, false);
  assert.equal(applyAction(g, 'p1', { t: 'ready', bets: { main: 0, pp: 10 } }, NOW).ok, false);
  assert.equal(applyAction(g, 'p1', { t: 'ready', bets: { main: 500, pp: 200 } }, NOW).ok, false);
  act(g, 'p1', { t: 'ready', bets: { main: 100, pp: 10, t3: 50 } });
  assert.equal(g.players.p1.bets.t3, 0, 'side bet disattivata ignorata');
  assert.equal(g.phase, 'betting', 'aspetta p2');
  act(g, 'p2', { t: 'ready', bets: { main: 0 } }); // salta il round
  assert.equal(g.phase, 'dealing');
  assert.equal(g.players.p2.inRound, false);
  assert.equal(g.players.p1.chips, 890);
});

test('timer puntate e comando dell’host', () => {
  let g = table(2, { betTime: 20 });
  act(g, 'p1', { t: 'ready', bets: { main: 100 } });
  assert.equal(g.deadline, NOW + 20000);
  assert.equal(onTimeout(g, NOW + 19000), false);
  assert.equal(onTimeout(g, NOW + 20000), true);
  assert.equal(g.phase, 'dealing');

  g = table(2);
  act(g, 'p2', { t: 'bets', bets: { main: 50 } });
  assert.equal(applyAction(g, 'p2', { t: 'deal' }, NOW).ok, false, 'solo l’host');
  act(g, 'p1', { t: 'deal' });
  assert.equal(g.players.p2.inRound, true);
  assert.equal(g.players.p1.inRound, false);
});

test('chi si scollega non blocca il tavolo', () => {
  const g = table(2);
  rig(g, 'TS TD 9C 6S 6D 8H');
  bet(g, 'p1', { main: 10 });
  bet(g, 'p2', { main: 10 });
  run(g);
  assert.deepEqual(g.turn, { pid: 'p1', h: 0 });
  setOnline(g, 'p1', false);
  skipOffline(g, NOW);
  run(g);
  assert.deepEqual(g.turn, { pid: 'p2', h: 0 });
  // timer del turno: sta in automatico
  assert.equal(onTimeout(g, NOW + 30000), true);
  run(g);
  assert.equal(g.phase, 'payout');
});

test('la vista pubblica non contiene sabot né carta coperta', () => {
  const g = table(1);
  rig(g, 'TS 9C 6D KH');
  bet(g, 'p1', { main: 10 });
  run(g);
  const v = publicView(g, NOW);
  assert.equal(v.shoe, undefined);
  assert.equal(v.pending, undefined);
  assert.deepEqual(v.dealer.cards, ['9C', '??']);
  assert.ok(!JSON.stringify(v).includes('KH'));
});

test('ricarica e impostazioni', () => {
  const g = table(1, { startChips: 100, minBet: 100, maxBet: 100 });
  rig(g, 'TS TC 6D TH');
  bet(g, 'p1', { main: 100 });
  run(g);
  act(g, 'p1', { t: 'stand' });
  finish(g);
  assert.equal(g.players.p1.chips, 0);
  act(g, 'p1', { t: 'rebuy' });
  assert.equal(g.players.p1.chips, 100);
  assert.equal(g.players.p1.bought, 200);
  assert.equal(applyAction(g, 'p1', { t: 'rebuy' }, NOW).ok, false);

  const s = normalizeSettings({ chips: [100, 5, 5, -1, 'x', 25], minBet: 50, maxBet: 10, decks: 3, felt: 'boh' });
  assert.deepEqual(s.chips, [5, 25, 100]);
  assert.equal(s.maxBet, 50);
  assert.equal(s.decks, 6);
  assert.equal(s.felt, 'smeraldo');
});

test('mille mani casuali: nessun blocco e conti sempre coerenti', () => {
  const g = table(5, { decks: 2, side: { pp: true, t3: true, hot3: true, bust: true }, startChips: 5000, hitSoft17: true });
  let seed = 42;
  const rnd = (n) => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed % n;
  };
  let played = 0;
  for (let round = 0; round < 1000; round++) {
    assert.equal(g.phase, 'betting');
    for (const p of Object.values(g.players)) if (p.chips < g.settings.minBet) act(g, p.id, { t: 'rebuy' });
    for (const p of Object.values(g.players)) {
      if (p.chips < 60) {
        {
          act(g, p.id, { t: 'ready', bets: { main: p.chips >= 10 ? 10 : 0 } });
          continue;
        }
      }
      bet(g, p.id, { main: 10 + rnd(3) * 10, pp: rnd(2) * 5, t3: rnd(2) * 5, hot3: rnd(2) * 5, bust: rnd(2) * 5 });
    }
    if (g.phase === 'betting') continue; // tutti hanno saltato
    let guard = 0;
    while (g.phase !== 'payout') {
      assert.ok(++guard < 2000, 'mano bloccata in fase ' + g.phase);
      if (g.pending.length) {
        runPending(g, NOW);
        continue;
      }
      if (g.phase === 'insurance') {
        for (const p of Object.values(g.players)) if (p.inRound && p.insurance === null) act(g, p.id, { t: 'insurance', take: rnd(2) === 1 });
        continue;
      }
      assert.equal(g.phase, 'playing');
      const legal = legalActions(g, g.turn.pid);
      const options = Object.keys(legal).filter((k) => legal[k]);
      assert.ok(options.length >= 2);
      act(g, g.turn.pid, { t: options[rnd(options.length)] });
    }
    for (const p of Object.values(g.players)) {
      assert.ok(Number.isFinite(p.chips) && p.chips >= 0, 'fiches non valide: ' + p.chips);
      if (!p.inRound) continue;
      const hands = p.hands.reduce((t, h) => t + h.win, 0);
      const sides = Object.values(p.side).reduce((t, s) => t + s.win, 0);
      assert.equal(p.net, Math.round((hands + sides) * 100) / 100, 'netto diverso dalla somma dei risultati');
      assert.ok(p.hands.length <= g.settings.maxHands);
    }
    played++;
    finish(g);
  }
  assert.ok(played > 900);
});

test('seconda carta coperta: la vedi solo tu, fino a fine mano o allo sballo', () => {
  const g = table(2, { hideSecond: true, side: { pp: true, t3: false, hot3: false, bust: false } });
  // p1: 8H 8D (coppia stesso colore, PP 12:1) ; p2: T 6 ; banco 9 + 9
  rig(g, '8H TS 9C 8D 6S 9D KH');
  bet(g, 'p1', { main: 10, pp: 10 });
  bet(g, 'p2', { main: 10 });
  run(g);
  assert.equal(g.players.p1.chips, 1000 - 20 + 130);

  const common = publicView(g, NOW);
  assert.deepEqual(common.players.p1.hands[0].cards, ['8H', '??']);
  assert.deepEqual(common.players.p2.hands[0].cards, ['TS', '??']);
  assert.equal(common.players.p1.side.pp, undefined, 'la side bet vinta tradirebbe la carta');
  assert.equal(common.players.p1.chips, 980, 'e anche le fiches incassate');
  assert.ok(!JSON.stringify(common).includes('8D') && !JSON.stringify(common).includes('6S'));

  const mine = publicView(g, NOW, 'p1');
  assert.deepEqual(mine.players.p1.hands[0].cards, ['8H', '8D']);
  assert.equal(mine.players.p1.side.pp.win, 120);
  assert.equal(mine.players.p1.chips, 1110);
  assert.deepEqual(mine.players.p2.hands[0].cards, ['TS', '??']);
  assert.equal(legalActions(mine, 'p1').split, true);

  act(g, 'p1', { t: 'stand' });
  run(g);
  act(g, 'p2', { t: 'hit' }); // T + 6 + K = 26
  assert.deepEqual(publicView(g, NOW).players.p2.hands[0].cards, ['TS', '6S', 'KH'], 'chi sballa scopre tutto');
  assert.deepEqual(publicView(g, NOW).players.p1.hands[0].cards, ['8H', '??']);
  run(g);
  assert.equal(g.phase, 'payout');
  const end = publicView(g, NOW);
  assert.deepEqual(end.players.p1.hands[0].cards, ['8H', '8D']);
  assert.equal(end.players.p1.side.pp.win, 120);
  assert.equal(end.players.p1.chips, g.players.p1.chips);

  // senza l'impostazione tutto resta scoperto
  const open = table(1);
  rig(open, 'AS 9C KD 8D');
  bet(open, 'p1', { main: 10 });
  runPending(open, NOW);
  runPending(open, NOW);
  runPending(open, NOW);
  assert.deepEqual(publicView(open, NOW).players.p1.hands[0].cards, ['AS', 'KD']);
});
