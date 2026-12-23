export type LoginSettings =
  | { mode: 'access'; publicOrigin: string; team: string; audience: string; email: string }
  | { mode: 'development' };

type Environment = Record<string, string | undefined>;

const ACCESS_SETTINGS = [
  'GENGAR_PUBLIC_URL',
  'GENGAR_ACCESS_TEAM_URL',
  'GENGAR_ACCESS_AUDIENCE',
  'GENGAR_ALLOWED_EMAIL',
] as const;

function required(environment: Environment, name: string): string {
  const value = environment[name]?.trim();
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

function httpsOrigin(environment: Environment, name: string): string {
  const value = required(environment, name);
  const url = URL.canParse(value) ? new URL(value) : undefined;
  if (url?.protocol !== 'https:' || url.href !== `${url.origin}/`) {
    throw new Error(`${name} must be an https address with no path, got "${value}"`);
  }
  return url.origin;
}

/**
 * Development mode has no login, so it is refused wherever a sign of the real
 * service shows: production, or any Access setting.
 */
function developmentMode(environment: Environment): LoginSettings {
  if (environment.NODE_ENV === 'production') {
    throw new Error('GENGAR_DEV_NO_LOGIN cannot be used in production');
  }
  const present = ACCESS_SETTINGS.find((name) => environment[name]);
  if (present) throw new Error(`GENGAR_DEV_NO_LOGIN cannot be used together with ${present}`);
  return { mode: 'development' };
}

export function loginSettingsFrom(environment: Environment): LoginSettings {
  const noLogin = environment.GENGAR_DEV_NO_LOGIN;
  if (noLogin === '1') return developmentMode(environment);
  if (noLogin) throw new Error(`GENGAR_DEV_NO_LOGIN must be 1 or unset, got "${noLogin}"`);

  const team = httpsOrigin(environment, 'GENGAR_ACCESS_TEAM_URL');
  if (!team.endsWith('.cloudflareaccess.com')) {
    throw new Error(`GENGAR_ACCESS_TEAM_URL must end in .cloudflareaccess.com, got "${team}"`);
  }
  return {
    mode: 'access',
    publicOrigin: httpsOrigin(environment, 'GENGAR_PUBLIC_URL'),
    team,
    audience: required(environment, 'GENGAR_ACCESS_AUDIENCE'),
    email: required(environment, 'GENGAR_ALLOWED_EMAIL').toLowerCase(),
  };
}
