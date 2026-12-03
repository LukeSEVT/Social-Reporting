import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { sql } from '../server/db.js';
import { importAccount, listImportable } from '../server/zernio-import.js';

delete process.env.DATABASE_URL;
const oid = () => randomBytes(12).toString('hex');
const account = (profileId, platform='instagram') => ({_id:oid(), platform, profileId, isActive:true,
  username:'studio', metadata:{accountType:'organization'}, accessToken:'never expose'});
const status = code => e => e.status === code;
async function brand(owner) {
  const id = randomUUID();
  await sql('insert into brands(id,name,owner) values($1,$2,$3)', [id,id,owner]);
  return id;
}
async function fixture(t) {
  const owner = randomUUID(), bearer = randomUUID(), brandId = await brand(owner);
  await sql(`insert into signalnote_oauth.owners(owner,token_box,access_until)
    values($1,$2,now()+interval '1 hour')`, [owner,`private:${JSON.stringify({access:bearer})}`]);
  const s = {pages:[[]], calls:[], details:new Map()};
  t.mock.method(globalThis,'fetch',async (target,init)=>{
    const url = new URL(target);
    assert.equal(url.origin,'https://zernio.com');
    assert.equal(init.method,'GET');
    assert.equal(init.redirect,'error');
    assert.equal(new Headers(init.headers).get('authorization'),`Bearer ${bearer}`);
    s.calls.push(url);
    if (url.pathname === '/api/v1/accounts') {
      const page = Number(url.searchParams.get('cursor') || 0);
      assert.equal(url.searchParams.get('limit'),'100');
      return Response.json({accounts:s.pages[page],
        pagination:{nextCursor:page + 1 < s.pages.length ? String(page + 1) : null}});
    }
    const id = url.pathname.split('/').pop();
    assert.equal(url.pathname,`/api/v1/accounts/${id}`);
    const a = s.details.get(id);
    return a ? Response.json({account:a}) : Response.json({},{status:404});
  });
  const args = a => ({brandId, platform:a.platform, accountId:a._id, profileId:a.profileId?._id ?? a.profileId});
  const list = platform => listImportable(owner,{brandId,platform});
  return {owner,brandId,s,args,list};
}

test('options span cursor pages, show only allowed accounts and names, and respect all local bindings',async t=>{
  const {s,owner,brandId,args,list} = await fixture(t);
  const profile = {_id:oid(), name:'Client profile'}, used = oid();
  await sql('update brands set zernio_profile_id=$2 where id=$1', [await brand('another-owner'),used]);
  const a = account(profile,'linkedin'), b = account(profile,'linkedin');
  s.pages = [[account(used,'linkedin'), account(profile), {...a,enabled:false},
    {...a,_id:oid(),isActive:false}, {...a,_id:oid(),needsReconnection:true},
    {...a,_id:oid(),metadata:{accountType:'personal'},profileUrl:'https://linkedin.com/company/fake'},
    {...a,_id:oid(),metadata:{}}, b], [a]];
  a.metadata.accountType = 'ORGANIZATION';
  const expected = v=>({id:v._id, name:'studio',profileId:profile._id,profileName:'Client profile'});
  assert.deepEqual(await list('linkedin'),{accounts:[expected(b),expected(a)]});
  assert.equal(s.calls[1].searchParams.get('cursor'),'1');
  s.details.set(a._id,{...a,displayName:'Verified organization'});
  const saved = await importAccount(owner,{...args(a),name:'Ignore client'});
  assert.equal(saved.brandId,brandId);
  assert.deepEqual(await sql(`select name,profile_id,token_box,imported_preexisting from connections where id=$1`,[saved.id]),
    [{name:'Verified organization',profile_id:profile._id,token_box:null,imported_preexisting:true}]);
  s.pages[1].push(account(oid(),'linkedin'));
  assert.deepEqual(await list('linkedin'),{accounts:[expected(b)]});
  assert.equal(s.calls.at(-1).searchParams.get('profileId'),profile._id);
  await assert.rejects(importAccount(owner,args(a)),status(409));
});

test('explicit selection is owner-, platform-, profile- and remote-detail-verified before any binding',async t=>{
  const {owner,brandId,s,args,list} = await fixture(t);
  const a = account(oid(),'linkedin');
  await assert.rejects(importAccount(owner,{brandId,platform:'linkedin'}),status(400));
  await assert.rejects(list('youtube'),status(400));
  await assert.rejects(importAccount('other-owner',args(a)),status(404));
  const noAuth = randomUUID();
  await assert.rejects(importAccount(noAuth,{...args(a),brandId:await brand(noAuth)}),status(409));
  assert.equal(s.calls.length,0);
  s.details.set(a._id,a); // detail-only accounts must not bypass the picker filters
  await assert.rejects(importAccount(owner,args(a)),status(409));
  s.pages = [[a]];
  for (const change of [{profileId:oid()},{_id:oid()},{isActive:false},{platform:'instagram'},
    {enabled:false},{metadata:{accountType:'personal'}},{needsReconnection:true}]) {
    s.details.set(a._id,{...a,...change});
    await assert.rejects(importAccount(owner,args(a)),status(409));
  }
  s.details.delete(a._id);
  await assert.rejects(importAccount(owner,args(a)),status(409));
  assert.deepEqual(await sql('select zernio_profile_id from brands where id=$1',[brandId]),[{zernio_profile_id:null}]);
  assert.deepEqual(await sql('select id from connections where owner=$1',[owner]),[]);
});

test('competing brands cannot bind a shared profile and a bound brand cannot switch profiles',async t=>{
  const {owner,brandId,s,args} = await fixture(t);
  const second = await brand(owner), profileId = oid();
  const a = account(profileId), b = account(profileId), c = account(oid());
  s.pages = [[a,b,c]];
  for (const v of s.pages[0]) s.details.set(v._id,v);
  const races = await Promise.allSettled([importAccount(owner,args(a)),importAccount(owner,{...args(b),brandId:second})]);
  assert.deepEqual(races.map(r=>r.status).sort(),['fulfilled','rejected']);
  assert.equal(races.find(r=>r.status==='rejected').reason.status,409);
  const [winner] = await sql('select id from brands where zernio_profile_id=$1',[profileId]);
  await assert.rejects(importAccount(owner,{...args(c),brandId:winner.id}),status(409));
  const loser = winner.id === brandId ? second : brandId;
  assert.deepEqual(await sql('select zernio_profile_id from brands where id=$1',[loser]),[{zernio_profile_id:null}]);
  assert.deepEqual(await sql('select brand_id,profile_id from connections where owner=$1',[owner]),
    [{brand_id:winner.id,profile_id:profileId}]);
});

test('a continuing 20th page fails visibly, never returning partial options',async t=>{
  const {s,list} = await fixture(t);
  s.pages = Array.from({length:21},()=>[account(oid())]);
  await assert.rejects(list('instagram'),{status:502,message:/20-page/});
  assert.equal(s.calls.length,20);
});
