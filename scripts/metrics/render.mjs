import { DAYS_SHOWN } from './data.mjs';

const ink = '#f3f3f3', muted = '#bdbdbd', line = '#414141', card = '#202020';
// Top, sun-facing side and shaded side of each contribution level.
const moss = [
  ['#414141', '#323232', '#292929'], ['#437768', '#325e53', '#254a44'],
  ['#59a87c', '#41815e', '#306249'], ['#89cf84', '#659c64', '#487b51'],
  ['#c5f58e', '#94bd6a', '#729750'],
];
const num = new Intl.NumberFormat('en-US');
const decimal = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const monthFmt = new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' });
const dateFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const shortDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const date = (d) => new Date(d + 'T00:00:00Z');
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);
const p = (n) => Math.round(n * 10) / 10;

function text(x, y, value, { size = 16, fill = ink, weight = 400, face = 'sans', anchor = 'start', tracking = 0 } = {}) {
  return `<text class="${face}" x="${p(x)}" y="${p(y)}" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}" letter-spacing="${tracking}">${esc(value)}</text>`;
}
const micro = (x, y, label, options = {}) => text(x, y, label, { size: 12, fill: muted, face: 'mono', tracking: 1.1, ...options });
const rect = (x, y, w, h, fill, r = 0, stroke = 'none') =>
  `<rect x="${p(x)}" y="${p(y)}" width="${p(w)}" height="${p(h)}" rx="${r}" fill="${fill}" stroke="${stroke}"/>`;
const rule = (x1, y1, x2, y2) => `<path d="M${p(x1)} ${p(y1)}L${p(x2)} ${p(y2)}" fill="none" stroke="${line}"/>`;
const poly = (points, fill) => `<path fill="${fill}" d="M${points.map(([x, y]) => `${p(x)} ${p(y)}`).join('L')}Z"/>`;

function joinedAgo(joined, asOf) {
  const years = Number(asOf.slice(0, 4)) - Number(joined.slice(0, 4)) - Number(asOf.slice(5) < joined.slice(5));
  return years ? `Joined GitHub ${years} year${years === 1 ? '' : 's'} ago` : 'Joined GitHub less than a year ago';
}

function storage(kib) {
  if (kib < 1024) return [num.format(kib), 'KiB'];
  const useGiB = kib >= 1024 ** 2;
  return [new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 }).format(kib / (useGiB ? 1024 ** 2 : 1024)), useGiB ? 'GiB' : 'MiB'];
}

function calendarPanel(x, y, w, h, s, small) {
  const pad = small ? 16 : 24;
  const out = [rect(x, y, w, h, 'url(#field)', 15, line)];
  out.push(text(x + pad, y + 34, 'Contribution calendar', { size: small ? 20 : 25, weight: 600 }));
  const start = s.from.slice(0, 4) === s.asOf.slice(0, 4) ? shortDate : dateFmt;
  out.push(text(x + pad, y + 57, `${start.format(date(s.from))} to ${dateFmt.format(date(s.asOf))}`, { size: small ? 13 : 15, fill: muted }));
  out.push(text(x + w - pad, y + 35, num.format(s.calendar.total), { size: small ? 29 : 34, anchor: 'end', weight: 600 }));
  out.push(text(x + w - pad, y + 56, 'contributions', { size: small ? 13 : 15, fill: muted, anchor: 'end' }));

  const { days } = s.calendar;
  const startDay = (date(days[0].date).getUTCDay() + 6) % 7;
  const columns = Math.ceil((startDay + days.length) / 7);
  const vx = small ? -6.7 : -13, vy = small ? 6.9 : 9.8;
  const uy = small ? -1.06 : -2.1, base = y + (small ? 145 : 173);
  const ox = x + pad - 7 * vx;
  const ux = (x + w - pad - ox) / columns;
  const gap = 0.91, max = Math.max(1, ...days.map((d) => d.count));
  let month = '', lastLabelX = -Infinity;
  const labels = [];
  for (const [i, d] of days.entries()) {
    const week = Math.floor((startDay + i) / 7), weekday = (startDay + i) % 7;
    const px = ox + week * ux + weekday * vx, py = base + week * uy + weekday * vy;
    const height = d.count === 0 ? 1.6 : 3 + (small ? 25 : 46) * Math.log1p(d.count) / Math.log1p(max);
    const u = [px + ux * gap, py + uy * gap], v = [px + vx * gap, py + vy * gap];
    const uv = [u[0] + vx * gap, u[1] + vy * gap];
    const lift = ([a, b]) => [a, b - height];
    const [top, right, front] = moss[d.level];
    out.push(`<g><title>${d.date}: ${num.format(d.count)} contribution${d.count === 1 ? '' : 's'}</title>` +
      poly([lift(v), lift(uv), uv, v], front) + poly([lift(uv), lift(u), u, uv], right) +
      poly([[px, py - height], lift(u), lift(uv), lift(v)], top) + '</g>');
    const currentMonth = d.date.slice(0, 7);
    if (month !== currentMonth) {
      month = currentMonth;
      const lx = ox + week * ux + 7 * vx;
      if (lx - lastLabelX >= (small ? 31 : 42)) {
        const ly = base + week * uy + 7 * vy;
        labels.push(rule(lx + 2, ly + 3, lx + 2, ly + 8),
          text(lx, ly + 22, monthFmt.format(date(d.date)), { size: small ? 12 : 14, fill: muted, face: 'mono' }));
        lastLabelX = lx;
      }
    }
  }
  out.push(...labels, rule(x + pad, y + h - 36, x + w - pad, y + h - 36));
  out.push(text(x + pad, y + h - 13, small ? '26 weeks / Mon to Sun' : '26 weeks  /  Monday to Sunday', { size: small ? 12 : 14, fill: muted }));
  const end = x + w - pad;
  out.push(text(end - 109, y + h - 13, 'Less', { size: 12, fill: muted, anchor: 'end' }));
  out.push('<g id="calendar-key">' + moss.map(([fill], i) => rect(end - 102 + i * 14, y + h - 23, 10, 10, fill, 2)).join('') + '</g>');
  out.push(text(end, y + h - 13, 'More', { size: 12, fill: muted, anchor: 'end' }));
  return out.join('\n');
}

