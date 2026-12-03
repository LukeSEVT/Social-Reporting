import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export const platforms = ['instagram', 'linkedin', 'youtube'];
const profileHosts = {
  instagram: ['instagram.com'],
  linkedin: ['linkedin.com'],
  youtube: ['youtube.com', 'youtu.be'],
};
const mediaHosts = {
  instagram: ['cdninstagram.com', 'fbcdn.net'],
  linkedin: ['licdn.com'],
  youtube: ['ytimg.com', 'ggpht.com', 'googleusercontent.com'],
};
const authHosts = {
  instagram: ['www.instagram.com', 'api.instagram.com', 'www.facebook.com', 'instagram.com'],
  linkedin: ['www.linkedin.com'],
  youtube: ['accounts.google.com'],
};

export function safeUrl(raw, platform, kind = 'profile') {
  if (!raw || typeof raw !== 'string' || raw.length > 8192 || !platforms.includes(platform)) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
    const host = url.hostname.toLowerCase();
    const allow = kind === 'auth' ? authHosts[platform] :
      [...profileHosts[platform], ...(kind === 'media' ? mediaHosts[platform] : [])];
    return allow.some(h => host === h || (kind !== 'auth' && host.endsWith('.' + h))) ? url.href : null;
  } catch { return null; }
}

export function browserOrigin(request) {
  // The publishing gateway may forward the upstream host, not the public one.
  // Pin the exact app origin; sibling apps and forwarded-host claims aren't trusted.
  const published = 'https://signalnote.apps.grok.bot';
  const site = request.headers.get('sec-fetch-site');
  if (site === 'cross-site' || site === 'same-site') {
    throw new HttpError(403, 'A same-origin browser request is required.');
  }
  // JSON clients also send a non-simple header, which another origin cannot
  // supply without a successful CORS preflight. Never override a present Origin.
  const raw = request.headers.get('origin') ?? request.headers.get('x-signalnote-origin');
  if (raw === published) return published;
  if (raw) {
    try {
      const url = new URL(raw);
      const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
      const expected = new URL(request.url);
      const host = request.headers.get('host') ?? expected.host;
      if (url.origin === raw && (url.protocol === 'https:' || (local && url.protocol === 'http:')) &&
          url.host === host && (url.protocol === expected.protocol || url.protocol === 'https:')) return raw;
    } catch { /* Missing/malformed origins also fail closed. */ }
  }
  throw new HttpError(403, 'A same-origin browser request is required.');
}

export function jsonId(value) {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) {
    throw new HttpError(400, 'Invalid ID.');
  }
  return value;
}

export function keyReady() {
  return (process.env.SOCIAL_TOKEN_KEY?.trim().length ?? 0) >= 32;
}
function key() {
  if (!keyReady()) throw new HttpError(503, 'Token storage is not configured.');
  return createHash('sha256').update(process.env.SOCIAL_TOKEN_KEY.trim()).digest();
}
export function seal(token, context) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  cipher.setAAD(Buffer.from(context));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(token), 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), ciphertext].map(b => b.toString('base64url')).join('.');
}
export function open(box, context) {
  const [iv, tag, body] = box.split('.').map(s => Buffer.from(s, 'base64url'));
  const decipher = createDecipheriv('aes-256-gcm', key(), iv);
  decipher.setAAD(Buffer.from(context));
  decipher.setAuthTag(tag);
  return JSON.parse(Buffer.concat([decipher.update(body), decipher.final()]).toString());
}

export function newNonce() { return randomBytes(32).toString('base64url'); }
export function digest(value) { return createHash('sha256').update(value).digest('hex'); }
export function cronAuthorized(request) {
  const secret = process.env.CRON_SECRET;
  return Boolean(secret?.trim() && timingSafeEqual(Buffer.from(digest(request.headers.get('authorization') ?? '')),
    Buffer.from(digest(`Bearer ${secret}`))));
}

export function configured() {
  return Object.fromEntries(platforms.map(p => {
    const prefix = p.toUpperCase();
    return [p, Boolean(keyReady() && process.env[`${prefix}_CLIENT_ID`]?.trim() && process.env[`${prefix}_CLIENT_SECRET`]?.trim())];
  }));
}
