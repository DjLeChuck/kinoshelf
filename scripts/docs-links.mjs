// Checks the links of the built documentation site (`docs/.vitepress/dist`): every internal address must
// lead to a page (or a file) that exists, and every `#anchor` to an id of that page. VitePress checks the
// links of the Markdown sources, but not what they become: `rewrites` renamed the pages and left the links
// pointing at the old names, a 404 its own check could not see. Run after `pnpm docs:build`; the build's
// `DOCS_BASE` (default `/`) is the prefix the site is served under.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = resolve(dirname(fileURLToPath(import.meta.url)), '../docs/.vitepress/dist');
const base = (process.env.DOCS_BASE ?? '/').replace(/\/?$/, '/');

if (!existsSync(dist)) {
  console.error(`docs-links: ${dist} does not exist, run "pnpm docs:build" first`);
  process.exit(2);
}

const pages = [];
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path);
    else if (name.endsWith('.html')) pages.push(path);
  }
};
walk(dist);

const idsOf = new Map();
const htmlOf = (file) => {
  let html = idsOf.get(file);
  if (html === undefined) {
    const text = readFileSync(file, 'utf8');
    html = { ids: new Set([...text.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1])) };
    idsOf.set(file, html);
  }
  return html;
};

/** The file a site path (`/configuration`, `/fr/`) is served from, or null. */
const fileOf = (path) => {
  const local = path.slice(base.length);
  for (const candidate of [local, `${local}.html`, posix.join(local, 'index.html')]) {
    const file = join(dist, candidate);
    if (existsSync(file) && statSync(file).isFile()) return file;
  }
  return null;
};

const problems = [];
let checked = 0;
for (const page of pages) {
  const here = `${base}${posix.relative(dist, page).split('\\').join('/')}`
    .replace(/index\.html$/, '')
    .replace(/\.html$/, '');
  const html = readFileSync(page, 'utf8');
  // Only the links of the page's own content and navigation: skip the inlined state VitePress serialises.
  for (const [, quote, raw] of html.matchAll(/<a\s[^>]*?href=(["'])(.*?)\1/g)) {
    const href = raw.replaceAll('&amp;', '&');
    if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//')) continue;
    const [target, anchor] = href.split('#');
    const resolved = target
      ? posix.resolve(
          here.endsWith('/') ? here : posix.dirname(here) + '/',
          decodeURI(target.split('?')[0]),
        )
      : here;
    // `posix.resolve` drops the closing slash, which is what tells a folder's index from a page.
    const path =
      target.split('?')[0].endsWith('/') && !resolved.endsWith('/') ? `${resolved}/` : resolved;
    checked += 1;
    if (!path.startsWith(base)) {
      problems.push(`${here}: ${href} leaves the site's base ${base}`);
      continue;
    }
    const file = fileOf(path);
    if (!file) {
      problems.push(`${here}: ${href} leads nowhere (${path})`);
      continue;
    }
    if (anchor && file.endsWith('.html') && !htmlOf(file).ids.has(decodeURIComponent(anchor))) {
      problems.push(`${here}: ${href} has no anchor #${anchor} in ${path}`);
    }
  }
}

if (problems.length > 0) {
  console.error(`docs-links: ${problems.length} broken link(s) out of ${checked}:`);
  for (const line of [...new Set(problems)]) console.error(`  ${line}`);
  process.exit(1);
}
console.log(`docs-links: ${checked} links checked in ${pages.length} pages, none broken`);
