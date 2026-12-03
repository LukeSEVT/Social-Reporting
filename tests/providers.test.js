import test from 'node:test';
import assert from 'node:assert/strict';
import { providers } from '../server/providers/index.js';

const token = {access_token: 'access'};
const when = { since: '2026-11-01', until: '2026-11-02' };
const start = Date.parse(when.since);
function mock(t, fn) {
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const u = new URL(input);
    const result = await fn(u, init, Object.fromEntries(u.searchParams));
    if (result === undefined) assert.fail(`Unexpected call to ${u.pathname}`);
    return result instanceof Response ? result : Response.json(result);
  });
}
for (const name of Object.keys(providers)) {
  test(`${name} authorization carries state; token renewal preserves offline access`, async t => {
    const p = providers[name], prefix = name.toUpperCase();
    const fields = ['CLIENT_ID','CLIENT_SECRET'].map(key => `${prefix}_${key}`);
    for (const key of fields) {
      const prev = process.env[key];
      process.env[key] = key.endsWith('SECRET') ? 'local-secret' : 'client';
      t.after(() => prev === undefined ? delete process.env[key] : process.env[key] = prev);
    }
    const redirectUri = 'https://example.test/return';
    const auth = new URL(p.authorize({state:'state-123', redirectUri}));
    assert.equal(auth.searchParams.get('redirect_uri'), redirectUri);
    assert.equal(auth.searchParams.get('state'), 'state-123');
    assert.equal(auth.searchParams.get('client_id'), 'client');
    assert.ok(!auth.href.includes('local-secret'));
    if (name === 'youtube') assert.equal(auth.searchParams.get('access_type'), 'offline');
    mock(t, (u, {body, method}, q) => {
      if (u.pathname === '/access_token') {
        assert.deepEqual(q, {grant_type:'ig_exchange_token', client_secret:'local-secret', access_token:'short'});
        return {access_token:'long', expires_in:3600};
      }
      if (u.pathname === '/refresh_access_token') {
        assert.equal(q.access_token, 'long'); return {access_token:'renewed', expires_in:3600};
      }
      assert.equal(method, 'POST');
      assert.equal(body.get('client_secret'), 'local-secret');
      if (body.get('grant_type') === 'refresh_token') {
        assert.equal(body.get('refresh_token'), 'offline'); return {access_token:'renewed', expires_in:3600};
      }
      assert.equal(body.get('redirect_uri'), redirectUri);
      assert.equal(body.get('code'), 'code');
      return name === 'instagram' ? {data:[{access_token:'short'}]}
        : {access_token:'long', refresh_token:'offline', expires_in:3600};
    });
    const first = await p.exchange({code:'code', redirectUri});
    assert.equal(first.access_token,'long');
    assert.ok(first.expires_at > Date.now());
    const renewed = await p.refresh(first);
    assert.equal(renewed.access_token,'renewed');
    if (name !== 'instagram') {
      assert.equal(renewed.refresh_token,'offline');
      await assert.rejects(p.refresh(token), /Reconnect/);
    }
  });
}

test('Instagram queries disjoint daily totals and paginated, lifetime feed metrics', async t => {
  const windows = [];
  mock(t, (u, {headers}, q) => {
    assert.equal(headers.Authorization,'Bearer access');
    if (u.pathname.endsWith('/me')) return {id:'app-id', user_id:'ig', username:'Creator'};
    if (u.pathname.endsWith('/ig/insights')) {
      assert.equal(q.metric_type, 'total_value');
      windows.push([+q.since, +q.until]);
      return {data: +q.since === start / 1000 ? [{name:'views',total_value:{value:0}},{name:'reach',total_value:{value:0}}] : []};
    }
    if (u.pathname.endsWith('/ig/media')) return q.after ?
      {data:[{id:'m',timestamp:when.since,media_type:'VIDEO',media_product_type:'REELS',thumbnail_url:'thumb',
        permalink:'link',like_count:3,comments_count:1}]} :
      {data:[], paging:{next:`${u}&after=2`}};
    if (u.pathname.endsWith('/m/insights')) {
      assert.equal(q.metric, 'views'); return {data:[{name:'views',values:[{value:100}]}]};
    }
  });
  assert.deepEqual(await providers.instagram.accounts(token), [{id:'ig',name:'Creator'}]);
  const {days, posts} = await providers.instagram.collect({token, accountId:'ig', ...when});
  assert.deepEqual(windows, [[start/1000,start/1000+86399],[start/1000+86400,start/1000+172799]]);
  assert.deepEqual(days, [{date:when.since,value:0,reach:0}]);
  assert.deepEqual(posts, [{id:'m',date:when.since,title:'',url:'link',thumbnail:'thumb',type:'Reel',
    likes:3,comments:1,value:100,scope:'lifetime'}]);
});

