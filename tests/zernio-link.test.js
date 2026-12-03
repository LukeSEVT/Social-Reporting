import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { handle } from '../server/http.js';
import { sql } from '../server/db.js';

delete process.env.DATABASE_URL;
delete process.env.SOCIAL_TOKEN_KEY;
delete process.env.ZERNIO_API_KEY;
const origin = 'https://signalnote.apps.grok.bot';
const objectId = () => randomBytes(12).toString('hex');
const account = (profileId,platform='linkedin') => ({_id:objectId(),profileId:{_id:profileId},
  platform,isActive:true,displayName:'Verified Company',metadata:{accountType:'organization'}});

async function setup(t) {
  const sub = randomUUID();
  const s = {profiles:[],accounts:[],deletes:0,listingStatus:200,deleteStatus:200,
    authUrl:'https://zernio.com/connect/welcome?session=fixture'};
  const req = (path, method='GET', data, viewer={}) => handle(new Request(origin+'/api/'+path,{method,
    headers:{origin,'content-type':'application/json'},body:data && JSON.stringify(data)}),path.split('?')[0],{},
    async () => ({kind:'person',stage:'production',sub,...viewer}));
  const bearer = randomUUID();
  t.mock.method(globalThis,'fetch',async (target,init) => {
    const u = new URL(target);
    assert.equal(u.origin,'https://zernio.com');
    assert.equal(init.redirect,'error');
    if (u.pathname === '/api/oauth/register') return Response.json({client_id:'public-fixture'});
    if (u.pathname === '/api/oauth/token') return Response.json({access_token:bearer,refresh_token:'refresh',
      expires_in:3600,token_type:'Bearer'});
    assert.equal(new Headers(init.headers).get('authorization'),`Bearer ${bearer}`);
    const path = u.pathname.replace('/api/v1','');
    if (path === '/profiles' && init.method === 'POST') {
      const profile = {...JSON.parse(init.body),_id:objectId()};
      const existing = s.profiles.find(p => p.externalId === profile.externalId);
      if (existing) return Response.json({},{status:409});
      s.profiles.push(profile);
      if (s.loseCreate) { s.loseCreate=false; throw Error('ambiguous result'); }
      return Response.json({profile});
    }
    if (path === '/profiles') return Response.json({profiles:s.profiles.filter(p => p.externalId === u.searchParams.get('externalId'))});
    if (path.startsWith('/profiles/')) return Response.json({profile:s.profiles.find(p => p._id === path.slice(10))});
    if (path === '/accounts') {
      if (s.listingStatus !== 200) return Response.json({},{status:s.listingStatus});
      // Include a second page and intentionally return nonmatching rows: the
      // app must check ownership, platform and prior membership itself.
      const second = u.searchParams.has('cursor');
      return Response.json({accounts:second ? s.accounts.slice(1) : s.accounts.slice(0,1),
        pagination:{nextCursor:(!second && s.accounts.length > 1) ? 'second' : null}});
    }
    if (path.startsWith('/connect/')) {
      assert.equal(u.searchParams.get('scopes'),'analytics');
      assert.equal(u.searchParams.get('welcome'),path.endsWith('/instagram')?'false':'true');
      s.callback = new URL(u.searchParams.get('redirect_url'));
      s.profile = u.searchParams.get('profileId');
      return Response.json({authUrl:s.authUrl});
    }
    if (path.startsWith('/accounts/')) {
      const id = path.slice(10);
      const a = s.accounts.find(a => a._id === id);
      if (!a) return Response.json({},{status:404});
      if (init.method === 'DELETE') {
        s.deletes++;
        if (s.deleteStatus !== 200) return Response.json({},{status:s.deleteStatus});
        s.accounts = s.accounts.filter(a => a !== undefined && a._id !== id);
      }
      return Response.json({account:a});
    }
    if (path === '/analytics/linkedin/org-aggregate-analytics') return Response.json({success:true,platform:'linkedin',
      accountId:u.searchParams.get('accountId'),metricType:'time_series',metrics:{impressions:{values:[{date:u.searchParams.get('toDate'),value:8}]}}});
    if (path === '/metrics/posts') return Response.json({data:[],pagination:{hasMore:false}});
    throw Error(`Unexpected fixture request: ${path}`);
  });
  const ws = async (viewer) => (await req('workspace','GET',null,viewer)).json();
  assert.equal((await ws()).zernioReady,false);
  const auth = await (await req('zernio/auth/start','POST',{})).json();
  const authQuery = new URL(auth.url).searchParams;
  const callbackPath = new URL(authQuery.get('redirect_uri')).pathname.slice(5) + '?code=c&state='+authQuery.get('state');
  assert.equal((await req(callbackPath)).headers.get('location'),'/?zernio=connected#connections');
  assert.equal((await ws()).zernioReady,true);
  assert.equal((await ws({stage:'preview'})).zernioReady,false);
  const {id:brand} = await (await req('brands','POST',{name:'My brand'})).json();
  const begin = (platform='linkedin',brandId=brand) => req('connect','POST',{brandId,platform});
  const callback = (fields,viewer) => {
    const url = new URL(s.callback.href);
    for (const [k,v] of Object.entries(fields)) url.searchParams.set(k,v);
    return req(url.pathname.slice(5)+url.search,'GET',null,viewer);
  };
  return {s,req,ws,begin,callback,brand,sub};
}

