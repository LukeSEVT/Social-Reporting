import { bearer, chunks, interval, json, oauth, pages, url } from './shared.js';

const api = (path, params) => url(`https://www.googleapis.com/youtube/v3/${path}`, params);
const next = (page, previous) => page.nextPageToken ? url(previous, {pageToken: page.nextPageToken}) : null;
const metricMap = {views: 'value', engagedViews: 'engagedViews', estimatedMinutesWatched: 'watchMinutes',
  likes: 'likes', comments: 'comments', shares: 'shares'};
// YouTube's reporting day is Pacific (including DST), not UTC.
const pacificDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit',
});

// https://developers.google.com/youtube/analytics/channel_reports#time-based
// creatorContentType is a DIMENSION, not a supported filter for this report.
// The channel reports' Filters section permits video as an extra dimension
// only with a multi-video filter; a single-video query already identifies it.
async function* shortsRows({token, accountId, since, until}, ids = []) {
  const multi = ids.length > 1;
  const dimensions = multi ? 'day,creatorContentType,video' : 'day,creatorContentType';
  const query = { ids: `channel==${accountId}`, startDate: since, endDate: until,
    dimensions, metrics: Object.keys(metricMap).join(','), sort: dimensions, maxResults: 200 };
  if (ids.length) query.filters = `video==${ids.join(',')}`;
  for (let startIndex = 1;; startIndex += 200) {
    const report = await json(url('https://youtubeanalytics.googleapis.com/v2/reports', {...query, startIndex}),
      {headers: bearer(token)});
    const rows = report.rows ?? [];
    for (const cells of rows) {
      const rec = Object.fromEntries(report.columnHeaders.map(({name}, i) => [name, cells[i]]));
      if (rec.creatorContentType !== 'SHORTS' || !Number.isFinite(rec.views)) continue;
      const row = { date: rec.day };
      for (const [k,v] of Object.entries(metricMap)) if (Number.isFinite(rec[k])) row[v] = rec[k];
      yield {id: multi ? rec.video : ids[0], row};
    }
    if (rows.length < 200) break;
  }
}

export default {
  ...oauth('YOUTUBE', { authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token' },
  'https://www.googleapis.com/auth/youtube.readonly https://www.googleapis.com/auth/yt-analytics.readonly',
  { access_type: 'offline', prompt: 'consent' }),
  async accounts(token) {
    const accounts = [];
    for await (const {items} of pages(api('channels', {part: 'snippet', mine: true, maxResults: 50}), bearer(token), next)) {
      accounts.push(...items.map(c => ({id: c.id, name: c.snippet.title})));
    }
    return accounts;
  },
  async collect(args) {
    const {token, accountId, since, until} = args, headers = bearer(token);
    interval(since, until);
    const days = [];
    for await (const {row} of shortsRows(args)) days.push(row);

    // Enumerate uploads instead of classifying by duration or truncating to the
    // channel's top 200 videos. Older uploads can receive views in this period.
    const {items} = await json(api('channels', {part: 'contentDetails', id: accountId}), {headers});
    const playlistId = items[0]?.contentDetails?.relatedPlaylists?.uploads;
    if (!playlistId) throw new Error('YouTube uploads playlist not available');
    const videos = new Map(), posts = new Map();
    for await (const page of pages(api('playlistItems', {part: 'snippet,contentDetails', playlistId, maxResults: 50}),
      headers, next)) {
      for (const item of page.items) {
        const {videoId, videoPublishedAt} = item.contentDetails;
        if (videoId && videoPublishedAt) videos.set(videoId, {snippet: item.snippet, date: pacificDate.format(new Date(videoPublishedAt))});
      }
    }
    for (const ids of chunks([...videos.keys()], 50)) {
      for await (const {id, row} of shortsRows(args, ids)) {
        const {snippet, date} = videos.get(id);
        if (!posts.has(id)) posts.set(id, {id, date, title: snippet.title, type: 'Short',
          thumbnail: snippet.thumbnails?.high?.url || snippet.thumbnails?.default?.url || '',
          url: `https://www.youtube.com/shorts/${encodeURIComponent(id)}`, scope: 'period', daily: []});
        const post = posts.get(id);
        post.daily.push(row);
        for (const key of Object.values(metricMap)) if (row[key] !== undefined) post[key] = (post[key] ?? 0) + row[key];
      }
    }
    return {days, posts: [...posts.values()]};
  }
};
