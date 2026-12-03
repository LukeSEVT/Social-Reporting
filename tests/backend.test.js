import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { handle } from '../server/http.js';
import { sql } from '../server/db.js';
import { safeUrl, open, seal } from '../server/security.js';
import { finishedDay, shiftDay } from '../server/workspace.js';

// This suite never touches an external database, OAuth app or access token.
delete process.env.DATABASE_URL;
process.env.SOCIAL_TOKEN_KEY = randomBytes(32).toString('base64');
process.env.YOUTUBE_CLIENT_ID = 'fixture';
process.env.YOUTUBE_CLIENT_SECRET = 'fixture';
process.env.CRON_SECRET = randomBytes(18).toString('hex');
const origin = 'https://signalnote.test';

function harness() {
  const mock = {
    authorize: ({state,redirectUri}) => `https://accounts.google.com/mock?${new URLSearchParams({state,redirectUri})}`,
    exchange: async () => ({access_token:'access-fixture',refresh_token:'refresh-fixture'}),
    accounts: async () => [{id:'channel-a',name:'<Account A>'},{id:'channel-b',name:'Account B'}],
    refresh: async () => ({access_token:'rotated-fixture'}),
    collect: async ({until}) => ({days:[{date:until,value:7,shares:2}], posts:[{
      id:'post',title:'Title',date:until,url:'javascript:noop',thumbnail:'https://i.ytimg.com/test',
      type:'Short',scope:'period',likes:1,comments:0,value:7,daily:[{date:until,value:7,likes:1,comments:0}],
    }]}),
  };
  const user = `viewer-${randomBytes(8).toString('hex')}`;
  const req = (path, method='GET', data, opts={}) => {
    const form = data instanceof URLSearchParams;
    const request = new Request(`${origin}/api/${path}`, {method,headers:{
      ...(method !== 'GET' && {origin}), ...(data && {'content-type':form?'application/x-www-form-urlencoded':'application/json'}),
      ...opts.headers,
    },body:data && (form ? data.toString() : JSON.stringify(data))});
    return handle(request,path.split('?')[0],{youtube:mock,instagram:mock,linkedin:mock},async () => ({
      sub:opts.owner || user,name:'Viewer',kind:opts.kind || 'person',stage:opts.stage || 'production',
    }));
  };
  async function connect(single = false) {
    const {id:brandId} = await (await req('brands','POST',{name:'My brand'})).json();
    const auth = await (await req('connect','POST',{brandId,platform:'youtube',...(!single && {profileUrl:'https://www.youtube.com/@mychannel'})})).json();
    const params = new URL(auth.url).searchParams;
    assert.equal(params.get('redirectUri'), origin+'/api/oauth/youtube/callback');
    const callback = `oauth/youtube/callback?state=${params.get('state')}&code=fake`;
    assert.equal((await req(callback,'GET',null,{owner:'other'})).status,400);
    assert.equal((await req(callback,'GET',null,{stage:'preview'})).status,400);
    if (single) mock.accounts = async () => [{id:'channel-a',name:'Account A'}];
    const response = await req(callback);
    assert.equal((await req(callback)).status,400);
    if (single) {assert.equal(response.status,303); return;}
    const html = await response.text();
    assert.equal(response.status,200,html);
    assert.match(html,/Signalnote/);
    assert.ok(html.includes('&lt;Account A&gt;'));
    assert.ok(html.includes('/@mychannel'));
    assert.ok(!html.includes('access-fixture'));
    const ticket = /name="ticket" value="([^"]+)"/.exec(html)[1];
    const select = (account,opts) => req('oauth/select','POST',new URLSearchParams({ticket,account}),opts);
    assert.equal((await select('channel-z')).status,400);
    assert.equal((await select('channel-a',{owner:'other'})).status,400);
    assert.equal((await select('channel-a',{stage:'preview'})).status,400);
    const success = await select('channel-a');
    assert.equal(success.status,303,await success.text());
    assert.equal(success.headers.get('location'),'/');
    assert.equal((await select('channel-a')).status,400);
  }
  const account = async () => (await (await req('workspace')).json()).brands[0].accounts[0];
  return {mock,req,connect,account,user};
}

