import { DAY, interval, isoDay, json, url } from './shared.js';
import {setTimeout as delay} from 'node:timers/promises';

const API = 'https://zernio.com/api/v1/';
const maxPostPages = 30;
const count = n => Number.isFinite(n) && n >= 0 ? n : null;
const text = v => typeof v === 'string' ? v : '';
const instagram = { views: 'value', reach: 'reach', likes: 'likes', comments: 'comments', shares: 'shares' };
const linkedin = { impressions: 'value', unique_impressions: 'reach', clicks: 'clicks', likes: 'likes', comments: 'comments', shares: 'shares' };

function assertInsight(data, accountId, platform, metricType) {
  if (data?.success !== true || data.accountId !== accountId || data.platform !== platform ||
      data.metricType !== metricType || !data.metrics || typeof data.metrics !== 'object') {
    throw new Error('Invalid Zernio account insights response');
  }
}

// https://docs.zernio.com/analytics/get-instagram-account-insights
// Only reach supports time_series. Query disjoint, single-day totals; neither
// lifetime post views nor the sum of per-post unique reach is an account day.
async function instagramDays(read, accountId, start, end) {
  if ((end - start) / DAY > 90) throw new RangeError('Instagram insights window exceeds 90 days');
  const days = [];
  for (let at = start; at < end; at += DAY) {
    const date = isoDay(at);
    const data = await read('analytics/instagram/account-insights', {accountId,
      fromDate: date, toDate: date, metrics: Object.keys(instagram).join(','), metricType: 'total_value'});
    assertInsight(data, accountId, 'instagram', 'total_value');
    if (data.dateRange?.since !== date || data.dateRange?.until !== date) {
      throw new Error('Zernio did not return the requested Instagram day');
    }
    const row = {date};
    for (const [name, field] of Object.entries(instagram)) {
      const value = count(data.metrics[name]?.total);
      if (value !== null) row[field] = value;
    }
    if (row.value !== undefined) days.push(row);
  }
  return days;
}

// https://docs.zernio.com/analytics/get-linkedin-org-aggregate-analytics
// Its share statistics come from organizationalEntityShareStatistics (organic
// only). This endpoint refuses personal accounts; don't fall back to their data.
async function linkedinDays(read, accountId, since, until) {
  const data = await read('analytics/linkedin/org-aggregate-analytics', {accountId,
    fromDate: since, toDate: until, metrics: Object.keys(linkedin).join(','), metricType: 'time_series'});
  assertInsight(data, accountId, 'linkedin', 'time_series');
  const rows = new Map();
  for (const [name, field] of Object.entries(linkedin)) {
    for (const {date, value} of data.metrics[name]?.values ?? []) {
      if (!/^\d{4}-\d\d-\d\d$/.test(date) || date < since || date > until || count(value) === null) continue;
      if (!rows.has(date)) rows.set(date, {date});
      rows.get(date)[field] = value;
    }
  }
  return [...rows.values()].filter(row => row.value !== undefined).sort((a,b) => a.date.localeCompare(b.date));
}

// https://docs.zernio.com/metrics/get-post-metrics
// Exactly one scope is accepted. An account-scoped, unsorted (newest-first)
// list covers both Zernio and externally published posts, including beyond the
// top-1000 limit on metric-ranked lists. Dates select publications, not views.
async function publications(read, {accountId, platform, profileId, postSince, until}) {
  const metric = platform === 'instagram' ? 'views' : 'impressions';
  const query = {accountId, fromDate: postSince, toDate: until, metrics: `${metric},likes,comments`, include: 'post', limit: 100};
  const cursors = new Set(), posts = new Map();
  for (let page = 0; page < maxPostPages; page++) {
    const {data, pagination} = await read('metrics/posts', query);
    if (!Array.isArray(data) || typeof pagination?.hasMore !== 'boolean') throw new Error('Invalid Zernio publication list');
    for (const item of data) {
      if (item.accountId !== accountId || item.platform !== platform || (profileId && item.profileId && item.profileId !== profileId) ||
          item.isAd === true || item.isOwner === false) continue;
      const id = item.platformPostId || item.externalPostId || item.postId;
      const at = Date.parse(item.publishedAt);
      if (!id || !Number.isFinite(at)) continue;
      const date = isoDay(at);
      if (date < postSince || date > until) continue;
      const m = item.syncStatus === 'synced' ? item.metrics : null;
      const post = item.post;
      posts.set(id, {id, title: text(post?.content), date, url: text(item.platformPostUrl),
        thumbnail: text(post?.thumbnailUrl), type: (post?.mediaProductType === 'REELS' ? 'Reel' : text(post?.mediaType)),
        likes: count(m?.likes), comments: count(m?.comments), value: count(m?.[metric]), scope: 'lifetime'});
    }
    if (!pagination.hasMore) return [...posts.values()];
    const next = pagination.nextCursor;
    if (!next || typeof next !== 'string' || cursors.has(next)) throw new Error('Invalid Zernio publication cursor');
    cursors.add(next);
    query.cursor = next;
  }
  // sync replaces the old period atomically. Never hand it a truncated page set.
  throw new Error('Zernio publication page limit exceeded');
}

export async function collectZernio({key, platform, accountId, profileId, since, until, postSince = since}) {
  if (!key || !accountId || String(accountId).includes(',')) throw new Error('One Zernio account and API key required');
  const [start, end] = interval(since, until);
  const [postStart] = interval(postSince, until);
  if (platform === 'youtube') {
    // https://docs.zernio.com/analytics/get-youtube-channel-insights
    // https://docs.zernio.com/analytics/get-analytics (videoDurationSeconds)
    return {days: [], posts: [], limitations: ['Zernio does not identify Shorts in post analytics or provide Shorts-only channel totals.']};
  }
  if (!['instagram', 'linkedin'].includes(platform)) throw new Error('Unsupported Zernio platform');
  if ((end - postStart) / DAY > 366) throw new RangeError('Zernio publication window exceeds 366 days');
  if (platform === 'linkedin' && (end - start) / DAY > 365) throw new RangeError('LinkedIn insights window exceeds 365 days');
  const deadline = AbortSignal.timeout(145_000);
  const read = async (path, params) => {
    for(let attempt=0;;attempt++){
      try{return await json(url(API + path, params), {headers: {Authorization: `Bearer ${key}`},
        signal: AbortSignal.any([deadline, AbortSignal.timeout(25_000)])});}
      catch(error){
        if(error.status!==429 || attempt>=2 || error.retryAfter>30)throw error;
        await delay((error.retryAfter || 1)*1000,undefined,{signal:deadline});
      }
    }
  };
  const days = platform === 'instagram' ? await instagramDays(read, accountId, start, end)
    : await linkedinDays(read, accountId, since, until);
  const posts = await publications(read, {accountId, profileId, platform, postSince, until});
  return {days, posts};
}
