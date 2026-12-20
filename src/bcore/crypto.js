// Bcore/1 cryptography + strict canonical JSON.
//
// Transport is NaCl box (X25519 + HSalsa20 + XSalsa20-Poly1305) from
// tweetnacl. Responses are signed with Ed25519 and carry a fresh random
// secretbox key (`sk`) for the inner payload. Both layers are authenticated;
// the native client also requires byte-for-byte canonical JSON.

import nacl from 'tweetnacl';

export const BCORE_PROTOCOL = 1;
export const BCORE_SILENT_EXIT_SECONDS = 30;

export function utf8(value) {
  return new TextEncoder().encode(String(value));
}

export function fromUtf8(bytes) {
  return new TextDecoder().decode(bytes);
}

export function randomBytes(length) {
  return crypto.getRandomValues(new Uint8Array(length));
}

export function randomHex(bytes = 16) {
  return [...randomBytes(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function b64encode(bytes) {
  const raw = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = '';
  for (let i = 0; i < raw.length; i++) binary += String.fromCharCode(raw[i]);
  return btoa(binary);
}

export function b64decodeStrict(value) {
  const text = String(value ?? '');
  if (text.length % 4 !== 0) throw new Error('BAD_BASE64_LENGTH');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text)) throw new Error('BAD_BASE64_ALPHABET');
  if (text.length === 0) return new Uint8Array(0);
  const padding = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0;
  if (padding && text.slice(0, -padding).includes('=')) throw new Error('BAD_BASE64_PADDING');
  let binary;
  try {
    binary = atob(text);
  } catch {
    throw new Error('BAD_BASE64');
  }
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  if (b64encode(out) !== text) throw new Error('NON_CANONICAL_BASE64');
  return out;
}

export function b64DecodedLength(text) {
  return b64decodeStrict(text).length;
}

function quote(value) {
  let out = '"';
  for (const ch of String(value)) {
    const cp = ch.codePointAt(0);
    if (ch === '"') out += '\\"';
    else if (ch === '\\') out += '\\\\';
    else if (ch === '\b') out += '\\b';
    else if (ch === '\f') out += '\\f';
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\t') out += '\\t';
    else if (cp < 0x20) out += '\\u' + cp.toString(16).padStart(4, '0');
    else out += ch;
  }
  return out + '"';
}

function primitive(value) {
  if (typeof value === 'string') return quote(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value);
  throw new Error('UNSUPPORTED_JSON_VALUE');
}

export function canonicalBcore(object) {
  if (!object || typeof object !== 'object' || Array.isArray(object)) {
    throw new Error('JSON_OBJECT_REQUIRED');
  }
  const keys = Object.keys(object).sort();
  return '{' + keys.map((key) => quote(key) + ':' + primitive(object[key])).join(',') + '}';
}

// Parse an object while rejecting every deviation from the canonical byte
// format: whitespace, unsorted keys, duplicate keys, escapes that could be
// shortened, non-integer numbers, nested values and trailing bytes.
export function parseBcoreCanonical(raw) {
  const text = String(raw ?? '');
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error('BAD_JSON');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('JSON_OBJECT_REQUIRED');
  }
  for (const item of Object.values(value)) {
    if (typeof item === 'string' || typeof item === 'boolean') continue;
    if (typeof item === 'number' && Number.isSafeInteger(item)) continue;
    throw new Error('UNSUPPORTED_JSON_VALUE');
  }
  const canonical = canonicalBcore(value);
  if (canonical !== text) throw new Error('NON_CANONICAL_JSON');
  return value;
}

export function canonicalEnvelope({ cipher, ephemeral, nonce, signature }) {
  return canonicalBcore({
    c: b64encode(cipher),
    e: b64encode(ephemeral),
    n: b64encode(nonce),
    s: b64encode(signature),
    v: BCORE_PROTOCOL,
  });
}

export function signedHeader({ cipher, ephemeral, nonce }) {
  return canonicalBcore({
    c: b64encode(cipher),
    e: b64encode(ephemeral),
    n: b64encode(nonce),
    v: BCORE_PROTOCOL,
  });
}

export function sealSecretBox(plain, nonce, key) {
  return nacl.secretbox(utf8(plain), nonce, key);
}

export function openSecretBox(cipher, nonce, key) {
  const opened = nacl.secretbox.open(cipher, nonce, key);
  if (!opened) throw new Error('SECRETBOX_OPEN_FAILED');
  return fromUtf8(opened);
}

export function sealBox(plain, nonce, publicKey, secretKey) {
  return nacl.box(utf8(plain), nonce, publicKey, secretKey);
}

export function openBox(cipher, nonce, publicKey, secretKey) {
  const opened = nacl.box.open(cipher, nonce, publicKey, secretKey);
  if (!opened) throw new Error('BOX_OPEN_FAILED');
  return fromUtf8(opened);
}

export function signResponse(header, signingSecretKey) {
  return nacl.sign.detached(utf8(header), signingSecretKey);
}

export function verifyResponse(header, signature, signingPublicKey) {
  try {
    return nacl.sign.detached.verify(utf8(header), signature, signingPublicKey);
  } catch {
    return false;
  }
}

export async function sha256Hex(bytes) {
  const raw = bytes instanceof Uint8Array ? bytes : utf8(bytes);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', raw));
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function keyHint(key) {
  const text = String(key ?? '');
  if (text.length <= 8) return text;
  return text.slice(0, 4) + '…' + text.slice(-4);
}

export function nowS() {
  return Math.floor(Date.now() / 1000);
}
