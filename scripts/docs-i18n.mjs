#!/usr/bin/env node
// Keeps track of which French pages follow the English ones (`docs/fr/` mirrors `docs/`, English is the source).
//
//   node scripts/docs-i18n.mjs stale [--ci]    list the pages to translate (again): missing, outdated or never recorded
//   node scripts/docs-i18n.mjs record [page…]  remember that the French page follows the English one as it is now
//                                              (all the pages by default; `1-web-ui.md`; needs the English page committed)
//
// `docs/fr/.translation.json` holds, per page, the hash of the English text that was translated and the commit
// that held it, so an outdated page is updated from `git diff <commit>..HEAD -- docs/<page>` rather than translated
// again from scratch. Nothing here translates: the pages are written by hand (see `docs/9-development.md`).
// With `--ci`, `stale` prints GitHub Actions warnings and still exits 0: an outdated translation never blocks.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DOCS = join(ROOT, 'docs');
const RECORD = join(DOCS, 'fr', '.translation.json');

const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
const sha = (text) => createHash('sha256').update(text).digest('hex');

/** The English pages, as file names (`README.md` is GitHub's note on the folder, not a page). */
const pages = () =>
  readdirSync(DOCS)
    .filter((name) => name.endsWith('.md') && name !== 'README.md')
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));

const loadRecord = () => (existsSync(RECORD) ? JSON.parse(readFileSync(RECORD, 'utf8')) : {});
const english = (page) => readFileSync(join(DOCS, page), 'utf8');

/** Why a page is to translate, or `undefined` when the French one follows the English one. */
const reason = (page, record) => {
  if (!existsSync(join(DOCS, 'fr', page))) return { kind: 'missing' };
  const known = record[page];
  if (!known) return { kind: 'unrecorded' };
  if (known.sha256 !== sha(english(page))) return { kind: 'outdated', commit: known.commit };
  return undefined;
};

const stale = (ci) => {
  const record = loadRecord();
  const todo = pages()
    .map((page) => ({ page, why: reason(page, record) }))
    .filter(({ why }) => why !== undefined);
  for (const { page, why } of todo) {
    const how =
      why.kind === 'missing'
        ? 'to translate'
        : why.kind === 'unrecorded'
          ? 'translated but not recorded (run `record` once it is checked)'
          : `outdated: git diff ${why.commit?.slice(0, 9) ?? '<commit>'}..HEAD -- docs/${page}`;
    console.log(ci ? `::warning file=docs/${page}::French page ${how}` : `fr/${page}: ${how}`);
  }
  if (todo.length === 0 && !ci) console.log('The French pages follow the English ones.');
  // Orphans: a French page whose English one is gone.
  const known = new Set(pages());
  const frDir = join(DOCS, 'fr');
  if (existsSync(frDir)) {
    for (const name of readdirSync(frDir).filter((n) => n.endsWith('.md') && !known.has(n))) {
      console.log(
        ci ? `::warning file=docs/fr/${name}::no English page` : `fr/${name}: no English page`,
      );
    }
  }
  return todo.length;
};

const record = (wanted) => {
  const all = pages();
  const targets = wanted.length > 0 ? wanted : all;
  const next = loadRecord();
  for (const page of targets) {
    if (!all.includes(page)) throw new Error(`${page} is not an English page of docs/`);
    if (!existsSync(join(DOCS, 'fr', page))) throw new Error(`docs/fr/${page} does not exist yet`);
    // The commit is what a later update diffs from: it must hold the text that was translated.
    if (git('status', '--porcelain', '--', join('docs', page)) !== '') {
      throw new Error(`docs/${page} has uncommitted changes: commit the English page first`);
    }
    next[page] = {
      sha256: sha(english(page)),
      commit: git('log', '-1', '--format=%H', '--', join('docs', page)),
    };
  }
  const sorted = Object.fromEntries(
    Object.entries(next).sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true })),
  );
  writeFileSync(RECORD, `${JSON.stringify(sorted, null, 2)}\n`);
  console.log(`Recorded ${targets.length} page(s).`);
};

const [command, ...args] = process.argv.slice(2);
try {
  if (command === 'stale') {
    stale(args.includes('--ci'));
  } else if (command === 'record') {
    record(args);
  } else {
    console.error('usage: docs-i18n.mjs stale [--ci] | record [page…]');
    process.exit(2);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
