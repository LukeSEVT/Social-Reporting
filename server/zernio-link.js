import { randomUUID } from 'node:crypto';
import { sql } from './db.js';
import { digest, HttpError, newNonce, safeUrl } from './security.js';
import { getZernioKey } from './zernio-auth.js';

// https://docs.zernio.com/guides/connecting-accounts (standard hosted flow)
const api = 'https://zernio.com/api/v1';
const validId = id => typeof id === 'string' && /^[a-f\d]{24}$/i.test(id);
const profileOf = account => account?.profileId?._id ?? account?.profileId;
const invalid = () => new HttpError(400, 'Invalid or expired connection request. Start again from the brand.');
const upstream = () => new HttpError(502, 'Zernio could not complete the request. Please retry.');

async function request(key, path, {method = 'GET', body, allowStatus} = {}) {
  let res;
  try {
    res = await fetch(api + path, {method, headers:{authorization:`Bearer ${key}`,
      ...(body && {'content-type':'application/json'})}, body:body && JSON.stringify(body),
      cache:'no-store', redirect:'error', signal:AbortSignal.timeout(15000)});
  } catch { throw upstream(); }
  if (res.status === allowStatus) return null;
  if (!res.ok) {
    if ([401,403].includes(res.status)) throw new HttpError(403, 'Zernio access was denied. Check your Zernio authorization.');
    if (res.status === 402) throw new HttpError(402, 'Check the account limit or billing settings in Zernio.');
    if (res.status === 429) throw new HttpError(429, 'Zernio is rate-limiting requests. Try again shortly.');
    throw upstream();
  }
  if (method === 'DELETE') return true;
  try { return await res.json(); } catch { throw upstream(); }
}

async function profileFor(owner, brand, key) {
  const [row] = await sql('select name,zernio_profile_id from brands where owner=$1 and id=$2', [owner,brand]);
  if (!row) throw new HttpError(404, 'Brand not found.');
  if (row.zernio_profile_id) return row.zernio_profile_id;

  // The name is unique in Zernio. Recover an ambiguous create (or concurrent
  // request) by our exact tenant reference; never adopt by display name alone.
  const externalId = `signalnote:${digest(JSON.stringify([owner,brand]))}`;
  const name = `${row.name.slice(0,40)} · ${brand}`;
  let profile = (await request(key, '/profiles', {method:'POST', body:{name,externalId}, allowStatus:409}))?.profile;
  if (!profile) {
    const data = await request(key, '/profiles?' + new URLSearchParams({externalId,name}));
    if (!Array.isArray(data.profiles) || data.profiles.length !== 1 ||
        data.profiles[0].externalId !== externalId || data.profiles[0].name !== name) throw upstream();
    [profile] = data.profiles;
  }
  if (!validId(profile._id)) throw upstream();
  const [saved] = await sql(`update brands set zernio_profile_id=coalesce(zernio_profile_id,$3)
    where owner=$1 and id=$2 returning zernio_profile_id`, [owner,brand,profile._id]);
  if (!saved) throw new HttpError(404, 'Brand not found.');
  return saved.zernio_profile_id;
}

async function listed(key, profileId, platform) {
  const query = new URLSearchParams({profileId,platform,includeOverLimit:'true',limit:'100'});
  const result = [], seen = new Set();
  for (;;) {
    const data = await request(key, `/accounts?${query}`);
    if (!Array.isArray(data.accounts)) throw upstream();
    for (const account of data.accounts) {
      if (profileOf(account) !== profileId || account.platform !== platform) continue;
      if (!validId(account._id)) throw upstream();
      result.push(account);
    }
    const next = data.pagination?.nextCursor;
    if (!next) return result;
    if (typeof next !== 'string' || seen.has(next) || seen.size>=19) throw upstream();
    seen.add(next);
    query.set('cursor',next);
  }
}

export async function beginZernio(owner, brand, platform, origin) {
  const key = await getZernioKey(owner);
  const profileId = await profileFor(owner, brand, key);
  const previous = await listed(key, profileId, platform);
  const state = newNonce();
  const redirect = new URL('/api/zernio/connect/callback',origin);
  redirect.searchParams.set('link',state);
  const query = new URLSearchParams({profileId,redirect_url:redirect.href,welcome:platform==='instagram'?'false':'true',brandName:'Signalnote',scopes:'analytics'});
  const data = await request(key, `/connect/${platform}?${query}`);
  let url;
  try { url = new URL(data.authUrl); } catch { throw upstream(); }
  if (url.username || url.password || (url.origin !== 'https://zernio.com' && !safeUrl(url.href,platform,'auth'))) throw upstream();

  // Starting over (e.g. after closing a popup) invalidates the previous
  // attempt for that platform only. No raw bearer or browser nonce is stored.
  await sql(`insert into zernio_link_flows(nonce,owner,brand_id,platform,profile_id,previous_ids,expires_at)
    values($1,$2,$3,$4,$5,$6::jsonb,now()+interval '20 minutes')
    on conflict(owner,brand_id,platform) do update set nonce=excluded.nonce,profile_id=excluded.profile_id,
    previous_ids=excluded.previous_ids,expires_at=excluded.expires_at`,
    [digest(state),owner,brand,platform,profileId,JSON.stringify(previous.map(a => a._id))]);
  return {url:url.href,managed:true};
}

