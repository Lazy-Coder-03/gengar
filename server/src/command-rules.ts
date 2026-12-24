// In the order they are looked for, so `docker restart n8n` names the service it stops.
const PROTECTED_SERVICES = [
  'cloudflared',
  'tailscale',
  'n8n',
  'whatsapp-connect-mcp',
  'mac-alert-receiver',
  'docker',
];

// `\b` also finds a word next to a slash, a quote, a semicolon or a line end, as a shell does.
// It finds some file names too, such as `rm-old.txt`. A wrong wait costs a tap and a new reply. A
// wrong sudo match cannot be allowed at all until a sudo helper exists, so add words there with care.
const SUDO_WORD = /\b(?:sudo|sudoedit|su|doas|pkexec|run0)\b/i;
const DELETE_WORD =
  /\b(?:rm|rmdir|unlink|shred|truncate|rimraf)\b|(?:-delete|--del|--remove-files)\b/i;
const SEND_WORD = /\b(?:mail|mailx|sendmail|msmtp|mutt)\b/i;

// One command ends here, so `git -C repo status && npm run clean` is no `git clean`. The `|` of the
// redirection `>|` ends nothing.
const COMMAND_END = /&&|(?<!>)\||[;\n]/;

// Alone or in a group such as `-df`. The upper case `-F` means something else to git.
const GIT_FORCE_FLAG = /\s(?:-[a-z]*f|--force|--discard-changes)/;

/**
 * Which commands wait for a person. It only reads the text and never runs it. The rules can be
 * evaded, for example with a variable or encoded text; the sandbox and auto mode are what hold then.
 */
export function kindOfCommand(command: string): {
  isSudo: boolean;
  protectedService: string | null;
  waitsBecause: 'sudo' | 'protected_service' | 'delete' | 'send' | null;
} {
  // The shell runs `r\m` as `rm`. The text as written counts too, since removing quotes can join
  // words that were apart. A backslash at a line end joins two lines, but not after a comment.
  const joinedLines = command.replaceAll('\\\n', '');
  const texts = [command, withoutQuotes(command), withoutQuotes(joinedLines)];
  const isSudo = texts.some((text) => SUDO_WORD.test(text));
  const searchedText = texts.join('\n').toLowerCase();
  const protectedService =
    PROTECTED_SERVICES.find((service) => searchedText.includes(service)) ?? null;

  if (isSudo) return { isSudo, protectedService, waitsBecause: 'sudo' };
  if (protectedService) return { isSudo, protectedService, waitsBecause: 'protected_service' };
  if (texts.some((text) => DELETE_WORD.test(text) || hasGitDelete(text))) {
    return { isSudo, protectedService, waitsBecause: 'delete' };
  }
  if (texts.some((text) => SEND_WORD.test(text))) {
    return { isSudo, protectedService, waitsBecause: 'send' };
  }
  return { isSudo, protectedService, waitsBecause: null };
}

/** The text without quotes, the `$` of `$'...'`, and backslashes. */
function withoutQuotes(text: string): string {
  return text.replace(/\\|\$?["']/g, '');
}

function hasGitDelete(text: string): boolean {
  return text.split(COMMAND_END).some(isGitDelete);
}

function isGitDelete(command: string): boolean {
  // A long text can hold thousands of commands, and most do not call git.
  if (!/\bgit\b/i.test(command)) return false;

  return (
    hasGitCall(command, 'clean', /clean/i) ||
    hasGitCall(command, 'restore', /restore/i) ||
    hasGitCall(command, 'reset', /--hard/i) ||
    // A path drops the changes to it. `checkout --track` and `checkout .gitignore` do not count.
    hasGitCall(command, 'checkout', /\s(?:(?:--|\.\.?)(?![\w.-])|:)/) ||
    hasGitCall(command, 'checkout', GIT_FORCE_FLAG) ||
    hasGitCall(command, 'switch', GIT_FORCE_FLAG) ||
    hasGitCall(command, 'branch', GIT_FORCE_FLAG) ||
    hasGitCall(command, 'stash', /stash\s+(?:drop|clear)/i) ||
    // `branch -d` refuses to drop work that is not merged, so only the upper case counts.
    hasGitCall(command, 'branch', /\s-[a-z]*D/)
  );
}

/** Whether git runs this subcommand, with the pattern in the command from there on. */
function hasGitCall(command: string, subcommand: string, pattern: RegExp): boolean {
  // Anything but a word between the two also finds `{git,clean,-fd}`.
  const directCallIndex = command.search(new RegExp(`\\bgit\\W+${subcommand}\\b`, 'i'));
  if (directCallIndex !== -1 && pattern.test(command.slice(directCallIndex))) return true;

  // An option such as `-C <folder>`, or a redirection, can stand between the two words. Two
  // searches instead of one pattern, which would read the rest of the command again for every `git`.
  const gitWithOptionOrRedirectionIndex = command.search(/\bgit(?:\s+-|\s*&?\d*[<>])/i);
  if (gitWithOptionOrRedirectionIndex === -1) return false;
  const textAfterGit = command.slice(gitWithOptionOrRedirectionIndex);
  const subcommandIndex = textAfterGit.search(new RegExp(`\\b${subcommand}\\b`, 'i'));
  return subcommandIndex !== -1 && pattern.test(textAfterGit.slice(subcommandIndex));
}