test('hosted account import is brand, stage, platform and prior-snapshot scoped; sync and disconnect use only viewer credentials',async t => {
  const {s,req,ws,begin,callback,brand,sub} = await setup(t);
  assert.equal((await begin('linkedin',randomUUID())).status,404);
  assert.equal(s.profiles.length,0);
  assert.deepEqual(await (await begin()).json(),{url:s.authUrl,managed:true});
  const old = account(s.profile),otherBrand = account(objectId()),otherProvider = account(s.profile,'instagram');
  s.accounts.push(otherBrand,old,otherProvider);
  await begin(); // snapshot includes old, even though it isn't on page 1
  assert.equal(s.profiles.length,1);
  const success = a => ({connected:'linkedin',profileId:s.profile,accountId:a._id,username:'untrusted name'});
  const fresh = account(s.profile); fresh.metadata.accountType='ORGANIZATION'; s.accounts.push(fresh);
  for (const viewer of [{sub:'someone-else'},{stage:'preview'}]) assert.equal((await callback(success(fresh),viewer)).status,400);
  assert.equal((await callback({...success(fresh),profileId:objectId()})).status,400);
  assert.equal((await callback({...success(fresh),connected:'instagram'})).status,400);
  for (const wrong of [otherBrand,otherProvider]) assert.equal((await callback(success(wrong))).status,409);
  s.listingStatus=503;
  assert.equal((await callback(success(fresh))).status,502);
  assert.deepEqual((await ws()).brands[0].accounts,[]);
  s.listingStatus=200;
  const ok = await callback(success(fresh));
  assert.equal(ok.headers.get('location'),`/?brand=${brand}&connected=1#connections`);
  assert.equal((await callback(success(fresh))).status,400);
  const [linked] = (await ws()).brands[0].accounts;
  assert.equal(linked.name,'Verified Company');
  assert.equal(linked.managed,true);
  assert.equal(linked.days[0].value,8);
  assert.equal((await sql('select token_box from connections where owner=$1 and id=$2',[sub,linked.id]))[0].token_box,null);
  const drop = viewer => req('connections','DELETE',{id:linked.id},viewer);
  assert.equal((await drop({stage:'preview'})).status,404);
  fresh.profileId={_id:objectId()};
  assert.equal((await drop()).status,409);
  assert.equal(s.deletes,0);
  assert.equal((await req('sync','POST',{id:linked.id})).status,502);
  fresh.profileId={_id:s.profile};
  s.deleteStatus=500;
  assert.equal((await drop()).status,502);
  assert.equal((await ws()).brands[0].accounts.length,1);
  s.deleteStatus=200;
  assert.equal((await drop()).status,200);
  assert.deepEqual((await ws()).brands[0].accounts,[]);
  assert.equal(s.accounts.includes(fresh),false);
});

test('cancellation, duplicates, personal LinkedIn, expired and superseded attempts never import',async t => {
  const {s,ws,begin,callback,brand,sub} = await setup(t);
  await begin();
  const existing = account(s.profile);
  s.accounts.push(account(s.profile),existing);
  await begin();
  const result = () => ({connected:'linkedin',profileId:s.profile,accountId:existing._id});
  assert.equal((await callback(result())).headers.get('location'),`/?brand=${brand}&connectError=duplicate#connections`);
  await begin();
  assert.equal((await callback({error:'oauth_denied'})).headers.get('location'),`/?brand=${brand}&connectError=cancelled#connections`);
  assert.equal((await callback(result())).status,400);
  await begin();
  const personal = account(s.profile); personal.metadata.accountType='personal'; s.accounts.push(personal);
  assert.equal((await callback({...result(),accountId:personal._id})).headers.get('location'),`/?brand=${brand}&connectError=organization#connections`);
  await begin();
  const first = s.callback;
  await begin(); s.callback=first;
  assert.equal((await callback(result())).status,400);
  await begin();
  await sql('update zernio_link_flows set expires_at=now() where owner=$1',[sub]);
  assert.equal((await callback(result())).status,400);
  assert.deepEqual((await ws()).brands[0].accounts,[]);
});

test('distinct brand profiles, recoverable ambiguous profile create and safe hosted URLs',async t => {
  const {s,req,begin} = await setup(t);
  s.loseCreate=true;
  assert.equal((await begin()).status,502);
  assert.equal((await begin()).status,200);
  assert.equal(s.profiles.length,1);
  const {id} = await (await req('brands','POST',{name:'Second brand'})).json();
  assert.equal((await begin('instagram',id)).status,200);
  assert.equal(s.profiles.length,2);
  assert.notEqual(s.profiles[0].externalId,s.profiles[1].externalId);
  s.authUrl='https://zernio.com.untrusted.example/connect';
  assert.equal((await begin()).status,502);
});
