import { handle } from '../../../server/http.js';
import { providers } from '../../../server/providers/index.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

async function route(request, {params}) {
  const {path} = await params;
  const response = await handle(request, path.join('/'), providers);
  // Browser callbacks are top-level navigations, not fetches. Land back in
  // Connections if consent was cancelled or the provider couldn't finish;
  // never forward provider text, authorization codes, or state to the page.
  if (request.method === 'GET' && path.includes('zernio') && path.includes('callback')
      && response.status >= 400 && request.headers.get('accept')?.includes('text/html')) {
    return new Response(null,{status:303,headers:{location:'/?link_error=1#connections',
      'cache-control':'private, no-store','referrer-policy':'no-referrer'}});
  }
  return response;
}
export {route as GET, route as POST, route as DELETE};
