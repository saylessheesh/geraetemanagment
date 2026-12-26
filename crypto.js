'use strict';
/* Verschlüsselung der veröffentlichten Daten: PBKDF2-SHA-256 (600.000 Runden) + AES-256-GCM.
   Wird von der App (index.html) und der öffentlichen Ansicht (view.html) gemeinsam genutzt. */
const PubCrypto = (() => {
  const ITER = 600000;
  const enc = new TextEncoder();
  const dec = new TextDecoder();

  function b64(u8) {
    let s = '';
    for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(s);
  }
  const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  const randomB64 = n => b64(crypto.getRandomValues(new Uint8Array(n)));

  async function deriveKey(password, saltB64, iterations = ITER) {
    const base = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', hash: 'SHA-256', salt: unb64(saltB64), iterations },
      base, { name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
  }
  async function exportKey(key) { return b64(new Uint8Array(await crypto.subtle.exportKey('raw', key))); }
  function importKey(rawB64) { return crypto.subtle.importKey('raw', unb64(rawB64), { name: 'AES-GCM' }, true, ['decrypt']); }

  async function encrypt(obj, key, saltB64, iterations = ITER) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(obj)));
    return {
      app: 'geraeteapp', kind: 'public-encrypted', version: 2,
      kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations, salt: saltB64 },
      cipher: { name: 'AES-GCM', iv: b64(iv) },
      data: b64(new Uint8Array(ct)),
    };
  }
  // Wirft einen Fehler, wenn der Schlüssel (also das Passwort) falsch ist.
  async function decrypt(payload, key) {
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(payload.cipher.iv) }, key, unb64(payload.data));
    return JSON.parse(dec.decode(pt));
  }
  const isEncrypted = p => !!p && p.kind === 'public-encrypted' && !!p.kdf && !!p.cipher && typeof p.data === 'string';

  return { ITER, deriveKey, exportKey, importKey, encrypt, decrypt, isEncrypted, randomB64 };
})();
