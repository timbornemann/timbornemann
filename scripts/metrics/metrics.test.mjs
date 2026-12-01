import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { calendarDays, collect, collectAuthoredDays, collectRepos, commitPage, commitStats, DAYS_SHOWN, ownedCommitDays, publicPackageCount, requestData, shift } from './data.mjs';
import { render } from './render.mjs';
import { publish } from '../update-metrics.mjs';

const start = '2024-02-28', end = '2024-03-01';
const contribution = (date, n) => ({ date, contributionCount: n, contributionLevel: n ? 'SECOND_QUARTILE' : 'NONE' });
const graphCalendar = (days, total) => ({ weeks: [{ contributionDays: days }], totalContributions: total });
const hit = (date, key, priv) => ({ date, key, private: priv });
function searchFixture(hits, repoScope = true) {
  return async ({ from, to, page = 1, size = 100, privateOnly = false }) => {
    const rows = hits.filter(h => (!from || h.date >= from) && h.date <= to && (!privateOnly || h.private));
    return { total: rows.length, items: rows.slice((page - 1) * size, page * size), repoScope };
  };
}

test('transient transport failures and rate limits retry, but denied access fails immediately', async () => {
  const waits = [];
  let attempts = 0;
  const response = await requestData('test', {}, 'test source', async () => {
    attempts++;
    if (attempts === 1) throw new Error('connection reset');
    if (attempts === 2) return new Response(null, { status: 429, headers: { 'Retry-After': '4' } });
    return new Response('ok');
  }, async ms => waits.push(ms));
  assert.equal(await response.text(), 'ok');
  assert.deepEqual(waits, [1000, 4000]);
  await assert.rejects(requestData('test', {}, 'test source', async () => new Response(null, { status: 403 }),
    async () => assert.fail('denied access must not retry')), /test source: HTTP 403/);
  let limited = true;
  await requestData('test', {}, 'test source', async () => {
    if (!limited) return new Response('ok');
    limited = false;
    return new Response(null, { status: 403, headers: { 'Retry-After': '60' } });
  }, async ms => assert.equal(ms, 60_000));
  const secondary = [];
  await requestData('test', {}, 'test source', async () => secondary.length < 2
    ? Response.json({ message: 'Secondary rate limit' }, { status: 403 }) : new Response('ok'),
  async ms => secondary.push(ms));
  assert.deepEqual(secondary, [60_000, 120_000]);
});

test('calendar is complete and ordered, including leap day, real zeros and only in-range dates', () => {
  const rows = [contribution(end, 2), contribution('2024-02-27', 8), contribution(start, 0), contribution('2024-02-29', 3)];
  const cal = calendarDays(graphCalendar(rows, 5), start, end);
  assert.deepEqual(cal.days.map(d => d.count), [0, 3, 2]);
  assert.equal(cal.total, 5);
  for (const bad of [rows.slice(1), [...rows, rows[0]], [{ ...rows[0], contributionLevel: 'NEW' }, ...rows.slice(1)],
    [{ ...rows[0], contributionCount: null }, ...rows.slice(1)]]) {
    assert.throws(() => calendarDays(graphCalendar(bad, 5), start, end));
  }
  assert.throws(() => calendarDays(graphCalendar(rows, 4), start, end), /reconcile/);
});

test('commit stats respect empty days, UTC year boundaries, current-day grace, and distinct scopes', () => {
  const days = new Map([['2023-12-30', 14], ['2023-12-31', 2], ['2024-01-01', 1], ['2024-01-03', 5]]);
  assert.deepEqual(commitStats(days, '2023-12-30', '2024-01-04', '2024-01-01'),
    { total: 22, current: 1, best: 3, peak: 5, average: 1.5 });
  assert.equal(commitStats(days, '2023-12-30', '2024-01-05', '2024-01-01').current, 0);
  assert.equal(commitStats(days, '2023-12-30', '2024-01-01', '2023-12-30').current, 3);
  assert.deepEqual(commitStats(new Map(), start, end, start), { total: 0, current: 0, best: 0, peak: 0, average: 0 });
});

test('commit pages normalize author offsets to UTC and discard messages, emails and repository names', () => {
  const body = { total_count: 1, incomplete_results: false, items: [{ sha: 'a'.repeat(40),
    repository: { id: 8, name: 'private-name', private: true },
    commit: { author: { date: '2024-02-29T00:15:00+01:00', email: 'secret@example.org' }, message: 'private text' },
  }] };
  assert.deepEqual(commitPage(body, 1, 100), { total: 1, items: [hit(start, '8:' + 'a'.repeat(40), true)] });
  assert.throws(() => commitPage({ ...body, incomplete_results: true }, 1, 100), /incomplete/);
  assert.throws(() => commitPage({ ...body, items: [] }, 1, 100), /Missing/);
});

