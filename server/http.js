import { requireIdentity } from '../cursor/identity.js';
import { browserOrigin, cronAuthorized, HttpError, platforms } from './security.js';
import { begin, choose, createBrand, disconnect, exchange, workspace } from './workspace.js';
import { scheduledSync, sync } from './sync.js';
import { startZernioAuth, finishZernioAuth } from './zernio-auth.js';
import { beginZernio, finishZernio } from './zernio-link.js';
import { listImportable, importAccount } from './zernio-import.js';

const headers = {
  'cache-control':'private, no-store', 'referrer-policy':'no-referrer', 'x-content-type-options':'nosniff',
};
const json = (body, status = 200) => Response.json(body, {status, headers});
const redirect = location => new Response(null, {status:303, headers:{...headers,location}});
const escape = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const unavailable = () => { throw new HttpError(404, 'Not found.'); };

function selection({ticket,choices,profileHint}) {
  const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Choose an account · Signalnote</title><style>body{font:1rem/1.6 system-ui;color:#172125;background:#faf9f6;margin:0}main{max-width:36rem;margin:10vh auto;padding:2rem}select,button{display:block;font:inherit;margin:1rem 0;padding:.6rem;max-width:100%}button{background:#193f37;color:white;border:0;border-radius:.4rem;padding:.65rem 1.4rem}a{color:#193f37}</style>
<main><p>Signalnote / Connections</p><h1>Choose an account</h1><p>Select the account you want to add to this brand.</p>
${profileHint ? `<p>Requested profile: <strong>${escape(profileHint)}</strong>. Confirm it matches the authorized account below.</p>` : ''}
<form action="/api/oauth/select" method="post"><input type="hidden" name="ticket" value="${escape(ticket)}">
<label for="account">Authorized account</label><select required name="account" id="account">${choices.map(a =>
    `<option value="${escape(a.id)}">${escape(a.name)}</option>`).join('')}</select><button>Connect account</button></form>
<a href="/">Cancel and return to workspace</a></main></html>`;
  return new Response(html, {headers:{...headers,'content-type':'text/html; charset=utf-8',
    'content-security-policy':"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"}});
}

async function boundedText(request) {
  const max = 64 * 1024;
  const tooLarge = () => new HttpError(413, 'Request body is too large.');
  if (Number(request.headers.get('content-length')) > max) throw tooLarge();
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks = [];
  let bytes = 0;
  try {
    for (;;) {
      const {value,done} = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > max) { void reader.cancel().catch(() => {}); throw tooLarge(); }
      chunks.push(value);
    }
    return Buffer.concat(chunks,bytes).toString('utf8');
  } finally { reader.releaseLock(); }
}

async function body(request) {
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') throw new HttpError(415, 'Expected JSON.');
  const text = await boundedText(request);
  try {
    const data = JSON.parse(text);
    if (data && typeof data === 'object' && !Array.isArray(data)) return data;
  } catch { /* malformed input */ }
  throw new HttpError(400, 'Invalid JSON body.');
}

export async function handle(request, path, providers, identify = requireIdentity) {
  try {
    const method = request.method;
    if (path === 'cron/refresh' && method === 'GET') {
      if (!cronAuthorized(request)) throw new HttpError(401, 'Unauthorized.');
      const counts = await scheduledSync(providers);
      return counts.failed ? json({...counts, error:'One or more connections could not sync.'}, 502) : json(counts);
    }
    const viewer = await identify(request);
    if (viewer instanceof Response || !viewer?.sub) throw new HttpError(401, 'Sign in to open this workspace.');
    if (viewer.kind !== 'person') throw new HttpError(403, 'A signed-in person is required.');
    const origin = method !== 'GET' ? browserOrigin(request) : null;
    // Verified production person subjects are user:<number>. Leave those
    // untouched so existing rows and credential encryption contexts still work.
    if (!['production','preview'].includes(viewer.stage)) throw new HttpError(403, 'Invalid identity stage.');
    const owner = viewer.stage === 'preview' ? `preview:${viewer.sub}` : viewer.sub;
    if (method === 'POST' && path === 'zernio/auth/start') return json(await startZernioAuth(owner,origin,request.body ? await body(request) : {}));
    if (method === 'POST' && path === 'zernio/import/options') return json(await listImportable(owner,await body(request)));
    if (method === 'POST' && path === 'zernio/import') {
      const imported=await importAccount(owner,await body(request));
      try { await sync(owner,imported.id,providers); }
      catch(err){ if(!(err instanceof HttpError)) throw err; }
      return json(imported,201);
    }
    if (method === 'GET' && (path === 'zernio/auth/callback' || path === 'oauth/zernio/callback')) {
      const flow = await finishZernioAuth(owner,new URL(request.url).searchParams);
      if (flow.brandId) {
        try {
          const {url} = await beginZernio(owner,flow.brandId,flow.platform,flow.origin);
          return redirect(url);
        } catch (err) {
          const query = new URLSearchParams({brand:flow.brandId,link:flow.platform,connectError:err.status===402?'limit':'socialStart'});
          return redirect(`/?${query}#connections`);
        }
      }
      return redirect('/?zernio=connected#connections');
    }
    if (method === 'GET' && path === 'zernio/connect/callback') {
      const {id,brandId,error} = await finishZernio(owner,new URL(request.url).searchParams);
      if (id) {
        try { await sync(owner,id,providers); }
        catch (err) { if (!(err instanceof HttpError)) throw err; }
      }
      const query = new URLSearchParams({brand:brandId,...(error ? {connectError:error} : {connected:'1'})});
      return redirect(`/?${query}#connections`);
    }
    if (method === 'GET' && path === 'workspace') return json(await workspace({...viewer,sub:owner}));
    if (method === 'POST' && path === 'brands') return json(await createBrand(owner, await body(request)), 201);
    if (method === 'POST' && path === 'connect') return json(await begin(owner, await body(request), origin, providers));
    if (method === 'DELETE' && path === 'connections') return json(await disconnect(owner, (await body(request)).id));
    if (method === 'POST' && path === 'sync') return json(await sync(owner, (await body(request)).id, providers));
    let ticket, account;
    if (method === 'GET' && /^oauth\/[a-z]+\/callback$/.test(path)) {
      const platform = path.split('/')[1];
      if (!platforms.includes(platform)) unavailable();
      const result = await exchange(owner, platform, new URL(request.url).searchParams, providers);
      if (result.choices.length !== 1 || result.profileHint) return selection(result);
      ticket = result.ticket;
      account = result.choices[0].id;
    } else if (method === 'POST' && path === 'oauth/select') {
      if (request.headers.get('content-type')?.split(';')[0] !== 'application/x-www-form-urlencoded') {
        throw new HttpError(415, 'Expected account selection form.');
      }
      const form = new URLSearchParams(await boundedText(request));
      ticket = form.get('ticket');
      account = form.get('account');
    } else unavailable();
    const {id} = await choose(owner, ticket, account);
    // The credentials have been saved even if the provider is unavailable.
    // Surface the sanitized error on the connection, with manual retry.
    try { await sync(owner,id,providers); }
    catch (err) { if (!(err instanceof HttpError)) throw err; }
    return new Response(null, {status:303, headers:{...headers, location:'/'}});
  } catch (err) {
    if (err instanceof HttpError) return json({error:err.message}, err.status);
    return json({error:'The request could not be completed.'}, 500);
  }
}
