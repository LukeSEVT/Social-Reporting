// A date-only provider key is already a market day. Convert instants to market
// days first; then do calendar arithmetic in UTC so DST never adds/skips a day.
const DAY = 86_400_000;
const fields = ['value', 'likes', 'comments'];
const metrics = x => Number.isFinite(x) && x >= 0 ? x : null;
const key = ms => new Date(ms).toISOString().slice(0, 10);
const epoch = day => Date.parse(`${day}T00:00:00Z`);
const shift = (day, distance) => key(epoch(day) + distance * DAY);

function calendar(zone = 'UTC') {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
  });
  return input => {
    if (typeof input === 'string') {
      const day = input.slice(0, 10);
      if (!/^\d{4}-\d\d-\d\d$/.test(day) || !Number.isFinite(epoch(day)) || key(epoch(day)) !== day) return null;
      if (day === input) return day;
      // Naive ISO timestamps denote local wall time, never the server's zone.
      if (/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?$/.test(input)) return day;
      if (!/T.*(?:Z|[+-]\d\d:\d\d)$/i.test(input)) return null;
    } else if (!(input instanceof Date)) return null;
    const instant = new Date(input);
    if (!Number.isFinite(+instant)) return null;
    const parts = Object.fromEntries(formatter.formatToParts(instant).map(p => [p.type, p.value]));
    return `${parts.year}-${parts.month}-${parts.day}`;
  };
}

function byDay(rows, dayOf) {
  const index = new Map();
  for (const row of rows ?? []) {
    const date = dayOf(row?.date);
    // Two daily summaries for one market day are ambiguous, not additive.
    if (date) index.set(date, index.has(date) ? null : row);
  }
  return index;
}

function postForWindow(post, start, end, dayOf, synced, current) {
  const published = dayOf(post?.date);
  if (!published || published > end) return null;
  if (Array.isArray(post.daily)) {
    const index = byDay(post.daily, dayOf);
    const sums = { value: 0, likes: 0, comments: 0 };
    const from = published > start ? published : start;
    for (let t = epoch(from), last = epoch(end); t <= last; t += DAY) {
      const row = index.get(key(t));
      for (const field of fields) {
        const x = metrics(row?.[field]);
        sums[field] = x === null || sums[field] === null ? null : sums[field] + x;
      }
    }
    if (published < start && fields.every(f => sums[f] === 0)) return null;
    return { ...post, ...sums, scope: 'period' };
  }
  const lifetime = post.scope === 'lifetime';
  const exactPeriod = !lifetime && dayOf(post.periodStart) === start && dayOf(post.periodEnd) === end;
  // Publication date identifies lifetime-only posts to display, not a way
  // to attribute those counters to a window or reconstruct a past snapshot.
  if (!exactPeriod && published < start) return null;
  // The current view labels lifetime counters separately: they can be fetched
  // after the last completed reporting day. An explicit end is an as-of view.
  const snapshot = post.asOf == null ? synced : dayOf(post.asOf);
  const usable = exactPeriod || (lifetime && (current || (snapshot && snapshot <= end)));
  const counters = [...fields, ...['reach', 'clicks', 'shares', 'engagedViews', 'watchMinutes'].filter(f => f in post)];
  return {
    ...post,
    ...Object.fromEntries(counters.map(f => [f, usable ? metrics(post[f]) : null])),
    scope: lifetime ? 'lifetime' : 'period',
  };
}

/** Inclusive, adjacent n-calendar-day windows. covered counts observed current
 * days (including explicit zeroes). Incomplete windows have no total. */
export function report(account, n, end) {
  if (!Number.isSafeInteger(n) || n < 1) throw new RangeError('Expected a positive whole number of days');
  const dayOf = calendar(account?.timeZone ?? account?.timezone ?? 'UTC');
  const index = byDay(account?.days, dayOf);
  const synced = dayOf(account?.lastSync);
  const current = end == null;
  const last = current ? dayOf(account?.reportingEnd) ?? synced ?? [...index.keys()].sort().at(-1) ?? null : dayOf(end);
  if (!last) {
    if (end != null) throw new RangeError('Invalid report end date');
    return { total: null, previous: null, change: null, covered: 0, end: null, start: null, points: [], posts: [] };
  }
  const start = shift(last, 1 - n);
  const points = Array.from({ length: n }, (_, i) => {
    const date = shift(start, i);
    return { date, value: metrics(index.get(date)?.value), previous: metrics(index.get(shift(date, -n))?.value) };
  });
  const sum = field => points.every(p => p[field] !== null) ? points.reduce((s, p) => s + p[field], 0) : null;
  const total = sum('value'), previous = sum('previous');
  const posts = (account?.posts ?? []).map(p => postForWindow(p, start, last, dayOf, synced, current)).filter(Boolean);
  posts.sort((a, b) => Number(a.scope === 'lifetime') - Number(b.scope === 'lifetime')
    || (b.value ?? -1) - (a.value ?? -1) || b.date.localeCompare(a.date));
  return {
    total, previous, change: total === null || !previous ? null : Number(((total - previous) / previous * 100).toFixed(1)),
    covered: points.filter(p => p.value !== null).length, end: last, start, points, posts,
  };
}