test('Instagram refreshes lifetime posts independently, retaining unavailable views and measured zero', async t => {
  const postSince = '2024-07-01', metricDays = [];
  const media = (id, timestamp) => ({id, timestamp, like_count:2, comments_count:0});
  mock(t, (u, _, q) => {
    if (u.pathname.endsWith('/ig/insights')) { metricDays.push(+q.since); return {data:[]}; }
    if (u.pathname.endsWith('/ig/media')) {
      assert.equal(+q.since, Date.parse(postSince) / 1000);
      assert.equal(+q.until, Date.parse(when.until) / 1000 + 86399);
      return {data:[media('outside','2024-06-30'),media('legacy',postSince),media('unsupported','2026-10-25'),
        media('empty',when.since),media('zero',when.until),media('future','2026-11-03')]};
    }
    if (u.pathname.endsWith('/unsupported/insights')) return Response.json({error:{code:100}}, {status:400});
    if (u.pathname.endsWith('/empty/insights')) return {data:[]};
    if (u.pathname.endsWith('/zero/insights')) return {data:[{name:'views',values:[{value:0}]}]};
  });
  const {posts} = await providers.instagram.collect({token, accountId:'ig', ...when, postSince});
  assert.deepEqual(metricDays,[start/1000,start/1000+86400]);
  assert.deepEqual(posts.map(p => [p.id,p.value,p.likes,p.comments]),[
    ['legacy',null,2,0],['unsupported',null,2,0],['empty',null,2,0],['zero',0,2,0]]);
});

test('Instagram propagates media insight authentication errors even when Graph returns HTTP 400', async t => {
  mock(t, u => {
    if (u.pathname.endsWith('/ig/insights')) return {data:[]};
    if (u.pathname.endsWith('/ig/media')) return {data:[{id:'m',timestamp:when.since}]};
    return Response.json({error:{code:190,message:'secret'}},{status:400});
  });
  await assert.rejects(providers.instagram.collect({token, accountId:'ig', ...when}), e =>
    e.providerCode === 190 && !e.message.includes('secret'));
});

test('LinkedIn uses approved admin pages, Rest.li daily ranges and separate lifetime share/UGC stats', async t => {
  const org = 'urn:li:organization:42', share = 'urn:li:share:1', ugc = 'urn:li:ugcPost:2';
  const postSince = '2026-08-05';
  mock(t, (u, {headers}, q) => {
    assert.equal(headers['X-Restli-Protocol-Version'],'2.0.0');
    assert.match(headers['LinkedIn-Version'], /^\d{6}$/);
    if (u.pathname.endsWith('/organizationAcls')) return q.start ?
      {elements:[{organization:org,role:'ADMINISTRATOR',state:'APPROVED'}]} :
      {elements:[{organization:org,role:'ADMINISTRATOR',state:'REVOKED'}],paging:{links:[{rel:'next',href:'?start=1'}]}};
    if (u.pathname.endsWith('/organizations/42')) return {localizedName:'Org'};
    if (u.pathname.endsWith('/posts')) {
      assert.equal(q.q,'author');
      assert.equal(q.author,org);
      if (q.start) {
        assert.equal(q.start,'100');
        assert.equal(q.after,'opaque+/=');
        return {elements:[{id:ugc,createdAt:0,publishedAt:Date.parse(postSince),commentary:'Refreshed'},
          {id:'urn:li:share:3',createdAt:Date.parse(postSince)-1}]};
      }
      return {elements:[{id:share,createdAt:start,commentary:'Post',content:{media:{id:'urn:li:video:abc'}}}],
        paging:{start:0,count:100,links:[{rel:'next',href:`${u.pathname}${u.search}&start=100&after=opaque%2B%2F%3D`}]}};
    }
    if (u.pathname.includes('/videos/')) return {thumbnail:'https://test.licdn.com/cover.jpg'};
    assert.equal(q.organizationalEntity,org);
    if (q.timeIntervals) {
      assert.equal(q.timeIntervals,`(timeRange:(start:${start},end:${start+172800000}),timeGranularityType:DAY)`);
      return {elements:[{timeRange:{start},totalShareStatistics:{impressionCount:12,clickCount:2,likeCount:-1,shareCount:1}}]};
    }
    if (q.shares === `List(${share})`) return {elements:[{share,totalShareStatistics:{impressionCount:77,likeCount:1,commentCount:5}}]};
    if (q.ugcPosts === `List(${ugc})`) return {elements:[]};
  });
  assert.deepEqual(await providers.linkedin.accounts(token), [{id:org,name:'Org'}]);
  const {days, posts} = await providers.linkedin.collect({token, accountId:org, ...when, postSince});
  assert.deepEqual(days, [{date:when.since,value:12,clicks:2,likes:-1,shares:1}]);
  assert.deepEqual(posts.map(({id,value,scope}) => [id,value,scope]), [[share,77,'lifetime'],[ugc,0,'lifetime']]);
  assert.equal(posts[0].thumbnail,'https://test.licdn.com/cover.jpg');
  assert.equal(posts[1].date,postSince);
});

