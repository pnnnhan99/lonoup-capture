import { decodeJwt } from 'jose';
import { OAuthAuthorizationServer } from '@cloudflare/workers-oauth-provider';
import type { KVNamespace, RateLimit, ExecutionContext } from '@cloudflare/workers-types';
import worker, { authorize, boundedBody, origin, type Env } from './worker';
import { renderSession } from './worker-session';
import { mcp, scopes } from './edge-mcp';
import { CaptureError } from './capture/input';

interface EdgeEnv extends Env {
  OAUTH_KV: KVNamespace;
  MCP_LIMIT: RateLimit;
  MCP_OWNER_EMAIL?: string;
}
const resource = origin + '/mcp';
const metadata = '/.well-known/oauth-protected-resource';
const discovery = '/.well-known/oauth-authorization-server';
const client = 'https://chatgpt.com/oauth/client.json';
const callback = 'https://chatgpt.com/connector_platform_oauth_redirect';
const supported = [...scopes, 'offline_access'];
const oauth = new OAuthAuthorizationServer<EdgeEnv>({
  issuer: origin,
  resources: [resource],
  defaultResource: resource,
  scopesSupported: supported,
  clientIdMetadataDocumentEnabled: true,
  clientIdMetadataDocumentFallback: false,
  onError: ({ code, status, headers }) => Response.json({ error: code }, { status, headers }),
  allowTokenExchangeGrant: false,
  accessTokenTTL: 900,
  refreshTokenTTL: 30 * 86400,
});
const challenge =
  'Bearer resource_metadata="' + origin + metadata + '/mcp", scope="' + scopes.join(' ') + '"';
function error(code: string, status: number, headers?: HeadersInit) {
  return Response.json({ error: code }, { status, headers });
}
async function consent(request: Request, env: EdgeEnv, owner: string) {
  const { payload } = await authorize(request, env);
  if (typeof payload.email !== 'string' || payload.email.toLowerCase() !== owner || !payload.sub) {
    return error('access_denied', 403);
  }
  const api = oauth.getOAuthApi(env);
  if (request.method === 'GET') {
    const query = new URL(request.url).searchParams;
    if (
      query.get('client_id') !== client ||
      query.get('redirect_uri') !== callback ||
      !query.get('state') ||
      query.get('code_challenge_method') !== 'S256' ||
      !query.get('code_challenge')
    ) {
      return error('invalid_request', 400);
    }
    const auth = await api.parseAuthRequest(request);
    if (
      auth.resource !== resource ||
      auth.clientId !== client ||
      auth.redirectUri !== callback ||
      !scopes.every((s) => auth.scope.includes(s)) ||
      auth.scope.some((s) => !supported.includes(s))
    ) {
      return error('invalid_scope', 400);
    }
    const { headers, handle } = await api.beginConsent(auth);
    headers.set('Content-Type', 'text/html; charset=utf-8');
    headers.set(
      'Content-Security-Policy',
      "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self' https://chatgpt.com"
    );
    const vi = request.headers.get('Accept-Language')?.toLowerCase().startsWith('vi');
    const title = vi ? 'Kết nối ChatGPT với LonoUp Capture?' : 'Connect ChatGPT to LonoUp Capture?';
    const note = vi
      ? 'Cho phép ChatGPT chụp trang công khai và nhận ảnh. Mỗi lần chụp dùng hạn mức Browser Run của bạn. ChatGPT không thể đọc lịch sử, logo hoặc preset trên thiết bị này.'
      : 'Allow ChatGPT to capture public pages and receive images. Each capture uses your Browser Run quota. ChatGPT cannot read this device’s history, logos or presets.';
    return new Response(
      `<!doctype html><html lang="${vi ? 'vi' : 'en'}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>LonoUp Capture</title>
<style>body{font:17px/1.5 system-ui;color:#043c29;max-width:32rem;margin:10vh auto;padding:1rem}button{padding:.7rem 1.2rem;border:1px solid #043c29;border-radius:8px;background:white;color:#043c29;font:inherit}button+button{background:#043c29;color:white}strong{border-bottom:3px solid #02ac3e}</style>
<strong>LonoUp Capture</strong><h1>${title}</h1><p>${note}</p><p>ChatGPT · chatgpt.com</p><code>${auth.scope.join(' ')}</code>
<p>${vi ? 'Chỉ đồng ý nếu bạn vừa bắt đầu kết nối.' : 'Only approve if you just started this connection.'}</p>
<form method="post" action="/authorize"><input type="hidden" name="handle" value="${encodeURIComponent(handle)}"><button name="decision" value="deny">${vi ? 'Từ chối' : 'Deny'}</button> <button name="decision" value="approve">${vi ? 'Cho phép' : 'Allow'}</button></form></html>`,
      { headers }
    );
  }
  if (request.method !== 'POST' || request.headers.get('Origin') !== origin) {
    return error('access_denied', 403);
  }
  const form = await request.formData();
  const handle = decodeURIComponent(String(form.get('handle')));
  if (form.get('decision') !== 'approve') {
    const denied = await api.denyConsent(request, handle);
    return new Response(null, { status: 303, headers: denied.headers });
  }
  const approved = await api.approveConsent(request, handle);
  const auth = approved.request;
  if (auth.clientId !== client || auth.resource !== resource || auth.redirectUri !== callback) {
    return error('access_denied', 403);
  }
  const { redirectTo } = await api.completeAuthorization({
    request: auth,
    userId: payload.sub,
    metadata: {},
    scope: auth.scope,
    props: { owner, aud: env.ACCESS_AUD, issuer: env.ACCESS_ISSUER },
    revokeExistingGrants: true,
  });
  approved.headers.set('Location', redirectTo);
  return new Response(null, { status: 303, headers: approved.headers });
}

