import { realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, relative } from 'node:path';
import { errorKind } from './refusals.ts';

const DEFAULT_API_URL = 'https://api.github.com';
const DEFAULT_GIT_URL = 'https://github.com';
// A socket's path has room for 107 bytes on Linux.
const LISTEN_PATH_BYTES_LIMIT = 100;

export function listenPathFrom(value: string | undefined): string {
  if (!value || !isAbsolute(value) || Buffer.byteLength(value) > LISTEN_PATH_BYTES_LIMIT) {
    throw new Error(
      `GENGAR_CODE_LISTEN_PATH must be set to an absolute path of at most ${LISTEN_PATH_BYTES_LIMIT} bytes`,
    );
  }
  return value;
}

type FolderSetting =
  'CREDENTIALS_DIRECTORY' | 'GENGAR_CODE_STATE_DIRECTORY' | 'GENGAR_CODE_COPIES_DIRECTORY';

export function folderFrom(name: FolderSetting, value: string | undefined): string {
  if (!value || !isAbsolute(value)) {
    throw new Error(`${name} must be set to an absolute folder path`);
  }
  if (!isFolder(name, value)) throw new Error(`${name} must be a folder`);
  return value;
}

function isFolder(name: FolderSetting, path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch (error) {
    throw new Error(`${name} could not be read (${errorKind(error)})`);
  }
}

type RealFolder = { name: FolderSetting | 'GENGAR_CODE_LISTEN_PATH'; path: string };

/**
 * Throws when a folder of one setting is that of another or lies in it. Each start empties a folder
 * in the state folder and one in the copies folder, and would remove what another setting has there.
 */
export function refuseFoldersThatOverlap(
  listenPath: string,
  folders: Record<FolderSetting, string>,
): void {
  // The links are followed, because two paths can lead to one folder.
  const outerFolders: RealFolder[] = [
    realFolder('CREDENTIALS_DIRECTORY', folders.CREDENTIALS_DIRECTORY),
    realFolder('GENGAR_CODE_STATE_DIRECTORY', folders.GENGAR_CODE_STATE_DIRECTORY),
    realFolder('GENGAR_CODE_COPIES_DIRECTORY', folders.GENGAR_CODE_COPIES_DIRECTORY),
  ];
  // The socket may stand beside the folders, so its own folder can hold them.
  const allFolders = [...outerFolders, realFolder('GENGAR_CODE_LISTEN_PATH', dirname(listenPath))];
  for (const outer of outerFolders) {
    for (const inner of allFolders) {
      if (inner === outer || !isIn(outer.path, inner.path)) continue;
      throw new Error(`${inner.name} must not lie in the folder of ${outer.name}`);
    }
  }
}

function realFolder(name: RealFolder['name'], path: string): RealFolder {
  try {
    return { name, path: realpathSync(path) };
  } catch (error) {
    throw new Error(`${name} could not be read (${errorKind(error)})`);
  }
}

/** Also true when both are the same folder. */
function isIn(outer: string, inner: string): boolean {
  return relative(outer, inner).split('/')[0] !== '..';
}

// The messages leave a URL out, because it can hold a password.

/** Only the origin, because the path of each request replaces any other path. */
export function apiUrlFrom(value: string | undefined): string {
  const url = URL.parse(value ?? DEFAULT_API_URL);
  const isAllowedSchemeAndHost =
    url?.protocol === 'https:' || (url?.protocol === 'http:' && url.hostname === '127.0.0.1');
  // The whole URL is longer than its origin when it has a login, a path, a query or a hash.
  if (!isAllowedSchemeAndHost || url.href !== `${url.origin}/`) {
    throw new Error(
      'GENGAR_CODE_API_URL must be an https URL, or an http one of 127.0.0.1, with nothing after its host and port and no login',
    );
  }
  return url.origin;
}

/** Without a slash at its end, because `/owner/name.git` is added there. */
export function gitUrlFrom(value: string | undefined): string {
  const url = URL.parse(value ?? DEFAULT_GIT_URL);
  // Git ignores the host of a file URL, so `file://srv/git` would be the folder `/git`.
  const isAllowedSchemeAndHost =
    url?.protocol === 'https:' || (url?.protocol === 'file:' && url.host === '');
  // An empty query or hash is seen only in the whole URL.
  if (!isAllowedSchemeAndHost || url.username || url.password || /[?#]/.test(url.href)) {
    throw new Error(
      'GENGAR_CODE_GIT_URL must be an https URL, or a file URL without a host, with no login, query or hash',
    );
  }
  return url.href.replace(/\/$/, '');
}
