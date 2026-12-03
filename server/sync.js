import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { sql } from './db.js';
import { HttpError, jsonId, open, safeUrl, seal } from './security.js';
import { context, finishedDay, shiftDay } from './workspace.js';
import { getZernioKey } from './zernio-auth.js';
import { collectZernio } from './providers/zernio.js';
import { checkZernioCollection } from './zernio-link.js';

const day = t => new Date(t).toISOString().slice(0, 10);
const dateKey = v => typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) && Number.isFinite(Date.parse(v)) && day(Date.parse(v)) === v;
const initialDays = {instagram: 89, linkedin: 364, youtube: 730};
const reconnectMessage = 'Access expired or was denied. Reconnect this account.';
const retryMessage = 'Could not refresh data from the platform. Try syncing again.';

function mergeDays(old, fresh, floor, until) {
  const rows = new Map();
  for (const point of [...old, ...fresh]) {
    if (!dateKey(point?.date) || point.date < floor || point.date > until) continue;
    const metrics = Object.entries(point).filter(([k, v]) =>
      /^[a-zA-Z][a-zA-Z0-9_]{0,40}$/.test(k) && typeof v === 'number' && Number.isFinite(v));
    rows.set(point.date, {date: point.date, ...Object.fromEntries(metrics)});
  }
  return [...rows.values()].sort((a,b) => a.date.localeCompare(b.date));
}

function snapshot(platform, prior, result, since, postSince, until, floor, observedDay) {
  if (!Array.isArray(result?.days) || !Array.isArray(result?.posts)) throw new Error('Invalid collection');
  // Keep history outside the re-fetched interval, including per-post points.
  // Missing coverage is never expanded into zero-filled days.
  const outside = row => row.date < since || row.date > until;
  const priorEnd = prior.previous_end || (prior.last_sync ? finishedDay(platform,prior.last_sync) : until);
  const days = mergeDays(prior.days.filter(p => p.date <= priorEnd && outside(p)), result.days, floor, until);
  const posts = new Map(prior.posts.filter(p => p.date <= priorEnd && (p.date >= floor || p.daily?.some(d => d.date >= floor))).map(p => [p.id, p]));
  for (const [k,p] of posts) {
    if (p.date > until) posts.delete(k);
    else if (p.daily) posts.set(k, {...p, daily: p.daily.filter(d => d.date <= priorEnd && d.date < since && d.date >= floor)});
    else if (p.date >= (p.scope === 'lifetime' ? postSince : since)) posts.delete(k);
  }
  for (const p of result.posts) {
    if (!p || p.id == null || !dateKey(p.date) || p.date > until || !['lifetime', 'period'].includes(p.scope)) continue;
    const id = String(p.id);
    const row = {id, title: String(p.title || ''), date: p.date, type: String(p.type || ''),
      url: safeUrl(p.url, platform), thumbnail: safeUrl(p.thumbnail, platform, 'media'),
      scope: p.scope, asOf: p.scope === 'lifetime' ? observedDay : until};
    for (const k of ['value','likes','comments']) row[k] = Number.isFinite(p[k]) ? p[k] : null;
    if (Array.isArray(p.daily)) row.daily = mergeDays(posts.get(id)?.daily || [], p.daily, floor, until);
    else if (p.scope === 'period') Object.assign(row, {periodStart: since, periodEnd: until});
    posts.set(id, row);
  }
  return {days, posts: [...posts.values()]};
}