async function route(
  request: Request,
  env: EdgeEnv,
  ctx: ExecutionContext,
  render: typeof renderSession
) {
  const url = new URL(request.url);
  const path = url.pathname;
  const source = request.headers.get('Origin');
  if (url.origin !== origin || url.search.length > 8192 || (path !== '/authorize' && url.search)) {
    return error('invalid_request', 400);
  }
  if (source && ![origin, 'https://chatgpt.com', 'https://chat.openai.com'].includes(source)) {
    return error('invalid_origin', 403);
  }
  if (request.method === 'GET' && (path === metadata || path === metadata + '/mcp')) {
    return Response.json({
      resource,
      authorization_servers: [origin],
      scopes_supported: scopes,
      bearer_methods_supported: ['header'],
    });
  }
  if (path === discovery && request.method === 'GET') return oauth.fetch(request, env, ctx);
  if (path === '/mcp' && request.method !== 'POST') {
    return error('method_not_allowed', 405, { Allow: 'POST' });
  }
  const owner = env.MCP_OWNER_EMAIL?.trim().toLowerCase();
  if (
    !owner ||
    !env.ACCESS_ISSUER ||
    !env.ACCESS_AUD ||
    !env.OAUTH_KV ||
    !env.MCP_LIMIT ||
    !env.CAPTURE_LIMIT
  ) {
    return error('mcp_not_configured', 503);
  }
  if (
    !(await env.MCP_LIMIT.limit({ key: request.headers.get('CF-Connecting-IP') ?? 'unknown' }))
      .success
  ) {
    return error('rate_limited', 429, { 'Retry-After': '60' });
  }
  if (request.method === 'POST') {
    const type = request.headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase();
    if (type !== (path === '/mcp' ? 'application/json' : 'application/x-www-form-urlencoded')) {
      return error('unsupported_media_type', 415);
    }
    const body = await boundedBody(request, 24576);
    if (path === '/mcp' && Array.isArray(JSON.parse(new TextDecoder().decode(body)))) {
      return error('batch_not_supported', 400);
    }
    request = new Request(request, { body });
  }
  if (path === '/authorize') return consent(request, env, owner);
  if (path === '/oauth/token' && request.method === 'POST') {
    const form = await request.clone().formData();
    // Only select the fixed ChatGPT metadata URL. The provider verifies the
    // assertion signature, time, audience and replay protection before issuing tokens.
    const assertion = form.get('client_assertion');
    if (
      request.headers.has('Authorization') ||
      form.getAll('client_id').length > 1 ||
      form.getAll('client_assertion').length > 1
    ) {
      return error('invalid_client', 400);
    }
    if (
      assertion !== null &&
      (typeof assertion !== 'string' || decodeJwt(assertion).iss !== client)
    ) {
      return error('invalid_client', 400);
    }
    if ((form.has('client_id') || !assertion) && form.get('client_id') !== client) {
      return error('invalid_client', 400);
    }
    return oauth.fetch(request, env, ctx);
  }
  if (path !== '/mcp') return error('method_not_allowed', 405);
  if (request.headers.has('Mcp-Session-Id')) return error('sessions_not_supported', 400);
  const token = request.headers.get('Authorization')?.match(/^Bearer ([^\s]{1,8192})$/i)?.[1];
  const grant = token
    ? await oauth.validateToken<{ owner: string; aud: string; issuer: string }>(
        resource,
        token,
        env
      )
    : null;
  if (!grant) {
    return error('invalid_token', 401, {
      'WWW-Authenticate': challenge + (token ? ', error="invalid_token"' : ''),
    });
  }
  if (
    grant.audience !== resource ||
    grant.clientId !== client ||
    grant.props.owner !== owner ||
    grant.props.aud !== env.ACCESS_AUD ||
    grant.props.issuer !== env.ACCESS_ISSUER ||
    !scopes.every((scope) => grant.scope.includes(scope))
  ) {
    return error('access_denied', 403);
  }
  return mcp(request, env, render);
}
const paths = new Set([
  '/mcp',
  '/authorize',
  '/oauth/token',
  metadata,
  metadata + '/mcp',
  discovery,
]);
export function edge(render: typeof renderSession) {
  return {
    async fetch(request: Request, env: EdgeEnv, ctx: ExecutionContext) {
      if (!paths.has(new URL(request.url).pathname)) return worker.fetch(request, env);
      try {
        const response = await route(request, env, ctx, render);
        response.headers.set('Cache-Control', 'private, no-store');
        response.headers.set('Referrer-Policy', 'same-origin');
        response.headers.set('X-Content-Type-Options', 'nosniff');
        return response;
      } catch (e) {
        return error('invalid_request', e instanceof CaptureError ? e.status : 400, {
          'Cache-Control': 'no-store',
        });
      }
    },
  };
}
export default edge(renderSession);