test('safe links are HTTPS, credential-free and platform scoped; token boxes bind context', () => {
  for (const url of ['http://youtube.com','https://youtube.com.attacker.test','https://user@youtube.com','file:///tmp','https://youtube.com:8080']) {
    assert.equal(safeUrl(url,'youtube'),null);
  }
  const box = seal({access_token:'fixture'},'owner-a');
  assert.deepEqual(open(box,'owner-a'),{access_token:'fixture'});
  assert.throws(() => open(box,'owner-b'));
});

test('signed-in persons, same-origin mutations, input validation and private responses',async () => {
  const {req} = harness();
  const denied = await handle(new Request(origin), 'workspace', {}, async () => new Response(null,{status:401}));
  assert.equal(denied.status,401);
  assert.equal((await req('workspace','GET',null,{kind:'key'})).status,403);
  for (const bad of ['', 'null','https://not-signalnote.test']) {
    assert.equal((await req('brands','POST',{name:'Bad'},{headers:{origin:bad}})).status,403);
  }
  assert.equal((await req('brands','POST',{name:' '})).status,400);
  const w = await req('workspace');
  assert.match(w.headers.get('cache-control'),/private, no-store/);
  assert.deepEqual((await w.json()).brands,[]);
  assert.equal((await req('connect','POST',{platform:'youtube',brandId:'123'})).status,400);
  assert.equal((await req('cron/refresh')).status,401);
  assert.equal((await req('brands','POST',{name:'x'.repeat(65536)})).status,413);
  assert.equal((await req('oauth/select','POST',new URLSearchParams({ticket:'x'.repeat(65536)}))).status,413);
});

test('workspace creation and OAuth use the public origin behind a rewritten host',async () => {
  const {req} = harness();
  const publicOrigin='https://signalnote.apps.grok.bot';
  const headers={host:'runtime.internal',origin:publicOrigin,'sec-fetch-site':'same-origin'};
  const created=await req('brands','POST',{name:'Gateway workspace'},{headers});
  assert.equal(created.status,201);
  const {id:brandId}=await created.json();
  const connect=await req('connect','POST',{brandId,platform:'youtube'},{headers});
  assert.equal(new URL((await connect.json()).url).searchParams.get('redirectUri'),`${publicOrigin}/api/oauth/youtube/callback`);
  const fallback=await handle(new Request('https://runtime.internal/api/brands',{method:'POST',
    headers:{'content-type':'application/json','x-signalnote-origin':publicOrigin},body:JSON.stringify({name:'Gateway fallback'})}),
    'brands',{},async()=>({sub:'fallback-test',stage:'production',kind:'person'}));
  assert.equal(fallback.status,201);
  for(const origin of ['null','https://other.apps.grok.bot','https://signalnote.apps.grok.bot.invalid']){
    assert.equal((await req('brands','POST',{name:'Rejected'},{headers:{...headers,origin,'x-signalnote-origin':publicOrigin,'x-forwarded-host':'other.apps.grok.bot'}})).status,403);
  }
});

test('brand uniqueness is atomic, owner-scoped, reserved for the sample, and stage-isolated',async () => {
  const {req} = harness();
  for (const name of ['  FORMA STUDIO  ','Forma Studio','forma  studio']) {
    assert.equal((await req('brands','POST',{name})).status,409);
  }
  const results = await Promise.all(['Design','dEsIgN'].map(name => req('brands','POST',{name})));
  assert.deepEqual(results.map(r => r.status).sort(),[201,409]);
  const {id} = await results.find(r => r.status === 201).json();
  assert.deepEqual((await (await req('workspace','GET',null,{stage:'preview'})).json()).brands,[]);
  assert.equal((await req('connect','POST',{platform:'youtube',brandId:id},{stage:'preview'})).status,404);
  assert.equal((await req('brands','POST',{name:'Design'},{stage:'preview'})).status,201);
  assert.equal((await req('brands','POST',{name:'Design'},{owner:'independent'})).status,201);
  assert.equal((await req('workspace','GET',null,{stage:'unknown'})).status,403);
});

