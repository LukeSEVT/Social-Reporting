import { handle } from '../../../server/http.js';
import { providers } from '../../../server/providers/index.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

async function route(request, {params}) {
  const {path} = await params;
  return handle(request, path.join('/'), providers);
}
export {route as GET, route as POST, route as DELETE};
