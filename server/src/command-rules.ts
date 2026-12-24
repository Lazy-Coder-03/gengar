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

/** Which commands wait for a person. It only reads the text and never runs it. */
export function kindOfCommand(command: string): {
  isSudo: boolean;
  protectedService: string | null;
  waitsBecause: 'sudo' | 'protected_service' | 'delete' | 'send' | null;
} {
  const isSudo = SUDO_WORD.test(command);
  const lowerCaseCommand = command.toLowerCase();
  const protectedService =
    PROTECTED_SERVICES.find((service) => lowerCaseCommand.includes(service)) ?? null;

  if (isSudo) return { isSudo, protectedService, waitsBecause: 'sudo' };
  if (protectedService) return { isSudo, protectedService, waitsBecause: 'protected_service' };
  if (DELETE_WORD.test(command) || hasGitClean(command)) {
    return { isSudo, protectedService, waitsBecause: 'delete' };
  }
  if (SEND_WORD.test(command)) return { isSudo, protectedService, waitsBecause: 'send' };
  return { isSudo, protectedService, waitsBecause: null };
}

function hasGitClean(command: string): boolean {
  if (/\bgit\W+clean\b/i.test(command)) return true;

  // Options such as `-C <folder>` can stand between the two words. Two searches instead of one
  // pattern, which would read the rest of the text again for every `git`.
  const gitWithOptions = command.search(/\bgit["'\\\s]+-/i);
  if (gitWithOptions === -1) return false;
  return /\bclean\b/i.test(command.slice(gitWithOptions));
}
