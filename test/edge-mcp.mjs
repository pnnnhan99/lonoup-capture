import { URL, URLSearchParams } from 'node:url';
import console from 'node:console';
import { Buffer } from 'node:buffer';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { Miniflare, Response as EdgeResponse } from 'miniflare';
import { generateKeyPair, exportJWK, SignJWT } from 'jose';
import sharp from 'sharp';

const origin = 'https://screenshot-worker.pnnn240299.workers.dev';
const resource = origin + '/mcp';
const issuer = 'https://fixture.cloudflareaccess.com';
const owner = 'fixture@example.org';
const client = 'https://chatgpt.com/oauth/client.json';
const redirect = 'https://chatgpt.com/connector_platform_oauth_redirect';
const pair = await generateKeyPair('RS256');
const signing = await generateKeyPair('RS256');
const jwk = { ...(await exportJWK(pair.publicKey)), kid: 'fixture', alg: 'RS256' };
const assertion = (email) =>
  new SignJWT({ email })
    .setProtectedHeader({ alg: 'RS256', kid: 'fixture' })
    .setSubject('owner')
    .setAudience('fixture')
    .setIssuer(issuer)
    .setExpirationTime('5m')
    .sign(pair.privateKey);
const unexpected = [];
const dir = resolve('build/mcp-test');
const mf = new Miniflare({
  modules: true,
  modulesRoot: dir,
  scriptPath: resolve(dir, 'edge-fixture.js'),
  modulesRules: [{ type: 'Text', include: ['**/*.txt'] }],
  compatibilityDate: '2026-06-21',
  compatibilityFlags: ['nodejs_compat', 'global_fetch_strictly_public', 'enable_request_signal'],
  kvNamespaces: ['OAUTH_KV'],
  bindings: { ACCESS_AUD: 'fixture', ACCESS_ISSUER: issuer, MCP_OWNER_EMAIL: owner },
  ratelimits: {
    MCP_LIMIT: { simple: { limit: 60, period: 60 } },
    CAPTURE_LIMIT: { simple: { limit: 3, period: 60 } },
  },
  outboundService: async (req) => {
    if (req.url === issuer + '/cdn-cgi/access/certs') return EdgeResponse.json({ keys: [jwk] });
    if (req.url === 'https://chatgpt.com/oauth/jwks.json')
      return EdgeResponse.json({
        keys: [{ ...(await exportJWK(signing.publicKey)), kid: 'fixture', alg: 'RS256' }],
      });
    if (req.url === client)
      return EdgeResponse.json({
        client_id: client,
        client_name: 'ChatGPT',
        redirect_uris: [redirect],
        token_endpoint_auth_method: 'private_key_jwt',
        token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'],
        jwks_uri: 'https://chatgpt.com/oauth/jwks.json',
        token_endpoint_auth_signing_alg: 'RS256',
        grant_types: [
          'authorization_code',
          'refresh_token',
          'urn:ietf:params:oauth:grant-type:jwt-bearer',
        ],
        response_types: ['code'],
      });
    unexpected.push(req.url);
    return new EdgeResponse(null, { status: 403 });
  },
});
const send = (path, init = {}) => mf.dispatchFetch(origin + path, { ...init, redirect: 'manual' });
const form = (path, data, headers = {}) =>
  send(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers },
    body: new URLSearchParams(data).toString(),
  });
