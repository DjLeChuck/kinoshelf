import { realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import { isInside } from './notify/paths.js';

/**
 * What the kernel shows as files (reading it as a library hangs on endless or blocking files) and
 * what holds the machine's own configuration, never media.
 */
const SYSTEM_ROOTS = ['/proc', '/sys', '/dev', '/etc', '/boot'];

/**
 * The root of the disk or a kernel folder: never a library nor something to analyze. A request
 * naming one is a mistake or an attempt to make the server read what is not media.
 */
export function isSystemPath(path: string): boolean {
  const absolute = resolve(path);
  return absolute === '/' || SYSTEM_ROOTS.some((root) => isInside(absolute, root));
}

/** One folder is, or is inside, the other: reading one while the other changes is reading a moving target. */
export const sharesFolder = (a: string, b: string): boolean =>
  isInside(resolve(a), resolve(b)) || isInside(resolve(b), resolve(a));

/**
 * The path with its `..` and every link resolved, which is what the disk will read: a library
 * named `/media/../etc`, or a link to `/proc`, must be judged by where it ends. A path that cannot
 * be resolved (it is not there) is judged as written.
 */
export async function resolvedPath(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch {
    return resolve(path);
  }
}

/** A system folder as written or once its links are resolved. */
export async function isSystemFolder(path: string): Promise<boolean> {
  return isSystemPath(path) || isSystemPath(await resolvedPath(path));
}
