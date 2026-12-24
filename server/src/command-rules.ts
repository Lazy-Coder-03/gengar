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
  return (
    hasGitCall(text, 'clean', /clean/i) ||
    hasGitCall(text, 'restore', /restore/i) ||
    hasGitCall(text, 'reset', /--hard\b/i) ||
    // `checkout -- <file>` and `checkout .` drop changes. `checkout --track` does not.
    hasGitCall(text, 'checkout', /\s(?:--|\.)(?![\w./-])/) ||
    hasGitCall(text, 'stash', /stash\s+(?:drop|clear)\b/i) ||
    // `branch -d` refuses to drop work that is not merged, so only the upper case counts.
    hasGitCall(text, 'branch', /\s-D/)
  );
}

/** Whether git runs this subcommand, with the pattern in the text from there on. */
function hasGitCall(text: string, subcommand: string, pattern: RegExp): boolean {
  // Anything but a word between the two also finds `{git,clean,-fd}`.
  const directCall = text.search(new RegExp(`\\bgit\\W+${subcommand}\\b`, 'i'));
  if (directCall !== -1 && pattern.test(text.slice(directCall))) return true;

  // An option such as `-C <folder>`, or a redirection, can stand between the two words. Two
  // searches instead of one pattern, which would read the rest of the text again for every `git`.
  const gitWithOptionOrRedirection = text.search(/\bgit(?:\s+-|\s*&?\d*[<>])/i);
  if (gitWithOptionOrRedirection === -1) return false;
  const textAfterGit = text.slice(gitWithOptionOrRedirection);
  const subcommandStart = textAfterGit.search(new RegExp(`\\b${subcommand}\\b`, 'i'));
  return subcommandStart !== -1 && pattern.test(textAfterGit.slice(subcommandStart));
}
