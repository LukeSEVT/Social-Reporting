import { bearer, DAY, env, interval, isoDay, json, normalized, oauth, pages, url } from './shared.js';

const host = 'https://graph.instagram.com';
const api = (path, params) => url(`${host}/${process.env.INSTAGRAM_API_VERSION || 'v25.0'}/${path}`, params);
const login = oauth('INSTAGRAM', {
  authorize: 'https://www.instagram.com/oauth/authorize', token: 'https://api.instagram.com/oauth/access_token'
}, 'instagram_business_basic,instagram_business_manage_insights');

async function mediaViews(id, headers) {
  try {
    const insights = await json(api(`${encodeURIComponent(id)}/insights`, {metric: 'views'}), {headers});
    const value = insights.data?.find(x => x.name === 'views')?.values?.[0]?.value;
    return Number.isFinite(value) ? value : null;
  } catch (error) {
    // Code 100 includes unsupported metrics for this media product and posts
    // published before business-account conversion. Don't swallow auth/quota errors.
    if ((error.status === 400 && error.providerCode === 100) || error.status === 404) return null;
    throw error;
  }
}

export default {
  authorize: login.authorize,
  async exchange({code, redirectUri}) {
    // Meta documents this endpoint as multipart/form-data; fetch supplies the boundary.
    const body = new FormData();
    for (const [k,v] of Object.entries({ code, redirect_uri: redirectUri, grant_type: 'authorization_code',
      client_id: env('INSTAGRAM_CLIENT_ID'), client_secret: env('INSTAGRAM_CLIENT_SECRET') })) body.set(k,v);
    const result = await json('https://api.instagram.com/oauth/access_token', { method: 'POST', body });
    const short = normalized(result.data?.[0] ?? result);
    return normalized(await json(url(`${host}/access_token`, { grant_type: 'ig_exchange_token',
      client_secret: env('INSTAGRAM_CLIENT_SECRET'), access_token: short.access_token })));
  },
  async refresh(token) {
    return normalized(await json(url(`${host}/refresh_access_token`, {
      grant_type: 'ig_refresh_token', access_token: token.access_token
    })));
  },
  async accounts(token) {
    const me = await json(api('me', { fields: 'user_id,username' }), { headers: bearer(token) });
    return (me.data ?? [me]).map(({user_id, username}) => ({ id: String(user_id), name: username }));
  },
  async collect({token, accountId, since, until, postSince = since}) {
    const [start, end] = interval(since, until), headers = bearer(token);
    const [postStart] = interval(postSince, until);
    const user = encodeURIComponent(accountId);
    const days = [], posts = [];
    // Views is a total_value-only metric. Query disjoint UTC calendar days; do not
    // distribute a whole-range total, or substitute reach when views is absent.
    for (let t = start; t < end; t += DAY) {
      const {data} = await json(api(`${user}/insights`, { period: 'day', metric_type: 'total_value',
        metric: 'views,reach,likes,comments,shares', since: t / 1000, until: (t + DAY) / 1000 - 1 }), {headers});
      const metrics = Object.fromEntries(data.filter(m => Number.isFinite(m.total_value?.value))
        .map(m => [m.name === 'views' ? 'value' : m.name, m.total_value.value]));
      if (metrics.value !== undefined) days.push({date: isoDay(t), ...metrics});
    }
    const media = api(`${user}/media`, { fields: 'id,caption,timestamp,permalink,media_type,media_product_type,media_url,thumbnail_url,like_count,comments_count',
      since: postStart / 1000, until: end / 1000 - 1, limit: 100 });
    for await (const {data} of pages(media, headers, p => p.paging?.next)) {
      for (const m of data) {
        const date = isoDay(m.timestamp);
        if (date < postSince || date > until) continue;
        const value = date < '2024-07-02' ? null : await mediaViews(m.id, headers);
        posts.push({ id: String(m.id), title: m.caption || '', date, url: m.permalink,
          thumbnail: m.thumbnail_url || (m.media_type === 'VIDEO' ? '' : m.media_url) || '',
          type: m.media_product_type === 'REELS' ? 'Reel' : m.media_type, likes: m.like_count ?? null,
          comments: m.comments_count ?? null, value, scope: 'lifetime' });
      }
    }
    return {days, posts};
  }
};