function rhythm(x, y, w, title, timeframe, pairs, small) {
  const pad = small ? 16 : 21, h = small ? 102 : 111;
  const out = [rect(x, y, w, h, card, 12, line),
    text(x + pad, y + 28, title, { size: small ? 18 : 20, weight: 600 }),
    micro(x + w - pad, y + 26, timeframe, { size: small ? 10 : 11, anchor: 'end' })];
  for (const [i, [value, label]] of pairs.entries()) {
    const xx = x + pad + i * (w / 2);
    if (i) out.push(rule(xx - pad, y + 45, xx - pad, y + h - 13));
    out.push(text(xx, y + h - 32, value, { size: small ? 29 : 32, weight: 600 }),
      text(xx, y + h - 13, label, { size: small ? 13 : 14, fill: muted }));
  }
  return out.join('\n');
}

function metricSection(x, y, w, title, scope, items, small) {
  const gap = 39, pad = small ? 15 : 17, row = small ? 69 : 79;
  const cols = small ? 2 : items.length;
  const wideFirst = small && items.length % 2 !== 0;
  const slots = items.length + Number(wideFirst), rows = Math.ceil(slots / cols), cw = w / cols;
  const out = [text(x, y + 25, title, { size: small ? 23 : 26, weight: 600 }),
    micro(x + w, y + 22, scope, { size: small ? 10 : 11, anchor: 'end' }),
    rect(x, y + gap, w, rows * row, card, 12, line)];
  for (const [i, [label, value, unit]] of items.entries()) {
    const slot = i + Number(wideFirst && i > 0), col = slot % cols, r = Math.floor(slot / cols);
    const xx = x + col * cw, yy = y + gap + r * row;
    if (col) out.push(rule(xx, yy + 11, xx, yy + row - 11));
    if (!col && r) out.push(rule(x + 2, yy, x + w - 2, yy));
    const flat = wideFirst && i === 0;
    const whole = unit ? `${value} ${unit}` : value;
    out.push(text(xx + pad, yy + (flat ? 44 : row - 37), whole, {
      size: unit ? (small ? 23 : 24) : (small ? 27 : 32), weight: 600,
    }));
    out.push(text(flat ? x + w - pad : xx + pad, yy + (flat ? 41 : row - 14), label,
      { size: small ? 14 : 15, fill: muted, anchor: flat ? 'end' : 'start' }));
  }
  return { svg: out.join('\n'), end: y + gap + rows * row };
}

