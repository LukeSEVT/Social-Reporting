// No provider response body or request URL in errors: either can contain OAuth credentials.
export async function json(url, options = {}) {
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000), redirect: 'error', ...options });
  if (!res.ok) {
    const error = new Error(`${new URL(url).hostname} returned HTTP ${res.status}`);
    error.status = res.status;
    if (res.status === 429) {
      const seconds = Number(res.headers.get('retry-after'));
      if (Number.isFinite(seconds) && seconds > 0) error.retryAfter = seconds;
    }
    if (res.status === 400) {
      // Graph uses HTTP 400 for unavailable media insights AND expired tokens.
      // Keep only the numeric error code, never the body or a provider message.
      const code = (await res.json().catch(() => null))?.error?.code;
      if (Number.isInteger(code)) error.providerCode = code;
    }
    throw error;
  }
  return res.json();
}

export function url(base, params) {
  const target = new URL(base);
  for (const [k, v] of Object.entries(params || {})) target.searchParams.set(k, v);
  return target;
}

export function env(name) {
  if (!process.env[name]) throw new Error(`Missing ${name}`);
  return process.env[name];
}

export function bearer(token) {
  if (!token?.access_token) throw new Error('Missing access token');
  return { Authorization: `Bearer ${token.access_token}` };
}

export function normalized(raw, previous = {}) {
  if (!raw?.access_token) throw new Error('Provider did not issue an access token');
  const token = { ...raw };
  if (!token.refresh_token && previous.refresh_token) token.refresh_token = previous.refresh_token;
  if (Number(raw.expires_in) > 0) token.expires_at = Date.now() + Number(raw.expires_in) * 1000;
  return token;
}

export function oauth(prefix, endpoints, scope, extra = {}) {
  const request = (params) => json(endpoints.token, {
    method: 'POST', body: new URLSearchParams({
      client_id: env(`${prefix}_CLIENT_ID`), client_secret: env(`${prefix}_CLIENT_SECRET`), ...params
    })
  });
  return {
    authorize({state, redirectUri}) {
      return url(endpoints.authorize, { client_id: env(`${prefix}_CLIENT_ID`), redirect_uri: redirectUri,
        response_type: 'code', scope, state, ...extra }).href;
    },
    async exchange({code, redirectUri}) {
      return normalized(await request({ grant_type: 'authorization_code', redirect_uri: redirectUri, code }));
    },
    async refresh(token) {
      if (!token.refresh_token) throw new Error('Reconnect the account: no refresh token was issued');
      return normalized(await request({ grant_type: 'refresh_token', refresh_token: token.refresh_token }), token);
    }
  };
}

export const DAY = 86_400_000;
export const isoDay = time => new Date(time).toISOString().slice(0, 10);
export function interval(since, until) {
  const bounds = [since, until].map(day => {
    const time = Date.parse(day);
    if (!Number.isFinite(time) || isoDay(time) !== day) throw new Error('Expected YYYY-MM-DD');
    return time;
  });
  if (bounds[1] < bounds[0]) throw new Error('Inverted date range');
  return [bounds[0], bounds[1] + DAY]; // Inclusive input, exclusive upper bound for provider queries.
}

// Follow provider links, but never send a bearer token to another origin.
export async function* pages(first, headers, next) {
  const seen = new Set();
  for (let target = new URL(first);;) {
    if (target.origin !== new URL(first).origin || seen.has(target.href)) throw new Error('Invalid pagination link');
    seen.add(target.href);
    const page = await json(target, { headers });
    yield page;
    const link = next(page, target);
    if (!link) return;
    target = new URL(link, target);
  }
}

export const chunks = function* (items, size) {
  for (let i = 0; i < items.length; i += size) yield items.slice(i, i + size);
};