function isOrganization(account) {
  const type = account.metadata?.accountType ?? account.accountType;
  if (type) return typeof type === 'string' && type.toLowerCase() === 'organization';
  // The provider distinguishes /company/{slug} from /in/{member}.
  try {
    const url = new URL(account.profileUrl);
    return url.protocol === 'https:' && ['www.linkedin.com','linkedin.com'].includes(url.hostname)
      && /^\/company\/[^/]+\/?$/.test(url.pathname);
  } catch { return false; }
}

export async function finishZernio(owner, params) {
  const state = params.get('link');
  if (!state || !/^[\w-]{43}$/.test(state)) throw invalid();
  const guard = [digest(state),owner];
  const where = 'nonce=$1 and owner=$2 and expires_at>now()';
  const [flow] = await sql(`select * from zernio_link_flows where ${where}`,guard);
  if (!flow) throw invalid();
  async function end(reason) {
    const rows = await sql(`delete from zernio_link_flows where ${where} returning brand_id`,guard);
    if (!rows.length) throw invalid();
    return {brandId:flow.brand_id,error:reason};
  }
  if (params.has('error')) return end(['access_denied','oauth_denied','cancelled'].includes(params.get('error')) ? 'cancelled' : 'authorization');
  const id = params.get('accountId');
  if (!validId(id) || params.get('profileId') !== flow.profile_id || params.get('connected') !== flow.platform) throw invalid();
  if (params.get('accountNotice') === 'already_connected' || flow.previous_ids.includes(id)) return end('duplicate');
  if (params.has('accountIds') && params.get('accountIds') !== id) return end('multiple');
  const accounts = await listed(await getZernioKey(owner), flow.profile_id, flow.platform);
  const account = accounts.find(a => a._id === id && a.isActive === true && a.enabled !== false && !a.needsReconnection);
  // A transient read or eventual visibility mustn't burn the callback. Refresh
  // it to retry before expiry; no records are written until verification.
  if (!account) throw new HttpError(409, 'Zernio has not confirmed this account. Refresh to retry.');
  if (flow.platform === 'linkedin' && !isOrganization(account)) return end('organization');
  const name = String(account.displayName || account.username || id).slice(0,500);
  const [saved] = await sql(`with completed as (
    delete from zernio_link_flows where ${where} returning *
  ) insert into connections(id,owner,brand_id,platform,provider,account_id,name,profile_id)
    select $3,owner,brand_id,platform,'zernio',$4,$5,profile_id from completed
    on conflict(owner,brand_id,platform,provider,account_id) do nothing returning id,brand_id`,
    [...guard,randomUUID(),id,name]);
  if (!saved) throw invalid();
  return {id:saved.id,brandId:saved.brand_id};
}

async function scopedAccount(key,row) {
  const path = `/accounts/${encodeURIComponent(row.account_id)}`;
  const existing = await request(key, path, {allowStatus:404});
  if (!existing) return null;
  if (profileOf(existing.account) !== row.profile_id || existing.account.platform !== row.platform ||
      existing.account._id !== row.account_id) throw new HttpError(409, 'This Zernio account no longer belongs to this brand.');
  return existing.account;
}

export async function checkZernioCollection(key,row) {
  const account = await scopedAccount(key,row);
  if (!account || !account.isActive || account.needsReconnection || (row.platform === 'linkedin' && !isOrganization(account))) {
    throw new HttpError(403, 'Reconnect the social account to this brand.');
  }
  return account;
}

export async function removeZernio(owner, row) {
  const key = await getZernioKey(owner);
  if (!await scopedAccount(key,row)) {
    // GET account also returns 404 for inaccessible accounts: don't discard
    // local state merely because the viewer signed into another Zernio team.
    const data = await request(key, `/profiles/${encodeURIComponent(row.profile_id)}`);
    if (data.profile?._id !== row.profile_id) throw upstream();
    return;
  }
  await request(key, `/accounts/${encodeURIComponent(row.account_id)}`, {method:'DELETE',allowStatus:404});
}