export function render(s, small = false) {
  const heading = 'GitHub Activities';
  const w = small ? 432 : 1000, margin = small ? 18 : 34, area = w - 2 * margin;
  const { profile: a, repos: r, commits: c } = s;
  const age = joinedAgo(a.joined, s.asOf), follows = `Followed by ${num.format(a.followers)} ${a.followers === 1 ? 'user' : 'users'}`;
  const [disk, unit] = storage(r.diskKiB);
  const activity = [
    ['Authored commits', num.format(c.total)], ['Pull requests opened', num.format(a.opened)],
    ['Pull requests reviewed', num.format(a.reviewed)], ['Issues opened', num.format(a.issues)], ['Issue comments', num.format(a.comments)],
  ];
  const inventory = [
    ['Repositories', num.format(r.repositories)], ['Stargazers', num.format(r.stars)], ['Forks', num.format(r.forks)],
    ['Watchers', num.format(r.watchers)], ['Space used', disk, unit], ['Public packages', num.format(r.packages)],
  ];
  const out = [];
  const top = small ? 30 : 38;
  // A miniature contour mark echoes the three exposed faces of the calendar.
  out.push(`<g transform="translate(${margin} ${top - 12})"><path d="m0 7 11-6 11 6-11 6z" fill="${ink}"/><path d="m0 10 11 6 11-6v3l-11 6-11-6z" fill="${muted}"/></g>`);
  out.push(micro(margin + 32, top + 3, `${a.name.toUpperCase()} / GITHUB`, { size: small ? 10 : 13, fill: ink }));
  out.push(micro(w - margin, top + 3, `AS OF ${s.asOf}`, { size: small ? 10 : 12, anchor: 'end' }));
  out.push(text(margin, small ? 78 : 94, heading, { size: small ? 43 : 56, face: 'display', tracking: -1.6 }));
  out.push(text(margin + 1, small ? 104 : 122, `${age}   /   ${follows}`, { size: small ? 14 : 17, fill: muted }));
  const chartY = small ? 124 : 148, chartH = small ? 258 : 308;
  out.push(calendarPanel(margin, chartY, area, chartH, s, small));
  const ry = chartY + chartH + 10, rw = small ? area : (area - 12) / 2;
  out.push(rhythm(margin, ry, rw, 'Commit streaks', 'ALL TIME', [
    [num.format(c.current), 'Current streak (days)'], [num.format(c.best), 'Longest streak (days)'],
  ], small));
  out.push(rhythm(small ? margin : margin + rw + 12, small ? ry + 110 : ry, rw, 'Commits per day', `LAST ${DAYS_SHOWN} DAYS`, [
    [num.format(c.peak), 'Most in one day'], [decimal.format(c.average), 'Daily average'],
  ], small));
  const act = metricSection(margin, ry + (small ? 229 : 132), area, 'Activity', 'ALL TIME / PUBLIC + PRIVATE', activity, small);
  const inv = metricSection(margin, act.end + (small ? 17 : 23), area, 'Repository footprint', 'OWNED REPOSITORIES', inventory, small);
  const height = inv.end + (small ? 20 : 31);
  const description = `${age}. ${follows}. ${s.calendar.total} contributions from ${s.from} to ${s.asOf}. Authored commits include public and private repositories. ` +
    `Current commit streak: ${c.current} days; longest: ${c.best} days. In the last ${DAYS_SHOWN} days: peak ${c.peak} commits, daily average ${decimal.format(c.average)}. ` +
    [...activity, ...inventory].map(([label, value, u]) => `${label}: ${value}${u ? ' ' + u : ''}.`).join(' ');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${height}" viewBox="0 0 ${w} ${height}" role="img" aria-labelledby="title description">
<title id="title">${esc(a.name)} | ${heading}</title>
<desc id="description">${esc(description)}</desc>
<defs>
  <linearGradient id="paper" x2="1" y2="1" gradientUnits="objectBoundingBox"><stop stop-color="#1b1b1b"/><stop offset=".58" stop-color="#101010"/><stop offset="1" stop-color="#171717"/></linearGradient>
  <linearGradient id="field" x2="1" y2=".65" gradientUnits="objectBoundingBox"><stop stop-color="#272727"/><stop offset=".66" stop-color="#1b1b1b"/><stop offset="1" stop-color="#242424"/></linearGradient>
  <style>.sans{font-family:'Trebuchet MS','DejaVu Sans',sans-serif;font-variant-numeric:tabular-nums}.display{font-family:Georgia,'DejaVu Serif',serif}.mono{font-family:Consolas,'Liberation Mono',monospace}</style>
</defs>
${rect(0.5, 0.5, w - 1, height - 1, 'url(#paper)', 18, line)}
${out.join('\n')}
${act.svg}
${inv.svg}
</svg>\n`;
}
