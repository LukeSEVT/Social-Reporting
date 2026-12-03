import assert from 'node:assert/strict';
import test from 'node:test';
import { collectZernio } from '../server/providers/zernio.js';

const accountId = '66a1f0c2a4b9d3e8f1a2b3c4', profileId = '66b1f0c2a4b9d3e8f1a2b3d5';
const args = {accountId, profileId, key: 'mock-key', since: '2026-11-28', until: '2026-11-30', postSince: '2026-11-01'};
const pagination = {hasMore: false, nextCursor: null};
function mockApi(t, handle) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input);
    assert.equal(url.origin, 'https://zernio.com');
    assert.equal(options.headers.Authorization, 'Bearer mock-key');
    assert.equal(options.redirect, 'error');
    const q = Object.fromEntries(url.searchParams);
    assert.equal(q.accountId, accountId);
    assert.ok(!url.href.includes('mock-key'));
    calls.push(url.pathname);
    const data = handle(url.pathname, q);
    return data instanceof Response ? data : Response.json(data);
  });
  return calls;
}
const insight = (platform, metricType, metrics, from, to) => ({
  success: true, accountId, platform, metricType, dateRange: {since: from, until: to}, metrics,
});
const reel = {
  accountId, profileId, platform: 'instagram', postId: null, externalPostId: 'external1',
  platformPostId: '17900000000000001', platformPostUrl: 'https://www.instagram.com/reel/Abc/',
  publishedAt: '2026-11-05T05:30:00Z', lastSyncedAt: '2026-12-01T04:00:00Z', syncStatus: 'synced',
  isOwner: true, isAd: false, syncError: null,
  metrics: {views: 900, likes: 0, comments: null},
  post: {content: 'Native reel', mediaType: 'video', mediaProductType: 'REELS',
    thumbnailUrl: 'https://scontent.cdninstagram.com/example.jpg', mediaItems: [], videoDurationSeconds: 30},
};

test('one native Instagram total per day; all-origin publications use an account-scoped cursor', async t => {
  const calls = mockApi(t, (path, q) => {
    if (path === '/api/v1/analytics/instagram/account-insights') {
      assert.equal(q.fromDate, q.toDate);
      assert.equal(q.metricType, 'total_value');
      assert.ok(q.metrics.split(',').includes('views'));
      const empty = q.fromDate === args.until;
      return {...insight('instagram', 'total_value', empty ? {reach: {total: 54}} :
        {views: {total: q.fromDate === args.since ? 180 : 0}, reach: {total: 49}}, q.fromDate, q.toDate),
      ...(empty && {unavailableMetrics: [{metric: 'views', reason: 'no_data'}]})};
    }
    assert.equal(path, '/api/v1/metrics/posts');
    assert.equal(q.fromDate, args.postSince);
    assert.equal(q.toDate, args.until);
    assert.equal(q.include, 'post');
    assert.equal(q.metrics, 'views,likes,comments');
    assert.equal(q.origin, undefined); // The default includes both native and Zernio publications.
    assert.equal(q.profileId, undefined);
    assert.equal(q.platform, undefined);
    if (!q.cursor) return {data: [reel, {...reel, accountId: 'wrong', platformPostId: 'other'}],
      pagination: {hasMore: true, nextCursor: 'opaque+/='}, meta: {entity: 'posts'}};
    assert.equal(q.cursor, 'opaque+/=');
    return {data: [reel, {...reel, postId: 'scheduled1', platformPostId: 'other1', post: null, syncStatus: 'pending'},
      {...reel, platformPostId: 'old', publishedAt: '2026-10-11T09:00:00Z'}, {...reel, platformPostId: 'no-date', publishedAt: null}],
    pagination, meta: {entity: 'posts'}};
  });
  const {days, posts} = await collectZernio({...args, platform: 'instagram'});
  assert.deepEqual(days, [{date: '2026-11-28', value: 180, reach: 49}, {date: '2026-11-29', value: 0, reach: 49}]);
  assert.equal(calls.length, 5);
  assert.equal(posts.length, 2);
  assert.deepEqual(posts[0], {id: reel.platformPostId, title: 'Native reel', date: '2026-11-05',
    url: reel.platformPostUrl, thumbnail: reel.post.thumbnailUrl, type: 'Reel', likes: 0, comments: null, value: 900, scope: 'lifetime'});
  assert.equal(posts[1].value, null);
});

test('company organic impressions use observed org series dates, never post or series totals', async t => {
  const orgPost = {...reel, platform: 'linkedin', platformPostId: 'urn:li:share:123',
    platformPostUrl: 'https://www.linkedin.com/feed/update/urn:li:share:123/', post: {content: 'Company update', mediaType: 'text'},
    metrics: {impressions: 17, likes: 1, comments: 0}};
  mockApi(t, (path, q) => {
    if (path === '/api/v1/metrics/posts') return {data: [orgPost, {...orgPost, platformPostId: 'ad', isAd: true}], pagination};
    assert.equal(path, '/api/v1/analytics/linkedin/org-aggregate-analytics');
    assert.equal(q.metricType, 'time_series');
    return insight('linkedin', 'time_series', {impressions: {total: 9999, values:
      [{date: args.until, value: 0}, {date: args.since, value: 70}, {date: '2026-11-29', value: null}]},
    clicks: {total: 7, values: [{date: args.since, value: 7}]}}, args.since, args.until);
  });
  const {days, posts} = await collectZernio({...args, platform: 'linkedin'});
  assert.deepEqual(days, [{date: args.since, value: 70, clicks: 7}, {date: args.until, value: 0}]);
  assert.deepEqual(posts.map(p => [p.id, p.date, p.scope, p.value]), [['urn:li:share:123', '2026-11-05', 'lifetime', 17]]);
});

test('no YouTube channel totals or guessed Shorts; explicit attribution limitation', async t => {
  const calls = mockApi(t, () => assert.fail('No Zernio endpoint can answer this query'));
  const result = await collectZernio({...args, platform: 'youtube'});
  assert.deepEqual(result.days, []);
  assert.deepEqual(result.posts, []);
  assert.match(result.limitations.join(' '), /Shorts/);
  assert.equal(calls.length, 0);
});

test('does not silently replace a snapshot if post pagination cycles or runs past its bound', async t => {
  let page = 0, cycle = true;
  mockApi(t, path => {
    if (path.endsWith('org-aggregate-analytics')) return insight('linkedin', 'time_series', {}, args.since, args.until);
    page++;
    return {data: [], pagination: {hasMore: true, nextCursor: cycle ? 'stuck' : `cursor${page}`}};
  });
  await assert.rejects(collectZernio({...args, platform: 'linkedin'}), /cursor/);
  assert.equal(page, 2);
  cycle = false;
  page = 0;
  await assert.rejects(collectZernio({...args, platform: 'linkedin'}), /page limit/);
  assert.equal(page, 30);
});

test('personal account or missing LinkedIn scopes cannot fall back to mixed analytics', async t => {
  const calls = mockApi(t, () => Response.json({code: 'personal_account_not_supported'}, {status: 400}));
  await assert.rejects(collectZernio({...args, platform: 'linkedin'}), {status: 400});
  assert.equal(calls.length, 1);
});
