import { createHash, createPublicKey, verify } from 'node:crypto';

// These two must stay byte-for-byte what a parley node computes
// (src/crypto.ts in the open repo), or nothing it sends will check out.
const LETTERS = 'abcdefghijklmnopqrstuvwxyz';

export function addressOf(publicKey: string): string {
  const digest = createHash('sha256').update(Buffer.from(publicKey, 'base64url')).digest();
  let n = digest.readBigUInt64BE(0);
  let out = '';
  for (let i = 0; i < 9; i++) {
    out = LETTERS[Number(n % 26n)] + out;
    n /= 26n;
  }
  return `${out.slice(0, 3)}-${out.slice(3, 6)}-${out.slice(6)}`;
}

export function verifyText(publicKey: string, text: string, sig: string): boolean {
  try {
    const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: publicKey }, format: 'jwk' });
    return verify(null, Buffer.from(text), key, Buffer.from(sig, 'base64url'));
  } catch {
    return false;
  }
}

export const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
