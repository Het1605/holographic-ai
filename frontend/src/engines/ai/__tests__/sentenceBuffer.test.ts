import assert from 'node:assert/strict';
import test from 'node:test';
import { SentenceBuffer } from '../SentenceBuffer.ts';

test('SentenceBuffer splits complete sentences incrementally while preserving decimals and abbreviations', () => {
  const buf = new SentenceBuffer(18);

  // Should not split on version numbers, decimals, or Dr.
  assert.deepEqual(buf.push('Hello Dr. Aria, '), []);
  assert.deepEqual(buf.push('Qwen 3.5 is online at 60 FPS! '), [
    'Hello Dr. Aria, Qwen 3.5 is online at 60 FPS!',
  ]);

  // Multi-sentence delta splits cleanly
  assert.deepEqual(
    buf.push('Everything looks great today. Would you like to test voice? Yes'),
    ['Everything looks great today.', 'Would you like to test voice?'],
  );

  // Flush returns trailing incomplete fragment
  assert.equal(buf.flush(), 'Yes');
  assert.equal(buf.flush(), null);
});

test('SentenceBuffer reset clears pending text cleanly for barge-in', () => {
  const buf = new SentenceBuffer(18);
  assert.deepEqual(buf.push('Starting an interrupted reply without punctuation'), []);
  buf.reset();
  assert.equal(buf.flush(), null);
});
