import crypto from 'crypto';

/**
 * 비밀번호는 scrypt 로 해시한다(Node 내장, 추가 패키지 없음).
 * 저장 형식: scrypt$<N>$<salt base64>$<hash base64>
 */
const SCRYPT_N = 16384;
const KEY_LENGTH = 64;

function scrypt(password: string, salt: Buffer, n: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, KEY_LENGTH, { N: n, r: 8, p: 1 }, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, SCRYPT_N);
  return `scrypt$${SCRYPT_N}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, nText, saltText, hashText] = String(stored || '').split('$');
  if (scheme !== 'scrypt' || !nText || !saltText || !hashText) return false;
  const n = Number(nText);
  if (!Number.isInteger(n) || n < 2) return false;
  const expected = Buffer.from(hashText, 'base64');
  const actual = await scrypt(password, Buffer.from(saltText, 'base64'), n);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

/** 세션 토큰·인증 코드처럼 한 번 쓰고 버리는 값의 해시. 원문은 저장하지 않는다. */
export function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function newSessionToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

/** 이메일로 보내는 6자리 숫자 코드 */
export function newEmailCode(): string {
  return String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
}

export function newId(prefix: string): string {
  return `${prefix}_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;
}
