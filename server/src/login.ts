import type { FastifyInstance, FastifyRequest } from 'fastify';
import { createRemoteJWKSet, errors, type JWTVerifyGetKey, jwtVerify } from 'jose';
import type { LoginSettings } from './login-settings.ts';
import { errorKind } from './replies.ts';

declare module 'fastify' {
  interface FastifyRequest {
    /** In milliseconds. Unset in development mode, which has no login. */
    loginExpiresAt: number | undefined;
  }
}

type AccessSettings = Extract<LoginSettings, { mode: 'access' }>;

const READING_METHODS = ['GET', 'HEAD', 'OPTIONS'];
const LOCAL_NAMES = ['localhost', '127.0.0.1'];

/** What a bad token causes. Any other error means the keys could not be fetched. */
const TOKEN_ERRORS = [
  errors.JOSEAlgNotAllowed,
  errors.JOSENotSupported,
  errors.JWKSMultipleMatchingKeys,
  errors.JWKSNoMatchingKey,
  errors.JWSInvalid,
  errors.JWSSignatureVerificationFailed,
  errors.JWTClaimValidationFailed,
  errors.JWTExpired,
  errors.JWTInvalid,
];

export function accessKeys(settings: AccessSettings): JWTVerifyGetKey {
  return createRemoteJWKSet(new URL('/cdn-cgi/access/certs', settings.team));
}

interface Refusal {
  status: 401 | 403 | 503;
  error: string;
}

type LoginCheck = (request: FastifyRequest) => Promise<Refusal | undefined>;

function accessCheck(settings: AccessSettings, keys: JWTVerifyGetKey): LoginCheck {
  return async (request) => {
    const token = request.headers['cf-access-jwt-assertion'];
    if (typeof token !== 'string') return { status: 401, error: 'Login needed' };

    try {
      const { payload } = await jwtVerify(token, keys, {
        issuer: settings.team,
        audience: settings.audience,
        algorithms: ['RS256'],
        requiredClaims: ['exp', 'email'],
      });
      const { email, exp } = payload;
      if (typeof email !== 'string' || email.toLowerCase() !== settings.email) {
        return { status: 403, error: 'This account is not allowed' };
      }
      if (exp === undefined) return { status: 401, error: 'Login not valid' };
      request.loginExpiresAt = exp * 1000;
      return undefined;
    } catch (error) {
      if (TOKEN_ERRORS.some((kind) => error instanceof kind)) {
        return { status: 401, error: 'Login not valid' };
      }
      console.error(`Could not fetch the Cloudflare Access keys (${errorKind(error)})`);
      return { status: 503, error: 'Login cannot be checked right now' };
    }
  };
}

function isLocal(address: string | undefined): boolean {
  if (!address || !URL.canParse(address)) return false;
  return LOCAL_NAMES.includes(new URL(address).hostname);
}

/** A request that came through the tunnel carries the public host name, so it is refused. */
const localCheck: LoginCheck = async (request) => {
  if (isLocal(`http://${request.headers.host}`)) return undefined;
  return { status: 403, error: 'Development mode answers local requests only' };
};

/**
 * Checks every request to the app: routes, page files, streams and unknown paths.
 * Register it before any route.
 */
export function requireLogin(
  app: FastifyInstance,
  settings: LoginSettings,
  keys?: JWTVerifyGetKey,
) {
  const checkLogin =
    settings.mode === 'development'
      ? localCheck
      : accessCheck(settings, keys ?? accessKeys(settings));

  function isSameSite(origin: string | undefined): boolean {
    return settings.mode === 'development' ? isLocal(origin) : origin === settings.publicOrigin;
  }

  app.decorateRequest('loginExpiresAt', undefined);
  app.addHook('onRequest', async (request, reply) => {
    const refusal = await checkLogin(request);
    if (refusal) return reply.code(refusal.status).send({ error: refusal.error });

    if (READING_METHODS.includes(request.method)) return;
    if (!isSameSite(request.headers.origin)) {
      return reply.code(403).send({ error: 'Request from another site refused' });
    }
  });
}
