import test from 'node:test';
import assert from 'node:assert/strict';
import {handle} from '../server/http.js';
import {report} from '../lib/report.js';

// Walk the URLs emitted by the actual router, not independently hardcoded
// callback handlers. Only the external Zernio HTTP service is substituted.
test('one owner consent and hosted Instagram link populate the chosen workspace', async t=>{
  delete process.env.DATABASE_URL;
  delete process.env.SOCIAL_TOKEN_KEY;
  const origin='https://signalnote.apps.grok.bot', profileId='a'.repeat(24), accountId='b'.repeat(24);
  const account={_id:accountId,profileId,platform:'instagram',displayName:'Linked studio',isActive:true};
  let approved=false,callback;
  const api=(path,body)=>{
    const u=new URL(path,origin);
    return handle(new Request(u,{method:body?'POST':'GET',headers:{origin,'content-type':'application/json'},
      body:body?JSON.stringify(body):undefined}),u.pathname.slice(5),{},async()=>({sub:'owner-e2e',kind:'person',stage:'production'}));
  };
  t.mock.method(globalThis,'fetch',async(input,init)=>{
    const u=new URL(input), path=u.pathname, q=u.searchParams;
    assert.equal(u.origin,'https://zernio.com');
    let response;
    if(path==='/api/oauth/register')response={client_id:'client'};
    else if(path==='/api/oauth/token')response={access_token:'test-access',refresh_token:'test-refresh',expires_in:3600,token_type:'Bearer'};
    else if(path.endsWith('/profiles'))response={profile:{_id:profileId}};
    else if(path.endsWith('/accounts'))response={accounts:approved?[account]:[]};
    else if(path.endsWith('/connect/instagram')){
      callback=new URL(q.get('redirect_url'));response={authUrl:'https://zernio.com/connect/hosted'};
    }else if(path.endsWith(`/accounts/${accountId}`))response={account};
    else if(path.endsWith('/instagram/account-insights'))response={success:true,platform:'instagram',accountId,
      dateRange:{since:q.get('fromDate'),until:q.get('toDate')},metricType:'total_value',metrics:{views:{total:9}}};
    else if(path.endsWith('/metrics/posts'))response={data:[],pagination:{hasMore:false}};
    else throw Error(`Unexpected API path: ${path}`);
    return Response.json(response);
  });
  const {id:brandId}=await (await api('/api/brands',{name:'Linked studio'})).json();
  const start=await api('/api/zernio/auth/start',{});
  assert.equal(start.status,200);
  const authorize=new URL((await start.json()).url);
  const redirect=new URL(authorize.searchParams.get('redirect_uri'));
  redirect.searchParams.set('code','verified-by-provider');redirect.searchParams.set('state',authorize.searchParams.get('state'));
  assert.equal((await api(redirect)).headers.get('location'),'/?zernio=connected#connections');
  const link=await api('/api/connect',{brandId,platform:'instagram'});
  assert.equal(link.status,200);
  assert.equal((await link.json()).url,'https://zernio.com/connect/hosted');
  approved=true;
  for(const [k,v] of Object.entries({accountId,profileId,connected:'instagram'}))callback.searchParams.set(k,v);
  const finished=await api(callback);
  assert.equal(finished.status,303);
  assert.match(finished.headers.get('location'),/connected=1/);
  const ws=await (await api('/api/workspace')).json();
  assert.equal(ws.zernioReady,true);
  const [a]=ws.brands.find(b=>b.id===brandId).accounts;
  assert.equal(a.error,undefined);
  assert.equal(a.name,'Linked studio');
  assert.equal(report(a,30).total,270);
});
