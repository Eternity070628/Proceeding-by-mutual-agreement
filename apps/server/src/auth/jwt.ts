import crypto from 'node:crypto';

export interface JwtClaims {
  sub: string;
  iat: number;
  exp: number;
}

const DEFAULT_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days

function base64UrlEncode(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buf.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function base64UrlDecode(input: string): Buffer {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (normalized.length % 4)) % 4;
  return Buffer.from(normalized + '='.repeat(padLen), 'base64');
}

/**
 * Signs an HS256 JWT token with standard `sub`, `iat`, and `exp` claims.
 */
export function signJwt(
  subject: string,
  secret: string,
  ttlSeconds = DEFAULT_TTL_SECONDS,
): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = base64UrlEncode(
    JSON.stringify({
      sub: subject,
      iat: nowSec,
      exp: nowSec + ttlSeconds,
    }),
  );
  const signingInput = `${header}.${payload}`;
  const signature = crypto
    .createHmac('sha256', secret)
    .update(signingInput)
    .digest();

  return `${signingInput}.${base64UrlEncode(signature)}`;
}

/**
 * Verifies an HS256 JWT token using constant-time HMAC signature validation and expiration checks.
 */
export function verifyJwt(token: string, secret: string): JwtClaims | null {
  const segments = token.split('.');
  if (segments.length !== 3) {
    return null;
  }
  const [headerPart, payloadPart, sigPart] = segments;
  if (!headerPart || !payloadPart || !sigPart) {
    return null;
  }

  try {
    const signingInput = `${headerPart}.${payloadPart}`;
    const expectedSig = crypto
      .createHmac('sha256', secret)
      .update(signingInput)
      .digest();
    const actualSig = base64UrlDecode(sigPart);

    if (expectedSig.length !== actualSig.length) {
      return null;
    }
    if (!crypto.timingSafeEqual(expectedSig, actualSig)) {
      return null;
    }

    const decoded: unknown = JSON.parse(base64UrlDecode(payloadPart).toString('utf8'));
    if (typeof decoded !== 'object' || decoded === null) {
      return null;
    }
    const obj = decoded as Record<string, unknown>;
    if (
      typeof obj.sub !== 'string' ||
      typeof obj.iat !== 'number' ||
      typeof obj.exp !== 'number'
    ) {
      return null;
    }
    const nowSec = Math.floor(Date.now() / 1000);
    if (obj.exp <= nowSec) {
      return null;
    }

    return { sub: obj.sub, iat: obj.iat, exp: obj.exp };
  } catch {
    return null;
  }
}
