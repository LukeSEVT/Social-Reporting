import { randomUUID } from 'node:crypto';
import { sql } from './db.js';
import { HttpError, jsonId } from './security.js';
import { getZernioKey } from './zernio-auth.js';

const objectId = id => typeof id === 'string' && /^[a-f\d]{24}$/i.test(id);
const unavailable = () => new HttpError(502, 'Zernio could not return the account information. Try again.');
const stale = () => new HttpError(409, 'This account is no longer available for this brand. Refresh the account list.');
const label = value => typeof value === 'string' && value.trim().slice(0,500);

async function brandFor(owner, brandId, platform) {
  jsonId(brandId);
  if (!['instagram','linkedin'].includes(platform)) throw new HttpError(400, 'Choose Instagram or LinkedIn.');
  const [brand] = await sql('select zernio_profile_id from brands where owner=$1 and id=$2', [owner,brandId]);
  if (!brand) throw new HttpError(404, 'Brand not found.');
  return brand;
}

async function read(key, path) {
  let res;
  try {
    res = await fetch(`https://zernio.com/api/v1/accounts${path}`, {method:'GET', redirect:'error',
      headers:{authorization:`Bearer ${key}`}, cache:'no-store', signal:AbortSignal.timeout(15000)});
  } catch { throw unavailable(); }
  if ([401,403].includes(res.status)) throw new HttpError(403, 'Zernio access was denied. Check your Zernio authorization.');
  if (res.status === 404) throw stale();
  if (res.status === 429) throw new HttpError(429, 'Zernio is rate-limiting requests. Try again shortly.');
  if (!res.ok) throw unavailable();
  try { return await res.json(); } catch { throw unavailable(); }
}

function option(a, platform) {
  if (a?.platform !== platform || a.isActive !== true || a.enabled === false || a.needsReconnection) return null;
  if (platform === 'linkedin' && a.metadata?.accountType?.toLowerCase?.() !== 'organization') return null;
  const profileId = a.profileId?._id ?? a.profileId;
  if (!objectId(a._id) || !objectId(profileId)) throw unavailable();
  const profileName = label(a.profileId?.name);
  return {id:a._id, name:label(a.displayName) || label(a.username) || a._id,
    profileId, ...(profileName && {profileName})};
}

// https://docs.zernio.com/accounts/list-accounts — use limit alone, then cursor.
async function listed(key, platform, bound, accountId) {
  const query = new URLSearchParams({platform, limit:'100', status:'connected', excludeHidden:'true'});
  if (bound) query.set('profileId',bound);
  if (accountId) query.set('search',accountId);
  const cursors = new Set(), accounts = new Map();
  for (let page = 0; page < 20; page++) {
    const data = await read(key,`?${query}`);
    if (!Array.isArray(data?.accounts)) throw unavailable();
    for (const raw of data.accounts) {
      const a = option(raw,platform);
      if (a && (!bound || a.profileId === bound) && (!accountId || a.id === accountId)) accounts.set(a.id,a);
    }
    const next = data.pagination?.nextCursor;
    if (next === null) return [...accounts.values()];
    if (typeof next !== 'string' || !next || cursors.has(next)) throw unavailable();
    cursors.add(next);
    query.set('cursor',next);
  }
  throw new HttpError(502, 'Zernio account list exceeds the 20-page limit.');
}

export async function listImportable(owner, {brandId, platform}) {
  const brand = await brandFor(owner,brandId,platform);
  const accounts = await listed(await getZernioKey(owner),platform,brand.zernio_profile_id);
  const used = await sql(`select zernio_profile_id as profile from brands
    where id<>$1 and zernio_profile_id=any($2::text[])`, [brandId,accounts.map(a=>a.profileId)]);
  const linked = await sql(`select account_id from connections
    where provider='zernio' and account_id=any($1::text[])`, [accounts.map(a=>a.id)]);
  const usedProfiles = new Set(used.map(r=>r.profile)), linkedIds = new Set(linked.map(r=>r.account_id));
  return {accounts:accounts.filter(a=>!usedProfiles.has(a.profileId) && !linkedIds.has(a.id))};
}

export async function importAccount(owner, {brandId, platform, accountId, profileId}) {
  if (!objectId(accountId) || !objectId(profileId)) throw new HttpError(400, 'Select an account and profile.');
  const brand = await brandFor(owner,brandId,platform);
  if (brand.zernio_profile_id && brand.zernio_profile_id !== profileId) throw stale();
  const key = await getZernioKey(owner);
  // GET by id alone can also see over-limit/creator accounts omitted by the listing.
  const matches = await listed(key,platform,brand.zernio_profile_id,accountId);
  if (!matches.some(a=>a.profileId === profileId)) throw stale();
  const data = await read(key,`/${accountId}`);
  const a = option(data?.account,platform);
  if (a?.id !== accountId || a.profileId !== profileId) throw stale();

  // One statement: the conditional UPDATE locks the brand; the profile UNIQUE
  // and composite FK in migration 004 arbitrate concurrent claims. If INSERT
  // fails the new profile binding rolls back with it.
  try {
    const [saved] = await sql(`with bound as (
      update brands set zernio_profile_id=$3 where owner=$1 and id=$2
        and (zernio_profile_id is null or zernio_profile_id=$3)
        and not exists(select 1 from connections where provider='zernio' and account_id=$4)
      returning owner,id,zernio_profile_id
    ) insert into connections(id,owner,brand_id,platform,provider,account_id,name,profile_id,imported_preexisting)
      select $5,owner,id,$6,'zernio',$4,$7,zernio_profile_id,true from bound returning id,brand_id`,
    [owner,brandId,profileId,accountId,randomUUID(),platform,a.name]);
    if (!saved) throw stale();
    return {id:saved.id,brandId:saved.brand_id};
  } catch (error) {
    if (error.code === '23505') throw stale();
    throw error;
  }
}
