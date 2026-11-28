import 'server-only';

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export function encryptSecret(secret: string, key: Buffer, context: string): string {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from(context));
  const ciphertext = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return [nonce, cipher.getAuthTag(), ciphertext].map((part) => part.toString('base64url')).join('.');
}

export function decryptSecret(encrypted: string, key: Buffer, context: string): string {
  const parts = encrypted.split('.');
  if (parts.length !== 3 || parts.some((part) => !/^[A-Za-z0-9_-]+$/.test(part))) throw new Error('INVALID_SECRET');
  const [nonce, tag, ciphertext] = parts.map((part) => Buffer.from(part, 'base64url'));
  if (nonce.length !== 12 || tag.length !== 16) throw new Error('INVALID_SECRET');
  const decipher = createDecipheriv('aes-256-gcm', key, nonce);
  decipher.setAuthTag(tag);
  decipher.setAAD(Buffer.from(context));
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}