test('reporting days use provider calendars on both sides of Pacific midnight and DST',() => {
  for (const [at,expected] of [
    ['2026-03-09T06:59:59Z','2026-03-07'],['2026-03-09T07:00:00Z','2026-03-08'],
    ['2026-11-02T07:59:59Z','2026-10-31'],['2026-11-02T08:00:00Z','2026-11-01'],
  ]) {
    assert.equal(finishedDay('youtube',at),expected);
    assert.equal(finishedDay('instagram',at),shiftDay(at.slice(0,10),-1));
    assert.equal(finishedDay('linkedin',at),shiftDay(at.slice(0,10),-1));
  }
});

test('brand migration preserves existing IDs and avoids previously used suffixes',async () => {
  const db = new PGlite();
  try {
    const migrate = async file => db.exec(await readFile(new URL(`../migrations/${file}`,import.meta.url),'utf8'));
    await migrate('001_workspace.sql');
    const names = ['Garden','GARDEN','Garden (2)','Forma Studio'];
    const ids = names.map(() => crypto.randomUUID());
    for (const [i,name] of names.entries()) {
      await db.query(`insert into brands(id,name,owner,created_at) values($1,$2,'test',$3)`,[ids[i],name,`2020-01-0${i+1}`]);
    }
    await migrate('002_reporting_and_brand_names.sql');
    const {rows} = await db.query('select id,name from brands order by created_at');
    assert.deepEqual(rows.map(r => r.id),ids);
    assert.deepEqual(rows.map(r => r.name),['Garden','GARDEN (3)','Garden (2)','Forma Studio (2)']);
    for (const [name,code] of [[' garden ','23505'],['forma studio','23514']]) {
      await assert.rejects(db.query(`insert into brands(id,name,owner) values($1,$2,'test')`,[crypto.randomUUID(),name]),{code});
    }
  } finally { await db.close(); }
});

test('pending authorization limits restrict requests, not returned account choices',async () => {
  const {req,mock} = harness();
  const {id:brandId} = await (await req('brands','POST',{name:'Authorized accounts'})).json();
  const begin = () => req('connect','POST',{brandId,platform:'youtube'});
  const {url} = await (await begin()).json();
  for (let i=1;i<32;i++) assert.equal((await begin()).status,200);
  assert.equal((await begin()).status,429);
  mock.accounts = async () => Array.from({length:300},(_,i) => ({id:String(i),name:`Channel ${i}`}));
  const callback = await req(`oauth/youtube/callback?state=${new URL(url).searchParams.get('state')}&code=fake`);
  assert.equal(callback.status,200);
  assert.match(await callback.text(),/Channel 299/);
});

test('one-use, owner-bound OAuth selection imports, encrypts and disconnects without exposing credentials',async () => {
  const {req,connect,account,user} = harness();
  await connect();
  const row = await account();
  assert.equal(row.name,'<Account A>');
  assert.equal(row.days[0].shares,2);
  assert.equal(row.posts[0].url,null);
  assert.equal(row.posts[0].thumbnail,'https://i.ytimg.com/test');
  assert.equal(row.posts[0].daily[0].value,7);
  assert.ok(row.lastSync);
  assert.equal(row.reportingEnd,finishedDay('youtube',row.lastSync));
  assert.equal(row.timeZone,'America/Los_Angeles');
  assert.ok(!JSON.stringify(row).includes('fixture'));
  const [stored] = await sql('select token_box from connections where id=$1 and owner=$2',[row.id,user]);
  assert.ok(!stored.token_box.includes('access-fixture'));
  assert.deepEqual((await (await req('workspace','GET',null,{owner:'other'})).json()).brands,[]);
  assert.equal((await req('sync','POST',{id:row.id},{owner:'other'})).status,404);
  assert.equal((await req('sync','POST',{id:row.id},{stage:'preview'})).status,404);
  assert.equal((await req('connections','DELETE',{id:row.id},{stage:'preview'})).status,404);
  assert.equal((await req('connections','DELETE',{id:row.id},{owner:'other'})).status,404);
  assert.equal((await req('connections','DELETE',{id:row.id})).status,200);
  assert.equal(await account(),undefined);
});

