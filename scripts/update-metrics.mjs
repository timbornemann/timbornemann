import { randomUUID } from 'node:crypto';
import { rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collect } from './metrics/data.mjs';
import { render } from './metrics/render.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

export async function publish({ directory = root, login = process.env.PROFILE_LOGIN || 'timbornemann',
  asOf = new Date().toISOString().slice(0, 10), source = collect } = {}) {
  const snapshot = await source(login, asOf);
  const files = [
    { name: 'github-metrics.svg', svg: render(snapshot) },
    { name: 'github-metrics-mobile.svg', svg: render(snapshot, true) },
  ].map(({ name, svg }) => {
    const target = join(directory, name);
    return { target, svg, tmp: join(dirname(target), `.${name}.${randomUUID()}.tmp`) };
  });
  try {
    for (const f of files) await writeFile(f.tmp, f.svg, { flag: 'wx' });
    for (const f of files) await rename(f.tmp, f.target);
  } finally {
    for (const f of files) await rm(f.tmp, { force: true });
  }
  return snapshot;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const s = await publish();
    console.log(`Rendered both layouts for ${s.profile.login} as of ${s.asOf}: ${s.calendar.days.length} calendar days, ` +
      `${s.commits.total} authored commits (${s.commits.privateCount} private), ${s.repos.repositories} owned repositories, ${s.repos.packages} public packages.`);
  } catch (error) {
    console.error(`Metrics update failed: ${error.message}`);
    process.exitCode = 1;
  }
}
