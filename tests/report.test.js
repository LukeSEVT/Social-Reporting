import test from 'node:test';
import assert from 'node:assert/strict';
import { report, sampleBrand } from '../lib/report.js';

const row = (date, value) => ({ date, value });

// 180 consecutive market days, with distinct values so an off-by-one error
// in either comparison window changes its total (including across leap day).
const series = Array.from({ length: 180 }, (_, i) =>
  row(new Date(Date.UTC(2023, 9, 4 + i)).toISOString().slice(0, 10), i + 1));
for (const [n, start, total, previous] of [
  [7, '2024-03-25', 1239, 1190],
  [30, '2024-03-02', 4965, 4065],
  [90, '2024-01-02', 12195, 4095],
]) {
  test(`${n}-day report ends on the completed day and compares the adjacent ${n} days`, () => {
    const account = { reportingEnd: '2024-03-31', lastSync: '2024-04-01', days: [...series, row('2024-04-01', 9999)] };
    const r = report(account, n);
    assert.deepEqual([r.start, r.end, r.points.length, r.covered, r.total, r.previous],
      [start, account.reportingEnd, n, n, total, previous]);
    assert.deepEqual(r.points.map(p => p.previous), series.slice(-2 * n, -n).map(p => p.value));

    const missing = report({ ...account, days: series.filter(d => d.date !== start) }, n);
    assert.deepEqual([missing.covered, missing.total, missing.previous, missing.change], [n - 1, null, previous, null]);
  });
}

test('adjacent equal-length windows align by ordinal day and round percent to tenths', () => {
  const account = { days: [row('2024-03-02', 4), row('2024-02-28', 2), row('2024-03-01', 0), row('2024-02-29', 1)] };
  assert.deepEqual(report(account, 2), {
    total: 4, previous: 3, change: 33.3, covered: 2, start: '2024-03-01', end: '2024-03-02', posts: [],
    points: [{ date: '2024-03-01', value: 0, previous: 2 }, { date: '2024-03-02', value: 4, previous: 1 }],
  });
});

test('only observed finite daily counts contribute coverage, independently per window', () => {
  const account = { lastSync: '2025-01-04', days: [row('2025-01-01', 0), row('2025-01-02', 0), row('2025-01-03', 6)] };
  for (const invalid of [undefined, null, NaN, -1, Infinity, '0']) {
    const r = report({ ...account, days: [...account.days, row('2025-01-04', invalid)] }, 2);
    assert.deepEqual([r.total, r.previous, r.change, r.covered], [null, 0, null, 1]);
  }
  const complete = report({ ...account, days: [...account.days, row('2025-01-04', 0)] }, 2);
  assert.deepEqual([complete.total, complete.previous, complete.change], [6, 0, null]);
  const partialPrev = report({ days: account.days.slice(1) }, 2);
  assert.deepEqual([partialPrev.total, partialPrev.previous, partialPrev.change], [6, null, null]);
  assert.equal(report({ days: [row('2025-01-01', 1), row('2025-01-02', 0)] }, 1).change, -100);
});

test('missing account, missing rows, ambiguous daily duplicates and invalid dates', () => {
  assert.equal(report(null, 7).end, null);
  const empty = report({}, 7, '2025-02-01');
  assert.equal(empty.covered, 0);
  assert.ok(empty.points.length === 7 && empty.points.every(p => p.value === null && p.previous === null));
  assert.equal(report({ days: [row('2025-01-01', 1), row('2025-01-01', 2)] }, 1).total, null);
  assert.throws(() => report({}, 1, '2025-02-29'), RangeError);
  assert.throws(() => report({}, 0), RangeError);
});

test('zone-aware instants and local date keys align across the spring DST transition', () => {
  const account = { timezone: 'America/New_York', lastSync: '2024-03-12T02:00:00Z', days: [
    row('2024-03-10T04:30:00Z', 2), row('2024-03-10', 3), row('2024-03-11T00:10:00', 4),
  ] };
  const r = report(account, 3);
  assert.deepEqual([r.start, r.end, r.total], ['2024-03-09', '2024-03-11', 9]);
  assert.equal(report(account, 1, new Date('2024-03-11T03:59:59Z')).total, 3);
});

