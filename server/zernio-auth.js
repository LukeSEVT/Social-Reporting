import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { sql } from './db.js';
import { digest, HttpError, jsonId, keyReady, newNonce, open, seal } from './security.js';

// Pinned from https://zernio.com/.well-known/oauth-authorization-server.
const issuer = 'https://zernio.com';
const scope = 'accounts:write analytics:read'; // GET /v1/analytics includes posts.
const clients = 'signalnote_oauth.clients', owners = 'signalnote_oauth.owners';
const reconnect = () => new HttpError(409, 'Sign in to Zernio to connect this workspace.');
const superseded = () => new HttpError(400, 'This Zernio sign-in has expired or was replaced. Start again.');
const unavailable = () => new HttpError(503, 'Zernio sign-in is temporarily unavailable. Try again.');

function redirect(origin) {
  let url;
  try { url = new URL(origin); } catch { /* fail closed */ }
  const loopback = process.env.NODE_ENV !== 'production' && url &&
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && ['https:', 'http:'].includes(url.protocol);
  if (!url || url.origin !== origin || (origin !== 'https://signalnote.apps.grok.bot' && !loopback)) {
    throw new HttpError(403, 'Unrecognized Signalnote origin.');
  }
  return `${origin}/api/zernio/auth/callback`;
}

function checkOwner(owner) {
  if (typeof owner !== 'string' || !owner.trim()) throw new HttpError(401, 'Sign in to Signalnote.');
}

// Optional extra protection using the existing separately managed encryption
// key. Without it, rely on the private database and its storage protection.
function pack(value, context) {
  return keyReady() ? `sealed:${seal(value, context)}` : `private:${JSON.stringify(value)}`;
}
function unpack(value, context) {
  if (value.startsWith('sealed:')) return open(value.slice(7), context);
  if (value.startsWith('private:')) return JSON.parse(value.slice(8));
  throw unavailable();
}

class OAuthFailure extends HttpError {
  constructor(code) {
    super(502, 'Zernio could not authorize this request. Try signing in again.');
    this.code = ['invalid_grant', 'invalid_client'].includes(code) ? code : null;
  }
}
async function post(path, body) {
  const form = body instanceof URLSearchParams;
  try {
    const response = await fetch(issuer + path, { method: 'POST', redirect: 'error', cache: 'no-store',
      signal: AbortSignal.timeout(8000), headers: { accept: 'application/json',
        'content-type': form ? 'application/x-www-form-urlencoded' : 'application/json' },
      body: form ? body : JSON.stringify(body) });
    const data = await response.json();
    if (!response.ok) throw new OAuthFailure(response.status < 500 && data?.error);
    return data;
  } catch (error) {
    // Never propagate provider messages (they can contain tokens or codes).
    throw error instanceof OAuthFailure ? error : unavailable();
  }
}
const tokenPost = fields => post('/api/oauth/token', new URLSearchParams(fields));
const field = value => typeof value === 'string' && value.length > 0 && value.length <= 16384 && !/\s/.test(value);

// Retry a fenced, idempotent *database write*, never a single-use provider
// code exchange or refresh. Also covers a lost database acknowledgement.
async function persist(statement, values) {
  try { return await sql(statement, values); }
  catch { return sql(statement, values); }
}

