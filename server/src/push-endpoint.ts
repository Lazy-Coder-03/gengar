const LONGEST_ENDPOINT = 1_000;

// The push services of Chrome, Firefox and Safari.
const PUSH_HOSTS = [
  'fcm.googleapis.com',
  'updates.push.services.mozilla.com',
  'web.push.apple.com',
];
// Windows has a host for each of its regions.
const WINDOWS_HOSTS_END = '.notify.windows.com';

/** Which push services the server may call. Development mode never reaches a real one. */
export type PushMode =
  | { name: 'access' }
  /** `pushService` is an origin on this machine. Without one nothing is sent. */
  | { name: 'development'; pushService: string | undefined };

/**
 * Whether the server may send to this address. It comes from a browser, so without the check it
 * could lead the server's request to anything that the server can reach.
 */
export function isPushEndpoint(value: string, mode: PushMode): boolean {
  if (value.length > LONGEST_ENDPOINT || !URL.canParse(value)) return false;
  const url = new URL(value);
  // Browsers give the address in this form. Another one would be read in more than one way.
  if (url.href !== value) return false;
  if (url.username !== '' || url.password !== '') return false;
  if (mode.name === 'development') {
    // A `blob:` address has the origin of the address inside it.
    return url.protocol === 'http:' && url.origin === mode.pushService;
  }
  if (url.protocol !== 'https:' || url.port !== '') return false;
  return PUSH_HOSTS.includes(url.hostname) || url.hostname.endsWith(WINDOWS_HOSTS_END);
}
