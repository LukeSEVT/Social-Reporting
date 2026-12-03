import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { sql } from '../server/db.js';
import { startZernioAuth, finishZernioAuth, getZernioKey, hasZernioKey } from '../server/zernio-auth.js';

// All database calls use the migrated in-memory PGlite; all HTTP is mocked.
delete process.env.DATABASE_URL;
const origin = 'https://signalnote.apps.grok.bot', issuer = 'https://zernio.com';
const owners = 'signalnote_oauth.owners';
const callback = state => new URLSearchParams({ state, code: 'code-fixture', iss: issuer });
const expire = owner => sql(`update ${owners} set access_until=now() where owner=$1`, [owner]);
function harness(t) {
  const calls = [];
  const pair = { access_token:'access-fixture', refresh_token:'refresh-fixture', token_type:'Bearer',
    expires_in:3600, scope:'accounts:write analytics:read' };
  const handler = { exchange: () => Response.json(pair), refresh: () => Response.json(pair) };
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(init.method, 'POST');
    assert.equal(init.redirect, 'error');
    if (url === issuer + '/api/oauth/register') {
      const body = JSON.parse(init.body);
      assert.equal(body.token_endpoint_auth_method, 'none');
      assert.deepEqual(body.grant_types, ['authorization_code','refresh_token']);
      assert.equal(body.scope, pair.scope);
      calls.push({type:'registration',body});
      return Response.json({client_id:'public-fixture', redirect_uris:body.redirect_uris, token_endpoint_auth_method:'none'}, {status:201});
    }
    assert.equal(url, issuer + '/api/oauth/token');
    assert.equal(init.headers['content-type'], 'application/x-www-form-urlencoded');
    const body = Object.fromEntries(init.body);
    assert.equal(body.client_id,'public-fixture');
    const type = body.grant_type === 'authorization_code' ? 'exchange' : 'refresh';
    calls.push({type,body});
    return handler[type](body);
  });
  const start = async owner => new URL((await startZernioAuth(owner,origin)).url);
  const connect = async owner => finishZernioAuth(owner,callback((await start(owner)).searchParams.get('state')));
  return {calls,pair,handler,start,connect};
}

test('pinned public registration, least scopes, S256 and one-use stage/owner-bound callback',async t => {
  delete process.env.SOCIAL_TOKEN_KEY;
  const {start,calls} = harness(t);
  const owner = 'user:1';
  for (const bad of [origin+'/',origin+'/path',origin+'.other',origin.replace('https','http'),
    'https://user@signalnote.apps.grok.bot','https://other.apps.grok.bot']) {
    await assert.rejects(startZernioAuth(owner,bad),{status:403});
  }
  assert.equal(calls.length,0);
  const [url] = await Promise.all([start(owner),start('user:2')]);
  assert.equal(calls.filter(c=>c.type==='registration').length,1);
  assert.equal(url.origin + url.pathname, issuer+'/oauth/authorize');
  const p = url.searchParams, uri = origin + '/api/oauth/zernio/callback';
  assert.deepEqual(calls[0].body.redirect_uris,[uri]);
  assert.equal(p.get('scope'),'accounts:write analytics:read');
  assert.equal(p.get('code_challenge_method'),'S256');
  assert.equal(p.get('redirect_uri'),uri);
  const params = callback(p.get('state'));
  for (const other of ['user:2','preview:'+owner]) await assert.rejects(finishZernioAuth(other,params),{status:400});
  const wrongIssuer = new URLSearchParams(params); wrongIssuer.set('iss','https://other.example');
  await assert.rejects(finishZernioAuth(owner,wrongIssuer),{status:400});
  const outcomes = await Promise.allSettled([finishZernioAuth(owner,params),finishZernioAuth(owner,params)]);
  assert.deepEqual(outcomes.map(o=>o.status).sort(),['fulfilled','rejected']);
  const exchange = calls.filter(c=>c.type==='exchange');
  assert.equal(exchange.length,1);
  assert.equal(exchange[0].body.redirect_uri,uri);
  assert.equal(createHash('sha256').update(exchange[0].body.code_verifier).digest('base64url'),p.get('code_challenge'));
  assert.equal(await getZernioKey(owner),'access-fixture');
  assert.equal(await hasZernioKey(owner),true);
  process.env.ZERNIO_API_KEY = 'unrelated-owner-fixture';
  assert.equal(await hasZernioKey('user:2'),false);
  await assert.rejects(getZernioKey('user:2'),{status:409});
});