const sampleEnd = '2026-12-02';
const sampleSync = '2026-12-03T10:30:00Z';
const sampleStart = shift(sampleEnd, -729);
const editorial = [
  'Inside a courtyard house in Kyoto', 'A landscape in three shades of olive',
  'The quiet geometry of a plaster arch', 'Field notes from the Swiss Alps',
  'Two vessels from a Copenhagen ceramics studio', 'How afternoon light changes a concrete wall',
];
const sampleTypes = {
  instagram: ['Carousel', 'Reel', 'Photo'],
  linkedin: ['Article', 'Image', 'Video', 'Document'],
  youtube: ['Short'],
};

function sampleAccount(platform, p) {
  const days = Array.from({ length: 730 }, (_, i) => {
    const trend = 500 + i * 0.9 + 0.36 * Math.max(0, i - 660) ** 2;
    const wave = 1 + 0.15 * Math.sin(i * 0.9 + p) + 0.18 * Math.sin(i * 0.24 - p);
    const peaks = [663, 704, 722].reduce((s, peak) => s + 1400 * Math.exp(-((i - peak - p) ** 2) / 3), 0);
    const value = Math.round((trend * wave + peaks) * [1.6, 0.65, 1.15][p]);
    const rhythm = Math.sin(i * 0.41 + p);
    const count = rate => Math.round(value * rate);
    const extra = platform === 'instagram' ? { reach: count(0.73 + rhythm * 0.08) }
      : platform === 'linkedin' ? { clicks: count(0.024 + rhythm * 0.008) }
      : { engagedViews: count(0.62 + rhythm * 0.09), watchMinutes: count(0.29 + rhythm * 0.05) };
    return { date: shift(sampleStart, i), value, ...extra, likes: count(0.04 + rhythm * 0.01),
      comments: count(0.004 + rhythm * 0.001), shares: count(0.006 + rhythm * 0.002) };
  });
  const posts = editorial.map((_, j) => {
    const i = (j + p * 2) % editorial.length;
    const date = shift(sampleEnd, -[2, 5, 11, 19, 36, 98][j]);
    const base = {
      id: `${platform}-${j + 1}`, title: editorial[i], date,
      url: `https://${['www.instagram.com', 'www.linkedin.com', 'www.youtube.com'][p]}/`,
      thumbnail: `/thumbs/${i + 1}.svg`, type: sampleTypes[platform][j % sampleTypes[platform].length],
    };
    if (j === 1 && platform !== 'youtube') return { ...base, scope: 'lifetime', asOf: sampleSync,
      value: 2431 + p * 201, likes: 109 + p, comments: 12 + p };
    const daily = days.filter(d => d.date >= date).map((d, k) => {
      const value = Math.round(d.value * (0.13 + 0.045 * Math.cos(k + i)) / (1 + k / 30));
      return { date: d.date, value, likes: Math.round(value * 0.045), comments: Math.round(value * 0.007) };
    });
    const sums = Object.fromEntries(fields.map(f => [f, daily.reduce((s, d) => s + d[f], 0)]));
    return { ...base, scope: 'period', periodStart: date, periodEnd: sampleEnd, ...sums, daily };
  });
  return { id: `sample-${platform}`, platform, name: 'Forma Studio', timeZone: platform === 'youtube' ? 'America/Los_Angeles' : 'UTC',
    reportingEnd: sampleEnd, lastSync: sampleSync, days, posts };
}

export const sampleBrand = { id: 'sample', name: 'Forma Studio', accounts: ['instagram', 'linkedin', 'youtube'].map(sampleAccount) };