test('private-only days count for both streaks and averages, not only the headline', async () => {
  const rows = [hit(start, 'a', false), hit('2024-02-29', 'b', true), hit(end, 'c', false), hit(end, 'd', true)];
  const { days, privateCount, first } = await collectAuthoredDays(searchFixture(rows, false), 'owner', end);
  assert.equal(privateCount, 2);
  assert.deepEqual(commitStats(days, first, end, start), { total: 4, current: 3, best: 3, peak: 2, average: 4 / 3 });
});

test('owned private and public branch histories are pinned, paged, and grouped by UTC author date', async () => {
  const calls = [];
  const graph = async (_, { tips, after }) => {
    calls.push([tips, after]);
    return { nodes: tips.map(id => ({ id, history: {
      nodes: [{ authoredDate: after ? '2024-03-01T04:15:00Z' : '2024-02-29T00:15:00+01:00' }],
      pageInfo: { hasNextPage: id === 'private-tip' && !after, endCursor: 'next' },
    } })) };
  };
  const { days, privateCount } = await ownedCommitDays(graph, 'owner-id', [
    { id: 'public-tip', private: false }, { id: 'private-tip', private: true },
  ], end);
  assert.deepEqual([...days], [[start, 2], [end, 1]]);
  assert.equal(privateCount, 2);
  assert.deepEqual(calls, [[['public-tip', 'private-tip'], null], [['private-tip'], 'next']]);
});

test('owned and external streams reconcile against public/private search, with a fallback on index drift', async () => {
  const external = [hit(start, 'contribution', true)];
  const rows = [...external, hit(start, 'mine', false), hit(end, 'mine2', true)];
  const q = [];
  const search = async args => {
    q.push(args);
    return searchFixture(args.outsideOwner ? external : rows)(args);
  };
  const owned = { days: new Map([[start, 1], [end, 1]]), privateCount: 1 };
  const fast = await collectAuthoredDays(search, 'owner', end, { owned });
  assert.equal(q.some(v => !v.outsideOwner && v.from), false);
  assert.deepEqual([...fast.days], [[start, 2], [end, 1]]);
  const fallback = await collectAuthoredDays(search, 'owner', end, { owned: { ...owned, privateCount: 0 } });
  assert.ok(q.some(v => !v.outsideOwner && v.from));
  assert.deepEqual(fallback.days, fast.days);
  assert.equal(fallback.privateCount, 2);
});

test('an incomplete second search page subdivides the window without double-counting the first page', async () => {
  const rows = Array.from({ length: 102 }, (_, i) => hit(i < 100 ? start : end, String(i), true));
  const full = searchFixture(rows);
  const result = await collectAuthoredDays(async v => {
    if (v.from === start && v.to === end && v.page === 2) return commitPage({ incomplete_results: true }, 2, 100);
    return full(v);
  }, 'owner', end);
  assert.deepEqual([...result.days], [[start, 100], [end, 2]]);
  assert.equal(result.privateCount, 102);
});

test('splits the GitHub 1,000-hit cap, counts a dense day and paginates ordinary days', async () => {
  const rows = Array.from({ length: 1111 }, (_, i) => hit(i < 1004 ? start : end, String(i), i % 2 === 0));
  const { days, privateCount } = await collectAuthoredDays(searchFixture(rows), 'owner', end);
  assert.deepEqual([...days], [[start, 1004], [end, 107]]);
  assert.equal(privateCount, 556);
});

test('rejects duplicate hits, unverified private access or private and all-results snapshots that disagree', async () => {
  const a = hit(start, 'same', false), b = hit(start, 'private', true);
  await assert.rejects(collectAuthoredDays(searchFixture([a, a]), 'owner', end), /Duplicate/);
  await assert.rejects(collectAuthoredDays(searchFixture([a], false), 'owner', end), /private commit access/);
  const noPrivateAuthor = { days: new Map([[start, 1]]), privateCount: 0, privateAccess: true };
  const canRead = async v => searchFixture(v.outsideOwner ? [] : [a], false)(v);
  assert.equal((await collectAuthoredDays(canRead, 'owner', end, { owned: noPrivateAuthor })).privateCount, 0);
  await assert.rejects(collectAuthoredDays(canRead, 'owner', end, { owned: { ...noPrivateAuthor, privateCount: 1 } }), /index returned no private/);
  const fake = searchFixture([a, b]);
  await assert.rejects(collectAuthoredDays(async v => v.privateOnly ? { total: 0, items: [], repoScope: true } : fake(v), 'owner', end), /reconcile/);
  assert.equal((await collectAuthoredDays(searchFixture([]), 'owner', end)).days.size, 0);
});

const repo = (stars, forks, watchers, diskUsage) => ({ stargazerCount: stars, forkCount: forks, watchers: { totalCount: watchers }, diskUsage });
const repoPage = (nodes, more = false, cursor = null, total = 2) => ({ user: { repositories: {
  nodes, totalCount: total, pageInfo: { hasNextPage: more, endCursor: cursor },
} } });