test('superseded, expired and denied consent never replace an existing grant',async t => {
  const {start,connect,calls} = harness(t);
  const owner = 'pending-owner';
  await connect(owner);
  const begin = async () => callback((await start(owner)).searchParams.get('state'));
  const old = await begin(), expired = await begin();
  await assert.rejects(finishZernioAuth(owner,old),{status:400});
  await sql(`update ${owners} set state_until=now() where owner=$1`,[owner]);
  await assert.rejects(finishZernioAuth(owner,expired),{status:400});
  const denied = await begin();
  denied.set('error','access_denied');
  await assert.rejects(finishZernioAuth(owner,denied),{status:400});
  denied.delete('error');
  await assert.rejects(finishZernioAuth(owner,denied),{status:400});
  assert.equal(calls.filter(c=>c.type==='exchange').length,1);
  assert.equal(await getZernioKey(owner),'access-fixture');
});

test('concurrent refresh rotates once, retains omitted refresh token, and clears only a revoked grant',async t => {
  const {connect,calls,handler,pair} = harness(t);
  const owner = 'refresh-owner';
  process.env.SOCIAL_TOKEN_KEY = randomBytes(32).toString('hex');
  await connect(owner);
  assert.match((await sql(`select token_box from ${owners} where owner=$1`,[owner]))[0].token_box,/^sealed:/);
  handler.refresh = ({refresh_token}) => {
    assert.equal(refresh_token,'refresh-fixture');
    return Response.json({...pair,access_token:'next-access',refresh_token:'next-refresh'});
  };
  await expire(owner);
  assert.deepEqual(await Promise.all(Array.from({length:5},()=>getZernioKey(owner))),Array(5).fill('next-access'));
  assert.equal(calls.filter(c=>c.type==='refresh').length,1);
  handler.refresh = ({refresh_token}) => {
    assert.equal(refresh_token,'next-refresh');
    return Response.json({...pair,refresh_token:undefined,access_token:'newer-access'});
  };
  for (let i=0;i<2;i++) { await expire(owner); assert.equal(await getZernioKey(owner),'newer-access'); }
  await expire(owner);
  handler.refresh = () => Response.json({error:'secret-provider-message'},{status:503});
  await assert.rejects(getZernioKey(owner),e=>e.status===502 && !e.message.includes('secret'));
  assert.equal(await hasZernioKey(owner),true);
  handler.refresh = () => Response.json({error:'invalid_grant'},{status:400});
  await assert.rejects(getZernioKey(owner),{status:409});
  assert.equal(await hasZernioKey(owner),false);
  assert.equal(await hasZernioKey('user:1'),true);
});

test('reconnect fences out a refresh in flight',async t => {
  const {connect,handler,pair} = harness(t);
  const owner = 'race-owner';
  await connect(owner);
  await expire(owner);
  const started = Promise.withResolvers(), resume = Promise.withResolvers();
  handler.refresh = async () => {
    started.resolve();
    await resume.promise;
    return Response.json({...pair,access_token:'obsolete'});
  };
  const delayed = getZernioKey(owner);
  await started.promise;
  handler.exchange = () => Response.json({...pair,access_token:'reconnected'});
  await connect(owner);
  resume.resolve();
  assert.equal(await delayed,'reconnected');
  assert.equal(await getZernioKey(owner),'reconnected');
});
