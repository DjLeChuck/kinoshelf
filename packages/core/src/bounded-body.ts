/** A response body longer than the limit its reader was given. */
export class BodyTooLargeError extends Error {
  constructor(readonly limit: number) {
    super(`the response body is larger than ${String(limit)} bytes`);
    this.name = 'BodyTooLargeError';
  }
}

/**
 * Reads a response body as it arrives and stops as soon as it passes `limit`, so a server that
 * sends more than it should (or never stops) costs `limit` bytes of memory, not all it sends. A
 * `Content-Length` over the limit is refused before reading anything. `response.text()` and
 * `arrayBuffer()` hold the whole body first, whatever its size.
 */
export async function readBounded(response: Response, limit: number): Promise<Uint8Array> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > limit) {
    void response.body?.cancel().catch(() => undefined);
    throw new BodyTooLargeError(limit);
  }
  if (response.body === null) {
    return new Uint8Array();
  }
  const reader: ReadableStreamDefaultReader<Uint8Array> = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    size += value.length;
    if (size > limit) {
      void reader.cancel().catch(() => undefined);
      throw new BodyTooLargeError(limit);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }
  return bytes;
}
