import { framePage } from '../src/capture/framing';
import { edge } from '../src/edge';
// The only replacement inside the test Worker is Browser Run.
export default edge(async (_, options) => {
  if (
    options.url !== 'https://github.com/octocat/Spoon-Knife' ||
    options.mode !== 'readme' ||
    options.theme !== 'dark'
  ) {
    throw Error('unexpected capture');
  }
  // Puppeteer serializes this callback into a separate Chromium realm.
  // Exercise the actual Wrangler bundle before returning fixture bytes.
  const page = {
    evaluate(callback: () => unknown) {
      if (callback.toString().includes('__name(')) throw Error('Worker helper in browser code');
      return '';
    },
    waitForNetworkIdle: () => Promise.resolve(),
  };
  await framePage(page as unknown as Parameters<typeof framePage>[0], options);
  return {
    title: 'untrusted',
    width: 1,
    height: 1,
    bytes: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64'
    ),
  };
});
