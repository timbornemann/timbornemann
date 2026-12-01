import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const DAY = 86_400_000;
export const DAYS_SHOWN = 182;
export const LEVELS = ['NONE', 'FIRST_QUARTILE', 'SECOND_QUARTILE', 'THIRD_QUARTILE', 'FOURTH_QUARTILE'];

export function check(ok, message) {
  if (!ok) throw new Error(message);
}

function count(value, field) {
  check(Number.isSafeInteger(value) && value >= 0, `Missing or invalid count: ${field}.`);
  return value;
}

function dayNumber(date) {
  const ms = Date.parse(`${date}T00:00:00Z`);
  check(/^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(ms) &&
    new Date(ms).toISOString().slice(0, 10) === date, 'Invalid GitHub date.');
  return ms / DAY;
}

export function shift(date, days) {
  return new Date((dayNumber(date) + days) * DAY).toISOString().slice(0, 10);
}

function rangeSize(from, to) {
  return dayNumber(to) - dayNumber(from) + 1;
}

function windowVars(login, from, to) {
  return { login, from: `${from}T00:00:00Z`, to: `${to}T23:59:59Z` };
}

const PROFILE = `query Profile($login: String!, $reviewed: String!) {
  viewer { login }
  user(login: $login) {
    id login name createdAt followers { totalCount }
    pullRequests { totalCount } issues { totalCount } issueComments { totalCount }
  }
  search(type: ISSUE, query: $reviewed, first: 1) { issueCount }
}`;

const REPOS = `query OwnedRepositories($login: String!, $after: String) {
  user(login: $login) {
    repositories(first: 100, after: $after, ownerAffiliations: [OWNER]) {
      totalCount pageInfo { endCursor hasNextPage }
      nodes { stargazerCount forkCount diskUsage watchers { totalCount } visibility defaultBranchRef { target { id } } }
    }
  }
}`;

const HISTORIES = `query AuthoredHistories($tips: [ID!]!, $author: ID!, $after: String) {
  nodes(ids: $tips) { ... on Commit {
    id history(first: 100, author: {id: $author}, after: $after) {
      nodes { authoredDate } pageInfo { hasNextPage endCursor }
    }
  } }
}`;

const CALENDAR = `query Calendar($login: String!, $from: DateTime!, $to: DateTime!) {
  user(login: $login) {
    contributionsCollection(from: $from, to: $to) {
      contributionCalendar { totalContributions weeks { contributionDays { date contributionCount contributionLevel } } }
    }
  }
}`;

// Retry a 403 only if GitHub identifies it as a rate limit, not a permission denial.
export async function requestData(url, init, label, request = fetch, pause = delay) {
  for (let attempt = 0; attempt < 3; attempt++) {
    let response;
    const backoff = 1000 * 2 ** attempt;
    try {
      response = await request(url, { ...init, signal: AbortSignal.timeout(45_000) });
    } catch (error) {
      if (attempt === 2) throw new Error(`${label}: connection failed after 3 attempts (${error.cause?.code || error.name}).`);
      await pause(backoff);
      continue;
    }
    if (response.ok) return response;
    const retryAfter = response.headers.get('retry-after');
    const exhausted = response.headers.get('x-ratelimit-remaining') === '0';
    const message = response.status === 403 ? (await response.clone().json().catch(() => null))?.message : '';
    const throttled = /rate limit|abuse detection/i.test(message ?? '');
    let wait = throttled && !exhausted && retryAfter === null ? 60_000 * 2 ** attempt : backoff;
    if (exhausted && response.headers.has('x-ratelimit-reset')) {
      wait = Math.max(wait, Number(response.headers.get('x-ratelimit-reset')) * 1000 - Date.now() + 1000);
    }
    if (retryAfter !== null) {
      const requested = /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - Date.now();
      if (Number.isFinite(requested)) wait = Math.max(wait, requested);
    }
    await response.body?.cancel();
    check(attempt < 2 && wait <= 120_000 && (response.status === 429 || response.status >= 500 ||
      (response.status === 403 && (exhausted || throttled || retryAfter !== null))),
      `${label}: HTTP ${response.status}. Check GitHub access and rate limits.`);
    await pause(wait);
  }
}

