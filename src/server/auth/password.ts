import crypto from "node:crypto";

export const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 } as const;
const SALT_BYTES = 16;
const KEY_BYTES = 64;
const DUMMY_SALT = Buffer.alloc(SALT_BYTES, 0x5a);
const DUMMY_HASH = Buffer.alloc(KEY_BYTES, 0xa5);

export interface PasswordHash {
  alg: "scrypt-v1";
  N: 16384;
  r: 8;
  p: 1;
  salt: string;
  hash: string;
}

function scryptAsync(
  password: string,
  salt: Buffer,
  params: { N: number; r: number; p: number },
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, KEY_BYTES, params, (error, derivedKey) => {
      if (error) reject(error);
      else resolve(derivedKey);
    });
  });
}

function constantTimeEqual(a: Buffer, b: Buffer): boolean {
  if (a.length !== b.length) {
    crypto.timingSafeEqual(a, a);
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

/** Hashes a password with scrypt (N=16384, r=8, p=1) and a random 16-byte salt. */
export async function hashPassword(password: string): Promise<PasswordHash> {
  const salt = crypto.randomBytes(SALT_BYTES);
  const derived = await scryptAsync(password, salt, SCRYPT_PARAMS);
  return {
    alg: "scrypt-v1",
    ...SCRYPT_PARAMS,
    salt: salt.toString("base64"),
    hash: derived.toString("base64"),
  };
}

/** Verifies a password against a stored scrypt-v1 hash in constant time. */
export async function verifyPassword(password: string, stored: PasswordHash): Promise<boolean> {
  const salt = Buffer.from(stored.salt, "base64");
  const expected = Buffer.from(stored.hash, "base64");
  const derived = await scryptAsync(password, salt, { N: stored.N, r: stored.r, p: stored.p });
  return constantTimeEqual(derived, expected);
}

/** Runs a dummy scrypt computation so unknown usernames take the same time as wrong passwords. */
export async function verifyDummyPassword(password: string): Promise<void> {
  const derived = await scryptAsync(password, DUMMY_SALT, SCRYPT_PARAMS);
  constantTimeEqual(derived, DUMMY_HASH);
}
