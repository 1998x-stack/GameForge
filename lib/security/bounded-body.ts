/** Bound chunked/missing-Content-Length HTTP bodies before multipart parsing. */
export async function readBoundedRequest(request: Request, maxBytes: number, error: string): Promise<Buffer> {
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
      throw new Error(error);
    }
    chunks.push(Buffer.from(part.value));
  }
  return Buffer.concat(chunks, total);
}
