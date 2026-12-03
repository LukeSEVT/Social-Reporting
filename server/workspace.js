import { randomUUID } from 'node:crypto';
import { sql } from './db.js';
import { hasZernioKey } from './zernio-auth.js';
import { beginZernio, removeZernio } from './zernio-link.js';
import { configured, digest, HttpError, jsonId, newNonce, platforms, safeUrl, seal } from './security.js';

const pacific = new Intl.DateTimeFormat('en-CA', {timeZone:'America/Los_Angeles', year:'numeric', month:'2-digit', day:'2-digit'});
export const shiftDay = (date, offset) => new Date(Date.parse(date) + offset * 86400000).toISOString().slice(0, 10);
export function finishedDay(platform, at) {
  const date = new Date(at);
  const current = platform === 'youtube' ? pacific.format(date) : date.toISOString().slice(0, 10);
  return shiftDay(current, -1);
}

export async function workspace(viewer) {
  const rows = await sql(`select b.id, b.name, c.id as cid, c.provider, c.imported_preexisting, c.platform, c.name as cname,
      c.days, c.posts, c.last_sync, to_char(c.intended_end,'YYYY-MM-DD') as intended_end, c.sync_error from brands b left join connections c
      on (c.owner,c.brand_id) = (b.owner,b.id) where b.owner=$1
      order by b.created_at,b.id,c.created_at,c.id`, [viewer.sub]);
  const brands = new Map();
  for (const row of rows) {
    if (!brands.has(row.id)) brands.set(row.id, {id: row.id, name: row.name, accounts: []});
    if (!row.cid) continue;
    // Legacy imports included the in-progress day. It doesn't become a full
    // observation merely because the user opens this workspace a day later.
    const until = row.intended_end || finishedDay(row.platform, row.last_sync || Date.now());
    const days = row.days.filter(p => p.date <= until);
    const reportingEnd = days.reduce((last,p) => Number.isFinite(p.value) && (!last || p.date > last) ? p.date : last, null) || until;
    brands.get(row.id).accounts.push({
      id: row.cid, platform: row.platform, name: row.cname, days, managed:row.provider === 'zernio', importedPreexisting:!!row.imported_preexisting,
      posts: row.posts.filter(p => p.date <= until).map(p => Array.isArray(p.daily) ? {...p,daily:p.daily.filter(d => d.date <= until)} : p),
      reportingEnd, timeZone: row.platform === 'youtube' ? 'America/Los_Angeles' : 'UTC',
      lastSync: row.last_sync, ...(row.sync_error && {error: row.sync_error}),
    });
  }
  const zernioReady = await hasZernioKey(viewer.sub);
  return {brands: [...brands.values()], configured: configured(),
    zernioReady, viewer: viewer.name || viewer.email || 'Viewer'};
}

export async function createBrand(owner, data) {
  const name = typeof data.name === 'string' ? data.name.trim().replace(/\s+/g,' ') : '';
  if (!name || name.length > 100) throw new HttpError(400, 'Enter a brand name of 1–100 characters.');
  if (name.toLowerCase() === 'forma studio') throw new HttpError(409, 'Forma Studio is reserved for the sample brand.');
  const [brand] = await sql(`insert into brands (id,owner,name) values ($1,$2,$3)
    on conflict (owner, lower(trim(name))) do nothing returning id,name`,
    [randomUUID(), owner, name]);
  if (!brand) throw new HttpError(409, 'A brand with this name already exists.');
  return brand;
}

export async function begin(owner, data, origin, providers) {
  const brand = jsonId(data.brandId);
  const platform = data.platform;
  if (!platforms.includes(platform)) throw new HttpError(400, 'Unknown platform.');
  if (data.profileUrl && !safeUrl(data.profileUrl, platform)) throw new HttpError(400, 'Enter a secure profile URL for this platform.');
  if (platform !== 'youtube' && data.mode !== 'direct' && await hasZernioKey(owner)) return beginZernio(owner,brand,platform,origin);
  if (!configured()[platform]) throw new HttpError(503, 'This platform is not configured.');
  const redirectUri = `${origin}/api/oauth/${platform}/callback`;
  const state = newNonce();
  const url = safeUrl(String(await providers[platform].authorize({state, redirectUri})), platform, 'auth');
  if (!url) throw new HttpError(502, 'The platform returned an invalid authorization URL.');
  await sql('delete from oauth_flows where expires_at <= now()');
  const hint = data.profileUrl ? new URL(data.profileUrl).pathname.slice(0,512) : null;
  const inserted = await sql(`insert into oauth_flows (nonce,owner,brand_id,platform,redirect_uri,profile_hint,expires_at)
    select $1,owner,id,$4,$5,$6,now()+interval '10 minutes' from brands where owner=$2 and id=$3
    and (select count(*) from oauth_flows where owner=$2) < 32 returning brand_id`,
    [digest(state), owner, brand, platform, redirectUri, hint]);
  if (!inserted.length) {
    const exists = await sql('select 1 from brands where owner=$1 and id=$2', [owner,brand]);
    if (!exists.length) throw new HttpError(404, 'Brand not found.');
    throw new HttpError(429, 'Too many pending connection requests. Complete one or try again in 10 minutes.');
  }
  return {url};
}

