// Run with --public to also compare the gallery with GitHub's anonymous public API.
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const owner = 'timbornemann';
const excluded = new Set([owner, 'mermaide-viewer']);
const read = (path) => readFile(new URL(path, root), 'utf8');
const readme = await read('README.md');
const notes = await read('Projects.md');
const gallery = readme.split(/^## Project Gallery\s*$/m)[1];
assert.ok(gallery, 'Missing README gallery');
assert.match(gallery, /\]\(Projects\.md\)/, 'Missing project notes link');

const cards = [];
for (const [, row] of gallery.matchAll(/<tr>([\s\S]*?)<\/tr>/g)) {
  let columns = 0;
  for (const [, attrs, cell] of row.matchAll(/<td\b([^>]*)>([\s\S]*?)<\/td>/g)) {
    columns += Number(attrs.match(/colspan="(\d+)"/)?.[1] ?? 1);
    if (!cell.includes('<img')) {
      assert.match(cell, /href="Projects\.md"/, 'Unexpected non-project cell');
      continue;
    }
    const link = cell.match(/<a href="https:\/\/github\.com\/timbornemann\/([^"/]+)">([\s\S]*?)<\/a>/);
    assert.ok(link, 'Each project needs one repository link around its image and title');
    const [, name, content] = link;
    const image = content.match(/<img src="([^"]+)" alt="([^"]+)"/);
    assert.ok(image && /<strong>[^<]+<\/strong>/.test(content), `Missing image, alt text or title: ${name}`);
    assert.equal(image[1], `images/gallery/thumbs/${name.toLowerCase()}.webp`);
    cards.push(name);
  }
  assert.equal(columns, 3, 'A gallery row must span three columns');
}
assert.ok(cards.length > 0, 'No project cards found');
assert.equal(new Set(cards.map(n => n.toLowerCase())).size, cards.length, 'Duplicate repository');
assert.ok(!cards.some(n => excluded.has(n.toLowerCase())), 'An intentionally excluded repo is listed');

const sections = notes.split(/^## /m).slice(1).map(section => {
  const name = section.match(/\[View repository\]\(https:\/\/github\.com\/timbornemann\/([^/)]+)\)/)?.[1];
  assert.ok(name, 'Missing project repository in notes');
  const preview = section.match(/^!\[[^\]]+\]\(([^)]+)\)/m)?.[1];
  assert.equal(preview, `images/gallery/${name.toLowerCase()}.webp`);
  return name;
});
assert.deepEqual(sections, cards, 'Projects.md does not match README order');
assert.equal(Number(notes.match(/\*\*(\d+) projects\*\*/)?.[1]), cards.length, 'Stale catalog count');

const files = cards.map(name => name.toLowerCase() + '.webp').sort();
for (const dir of ['images/gallery/', 'images/gallery/thumbs/']) {
  const names = await readdir(fileURLToPath(new URL(dir, root)));
  assert.deepEqual(names.filter(n => n.endsWith('.webp')).sort(), files, `Image inventory: ${dir}`);
}

if (process.argv.includes('--public')) {
  const published = [];
  for (let page = 1; ; page++) {
    const url = `https://api.github.com/users/${owner}/repos?type=owner&per_page=100&page=${page}`;
    const res = await fetch(url);
    assert.ok(res.ok, `GitHub returned ${res.status} for page ${page}`);
    const batch = await res.json();
    for (const repo of batch) {
      if (repo.owner.login.toLowerCase() === owner && repo.private === false && !excluded.has(repo.name.toLowerCase())) {
        published.push(repo.name);
      }
    }
    if (batch.length < 100) break;
  }
  assert.deepEqual(published.sort(), [...cards].sort(), 'Public GitHub catalog changed');
}
console.log(`${cards.length} projects: gallery, notes and images match${process.argv.includes('--public') ? '; public repositories verified' : ''}.`);