test('YouTube reports Shorts-only activity, including earlier uploads, with actual daily post metrics', async t => {
  const requests = [];
  const dates = ['2026-11-01','2026-11-02','2026-11-03','2026-11-04','2026-11-05'];
  const ids = Array.from({length:51},(_,i) => `v${i}`);
  mock(t, (u, {headers}, q) => {
    assert.equal(headers.Authorization,'Bearer access');
    if (u.pathname.endsWith('/channels') && q.mine) return q.pageToken ?
      {items:[{id:'ch',snippet:{title:'Channel'}}]} : {items:[],nextPageToken:'next'};
    if (u.pathname.endsWith('/channels')) return {items:[{contentDetails:{relatedPlaylists:{uploads:'uploads'}}}]};
    if (u.pathname.endsWith('/playlistItems')) {
      const page = q.pageToken ? ids.slice(50) : ids.slice(0,50);
      return {nextPageToken:q.pageToken ? undefined : 'next',items:page.map(id => ({snippet:{title:id},contentDetails:{
        videoId:id,videoPublishedAt:'2020-05-02T03:00:00Z'}}))};
    }
    assert.equal(q.ids,'channel==ch');
    assert.equal(q.startDate,when.since);
    assert.equal(q.endDate,dates.at(-1));
    const multi = q.filters?.includes(',');
    assert.equal(q.dimensions, multi ? 'day,creatorContentType,video' : 'day,creatorContentType');
    assert.equal(q.sort,q.dimensions);
    assert.equal(q.maxResults,'200');
    assert.deepEqual(q.metrics.split(',').sort(),['comments','engagedViews','estimatedMinutesWatched','likes','shares','views']);
    const keys = [...q.dimensions.split(','),...q.metrics.split(',')];
    requests.push(q.startIndex);
    const make = (kind,date,id,views) => keys.map(k => ({
      creatorContentType:kind,day:date,video:id,views,estimatedMinutesWatched:3,engagedViews:4,likes:1,comments:0,shares:1
    })[k]);
    let rows;
    if (!q.filters) rows = dates.flatMap(d => [make('SHORTS',d,null,7),make('VIDEO_ON_DEMAND',d,null,999)]);
    else if (multi) {
      assert.equal(q.filters,`video==${ids.slice(0,50).join(',')}`);
      rows = q.startIndex === '201' ? [make('SHORTS',dates[4],'v0',7)] :
        dates.slice(0,4).flatMap(d => ids.slice(0,50).map(id => id === 'v0' ?
          make('SHORTS',d,id,7) : make('VIDEO_ON_DEMAND',d,id,999)));
    } else {
      assert.equal(q.filters,'video==v50');
      rows = [make('LIVE_STREAM',dates[0],null,999)];
    }
    return {columnHeaders:keys.map(name => ({name})),rows};
  });
  assert.deepEqual(await providers.youtube.accounts(token), [{id:'ch',name:'Channel'}]);
  const {days, posts} = await providers.youtube.collect({token, accountId:'ch', since:dates[0], until:dates.at(-1)});
  assert.deepEqual(requests,['1','1','201','1']);
  assert.deepEqual(days.map(d => d.value),[7,7,7,7,7]);
  assert.equal(posts.length,1);
  const p = posts[0];
  assert.equal(p.scope,'period');
  assert.equal(p.id,'v0');
  assert.equal(p.value,35);
  assert.equal(p.engagedViews,20);
  assert.equal(p.date,'2020-05-01');
  assert.deepEqual(p.daily,days);
});

test('untrusted pagination targets do not receive bearer tokens', async t => {
  let calls = 0;
  mock(t, () => { calls++; return {elements:[],paging:{links:[{rel:'next',href:'https://example.test/'}]}}; });
  await assert.rejects(providers.linkedin.accounts(token), /Invalid pagination/);
  assert.equal(calls,1);
});

test('provider failures are not fabricated empty reports and do not echo sensitive data', async t => {
  mock(t, () => Response.json({message:'sensitive-body'}, {status:429}));
  await assert.rejects(providers.instagram.collect({token, accountId:'123', ...when}), err =>
    err.status === 429 && !err.message.includes('sensitive-body'));
});
