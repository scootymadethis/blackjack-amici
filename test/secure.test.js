import test from 'node:test';
import assert from 'node:assert/strict';
import * as sec from '../js/secure.js';

test('la chiave nel link si comprime e si ricostruisce', async () => {
  for (let i = 0; i < 20; i++) {
    const p = await sec.newPlayerKeys();
    const raw = sec.b64u.dec(p.pub);
    assert.equal(raw.length, sec.PUB_LEN);
    assert.deepEqual(sec.decompress(sec.compress(raw)), raw);
  }
  assert.throws(() => sec.decompress(new Uint8Array(33)));
});

test('host e giocatore ricavano la stessa chiave privata; gli altri no', async () => {
  const host = await sec.hostSide(await sec.newHostKeys());
  assert.equal(host.linkKey.length, 44);
  const anna = await sec.newPlayerKeys();
  const bruno = await sec.newPlayerKeys();
  const annaSide = await sec.clientSide(anna, host.linkKey);
  const brunoSide = await sec.clientSide(bruno, host.linkKey);

  // mossa di Anna verso l'host
  const packet = await sec.seal(annaSide.pairKey, { t: 'hit', n: 5 });
  const hostAnna = await host.pairKey(sec.b64u.dec(anna.pub));
  assert.deepEqual(await sec.open(hostAnna, packet), { t: 'hit', n: 5 });

  // Bruno non può leggere la vista personale di Anna né fingersi lei
  const view = await sec.seal(hostAnna, { hands: ['AS', 'KD'] });
  await assert.rejects(sec.open(brunoSide.pairKey, view));
  const fake = await sec.seal(brunoSide.pairKey, { t: 'stand', n: 6 });
  await assert.rejects(sec.open(hostAnna, fake));
  assert.deepEqual(await sec.open(annaSide.pairKey, view), { hands: ['AS', 'KD'] });

  // l'identità è legata alla chiave
  assert.equal(await sec.playerId(sec.b64u.dec(anna.pub)), anna.id);
  assert.notEqual(anna.id, bruno.id);
  assert.match(anna.id, /^[a-f0-9]{32}$/);
});

test('lo stato del tavolo porta la firma dell’host', async () => {
  const jwk = await sec.newHostKeys();
  const host = await sec.hostSide(jwk);
  const anna = await sec.clientSide(await sec.newPlayerKeys(), host.linkKey);
  const body = await sec.seal(host.roomKey, { seq: 1, phase: 'betting' });
  const sig = await host.sign(body);
  assert.equal(sig.length, sec.SIG_LEN);
  assert.equal(await anna.verify(sig, body), true);
  assert.deepEqual(await sec.open(anna.roomKey, body), { seq: 1, phase: 'betting' });

  // un invitato conosce la chiave di stanza ma non può firmare al posto dell'host
  const forged = await sec.seal(anna.roomKey, { seq: 2, phase: 'payout' });
  assert.equal(await anna.verify(sig, forged), false);
  const other = await sec.hostSide(await sec.newHostKeys());
  assert.equal(await anna.verify(await other.sign(forged), forged), false);

  // un messaggio alterato non si apre
  body[body.length - 1] ^= 1;
  assert.equal(await anna.verify(sig, body), false);
  await assert.rejects(sec.open(anna.roomKey, body));

  // chi non ha il link non ha la chiave di stanza
  const stranger = await sec.clientSide(await sec.newPlayerKeys(), other.linkKey);
  const again = await sec.seal(host.roomKey, { seq: 3 });
  await assert.rejects(sec.open(stranger.roomKey, again));

  // l'host che ricarica la pagina ritrova le stesse chiavi
  const resumed = await sec.hostSide(JSON.parse(JSON.stringify(jwk)));
  assert.equal(resumed.linkKey, host.linkKey);
  assert.equal(await anna.verify(await resumed.sign(again), again), true);
});
