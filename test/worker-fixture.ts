// Offline workerd entry. No Browser Run binding or access to production keys.
import { createLocalJWKSet, type JWK } from 'jose';
import worker, { handle } from '../src/worker';
import { CaptureError } from '../src/capture/input';

type Env = Parameters<typeof handle>[1] & { FIXTURE_KEY: JWK };
export default {
  async fetch(request: Request, env: Env) {
    const url = new URL(request.url);
    if (
      url.hostname !== '127.0.0.1' ||
      url.pathname !== '/api/capture' ||
      request.method !== 'POST' ||
      !request.headers.has('X-Fixture-Image')
    ) {
      return worker.fetch(request, env);
    }
    const origin = 'https://screenshot-worker.pnnn240299.workers.dev';
    const headers = new Headers(request.headers);
    headers.set('Origin', origin);
    headers.set('Cf-Access-Jwt-Assertion', headers.get('X-Fixture-Identity') ?? '');
    const input = new Request(origin + url.pathname, {
      method: 'POST',
      headers,
      body: await request.text(),
    });
    return handle(
      input,
      { ...env, ACCESS_ISSUER: 'https://fixture.cloudflareaccess.com', ACCESS_AUD: 'offline' },
      async (_, options) => {
        if (headers.get('X-Fixture-Image') === 'quota') throw new CaptureError('cloud_quota', 429);
        const bytes = Buffer.from(headers.get('X-Fixture-Image')!, 'base64');
        if (options.mode === 'readme' && options.url !== 'https://github.com/octocat/Spoon-Knife') {
          throw Error('Unexpected repository');
        }
        return {
          bytes,
          title: 'Fixture <img>',
          width: bytes.readUInt32BE(16),
          height: bytes.readUInt32BE(20),
        };
      },
      createLocalJWKSet({ keys: [env.FIXTURE_KEY] })
    );
  },
};