async function registeredClient(uri) {
  const lease = newNonce(), deadline = Date.now() + 10000;
  do {
    const [existing] = await sql(`select client_id from ${clients} where redirect_uri=$1`, [uri]);
    if (existing?.client_id) return existing.client_id;
    const claimed = await sql(`insert into ${clients} as c (redirect_uri,lease,lease_until)
      values ($1,$2,now()+interval '30 seconds') on conflict (redirect_uri) do update
      set lease=excluded.lease,lease_until=excluded.lease_until
      where c.client_id is null and c.lease_until <= now() returning lease`, [uri,lease]);
    if (claimed.length) {
      try {
        const client = await post('/api/oauth/register', { client_name: 'Signalnote', redirect_uris: [uri],
          token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'], scope });
        if (!field(client?.client_id) || (client.token_endpoint_auth_method && client.token_endpoint_auth_method !== 'none') ||
          (client.redirect_uris && (!Array.isArray(client.redirect_uris) || !client.redirect_uris.includes(uri)))) throw unavailable();
        await persist(`update ${clients} set client_id=$3,lease=null,lease_until=null
          where redirect_uri=$1 and lease=$2`, [uri,lease,client.client_id]);
      } finally {
        await sql(`delete from ${clients} where redirect_uri=$1 and lease=$2`, [uri,lease]);
      }
    } else await delay(100);
  } while (Date.now() < deadline);
  throw unavailable();
}

export async function startZernioAuth(owner, origin, {brandId, platform} = {}) {
  checkOwner(owner);
  let link;
  if (brandId !== undefined || platform !== undefined) {
    if (!['instagram','linkedin'].includes(platform)) throw new HttpError(400, 'Unknown platform.');
    if (!(await sql('select 1 from brands where owner=$1 and id=$2',[owner,jsonId(brandId)])).length) {
      throw new HttpError(404, 'Brand not found.');
    }
    link = {brandId, platform};
  }
  const uri = redirect(origin), client = await registeredClient(uri);
  const state = newNonce(), verifier = newNonce(), hash = digest(state);
  await sql(`insert into ${owners} (owner,state_hash,verifier,pending_client,redirect_uri,state_until)
    values ($1,$2,$3,$4,$5,now()+interval '10 minutes') on conflict (owner) do update set
    state_hash=excluded.state_hash,verifier=excluded.verifier,pending_client=excluded.pending_client,
    redirect_uri=excluded.redirect_uri,state_until=excluded.state_until`,
  [owner,hash,pack(link ? {verifier,link} : verifier, `zernio:pkce:${owner}:${hash}`),client,uri]);
  const params = new URLSearchParams({ client_id: client, redirect_uri: uri, response_type: 'code', scope, state,
    code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url') });
  return { url: `${issuer}/oauth/authorize?${params}` };
}

function tokens(data, previousRefresh) {
  if (!field(data?.access_token) || data.token_type?.toLowerCase?.() !== 'bearer' ||
    !Number.isSafeInteger(data.expires_in) || data.expires_in <= 0 ||
    !field(data.refresh_token ?? previousRefresh) ||
    (data.scope !== undefined && (typeof data.scope !== 'string' ||
      !scope.split(' ').every(s => data.scope.split(' ').includes(s))))) throw unavailable();
  return { access: data.access_token, refresh: data.refresh_token ?? previousRefresh };
}

export async function finishZernioAuth(owner, params) {
  checkOwner(owner);
  const state = params.get('state'), code = params.get('code');
  if (['state','code','iss','error'].some(k => params.getAll(k).length > 1) ||
      !/^[\w-]{43}$/.test(state || '') || (params.has('iss') && params.get('iss') !== issuer)) throw superseded();
  const hash = digest(state);
  // Compare-and-swap on the verifier. Exactly one worker can exchange it;
  // a stale completion cannot install credentials after a newer sign-in starts.
  const [pending] = await sql(`select verifier,pending_client,redirect_uri from ${owners}
    where owner=$1 and state_hash=$2 and verifier is not null and state_until>now()`, [owner,hash]);
  if (!pending) throw superseded();
  const claimed = await sql(`update ${owners} set verifier=null where owner=$1 and state_hash=$2
    and verifier=$3 and state_until>now() returning owner`, [owner,hash,pending.verifier]);
  if (!claimed.length) throw superseded();
  if (params.has('error') || !field(code)) throw new HttpError(400, 'Zernio sign-in was not completed.');
  const savedFlow = unpack(pending.verifier, `zernio:pkce:${owner}:${hash}`);
  let data;
  try {
    data = await tokenPost({ grant_type: 'authorization_code', client_id: pending.pending_client,
      redirect_uri: pending.redirect_uri, code, code_verifier: savedFlow.verifier ?? savedFlow });
  } catch (err) {
    if (err.code === 'invalid_client') await sql(`delete from ${clients} where redirect_uri=$1 and client_id=$2`,
      [pending.redirect_uri,pending.pending_client]);
    throw err;
  }
  const box = pack(tokens(data), `zernio:grant:${owner}`);
  const saved = await persist(`update ${owners} set client_id=pending_client,pending_client=null,redirect_uri=null,
    state_until=null,state_hash=null,token_box=$3,access_until=now()+$4*interval '1 second',
    refresh_lease=null,lease_until=null where owner=$1 and state_hash=$2 returning owner`,
  [owner,hash,box,data.expires_in]);
  if (!saved.length && !(await sql(`select owner from ${owners} where owner=$1 and token_box=$2`, [owner,box])).length) {
    throw superseded();
  }
  return savedFlow.link ? {...savedFlow.link, origin:new URL(pending.redirect_uri).origin} : true;
}

export async function hasZernioKey(owner) {
  checkOwner(owner);
  return Boolean((await sql(`select 1 from ${owners} where owner=$1 and token_box is not null`, [owner])).length);
}

export async function getZernioKey(owner) {
  checkOwner(owner);
  const lease = newNonce(), deadline = Date.now() + 10000, context = `zernio:grant:${owner}`;
  do {
    const [row] = await sql(`select token_box,access_until>now()+interval '30 seconds' as fresh
      from ${owners} where owner=$1 and token_box is not null`, [owner]);
    if (!row) throw reconnect();
    if (row.fresh) return unpack(row.token_box, context).access;
    const [claimed] = await sql(`update ${owners} set refresh_lease=$2,lease_until=now()+interval '30 seconds'
      where owner=$1 and token_box=$3 and access_until<=now()+interval '30 seconds'
      and (refresh_lease is null or lease_until<=now()) returning token_box,client_id`, [owner,lease,row.token_box]);
    if (!claimed) { await delay(100); continue; }
    try {
      const { refresh } = unpack(claimed.token_box, context);
      const data = await tokenPost({ grant_type: 'refresh_token', client_id: claimed.client_id, refresh_token: refresh });
      const pair = tokens(data, refresh), box = pack(pair, context);
      const updated = await persist(`update ${owners} set token_box=$3,access_until=now()+$4*interval '1 second',
        refresh_lease=null,lease_until=null where owner=$1 and refresh_lease=$2 returning owner`,
      [owner,lease,box,data.expires_in]);
      if (updated.length) return pair.access;
    } catch (err) {
      if (err.code !== 'invalid_grant' && err.code !== 'invalid_client') throw err;
      if (err.code === 'invalid_client') await sql(`delete from ${clients} where client_id=$1`, [claimed.client_id]);
      const cleared = await sql(`update ${owners} set token_box=null,access_until=null,client_id=null
        where owner=$1 and refresh_lease=$2 returning owner`, [owner,lease]);
      if (cleared.length) throw reconnect();
    } finally {
      await sql(`update ${owners} set refresh_lease=null,lease_until=null where owner=$1 and refresh_lease=$2`, [owner,lease]);
    }
  } while (Date.now() < deadline);
  throw unavailable();
}
