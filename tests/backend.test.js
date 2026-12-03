import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { handle } from '../server/http.js';
import { sql } from '../server/db.js';
import { safeUrl, open, seal } from '../server/security.js';

// This suite never touches an external database, OAuth app or access token.
delete process.env.DATABASE_URL;
process.env.SOCIAL_TOKEN_KEY = randomBytes(32).toString('base64');
process.env.YOUTUBE_CLIENT_ID = 'fixture';
process.env.YOUTUBE_CLIENT_SECRET = 'fixture';
process.env.CRON_SECRET = randomBytes(18).toString('hex');
const origin = 'https://folio.test';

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
    return handle(request,path.split('?')[0],{youtube:mock},async () => ({
      sub:opts.owner || user,name:'Viewer',kind:opts.kind || 'person',
    }));
  };
  async function connect(single = false) {
    const {id:brandId} = await (await req('brands','POST',{name:'My brand'})).json();
    const auth = await (await req('connect','POST',{brandId,platform:'youtube'})).json();
    const params = new URL(auth.url).searchParams;
    assert.equal(params.get('redirectUri'), origin+'/api/oauth/youtube/callback');
    const callback = `oauth/youtube/callback?state=${params.get('state')}&code=fake`;
    assert.equal((await req(callback,'GET',null,{owner:'other'})).status,400);
    if (single) mock.accounts = async () => [{id:'channel-a',name:'Account A'}];
    const response = await req(callback);
    assert.equal((await req(callback)).status,400);
    if (single) {assert.equal(response.status,303); return;}
    const html = await response.text();
    assert.equal(response.status,200,html);
    assert.ok(html.includes('&lt;Account A&gt;'));
    assert.ok(!html.includes('access-fixture'));
    const ticket = /name="ticket" value="([^"]+)"/.exec(html)[1];
    const select = (account,opts) => req('oauth/select','POST',new URLSearchParams({ticket,account}),opts);
    assert.equal((await select('channel-z')).status,400);
    assert.equal((await select('channel-a',{owner:'other'})).status,400);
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
  for (const bad of ['', 'null','https://not-folio.test']) {
    assert.equal((await req('brands','POST',{name:'Bad'},{headers:{origin:bad}})).status,403);
  }
  assert.equal((await req('brands','POST',{name:' '})).status,400);
  const w = await req('workspace');
  assert.match(w.headers.get('cache-control'),/private, no-store/);
  assert.deepEqual((await w.json()).brands,[]);
  assert.equal((await req('connect','POST',{platform:'youtube',brandId:'123'})).status,400);
  assert.equal((await req('cron/refresh')).status,401);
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
  assert.ok(!JSON.stringify(row).includes('fixture'));
  const [stored] = await sql('select token_box from connections where id=$1 and owner=$2',[row.id,user]);
  assert.ok(!stored.token_box.includes('access-fixture'));
  assert.deepEqual((await (await req('workspace','GET',null,{owner:'other'})).json()).brands,[]);
  assert.equal((await req('sync','POST',{id:row.id},{owner:'other'})).status,404);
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
