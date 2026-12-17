import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { expect, test, type APIRequestContext } from '@playwright/test';
import { AUTH_HEADERS, incoming, library } from '../support.js';
import { navLink, signIn, signInAt } from './helpers.js';

async function put(path: string, content: string): Promise<string> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content);
  return path;
}

async function create(request: APIRequestContext, data: object): Promise<string> {
  const response = await request.post('/api/libraries', { headers: AUTH_HEADERS, data });
  expect(response.status()).toBe(201);
  return ((await response.json()) as { id: string }).id;
}

const remove = (request: APIRequestContext, id: string): Promise<unknown> =>
  request.delete(`/api/libraries/${id}`, { headers: AUTH_HEADERS });

test('sets the criteria of a library, warns before deleting for good, and keeps them', async ({
  page,
  request,
}) => {
  await mkdir(library('replace-settings'), { recursive: true });
  const id = await create(request, {
    name: 'Replace settings',
    source: library('replace-settings'),
    type: 'movie',
  });
  try {
    await signIn(page);
    await navLink(page, 'Settings').click();
    const section = page.locator('section', {
      has: page.getByRole('heading', { name: 'Folders', exact: true }),
    });
    const row = section.getByRole('button', { name: /^Replace settings/ });
    await row.click();

    // Off by default, and nothing to choose until it is on.
    const enable = section.getByLabel('Replace a file when a better one arrives');
    await expect(enable).not.toBeChecked();
    await expect(section.getByLabel('Keep the replaced video')).toHaveCount(0);
    await enable.check();

    const lower = section.getByText('a file of a lower resolution can replace a higher one');
    await expect(lower).toHaveCount(0);
    await section.getByRole('button', { name: '+ File size' }).click();
    await section.getByRole('combobox', { name: 'File size' }).selectOption('smaller');
    await section.getByRole('button', { name: 'Move “File size” up' }).click();
    await expect(lower).toBeVisible();

    const warning = section.getByText('Warning: the replaced video is deleted for good.');
    await expect(warning).toHaveCount(0);
    await section.getByLabel('Keep the replaced video').uncheck();
    await expect(warning).toBeVisible();
    await section.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(section.getByText('Saved')).toBeVisible();

    await page.reload();
    await row.click();
    await expect(enable).toBeChecked();
    await expect(section.getByLabel('Keep the replaced video')).not.toBeChecked();
    await expect(warning).toBeVisible();
    await expect(
      section.getByRole('list', { name: 'Replacing files' }).getByRole('listitem').first(),
    ).toContainText('File size');
    await expect(section.getByRole('combobox', { name: 'File size' })).toHaveValue('smaller');

    // Turned off again, nothing is left to replace with.
    await enable.uncheck();
    await section.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(section.getByText('Saved')).toBeVisible();
    const libraries = (await (
      await request.get('/api/libraries', { headers: AUTH_HEADERS })
    ).json()) as { id: string; replace: object | null }[];
    expect(libraries.find((one) => one.id === id)?.replace).toBeNull();
  } finally {
    await remove(request, id);
  }
});

test('replaces the file of the library by a better arrival, and the History puts it back', async ({
  page,
  request,
}) => {
  const folder = library('replace-films', 'Alien (1979) {tmdb-348}');
  const old = await put(
    `${folder}/Alien (1979) {tmdb-348}.mkv`,
    'the alien the library holds, in a small file',
  );
  const films = await create(request, {
    name: 'Replace films',
    source: library('replace-films'),
    type: 'movie',
    // By size: the stack's stand-in ffprobe reads no picture.
    replace: { criteria: [{ by: 'size', prefer: 'larger' }] },
  });
  const better = 'the same alien, in a file that is much, much heavier than the first one';
  const arrival = await put(incoming('replace-drop', 'Alien.1979.2160p-BETTER.mkv'), better);
  const drop = await create(request, {
    name: 'Replace drop',
    source: incoming('replace-drop'),
    into: { movie: films },
    mode: 'move',
  });
  try {
    const scan = await request.post(`/api/libraries/${drop}/scan`, { headers: AUTH_HEADERS });
    expect(scan.status()).toBe(202);

    await signInAt(page, '/arrivals?state=ready');
    await page.getByRole('button', { name: /Alien\.1979\.2160p-BETTER\.mkv/ }).click();
    await expect(page.getByText('Transferring this file replaces the one above')).toBeVisible();
    await expect(page.getByText(old)).toBeVisible();
    await expect(page.getByText('will be deleted for good')).toHaveCount(0);
    await page.getByRole('button', { name: 'Transfer', exact: true }).click();

    const kept = library('replace-films', '.kinoshelf-replaced');
    await expect
      .poll(async () => (await readdir(kept).catch(() => [])).filter((n) => n.endsWith('.mkv')))
      .toHaveLength(1);
    await expect
      .poll(async () => (await readdir(folder)).filter((n) => n.endsWith('.mkv')).length)
      .toBe(1);
    await expect
      .poll(async () => {
        const [name] = (await readdir(folder)).filter((n) => n.endsWith('.mkv'));
        return name === undefined ? '' : readFile(`${folder}/${name}`, 'utf8');
      })
      .toBe(better);

    await navLink(page, 'History').click();
    await page.getByRole('button', { name: 'Undo this batch' }).click();
    await page.getByRole('button', { name: 'Confirm the undo' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Batch undone' })).toBeVisible();

    await expect
      .poll(() => readFile(old, 'utf8'))
      .toBe('the alien the library holds, in a small file');
    expect(await readFile(arrival, 'utf8')).toBe(better);
  } finally {
    await remove(request, drop);
    await remove(request, films);
  }
});
