// The parts of filebox's js/core/zip.js that the ALZ and EGG readers need.
// Changed for Dotori: inflateRaw uses node:zlib.
import { inflateRaw as inflate } from 'node:zlib';
import { CRC_TABLE } from './bytes.js';

export class ZipError extends Error {}
export class PasswordError extends ZipError {}

const crcByte = (c, b) => (CRC_TABLE[(c ^ b) & 0xFF] ^ (c >>> 8)) >>> 0;
export class ZipCryptoKeys {
  constructor(password) {
    this.k0 = 0x12345678; this.k1 = 0x23456789; this.k2 = 0x34567890;
    for (const b of new TextEncoder().encode(password)) this.update(b);
  }
  update(b) {
    this.k0 = crcByte(this.k0, b);
    this.k1 = (Math.imul((this.k1 + (this.k0 & 0xFF)) >>> 0, 134775813) + 1) >>> 0;
    this.k2 = crcByte(this.k2, this.k1 >>> 24);
  }
  stream() { const t = (this.k2 | 2) & 0xFFFF; return (Math.imul(t, t ^ 1) >>> 8) & 0xFF; }
  decrypt(buf) {
    const out = new Uint8Array(buf.length);
    for (let i = 0; i < buf.length; i++) { const c = buf[i] ^ this.stream(); this.update(c); out[i] = c; }
    return out;
  }
  encrypt(buf) {
    const out = new Uint8Array(buf.length);
    for (let i = 0; i < buf.length; i++) { const k = this.stream(); this.update(buf[i]); out[i] = buf[i] ^ k; }
    return out;
  }
}

export function inflateRaw(bytes, limit) {
  return new Promise((resolve, reject) => {
    // One byte more, so that data larger than stated is noticed instead of cut off.
    inflate(bytes, { maxOutputLength: limit + 1 }, (err, out) => (err ? reject(new ZipError('압축 데이터가 손상됐어요.')) : resolve(new Uint8Array(out.buffer, out.byteOffset, out.length))));
  });
}
