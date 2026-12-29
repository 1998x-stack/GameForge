export class RequestTooLargeError extends Error {}

/** Limit actual bytes even for chunked requests or inaccurate Content-Length. */
export async function readBoundedRequest(request: Request, maxBytes: number, error: string): Promise<Buffer> {
  if (Number(request.headers.get('content-length')) > maxBytes) throw new RequestTooLargeError(error);
  const reader = request.body?.getReader();
  if (!reader) throw new Error('Missing request body');
  let total = 0;
  const chunks: Buffer[] = [];
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    total += part.value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new RequestTooLargeError(error);
    }
    chunks.push(Buffer.from(part.value));
  }
  return Buffer.concat(chunks, total);
}

export async function readBoundedJson(request: Request, maxBytes: number, error: string): Promise<unknown> {
  const bytes = await readBoundedRequest(request, maxBytes, error);
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new Error('Invalid JSON request');
  }
}