test('refresh/retry preserves rotated credentials after downstream failure; cron retries and keeps history',async () => {
  const {mock,req,connect,account,user} = harness();
  await connect(true);
  const original = await account();
  const collect = mock.collect;
  const seen = [];
  mock.collect = async ({token}) => {
    seen.push(token);
    throw Object.assign(new Error('private upstream diagnostic'),{status: seen.length === 1 ? 401 : 400});
  };
  const failed = await req('sync','POST',{id:original.id});
  assert.equal(failed.status,502);
  assert.ok(!(await failed.text()).includes('private upstream'));
  assert.equal(seen.length,2);
  assert.equal(seen[1].refresh_token,'refresh-fixture');
  const after = await account();
  assert.equal(after.lastSync, original.lastSync);
  assert.deepEqual(after.days, original.days);
  mock.collect = async args => {assert.equal(args.token.access_token,'rotated-fixture');return collect(args);};
  await sql("update connections set last_sync=now()-interval '1 day' where owner=$1 and id=$2",[user,original.id]);
  const cron = await req('cron/refresh','GET',null,{headers:{authorization:`Bearer ${process.env.CRON_SECRET}`}});
  assert.equal(cron.status,200,await cron.clone().text());
  assert.equal((await cron.json()).synced,1);
  assert.equal((await account()).error,undefined);
  assert.equal((await account()).days.length,1);
});

test('concurrent sync cannot duplicate work or restore a disconnected account',async () => {
  const {mock,req,connect,account} = harness();
  await connect(true);
  const {id} = await account();
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  mock.collect = async () => {entered.resolve(); await resume.promise; return {days:[],posts:[]};};
  const pending = req('sync','POST',{id});
  await entered.promise;
  assert.equal((await req('sync','POST',{id})).status,409);
  assert.equal((await req('connections','DELETE',{id})).status,200);
  resume.resolve();
  assert.equal((await pending).status,409);
  assert.equal(await account(),undefined);
});

test('incremental lifetime imports refresh the full post window independently of sparse daily metrics',async () => {
  for (const platform of ['instagram','linkedin']) {
    const {user,req,mock,account} = harness();
    const {id:brand} = await (await req('brands','POST',{name:'Metrics'})).json();
    const id = crypto.randomUUID();
    const token = seal({access_token:'fixture'},JSON.stringify([user,brand,platform]));
    await sql(`insert into connections (id,owner,brand_id,platform,account_id,name,token_box) values($1,$2,$3,$4,'acct','Account',$5)`,
      [id,user,brand,platform,token]);
    let runs = 0;
    mock.collect = async ({since,postSince,until}) => {
      assert.equal(until,finishedDay(platform,Date.now()));
      assert.equal(postSince,shiftDay(until,-89));
      if (runs++) assert.equal(since,shiftDay(until,-6));
      return {
        days:[{date:shiftDay(until,-2),value:0},{date:until,reach:3},{date:shiftDay(until,1),value:99}],
        posts:[
          {id:'kept',date:postSince,scope:'lifetime',value:runs},
          ...(runs === 1 ? [{id:'removed',date:shiftDay(until,-50),scope:'lifetime',value:1}] : []),
        ],
      };
    };
    for (let i=0;i<2;i++) assert.equal((await req('sync','POST',{id})).status,200);
    const row = await account();
    const until = finishedDay(platform,row.lastSync);
    assert.equal(row.reportingEnd,shiftDay(until,-2));
    assert.ok(row.days.every(p => p.date <= until));
    assert.deepEqual(row.posts.map(p => [p.id,p.value,p.asOf]),[['kept',2,shiftDay(until,1)]]);
    // Fallback is the collection's intended end, even on a later read when
    // there is no primary metric point available.
    await sql(`update connections set days='[]',intended_end='2025-01-02' where id=$1`,[id]);
    assert.equal((await account()).reportingEnd,'2025-01-02');
    // A legacy UTC-day import included the in-progress Pacific day.
    await sql(`update connections set platform='youtube',intended_end=null,last_sync='2025-02-02T03:00:00Z',
      days='[{"date":"2025-01-31","value":2},{"date":"2025-02-01","value":99},{"date":"2025-02-02","value":99}]'
      where id=$1`,[id]);
    const legacy = await account();
    assert.equal(legacy.reportingEnd,'2025-01-31');
    assert.deepEqual(legacy.days,[{date:'2025-01-31',value:2}]);
  }
});
