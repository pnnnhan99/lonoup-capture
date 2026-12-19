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
