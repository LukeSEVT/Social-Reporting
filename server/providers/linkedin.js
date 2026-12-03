import { bearer, chunks, interval, isoDay, json, oauth, pages, url } from './shared.js';

const api = (path, params) => url(`https://api.linkedin.com/rest/${path}`, params);
const headersFor = token => ({ ...bearer(token), 'LinkedIn-Version': process.env.LINKEDIN_API_VERSION || '202611',
  'X-Restli-Protocol-Version': '2.0.0' });
function next(page, previous) {
  const p = page.paging;
  // Posts author finder can return a short page even when more posts
  // follow. Use the provider's next URL intact (including opaque parameters).
  const href = p?.links?.find(link => link.rel === 'next')?.href;
  if (href) return href;
  if (p?.count > 0 && p.start + p.count < p.total) return url(previous, {start: p.start + p.count});
}
const statKeys = { impressionCount: 'value', uniqueImpressionsCount: 'reach', clickCount: 'clicks',
  shareCount: 'shares', likeCount: 'likes', commentCount: 'comments' };
const metrics = stats => Object.fromEntries(Object.entries(statKeys)
  .filter(([k]) => Number.isFinite(stats[k])).map(([k, v]) => [v, stats[k]]));

async function thumbnail(content, headers) {
  const asset = content.article?.thumbnail ?? content.multiImage?.images?.[0]?.id ?? content.media?.id;
  const kind = /^urn:li:(image|video):/.exec(asset)?.[1];
  if (!kind) return '';
  try {
    const data = await json(api(`${kind}s/${encodeURIComponent(asset)}`), {headers});
    return (kind === 'image' ? data.downloadUrl : data.thumbnail) || '';
  } catch (error) {
    // Reading the post need not grant access to its separately permissioned asset.
    if ([403,404].includes(error.status)) return '';
    throw error;
  }
}

export default {
  ...oauth('LINKEDIN', { authorize: 'https://www.linkedin.com/oauth/v2/authorization',
    token: 'https://www.linkedin.com/oauth/v2/accessToken' }, 'rw_organization_admin r_organization_social'),
  async accounts(token) {
    const headers = headersFor(token), accounts = new Map();
    const acl = api('organizationAcls', { q: 'roleAssignee', role: 'ADMINISTRATOR', state: 'APPROVED', count: 100 });
    for await (const {elements} of pages(acl, headers, next)) {
      for (const {organization, role, state} of elements) {
        if (role !== 'ADMINISTRATOR' || state !== 'APPROVED' || accounts.has(organization)) continue;
        const id = /^urn:li:organization:(\d+)$/.exec(organization)?.[1];
        if (!id) continue;
        const org = await json(api(`organizations/${id}`), {headers});
        accounts.set(organization, {id: organization, name: org.localizedName || org.vanityName || organization});
      }
    }
    return [...accounts.values()];
  },
  async collect({token, accountId, since, until, postSince = since}) {
    const [start, end] = interval(since, until), headers = headersFor(token);
    const [postStart] = interval(postSince, until);
    const org = /^\d+$/.test(accountId) ? `urn:li:organization:${accountId}` : accountId;
    const statsUrl = api('organizationalEntityShareStatistics', {q: 'organizationalEntity', organizationalEntity: org});
    // Rest.li 2.0 punctuation is structural; encode URNs, not lists or records.
    const range = `&timeIntervals=(timeRange:(start:${start},end:${end}),timeGranularityType:DAY)`;
    const series = await json(statsUrl.href + range, {headers});
    const days = series.elements.filter(e => Number.isFinite(e.totalShareStatistics?.impressionCount))
      .map(e => ({date: isoDay(e.timeRange.start), ...metrics(e.totalShareStatistics)}))
      .filter(d => d.date >= since && d.date <= until).sort((a,b) => a.date.localeCompare(b.date));
    const selected = new Map();
    const finder = api('posts', {q: 'author', author: org, sortBy: 'CREATED', count: 100});
    for await (const {elements} of pages(finder, {...headers, 'X-RestLi-Method': 'FINDER'}, next)) {
      for (const post of elements) {
        const at = post.publishedAt ?? post.createdAt;
        if (at >= postStart && at < end && /^urn:li:(share|ugcPost):\d+$/.test(post.id)) selected.set(post.id, post);
      }
      // Older drafts can be published later; use publication time as the filter,
      // not creation-time sorting as a reason to truncate the listing.
    }
    const posts = [];
    for (const [prefix, param] of [['share','shares'], ['ugcPost','ugcPosts']]) {
      const ids = [...selected.keys()].filter(id => id.startsWith(`urn:li:${prefix}:`));
      for (const group of chunks(ids, 50)) {
        const result = await json(`${statsUrl}&${param}=List(${group.map(encodeURIComponent).join(',')})`, {headers});
        const byId = new Map(result.elements.map(e => [e.share ?? e.ugcPost, e.totalShareStatistics]));
        for (const id of group) {
          const p = selected.get(id), content = p.content || {};
          // LinkedIn explicitly omits requested shares with all-zero statistics.
          const stats = byId.get(id) ?? {impressionCount: 0, likeCount: 0, commentCount: 0};
          if (!Number.isFinite(stats.impressionCount)) continue;
          posts.push({ id, title: p.commentary || content.article?.title || '', date: isoDay(p.publishedAt ?? p.createdAt),
            url: `https://www.linkedin.com/feed/update/${id}/`, thumbnail: await thumbnail(content, headers), type: content.media?.id?.split(':')[2]
              || Object.keys(content)[0] || 'Text', likes: stats.likeCount ?? null, comments: stats.commentCount ?? null,
            ...metrics(stats), scope: 'lifetime' });
        }
      }
    }
    return {days, posts};
  }
};