export async function sync(owner, rawId, providers) {
  const id = jsonId(rawId);
  const lease = randomUUID();
  const [row] = await sql(`update connections set lease_id=$3,lease_until=now()+interval '6 minutes'
    where owner=$1 and id=$2 and (lease_until is null or lease_until < now()) returning *,
    to_char(intended_end,'YYYY-MM-DD') as previous_end`, [owner,id,lease]);
  if (!row) {
    const exists = await sql('select 1 from connections where owner=$1 and id=$2', [owner,id]);
    throw new HttpError(exists.length ? 409 : 404, exists.length ? 'A sync is already running.' : 'Connection not found.');
  }
  const start = Date.now();
  const until = finishedDay(row.platform, start);
  const oldest = shiftDay(until, 1 - initialDays[row.platform]);
  const overlap = row.last_sync && shiftDay(finishedDay(row.platform, row.last_sync), -6);
  let since = overlap && overlap > oldest && overlap <= until ? overlap : oldest;
  const postSince = row.platform === 'youtube' ? since : shiftDay(until, -89);
  const guard = [owner, id, lease];
  let message = retryMessage;
  async function collectNative() {
    const aad = context(owner, row.brand_id, row.platform);
    const adapter = providers[row.platform];
    let token = open(row.token_box, aad);
    const refresh = async () => {
      message = reconnectMessage;
      const next = await adapter.refresh(token);
      if (!next?.access_token) throw new Error();
      token = {...next, ...(next.refresh_token || !token.refresh_token ? {} : {refresh_token:token.refresh_token})};
      // Persist rotated credentials before the next network call. Never write
      // back through an expired lease or resurrect a disconnected account.
      const saved = await sql('update connections set token_box=$4 where owner=$1 and id=$2 and lease_id=$3 returning id',
        [...guard, seal(token, aad)]);
      if (!saved.length) throw new HttpError(409, 'Connection changed during sync.');
      message = retryMessage;
    };
    const expiring = token.expires_at && token.expires_at < start + 5 * 60000;
    if (expiring) await refresh();
    const collect = () => adapter.collect({token, accountId:row.account_id, since, postSince, until});
    try { return await collect(); }
    catch (err) {
      if (err.status === 401 && !expiring) await refresh();
      else if (err.status === 429 || (err.status >= 500 && err.status <= 599)) await delay(500);
      else throw err;
      return collect();
    }
  }
  try {
    let result;
    if (row.provider === 'zernio') {
      const key = await getZernioKey(owner);
      const current=await checkZernioCollection(key,row);
      if(row.platform==='instagram' && current.metadata?.loginMethod==='facebook_login'){
        const floor=shiftDay(until,-29);
        if(since<floor)since=floor;
      }
      result = await collectZernio({key,platform:row.platform,accountId:row.account_id,profileId:row.profile_id,since,until,postSince});
    } else result = await collectNative();
    const {days, posts} = snapshot(row.platform, row, result, since, postSince, until, shiftDay(until,-729), day(Date.now()));
    const done = await sql(`update connections set days=$4::jsonb, posts=$5::jsonb, last_sync=now(), intended_end=$6::date,
      sync_error=null,lease_id=null,lease_until=null where owner=$1 and id=$2 and lease_id=$3 returning id`,
      [...guard, JSON.stringify(days), JSON.stringify(posts), until]);
    if (!done.length) throw new HttpError(409, 'Connection changed during sync.');
    return {ok:true};
  } catch (err) {
    if (err instanceof HttpError && err.status === 409 && row.provider !== 'zernio') throw err;
    if ([401,403,409].includes(err.status)) message = reconnectMessage;
    await sql(`update connections set lease_id=null, lease_until=null, sync_error=$4
      where owner=$1 and id=$2 and lease_id=$3`, [...guard, message]);
    throw new HttpError(502, message);
  }
}

export async function scheduledSync(providers) {
  await sql('delete from oauth_flows where expires_at <= now()');
  await sql('delete from zernio_link_flows where expires_at <= now()');
  const rows = await sql(`select owner,id from connections where
    (last_sync is null or last_sync < date_trunc('day',now() at time zone 'UTC') at time zone 'UTC')
    order by last_sync nulls first,id`);
  const counts = {synced:0, failed:0, skipped:0};
  let cursor = 0;
  await Promise.all(Array.from({length:Math.min(3, rows.length)}, async () => {
    while (cursor < rows.length) {
      const {owner,id} = rows[cursor++];
      try { await sync(owner,id,providers); counts.synced++; }
      catch (err) { counts[[404,409].includes(err.status) ? 'skipped' : 'failed']++; }
    }
  }));
  return counts;
}
