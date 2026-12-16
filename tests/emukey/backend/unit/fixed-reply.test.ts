import { describe, expect, it } from 'vitest';
import { findFixedReply } from '../../../../EmuKey/backend/src/modules/assistance-support/application/fixed-reply.js';

describe('findFixedReply', () => {
  it.each(['How do I install the software?', 'Hello there', '', 'x'.repeat(4000)])('has no fixed reply for ordinary input', async (text) => {
    expect(await findFixedReply(text)).toBeUndefined();
  });
});
