import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  createSdkMcpServer,
  type McpSdkServerConfigWithInstance,
  tool,
} from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';

/** The full names of the tools, as the agent calls them. */
export const ABOUT_TOOL_NAMES = ['mcp__gengar__about'];

/** The most characters a result may have, so that a long changelog does not fill the chat. */
export const ABOUT_RESULT_CHARACTERS = 12_000;
// Room for the sentence that names what was left out.
const LEFT_OUT_CHARACTERS = 1_000;

const VERSION = /^\d+\.\d+\.\d+$/;
const RELEASE_HEADING = /^## (?=\d+\.\d+\.\d+(?:\s|$))/m;

/** What the running release says of itself. `text` begins with the heading. Newest first. */
export type Release = { version: string; entries: { version: string; text: string }[] };

export type Abilities = { commands: boolean; code: boolean };

/**
 * Reads the version and the changelog that lie beside the running server. Read once at the start,
 * because an update puts the next release in the same place before the server starts again.
 */
export function readRelease(directory: string): Release | undefined {
  try {
    const { version } = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'));
    if (typeof version !== 'string' || !VERSION.test(version)) throw new Error('No version');
    const entries = entriesOf(readFileSync(join(directory, 'CHANGELOG.md'), 'utf8')).filter(
      (entry) => !isLater(entry.version, version),
    );
    if (entries.length === 0) throw new Error('No release');
    return { version, entries };
  } catch {
    console.warn(
      'The version or CHANGELOG.md could not be read, so the agent cannot tell its news',
    );
    return undefined;
  }
}

/** Every section whose heading is a version. `Unreleased` is none, so it is never told. */
function entriesOf(changelog: string): Release['entries'] {
  return changelog.split(/^(?=## )/m).flatMap((section) => {
    if (!RELEASE_HEADING.test(section)) return [];
    const [version = ''] = section.slice('## '.length).split(/\s/, 1);
    return [{ version, text: section.trim() }];
  });
}

function isLater(version: string, other: string): boolean {
  return version.localeCompare(other, 'en', { numeric: true }) > 0;
}

export function describeGengar(input: {
  release: Release | undefined;
  abilities: Abilities;
  /** Only this release. Left out: the newest ones. */
  version?: string;
}): string {
  const { release, abilities, version } = input;
  const beginning = [
    release ? `Running version: ${release.version}` : 'The running version could not be read.',
    `Running commands: ${onOrOff(abilities.commands)}`,
    `Reading code: ${onOrOff(abilities.code)}`,
    // Every agent has these two, so there is no setting to read.
    'Remembering across chats: on',
    'Reminders: on',
    'What is off here cannot be used, whatever a release below says.',
  ].join('\n');
  if (release === undefined) return `${beginning}\n\nThe changelog could not be read.`;

  const room = ABOUT_RESULT_CHARACTERS - beginning.length - LEFT_OUT_CHARACTERS;
  if (version === undefined) return `${beginning}\n\n${newestWithin(release.entries, room)}`;
  const entry = release.entries.find((one) => one.version === version.replace(/^v/, ''));
  if (entry !== undefined) return `${beginning}\n\n${cutAtLine(entry.text, room)}`;
  const versions = listed(release.entries.map((one) => one.version));
  return `${beginning}\n\nThe changelog has no such release. It has: ${versions}.`;
}

function onOrOff(isOn: boolean): string {
  return isOn ? 'on' : 'off';
}

/** The newest release always, cut when it has to be, and older ones as long as they fit whole. */
function newestWithin([newest, ...older]: Release['entries'], room: number): string {
  if (newest === undefined) return '';
  let text = cutAtLine(newest.text, room);
  for (const [index, entry] of older.entries()) {
    if (text.length + entry.text.length + 2 > room) {
      const versions = listed(older.slice(index).map((one) => one.version));
      return `${text}\n\nOlder releases left out, each to be read by its version: ${versions}.`;
    }
    text += `\n\n${entry.text}`;
  }
  return text;
}

function cutAtLine(text: string, room: number): string {
  if (text.length <= room) return text;
  const lines = text.split('\n');
  const kept: string[] = [];
  let length = 0;
  for (const line of lines) {
    length += line.length + 1;
    if (length > room) break;
    kept.push(line);
  }
  const leftOut = lines.length - kept.length;
  return `${kept.join('\n')}\n\n${leftOut} more lines of this release are left out.`;
}

/** The first and the last ones when all of them together would be too long. */
function listed(versions: string[]): string {
  if (versions.length <= 50) return versions.join(', ');
  return `${versions.slice(0, 40).join(', ')}, … ${versions.at(-1)}`;
}

export function createAboutTools(about: {
  release: Release | undefined;
  abilities: Abilities;
}): McpSdkServerConfigWithInstance {
  return createSdkMcpServer({
    name: 'gengar',
    alwaysLoad: true,
    tools: [
      tool(
        'about',
        'Tells what you, Gengar, can do in this installation, which version runs, and what is new in each release. Use it before you answer a question about your own abilities or news, and claim only what it says.',
        {
          version: z
            .string()
            .max(40)
            .nullish()
            .describe('One release, such as 0.1.0; left out: the newest ones'),
        },
        async ({ version }) => ({
          content: [
            { type: 'text', text: describeGengar({ ...about, version: version ?? undefined }) },
          ],
        }),
      ),
    ],
  });
}
