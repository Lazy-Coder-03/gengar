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
// It finds some file names too, such as `rm-old.txt`. A wrong wait costs one tap.
const SUDO_WORD = /\b(?:sudo|su|doas|pkexec|run0)\b/i;
const DELETE_WORD = /\b(?:rm|rmdir|unlink|shred|truncate)\b|-delete\b/i;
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
  const lowerCaseTexts = texts.map((text) => text.toLowerCase());
  const protectedService =
    PROTECTED_SERVICES.find((service) => lowerCaseTexts.some((text) => text.includes(service))) ??
    null;

  if (isSudo) return { isSudo, protectedService, waitsBecause: 'sudo' };
  if (protectedService) return { isSudo, protectedService, waitsBecause: 'protected_service' };
  if (texts.some((text) => DELETE_WORD.test(text) || hasGitClean(text))) {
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

function hasGitClean(text: string): boolean {
  // Anything but a word between the two also finds `{git,clean,-fd}`.
  if (/\bgit\W+clean\b/i.test(text)) return true;

  // An option such as `-C <folder>`, or a redirection, can stand between the two words. Two
  // searches instead of one pattern, which would read the rest of the text again for every `git`.
  const gitWithMore = text.search(/\bgit(?:\s+-|\s*&?\d*[<>])/i);
  if (gitWithMore === -1) return false;
  return /\bclean\b/i.test(text.slice(gitWithMore));
}