test('historical activity on old posts counts; absent metrics are unknown, not zero or lifetime', () => {
  const posts = [
    { id: 'old', date: '2022-01-01', scope: 'lifetime', value: 999, daily: [
      { date: '2024-06-01', value: 4, likes: 1, comments: 0 },
      { date: '2024-06-02', value: 3, comments: 1 }, { date: '2024-06-03', value: 20 },
    ] },
    { id: 'partial', date: '2024-05-01', daily: [row('2024-06-01', 100)] },
    { id: 'new', date: '2024-06-02', daily: [row('2024-06-02', 4)] },
    { id: 'future', date: '2024-06-03', value: 20, scope: 'lifetime' },
  ];
  const r = report({ posts }, 2, '2024-06-02');
  assert.deepEqual(r.posts.map(p => [p.id, p.value, p.likes, p.comments, p.scope]), [
    ['old', 7, null, 1, 'period'], ['new', 4, null, null, 'period'], ['partial', null, null, null, 'period'],
  ]);
  assert.equal(posts[0].value, 999);
});

test('lifetime snapshots are separate from period counters and cannot backfill historical totals', () => {
  const account = { reportingEnd: '2024-06-03', lastSync: '2024-06-04', days: [row('2024-06-02', 2), row('2024-06-03', 3)], posts: [
    { id: 'lifetime', date: '2024-06-02', scope: 'lifetime', value: 8, likes: 0, clicks: 4, comments: null },
    { id: 'unknown-range', date: '2024-06-02', scope: 'period', value: 50 },
    { id: 'range', date: '2024-05-01', scope: 'period', value: 3, periodStart: '2024-06-02', periodEnd: '2024-06-03' },
  ] };
  const current = report(account, 2);
  assert.equal(current.total, 5);
  assert.deepEqual(current.posts.map(p => [p.id, p.scope, p.value]), [
    ['range', 'period', 3], ['unknown-range', 'period', null], ['lifetime', 'lifetime', 8],
  ]);
  const lifetime = (a, end) => report(a, 2, end).posts.find(p => p.id === 'lifetime');
  const historical = lifetime(account, account.reportingEnd);
  assert.deepEqual([historical.value, historical.likes, historical.comments, historical.clicks], [null, null, null, null]);
  // An individual observation can predate the sync, e.g. a retained snapshot.
  const observed = { ...account, posts: [{ ...account.posts[0], asOf: '2024-06-03' }] };
  assert.equal(lifetime(observed, '2024-06-03').value, 8);
  assert.equal(lifetime(observed, '2024-06-02').value, null);
  const undated = { ...account, lastSync: null, posts: [null, account.posts[0]] };
  assert.equal(lifetime(undated).likes, 0);
  assert.equal(lifetime(undated).comments, null);
  assert.equal(lifetime(undated, account.reportingEnd).value, null);
});

test('sample covers complete year-over-year comparisons, with rising but variable traffic', () => {
  assert.deepEqual(sampleBrand.accounts.map(a => a.platform), ['instagram', 'linkedin', 'youtube']);
  for (const account of sampleBrand.accounts) {
    const year = report(account, 365);
    assert.equal(year.covered, 365);
    assert.ok(year.change > 0);
    const r = report(account, 30);
    assert.ok(r.total > r.previous && r.points.some((p, i) => i && p.value < r.points[i - 1].value));
    assert.ok(r.posts.some(p => p.date < r.start && p.value > 0 && p.scope === 'period'));
    assert.ok(r.posts.every(p => /^\/thumbs\/[1-6]\.svg$/.test(p.thumbnail)));
    const extras = { instagram: ['reach'], linkedin: ['clicks', 'shares'], youtube: ['engagedViews', 'watchMinutes'] }[account.platform];
    for (const field of extras) {
      assert.ok(account.days.every(d => Number.isInteger(d[field]) && d[field] >= 0));
      assert.ok(new Set(account.days.map(d => d[field])).size > 1);
    }
    if (account.platform === 'youtube') {
      assert.ok(r.posts.every(p => p.type === 'Short' && p.scope === 'period'));
    } else {
      assert.ok(new Set(r.posts.map(p => p.type)).size > 1);
      assert.ok(r.posts.some(p => p.scope === 'lifetime' && p.value > 0));
    }
  }
});
