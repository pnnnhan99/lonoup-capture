import { createRemoteJWKSet, customFetch, jwtVerify } from 'jose';
import { CaptureError } from '../capture/input';

export const captureScope = 'capture:write';
export const imageScope = 'image:read';
export const brandScope = 'brand:use';

export type Principal = { subject: string; scopes: ReadonlySet<string> };

function httpsUrl(value: string | undefined, name: string) {
  try {
    const url = new URL(value ?? '');
    if (url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash) {
      return url;
    }
  } catch {
    // Report the setting name without printing its value.
  }
  throw new Error(name + ' must be an HTTPS URL without credentials, query, or fragment.');
}

export function remoteSettings(env: NodeJS.ProcessEnv) {
  const port = Number(env.CAPTURE_REMOTE_PORT ?? 3100);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Invalid CAPTURE_REMOTE_PORT.');
  }
  const resource = httpsUrl(env.CAPTURE_REMOTE_PUBLIC_URL, 'CAPTURE_REMOTE_PUBLIC_URL');
  if (resource.pathname !== '/mcp') throw new Error('CAPTURE_REMOTE_PUBLIC_URL must end in /mcp.');
  const issuer = httpsUrl(env.CAPTURE_OAUTH_ISSUER, 'CAPTURE_OAUTH_ISSUER');
  const jwksUri = httpsUrl(env.CAPTURE_OAUTH_JWKS_URL, 'CAPTURE_OAUTH_JWKS_URL');
  const subjects = new Set(
    (env.CAPTURE_OAUTH_SUBJECTS ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)
  );
  if (!subjects.size || subjects.size > 32) {
    throw new Error('Set 1–32 approved CAPTURE_OAUTH_SUBJECTS.');
  }
  const origins = new Set([resource.origin, 'https://chatgpt.com', 'https://chat.openai.com']);
  for (const value of (env.CAPTURE_REMOTE_ORIGINS ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)) {
    const url = httpsUrl(value, 'CAPTURE_REMOTE_ORIGINS');
    if (url.pathname !== '/') throw new Error('CAPTURE_REMOTE_ORIGINS must contain origins only.');
    origins.add(url.origin);
  }
  const certFile = env.CAPTURE_REMOTE_TLS_CERT;
  const keyFile = env.CAPTURE_REMOTE_TLS_KEY;
  if (!!certFile !== !!keyFile) {
    throw new Error('Set both CAPTURE_REMOTE_TLS_CERT and CAPTURE_REMOTE_TLS_KEY.');
  }
  return {
    port,
    resource,
    issuer: env.CAPTURE_OAUTH_ISSUER ?? issuer.href,
    jwksUri,
    subjects,
    origins,
    tls: certFile && keyFile ? { cert: Bun.file(certFile), key: Bun.file(keyFile) } : undefined,
  };
}

export function tokenVerifier(settings: ReturnType<typeof remoteSettings>) {
  const keySet = createRemoteJWKSet(settings.jwksUri, {
    timeoutDuration: 4000,
    [customFetch]: (url, options) => fetch(url, { ...options, redirect: 'error' }),
  });
  return async (authorization: string): Promise<Principal> => {
    const token = authorization.match(/^Bearer ([A-Za-z0-9_.-]{1,8192})$/i)?.[1];
    if (!token) throw new CaptureError('invalid_token', 401);
    let payload;
    try {
      ({ payload } = await jwtVerify(token, keySet, {
        issuer: settings.issuer,
        audience: settings.resource.href,
        algorithms: ['RS256', 'ES256'],
        requiredClaims: ['sub', 'iat', 'exp'],
        maxTokenAge: '15 minutes',
        clockTolerance: 5,
      }));
    } catch {
      throw new CaptureError('invalid_token', 401);
    }
    if (!payload.sub || !settings.subjects.has(payload.sub)) {
      throw new CaptureError('access_denied', 403);
    }
    const scopes = new Set(typeof payload.scope === 'string' ? payload.scope.split(' ') : []);
    return { subject: payload.sub, scopes };
  };
}
