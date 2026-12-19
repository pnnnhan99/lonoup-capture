export async function dispatch(path: string, method: string, data?: object) {
  const raw = data instanceof FormData || data instanceof File;
  let response: Response;
  try {
    response = await fetch('/api/v1/' + path, {
      method,
      body: data ? (raw ? data : JSON.stringify(data)) : undefined,
      headers: data && !raw ? { 'Content-Type': 'application/json' } : undefined,
    });
  } catch {
    throw new Error('connection_error');
  }
  return response;
}
export async function loadAsset(image: HTMLImageElement, url: string) {
  image.src = url.startsWith('/') ? url : '/api/v1/' + url;
  await image.decode();
}