test('owned inventory follows pagination and does not confuse subscriptions with stars', async () => {
  const inventory = await collectRepos(async (_, { after }) => after === null ?
    repoPage([repo(7, 0, 1, 1500)], true, 'cursor') : repoPage([repo(2, 1, 2, 20)]), 'owner');
  assert.deepEqual(inventory, { repositories: 2, stars: 9, forks: 1, watchers: 3, diskKiB: 1520 });
  await assert.rejects(collectRepos(async () => repoPage([repo(7, 0, 1, null)], false, null, 1), 'owner'), /disk usage/);
  await assert.rejects(collectRepos(async () => repoPage([]), 'owner'), /Incomplete/);
});

test('packages uses the published catalog total, not the number of links on page one', () => {
  const list = (n) => `<div id="user-packages-list"><div><h3 class="f5"><svg><path/></svg>${n}</h3></div><a>one row</a></div>`;
  assert.equal(publicPackageCount(list('1,234 packages')), 1234);
  assert.equal(publicPackageCount(list('1 package')), 1);
  assert.equal(publicPackageCount(list('0 packages')), 0);
  for (const page of ['sign in', '<h3>0 packages</h3>', list('Unavailable'), list('')]) {
    assert.throws(() => publicPackageCount(page), /catalog/i);
  }
});

test('an anonymous or bot-scoped profile read must not silently replace the owner snapshot', async () => {
  await assert.rejects(collect('owner', end, { graphql: async () => ({ viewer: { login: 'other' }, user: { login: 'owner' } }) }), /profile owner/);
});

function fixture() {
  const from = shift(end, 1 - DAYS_SHOWN);
  const rows = Array.from({ length: DAYS_SHOWN }, (_, i) => contribution(shift(from, i), i === 1 ? 7 : 0));
  return {
    from, asOf: end, calendar: calendarDays(graphCalendar(rows, 7), from, end),
    profile: { login: 'owner', name: 'A & B', joined: '2020-03-02', followers: 1, opened: 4, reviewed: 2, issues: 0, comments: 3 },
    repos: { repositories: 4, stars: 9, forks: 1, watchers: 3, diskKiB: 1536, packages: 1 },
    commits: { total: 8, current: 0, best: 2, peak: 3, average: 0.25 },
  };
}

test('both standalone layouts contain identical accessible data and one tile per real day', () => {
  const s = fixture();
  const layouts = [render(s), render(s, true)];
  assert.match(layouts[0], /viewBox="0 0 1000 /);
  assert.match(layouts[1], /viewBox="0 0 432 /);
  assert.equal(layouts[0].match(/<desc.*?<\/desc>/)[0], layouts[1].match(/<desc.*?<\/desc>/)[0]);
  for (const svg of layouts) {
    assert.match(svg, /<title id="title">A &amp; B \| GitHub Activities<\/title>/);
    assert.match(svg, /<text class="display"[^>]*>GitHub Activities<\/text>/);
    assert.equal([...svg.matchAll(/<title>\d{4}-\d{2}-\d{2}:/g)].length, DAYS_SHOWN);
    for (const value of ['A &amp; B', 'Joined GitHub 3 years ago', 'Followed by 1 user', 'Authored commits: 8.', 'Pull requests reviewed: 2.',
      'Issues opened: 0.', 'Space used: 1.5 MiB.', 'Public packages: 1.', 'Watchers: 3.', 'daily average 0.25.']) {
      assert.ok(svg.includes(value), value);
    }
    assert.doesNotMatch(svg, /NaN|undefined|<script|foreignObject|Unexpected error/);
  }
});

test('green is confined to the contribution tiles and their legend in both layouts', () => {
  const colors = svg => [...svg.matchAll(/(?:fill|stroke|stop-color)="(#[a-f\d]{6})"/gi)].map(m => m[1]);
  const grey = hex => hex.slice(1, 3) === hex.slice(3, 5) && hex.slice(3, 5) === hex.slice(5);
  const tiles = /<g><title>\d{4}-[\s\S]*?<\/g>/g, key = /<g id="calendar-key">[\s\S]*?<\/g>/;
  for (const svg of [render(fixture()), render(fixture(), true)]) {
    assert.ok(colors(svg.match(tiles).join('')).some(c => !grey(c)));
    assert.ok(colors(svg.match(key)[0]).some(c => !grey(c)));
    assert.ok(colors(svg.replace(tiles, '').replace(key, '')).every(grey));
  }
});

test('a failed refresh leaves both previous files untouched and does not leave temp files', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'github-metrics-test-'));
  const names = ['github-metrics-mobile.svg', 'github-metrics.svg'];
  t.after(async () => {
    for (const name of names) await rm(join(dir, name), { force: true });
    await rmdir(dir);
  });
  for (const name of names) await writeFile(join(dir, name), 'last good');
  await assert.rejects(publish({ directory: dir, source: async () => { throw new Error('incomplete'); } }), /incomplete/);
  for (const name of names) assert.equal(await readFile(join(dir, name), 'utf8'), 'last good');
  await publish({ directory: dir, source: async () => fixture() });
  assert.deepEqual((await readdir(dir)).sort(), names);
  for (const name of names) assert.match(await readFile(join(dir, name), 'utf8'), /<svg/);
});