function checkTicket(raw) {
  if (typeof raw !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(raw)) throw new HttpError(400, 'Invalid or expired connection request.');
  return digest(raw);
}
export const context = (owner, brand, platform) => JSON.stringify([owner, brand, platform]);

export async function exchange(owner, platform, params, providers) {
  const [flow] = await sql(`delete from oauth_flows where nonce=$1 and owner=$2 and platform=$3
    and expires_at > now() and token_box is null returning brand_id,redirect_uri,profile_hint`,
    [checkTicket(params.get('state')), owner, platform]);
  if (!flow) throw new HttpError(400, 'Invalid or expired connection request.');
  const code = params.get('code');
  if (!code || code.length > 8192 || params.has('error')) throw new HttpError(400, 'Authorization was not completed.');
  let token, choices;
  try {
    token = await providers[platform].exchange({code, redirectUri: flow.redirect_uri});
    if (!token?.access_token) throw new Error();
    const accounts = await providers[platform].accounts(token);
    choices = accounts.filter(a => a && a.id != null && String(a.id).length > 0)
      .map(a => ({id: String(a.id), name: String(a.name || a.id).slice(0, 500)}));
  } catch { throw new HttpError(502, 'Could not retrieve authorized accounts. Check access and connect again.'); }
  if (!choices.length) throw new HttpError(422, 'No eligible accounts were authorized.');
  const ticket = newNonce();
  await sql(`insert into oauth_flows (nonce,owner,brand_id,platform,redirect_uri,expires_at,token_box,choices)
    values ($1,$2,$3,$4,$5,now()+interval '10 minutes',$6,$7::jsonb)`,
    [digest(ticket), owner, flow.brand_id, platform, flow.redirect_uri, seal(token, context(owner, flow.brand_id, platform)), JSON.stringify(choices)]);
  // The URL is a hint, never a source of authority. When present, always let
  // the user confirm the matching account from the provider's actual ACLs.
  return {ticket, choices, profileHint:flow.profile_hint};
}

export async function choose(owner, ticket, account) {
  if (typeof account !== 'string' || !account.length) throw new HttpError(400, 'Choose an authorized account.');
  // Consume the ticket and install its explicitly selected, enumerated account
  // in one statement. Failure rolls back both; simultaneous submissions cannot replay it.
  const [connection] = await sql(`with picked as (
    delete from oauth_flows where nonce=$1 and owner=$2 and expires_at > now()
      and choices @> jsonb_build_array(jsonb_build_object('id',$3::text))
    returning *, (select a->>'name' from jsonb_array_elements(choices) a where a->>'id'=$3 limit 1) as account_name
  ) insert into connections (id,owner,brand_id,platform,account_id,name,token_box)
    select $4,owner,brand_id,platform,$3,account_name,token_box from picked
    on conflict (owner,brand_id,platform,provider,account_id) do update set token_box=excluded.token_box,
      name=excluded.name, lease_id=null, lease_until=null, sync_error=null returning id`,
    [checkTicket(ticket), owner, account, randomUUID()]);
  if (!connection) throw new HttpError(400, 'Invalid or expired account selection.');
  return connection;
}

export async function disconnect(owner, id) {
  const guard = [owner,jsonId(id)];
  const [row] = await sql('select provider,platform,account_id,profile_id,imported_preexisting from connections where owner=$1 and id=$2',guard);
  if (!row) throw new HttpError(404, 'Connection not found.');
  if (row.provider === 'zernio' && !row.imported_preexisting) await removeZernio(owner,row);
  await sql('delete from connections where owner=$1 and id=$2',guard);
  return {ok: true};
}