const rpc = (method, params = {}, token) =>
  send('/mcp', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
try {
  const discovery = await (await send('/.well-known/oauth-authorization-server')).json();
  assert.equal(discovery.issuer, origin);
  assert.equal(discovery.client_id_metadata_document_supported, true);
  assert.equal(discovery.authorization_response_iss_parameter_supported, true);
  assert.deepEqual(discovery.code_challenge_methods_supported, ['S256']);
  const metadata = await (await send('/.well-known/oauth-protected-resource/mcp')).json();
  assert.equal(metadata.resource, resource);
  const denied = await rpc('tools/list');
  assert.equal(denied.status, 401);
  assert.ok(denied.headers.get('WWW-Authenticate').includes('resource_metadata'));
  assert.equal((await rpc('tools/list', {}, 'invalid')).status, 401);
  assert.equal((await send('/mcp/image/example')).status, 404);
  assert.equal((await send('/api/v1/captures')).status, 404);
  assert.equal((await send('/authorize')).status, 403);
  console.log('Discovery and denied requests passed');
  const verifier = randomBytes(48).toString('base64url');
  const query = new URLSearchParams({
    client_id: client,
    redirect_uri: redirect,
    resource,
    response_type: 'code',
    state: 'fixture',
    scope: 'capture:write image:read offline_access',
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  });
  const path = '/authorize?' + query;
  const access = { 'Cf-Access-Jwt-Assertion': await assertion(owner) };
  assert.equal(
    (
      await send(path, {
        headers: { 'Cf-Access-Jwt-Assertion': await assertion('other@example.org') },
      })
    ).status,
    403
  );
  assert.equal((await send(path.replace('S256', 'plain'), { headers: access })).status, 400);
  const consent = await send(path, { headers: access });
  assert.equal(consent.status, 200);
  const handle = (await consent.text()).match(/name="handle" value="([^"]+)"/)[1];
  const cookie = consent.headers.get('set-cookie').split(';')[0];
  const approved = await form(
    '/authorize',
    { handle, decision: 'approve' },
    { ...access, Origin: origin, Cookie: cookie }
  );
  assert.equal(approved.status, 303);
  const location = new URL(approved.headers.get('location'));
  assert.equal(location.origin + location.pathname, redirect);
  assert.equal(location.searchParams.get('state'), 'fixture');
  assert.equal(location.searchParams.get('iss'), origin);
  const code = location.searchParams.get('code');
  const exchange = {
    grant_type: 'authorization_code',
    code,
    resource,
    client_id: client,
    redirect_uri: redirect,
    code_verifier: verifier,
  };
  assert.equal(
    (await form('/oauth/token', { ...exchange, resource: origin + '/other' })).status,
    400
  );
  const tokens = await form('/oauth/token', exchange);
  assert.equal(tokens.status, 200);
  const { access_token: token, refresh_token: refresh } = await tokens.json();
  assert.ok(token && refresh);

  console.log('Owner consent, client metadata, PKCE and audience passed');
  async function call(method, params) {
    const res = await rpc(method, params, token);
    assert.equal(res.status, 200);
    const response = await res.json();
    assert.ok(!response.error, response.error?.message);
    return response.result;
  }
  const init = await call('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'fixture', version: '1' },
  });
  assert.equal(init.serverInfo.name, 'lonoup-capture');
  const list = await call('tools/list');
  assert.equal(list.tools.length, 1);
  const { name, _meta } = list.tools[0];
  assert.equal(name, 'capture_and_send_image');
  const widget = await call('resources/read', { uri: _meta.ui.resourceUri });
  assert.ok(widget.contents[0].text.includes('Download'));
  const capture = (args) => call('tools/call', { name, arguments: args });
  assert.equal((await capture({ url: 'http://127.0.0.1/' })).isError, true);
  const input = { url: 'https://github.com/octocat/Spoon-Knife', theme: 'dark' };
  assert.equal((await capture({ ...input, auth: { bearer: 'denied' } })).isError, true);
  const result = await capture(input);
  assert.equal(result.structuredContent.mode, 'readme');
  const image = result.content.find((block) => block.type === 'image');
  assert.equal(image.mimeType, 'image/png');
  assert.equal((await sharp(Buffer.from(image.data, 'base64')).metadata()).width, 1);
  assert.ok(result._meta.inlineDownload);
  for (let i = 0; i < 2; i++) assert.ok((await capture(input))._meta.inlineDownload);
  assert.match(JSON.stringify(await capture(input)), /rate_limited/);
  const proof = await new SignJWT({})
    .setIssuer(client)
    .setSubject(client)
    .setAudience(origin)
    .setIssuedAt()
    .setJti(randomBytes(18).toString('hex'))
    .setExpirationTime('3m')
    .setProtectedHeader({ kid: 'fixture', alg: 'RS256' })
    .sign(signing.privateKey);
  const rotated = await form('/oauth/token', {
    grant_type: 'refresh_token',
    client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
    client_assertion: proof,
    refresh_token: refresh,
    resource,
  });
  assert.equal(rotated.status, 200);
  const next = await rotated.json();
  assert.ok(next.access_token && next.refresh_token !== refresh);
  assert.equal((await rpc('tools/list', {}, next.access_token)).status, 200);
  assert.equal((await form('/oauth/token', exchange)).status, 400);
  assert.deepEqual(unexpected, []);
  console.log('MCP initialize, tool list, widget, blocked URL, decoded PNG and refresh passed');
} finally {
  await mf.dispose();
}
