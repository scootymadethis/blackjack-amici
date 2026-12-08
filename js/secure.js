// Protezione dei messaggi che passano dal relay pubblico.
//
// - Il link invito contiene la chiave pubblica dell'host (mai inviata al relay):
//   chi non ha il link non può leggere né scrivere nulla.
// - Lo stato del tavolo è cifrato con una chiave di stanza e firmato dall'host:
//   nemmeno un invitato può falsificarlo.
// - Ogni giocatore ha una sua coppia di chiavi: le sue mosse e la sua vista
//   personale (le carte coperte) sono cifrate solo tra lui e l'host.

const subtle = globalThis.crypto.subtle;
const te = new TextEncoder();
const td = new TextDecoder();
const ECDH = { name: 'ECDH', namedCurve: 'P-256' };
const ECDSA = { name: 'ECDSA', namedCurve: 'P-256' };
const SIGN = { name: 'ECDSA', hash: 'SHA-256' };
export const SIG_LEN = 64;
export const PUB_LEN = 65;

export const b64u = {
  enc(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  },
  dec(str) {
    const s = atob(String(str).replace(/-/g, '+').replace(/_/g, '/'));
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  },
};

export function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

async function sha256(bytes) {
  return new Uint8Array(await subtle.digest('SHA-256', bytes));
}

async function aesKey(label, material) {
  const raw = await sha256(concat(te.encode(label), material));
  return subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

// Cifra un oggetto: 12 byte di nonce casuale + testo cifrato autenticato.
export async function seal(key, obj) {
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, key, te.encode(JSON.stringify(obj))));
  return concat(iv, ct);
}

// Decifra; lancia un errore se il messaggio è stato alterato o non è per noi.
export async function open(key, bytes) {
  const pt = await subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(0, 12) }, key, bytes.subarray(12));
  return JSON.parse(td.decode(pt));
}

// ---------- punto della curva in forma compatta (per un link più corto) ----------

const P = 2n ** 256n - 2n ** 224n + 2n ** 192n + 2n ** 96n - 1n;
const B = 0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604bn;
const toBig = (bytes) => BigInt('0x' + [...bytes].map((b) => b.toString(16).padStart(2, '0')).join(''));
function fromBig(n) {
  const hex = n.toString(16).padStart(64, '0');
  return Uint8Array.from(hex.match(/../g), (h) => parseInt(h, 16));
}
function modpow(base, exp, mod) {
  let r = 1n;
  let b = base % mod;
  let e = exp;
  while (e > 0n) {
    if (e & 1n) r = (r * b) % mod;
    b = (b * b) % mod;
    e >>= 1n;
  }
  return r;
}
export function compress(raw) {
  return concat(Uint8Array.of(2 + (raw[64] & 1)), raw.subarray(1, 33));
}
export function decompress(c) {
  if (c.length !== 33 || (c[0] !== 2 && c[0] !== 3)) throw new Error('chiave non valida');
  const x = toBig(c.subarray(1));
  const rhs = (((x * x) % P) * x + P * 3n - 3n * x + B) % P;
  let y = modpow(rhs, (P + 1n) / 4n, P);
  if ((y * y) % P !== rhs) throw new Error('chiave non valida');
  if (Number(y & 1n) !== (c[0] & 1)) y = P - y;
  return concat(Uint8Array.of(4), c.subarray(1), fromBig(y));
}

// ---------- giocatore ----------

export async function playerId(pubRaw) {
  const h = await sha256(pubRaw);
  return [...h.subarray(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function newPlayerKeys() {
  const kp = await subtle.generateKey(ECDH, true, ['deriveBits']);
  const jwk = await subtle.exportKey('jwk', kp.privateKey);
  const pub = new Uint8Array(await subtle.exportKey('raw', kp.publicKey));
  return { jwk, pub: b64u.enc(pub), id: await playerId(pub) };
}

const privJwk = (jwk, ops) => ({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d, key_ops: ops, ext: true });

// Lato giocatore: verifica la firma dell'host e parla in privato con lui.
export async function clientSide(player, hostLinkKey) {
  const hostRaw = decompress(b64u.dec(hostLinkKey));
  const verifyKey = await subtle.importKey('raw', hostRaw, ECDSA, false, ['verify']);
  const hostDh = await subtle.importKey('raw', hostRaw, ECDH, false, []);
  const mine = await subtle.importKey('jwk', privJwk(player.jwk, ['deriveBits']), ECDH, false, ['deriveBits']);
  const bits = new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: hostDh }, mine, 256));
  return {
    pub: b64u.dec(player.pub),
    pairKey: await aesKey('bj-pair', bits),
    roomKey: await aesKey('bj-room', hostRaw),
    verify: (sig, body) => subtle.verify(SIGN, verifyKey, sig, body),
  };
}

// ---------- host ----------

export async function newHostKeys() {
  const kp = await subtle.generateKey(ECDSA, true, ['sign', 'verify']);
  return subtle.exportKey('jwk', kp.privateKey);
}

// Lato host: firma lo stato e ricava la chiave privata di ogni giocatore.
export async function hostSide(jwk) {
  const raw = concat(Uint8Array.of(4), b64u.dec(jwk.x), b64u.dec(jwk.y));
  const signKey = await subtle.importKey('jwk', privJwk(jwk, ['sign']), ECDSA, false, ['sign']);
  const dh = await subtle.importKey('jwk', privJwk(jwk, ['deriveBits']), ECDH, false, ['deriveBits']);
  return {
    linkKey: b64u.enc(compress(raw)),
    roomKey: await aesKey('bj-room', raw),
    sign: async (body) => new Uint8Array(await subtle.sign(SIGN, signKey, body)),
    async pairKey(playerPubRaw) {
      const pub = await subtle.importKey('raw', playerPubRaw, ECDH, false, []);
      const bits = new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: pub }, dh, 256));
      return aesKey('bj-pair', bits);
    },
  };
}
