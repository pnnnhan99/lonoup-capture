import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { CaptureError } from '../capture/input';
import { brandScope, captureScope, imageScope, remoteSettings, tokenVerifier } from './remote-auth';
import { ImageLinks } from './remote-images';
import { registerRemoteTool } from './remote-tool';
import { previewHtml, registerPreview } from './remote-widget';

export const maxBody = 24 * 1024;
const metadataPath = '/.well-known/oauth-protected-resource';
const advertisedScopes = [captureScope, imageScope, brandScope];

export async function startRemote(
  settings: ReturnType<typeof remoteSettings>,
  verify = tokenVerifier(settings)
) {
  const html = await previewHtml();
  const images = new ImageLinks(settings.resource.origin);
  const metadataUrl = settings.resource.origin + metadataPath + '/mcp';
  const allowedHosts = new Set([
    settings.resource.host,
    '127.0.0.1:' + settings.port,
    'localhost:' + settings.port,
  ]);
  const quotas = new Map<string, { count: number; reset: number }>();
  let activeRequests = 0;
  let capturing = false;
  let count = 0;
  let reset = 0;

  function challenge(scopes: string[], error?: string) {
    return (
      'Bearer resource_metadata="' +
      metadataUrl +
      '", scope="' +
      scopes.join(' ') +
      '"' +
      (error ? ', error="' + error + '"' : '')
    );
  }

  function acquire(subject: string) {
    if (capturing) throw new CaptureError('capture_busy', 429);
    const now = Date.now();
    let quota = quotas.get(subject);
    if (!quota || quota.reset <= now) {
      quota = { count: 0, reset: now + 60_000 };
      quotas.set(subject, quota);
    }
    if (quota.count >= 6) throw new CaptureError('rate_limited', 429);
    quota.count++;
    capturing = true;
    return () => {
      capturing = false;
    };
  }

  const problem = (code: string, status: number, headers?: HeadersInit) =>
    Response.json({ error: code }, { status, headers });

  async function route(request: Request) {
    const headers = request.headers;
    if (!allowedHosts.has(headers.get('host') ?? '')) return problem('invalid_host', 403);
    const { pathname, search } = new URL(request.url);
    const origin = headers.get('origin');
    if (origin && !settings.origins.has(origin)) return problem('invalid_origin', 403);
    const method = request.method;
    const now = Date.now();
    if (now >= reset) {
      count = 0;
      reset = now + 60_000;
    }
    if (++count > 240 || activeRequests >= 12) {
      return problem('rate_limited', 429, { 'Retry-After': '60' });
    }
    if (
      method === 'GET' &&
      !search &&
      (pathname === metadataPath || pathname === metadataPath + '/mcp')
    ) {
      return Response.json({
        resource: settings.resource.href,
        authorization_servers: [settings.issuer],
        bearer_methods_supported: ['header'],
        scopes_supported: advertisedScopes,
      });
    }
    const key = pathname.match(/^[/]mcp[/]image[/]([A-Za-z0-9_-]{43})$/)?.[1];
    if (key && (method === 'GET' || method === 'HEAD') && (!search || search === '?download=1')) {
      return images.respond(key, search === '?download=1', method === 'HEAD');
    }
    if (pathname !== '/mcp' || search) return problem('not_found', 404);
    if (method === 'OPTIONS' && origin) {
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Methods': 'POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Authorization, Content-Type, MCP-Protocol-Version',
        },
      });
    }
    if (method !== 'POST') return problem('method_not_allowed', 405, { Allow: 'POST, OPTIONS' });
    if (headers.has('mcp-session-id')) return problem('sessions_not_supported', 400);

    activeRequests++;
    const mcp = new McpServer({ name: 'lonoup-capture-remote', version: '1.0.0' });
    const transport = new WebStandardStreamableHTTPServerTransport({
      enableJsonResponse: true,
      maxRequestBodySize: maxBody,
    });
    try {
      const authorization = headers.get('authorization');
      let principal;
      if (authorization !== null) {
        try {
          principal = await verify(authorization);
        } catch (error) {
          const denied = error instanceof CaptureError && error.status === 403;
          return problem(
            denied ? 'access_denied' : 'invalid_token',
            denied ? 403 : 401,
            denied
              ? undefined
              : { 'WWW-Authenticate': challenge([captureScope, imageScope], 'invalid_token') }
          );
        }
      }
      registerRemoteTool(mcp, principal, images, acquire, challenge);
      registerPreview(mcp, html, settings.resource.origin);
      await mcp.connect(transport);
      return await transport.handleRequest(request);
    } finally {
      try {
        await mcp.close();
      } finally {
        activeRequests--;
      }
    }
  }

  try {
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: settings.port,
      tls: settings.tls,
      development: false,
      idleTimeout: 90,
      maxRequestBodySize: maxBody,
      async fetch(request) {
        const response = await route(request).catch(() => problem('internal_error', 500));
        response.headers.set('Cache-Control', 'no-store');
        response.headers.set('Referrer-Policy', 'no-referrer');
        response.headers.set('X-Content-Type-Options', 'nosniff');
        response.headers.set('Vary', 'Origin');
        const origin = request.headers.get('origin');
        if (origin && settings.origins.has(origin)) {
          response.headers.set('Access-Control-Allow-Origin', origin);
          response.headers.set('Access-Control-Expose-Headers', 'WWW-Authenticate');
        }
        return response;
      },
    });
    return {
      server,
      async close() {
        try {
          await server.stop();
        } finally {
          images.close();
        }
      },
    };
  } catch (error) {
    images.close();
    throw error;
  }
}