export function githubClient() {
  let token = process.env.METRICS_TOKEN || process.env.GH_TOKEN;
  if (!token && !process.env.GITHUB_ACTIONS) {
    try {
      token = execFileSync('gh', ['auth', 'token', '--hostname', 'github.com'], {
        encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
    } catch { /* The same actionable error applies to both local and CI credentials. */ }
  }
  check(token, 'An owner credential is required. Set METRICS_TOKEN or sign in locally with gh auth login.');
  const headers = { Authorization: `Bearer ${token}`, 'User-Agent': 'github-profile-metrics' };
  const graphql = async (query, variables) => {
    const operation = query.match(/query (\w+)/)[1];
    const response = await requestData('https://api.github.com/graphql', {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, variables }),
    }, `GitHub ${operation}`);
    const result = await response.json();
    check(!result.errors?.length && result.data, `GitHub returned incomplete data for ${operation}; check token access and rate limits.`);
    return result.data;
  };
  let nextSearch = 0;
  const search = async ({ login, from, to, page = 1, size = 100, privateOnly = false, outsideOwner = false }) => {
    // Authenticated commit search has a separate 30 requests/minute budget.
    if (Date.now() < nextSearch) await delay(nextSearch - Date.now());
    nextSearch = Date.now() + 2300;
    const dates = `${from ? from + 'T00:00:00Z..' : '<='}${to}T23:59:59Z`;
    const q = `author:${login} author-date:${dates}${privateOnly ? ' is:private' : ''}${outsideOwner ? ' -user:' + login : ''}`;
    const params = new URLSearchParams({ q, sort: 'author-date', order: 'asc', per_page: size, page });
    const response = await requestData(`https://api.github.com/search/commits?${params}`, {
      headers: { ...headers, Accept: 'application/vnd.github+json' },
    }, `GitHub authored commit search (${from || 'start'} to ${to}, page ${page})`);
    return { ...commitPage(await response.json(), page, size),
      repoScope: (response.headers.get('x-oauth-scopes') || '').split(/,\s*/).includes('repo') };
  };
  return { graphql, search };
}

class IncompleteSearch extends Error {}

export function commitPage(body, page, size) {
  if (body.incomplete_results === true) throw new IncompleteSearch('GitHub returned an incomplete commit search.');
  check(body.incomplete_results === false && Array.isArray(body.items), 'Missing commit search data.');
  const total = count(body.total_count, 'authored commit search');
  check(body.items.length === Math.min(size, Math.max(0, total - (page - 1) * size)), 'Missing authored commit search results.');
  const items = body.items.map(hit => {
    const time = Date.parse(hit.commit?.author?.date);
    check(Number.isFinite(time) && Number.isSafeInteger(hit.repository?.id) && typeof hit.repository.private === 'boolean' &&
      /^[a-f0-9]{40,64}$/.test(hit.sha), 'Unreadable authored commit result.');
    return { date: new Date(time).toISOString().slice(0, 10),
      private: hit.repository.visibility ? hit.repository.visibility === 'private' : hit.repository.private,
      key: `${hit.repository.id}:${hit.sha}` };
  });
  return { total, items };
}

