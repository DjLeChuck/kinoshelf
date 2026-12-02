import { describe, expect, it } from 'vitest';
import { BodyTooLargeError, readBounded } from '../src/bounded-body.js';

/** A body that yields `chunks` of `size` bytes, and counts how many were pulled. */
const streamed = (chunks: number, size: number, headers: Record<string, string> = {}) => {
  const state = { pulled: 0 };
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (state.pulled >= chunks) {
        controller.close();
        return;
      }
      state.pulled += 1;
      controller.enqueue(new Uint8Array(size).fill(7));
    },
  });
  return { state, response: new Response(body, { headers }) };
};

describe('readBounded', () => {
  it('returns a body within the limit, whole', async () => {
    const { response } = streamed(3, 10);
    const bytes = await readBounded(response, 30);
    expect(bytes.length).toBe(30);
    expect(bytes.every((byte) => byte === 7)).toBe(true);
  });

  it('reads an empty body as no bytes', async () => {
    expect((await readBounded(new Response(null), 10)).length).toBe(0);
  });

  it('stops pulling once the limit is passed', async () => {
    const { response, state } = streamed(1000, 100);
    await expect(readBounded(response, 250)).rejects.toBeInstanceOf(BodyTooLargeError);
    // Not the thousand chunks of an endless body: a few, the stream's own buffer included.
    expect(state.pulled).toBeLessThan(20);
  });

  it('refuses a declared length over the limit before reading', async () => {
    const { response, state } = streamed(1, 10, { 'content-length': '999' });
    await expect(readBounded(response, 100)).rejects.toBeInstanceOf(BodyTooLargeError);
    expect(state.pulled).toBeLessThan(2);
  });
});