// The signed-in GraphQL user.packages connection can report zero even for public GHCR images.
// The anonymous profile tab exposes GitHub's total across registries, not just one page of links.
export function publicPackageCount(html) {
  const start = html.match(/<div\b[^>]*\bid=["']user-packages-list["'][^>]*>/i);
  check(start, 'Public package catalog unavailable (list is missing).');
  const header = html.slice(start.index + start[0].length).match(/<h3\b[^>]*>([\s\S]*?)<\/h3>/i)?.[1];
  const label = header?.replace(/<[^>]*>/g, '').trim();
  const match = label?.match(/^(\d+|\d{1,3}(?:,\d{3})+) packages?$/i);
  check(match, 'Public package catalog count is missing; refusing to publish an invented zero.');
  return count(Number(match[1].replaceAll(',', '')), 'public packages');
}

async function fetchPackageCount(login) {
  const url = `https://github.com/${encodeURIComponent(login)}?tab=packages`;
  const response = await requestData(url, {
    redirect: 'error',
    headers: { Accept: 'text/html', 'Accept-Language': 'en', 'User-Agent': 'github-profile-metrics' },
  }, 'Public package catalog');
  return publicPackageCount(await response.text());
}

export async function collectRepos(graphql, login, onRepo = () => {}) {
  const totals = { repositories: 0, stars: 0, forks: 0, watchers: 0, diskKiB: 0 };
  const cursors = new Set();
  let after = null;
  let expected;
  do {
    const page = (await graphql(REPOS, { login, after })).user.repositories;
    const n = count(page.totalCount, 'owned repositories');
    expected ??= n;
    check(n === expected && Array.isArray(page.nodes), 'Repository inventory changed or is incomplete.');
    for (const repo of page.nodes) {
      totals.repositories++;
      totals.stars += count(repo.stargazerCount, 'stargazers');
      totals.forks += count(repo.forkCount, 'forks');
      totals.watchers += count(repo.watchers?.totalCount, 'watchers');
      totals.diskKiB += count(repo.diskUsage, 'disk usage');
      onRepo(repo);
    }
    check(typeof page.pageInfo?.hasNextPage === 'boolean', 'Missing repository pagination.');
    if (!page.pageInfo.hasNextPage) break;
    after = page.pageInfo.endCursor;
    check(typeof after === 'string' && after && !cursors.has(after), 'Invalid repository pagination cursor.');
    cursors.add(after);
  } while (true);
  check(totals.repositories === expected, 'Incomplete owned repository inventory.');
  return totals;
}

export async function ownedCommitDays(graphql, author, tips, asOf) {
  const days = new Map();
  let privateCount = 0;
  async function read(batch, after) {
    const { nodes } = await graphql(HISTORIES, { tips: batch.map(t => t.id), author, after });
    check(nodes.length === batch.length, 'Incomplete default-branch history.');
    return nodes.map((node, i) => {
      check(node?.id === batch[i].id && Array.isArray(node.history?.nodes), 'Default-branch history is not readable.');
      for (const commit of node.history.nodes) {
        const time = Date.parse(commit.authoredDate);
        check(Number.isFinite(time), 'Invalid commit author timestamp.');
        const date = new Date(time).toISOString().slice(0, 10);
        if (date > asOf) continue;
        days.set(date, (days.get(date) ?? 0) + 1);
        if (batch[i].private) privateCount++;
      }
      const info = node.history.pageInfo;
      check(typeof info?.hasNextPage === 'boolean' && (!info.hasNextPage || info.endCursor), 'Missing commit history cursor.');
      return info.hasNextPage ? info.endCursor : null;
    });
  }
  for (let i = 0; i < tips.length; i += 8) {
    const batch = tips.slice(i, i + 8);
    const more = await read(batch, null);
    for (const [j, initial] of more.entries()) {
      const seen = new Set();
      for (let cursor = initial; cursor !== null;) {
        check(!seen.has(cursor), 'Repeated commit history cursor.');
        seen.add(cursor);
        [cursor] = await read([batch[j]], cursor);
      }
    }
  }
  return { days, privateCount, privateAccess: tips.some(tip => tip.private) };
}

export async function collectAuthoredDays(search, login, asOf, { owned, outsideOwner = false } = {}) {
  const base = { login, to: asOf, outsideOwner };
  const privateHits = await search({ ...base, privateOnly: true, size: 1 });
  check(outsideOwner || privateHits.total > 0 || privateHits.repoScope || owned?.privateAccess,
    'Cannot verify private commit access. Give the owner METRICS_TOKEN read access to private repository contents.');
  check(!owned?.privateCount || privateHits.total > 0, 'Private history is visible but the commit index returned no private commits.');
  const all = await search({ ...base, size: 1 });
  const days = new Map();
  const first = all.items[0]?.date ?? asOf;
  const sum = map => [...map.values()].reduce((a, b) => a + b, 0);
  if (owned) {
    const other = await collectAuthoredDays(search, login, asOf, { outsideOwner: true });
    // The pinned Git histories avoid expensive global searches. Only use them if both
    // independent index totals agree; an index lag or history difference takes the search-only path.
    const inRange = [...owned.days.keys(), ...other.days.keys()].every(d => d >= first && d <= asOf);
    if (inRange && sum(owned.days) + sum(other.days) === all.total && owned.privateCount + other.privateCount === privateHits.total) {
      for (const map of [owned.days, other.days]) for (const [d, n] of map) days.set(d, (days.get(d) ?? 0) + n);
      return { days, first, privateCount: privateHits.total };
    }
  }
  async function window(from, to) {
    const query = { login, from, to, outsideOwner };
    const split = async () => {
      // GitHub caps search pagination at 1,000 hits; one UTC day already is an exact daily bucket.
      if (from === to) {
        const head = await search({ ...query, size: 1 });
        const priv = await search({ ...query, privateOnly: true, size: 1 });
        check(priv.total <= head.total, 'Private daily count exceeds the authored total.');
        days.set(from, head.total);
        return priv.total;
      }
      const mid = shift(from, Math.floor(rangeSize(from, to) / 2) - 1);
      const left = await window(from, mid);
      return left + await window(shift(mid, 1), to);
    };
    try {
      const head = await search(query);
      if (head.total > 1000) return split();
      let privateCount = 0;
      const seen = new Set(), partial = new Map();
      for (let page = 1; page <= Math.ceil(head.total / 100); page++) {
        const batch = page === 1 ? head : await search({ ...query, page });
        check(batch.total === head.total, 'Commit search changed while paging; retry the run.');
        for (const hit of batch.items) {
          check(hit.date >= from && hit.date <= to && !seen.has(hit.key), 'Duplicate or out-of-range authored commit.');
          seen.add(hit.key);
          partial.set(hit.date, (partial.get(hit.date) ?? 0) + 1);
          privateCount += Number(hit.private);
        }
      }
      check(seen.size === head.total, 'Incomplete authored commit window.');
      for (const [d, n] of partial) days.set(d, n);
      return privateCount;
    } catch (error) {
      if (error instanceof IncompleteSearch) return split();
      throw error;
    }
  }
  const privateCount = all.total ? await window(first, asOf) : 0;
  check(privateCount === privateHits.total && sum(days) === all.total,
    'Authored commit dates do not reconcile with the all-repository and private-only totals; retry the run.');
  return { days, first, privateCount };
}

export function commitStats(days, joined, asOf, periodStart) {
  const totalDays = rangeSize(joined, asOf);
  check(totalDays > 0 && periodStart <= asOf, 'Invalid account or reporting dates.');
  let total = 0, run = 0, best = 0, yesterday = 0, recent = 0, peak = 0;
  for (let i = 0; i < totalDays; i++) {
    const date = shift(joined, i);
    const n = days.get(date) ?? 0; // Every window was reconciled before zero-filling inactive dates.
    total += n;
    yesterday = run;
    run = n > 0 ? run + 1 : 0;
    best = Math.max(best, run);
    if (date >= periodStart) {
      recent += n;
      peak = Math.max(peak, n);
    }
  }
  return { total, current: run || yesterday, best, peak, average: recent / rangeSize(periodStart, asOf) };
}

export function calendarDays(calendar, from, to) {
  const expected = rangeSize(from, to);
  const days = new Map();
  for (const week of calendar.weeks) {
    for (const { date, contributionCount, contributionLevel } of week.contributionDays) {
      dayNumber(date);
      if (date < from || date > to) continue;
      const level = LEVELS.indexOf(contributionLevel);
      check(!days.has(date) && level !== -1, 'Duplicate date or unknown level in the contribution calendar.');
      days.set(date, { date, count: count(contributionCount, 'daily contributions'), level });
    }
  }
  check(days.size === expected, 'Missing dates in the contribution calendar.');
  const ordered = [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
  const total = ordered.reduce((n, d) => n + d.count, 0);
  check(total === count(calendar.totalContributions, 'calendar total'), 'Contribution calendar total does not reconcile.');
  return { days: ordered, total };
}

export async function collect(login, asOf, { graphql, search } = githubClient(), packages = fetchPackageCount) {
  const data = await graphql(PROFILE, { login, reviewed: `is:pr reviewed-by:${login}` });
  const u = data.user;
  check(u && u.login.toLowerCase() === login.toLowerCase() && data.viewer?.login.toLowerCase() === login.toLowerCase(),
    'METRICS_TOKEN must belong to the profile owner; refusing to substitute a public-only snapshot.');
  const joined = u.createdAt.slice(0, 10);
  check(rangeSize(joined, asOf) > 0, 'Invalid account creation date.');
  const from = shift(asOf, 1 - DAYS_SHOWN);
  const profile = {
    login: u.login, name: u.name || u.login, joined, followers: count(u.followers?.totalCount, 'followers'),
    opened: count(u.pullRequests?.totalCount, 'pull requests opened'),
    reviewed: count(data.search?.issueCount, 'pull requests reviewed'),
    issues: count(u.issues?.totalCount, 'issues opened'), comments: count(u.issueComments?.totalCount, 'issue comments'),
  };
  const tips = [];
  const repos = await collectRepos(graphql, login, repo => {
    if (repo.defaultBranchRef) {
      check(repo.defaultBranchRef.target?.id && ['PUBLIC', 'PRIVATE', 'INTERNAL'].includes(repo.visibility), 'Incomplete default-branch metadata.');
      tips.push({ id: repo.defaultBranchRef.target.id, private: repo.visibility === 'PRIVATE' });
    }
  });
  repos.packages = count(await packages(login), 'public packages');
  const c = (await graphql(CALENDAR, windowVars(login, from, asOf))).user.contributionsCollection.contributionCalendar;
  const calendar = calendarDays(c, from, asOf);
  let owned;
  try {
    owned = await ownedCommitDays(graphql, u.id, tips, asOf);
  } catch {
    console.warn('Default-branch histories unavailable; verifying all authored dates via the commit index.');
  }
  const daily = await collectAuthoredDays(search, login, asOf, { owned });
  const commits = commitStats(daily.days, daily.first, asOf, from);
  return { profile, repos, calendar, commits: { ...commits, privateCount: daily.privateCount }, from, asOf };
}
