const ABBREVIATIONS = new Set([
  'dr.',
  'mr.',
  'mrs.',
  'ms.',
  'prof.',
  'sr.',
  'jr.',
  'vs.',
  'etc.',
  'e.g.',
  'i.e.',
  'st.',
]);

/**
 * Splits streamed AI token deltas into speakable sentences with minimal latency
 * so Kokoro TTS starts synthesizing sentence 1 while the LLM keeps streaming.
 */
export class SentenceBuffer {
  private buffer = '';
  private readonly minClauseChars: number;

  constructor(minClauseChars = 18) {
    this.minClauseChars = minClauseChars;
  }

  push(delta: string): string[] {
    if (!delta) return [];
    this.buffer += delta;

    const emitted: string[] = [];
    while (true) {
      const splitIdx = this.findBoundaryIndex(this.buffer);
      if (splitIdx < 0) break;

      const sentence = this.buffer.slice(0, splitIdx + 1).trim();
      this.buffer = this.buffer.slice(splitIdx + 1).trimStart();
      if (sentence) {
        emitted.push(sentence);
      }
    }
    return emitted;
  }

  flush(): string | null {
    const trailing = this.buffer.trim();
    this.buffer = '';
    return trailing || null;
  }

  reset(): void {
    this.buffer = '';
  }

  private findBoundaryIndex(text: string): number {
    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i];

      if (ch === '\n') {
        const chunk = text.slice(0, i).trim();
        if (chunk.length >= 2) return i;
        continue;
      }

      if (ch !== '.' && ch !== '!' && ch !== '?') {
        continue;
      }

      // Wait for trailing whitespace or end-marker confirmation before cutting
      const next = text[i + 1];
      if (!next || (!/\s/.test(next) && next !== '"' && next !== "'")) {
        continue;
      }

      // Skip decimal numbers like 3.5 or v1.0
      if (ch === '.' && i > 0 && /\d/.test(text[i - 1]) && next && /\d/.test(next)) {
        continue;
      }

      // Skip ellipsis
      if (ch === '.' && (text[i - 1] === '.' || next === '.')) {
        continue;
      }

      const candidate = text.slice(0, i + 1).trim();
      const lastToken = candidate.split(/\s+/).pop()?.toLowerCase() ?? '';
      if (ch === '.' && ABBREVIATIONS.has(lastToken)) {
        continue;
      }

      if (ch === '.' && candidate.length < this.minClauseChars) {
        continue;
      }

      return i;
    }
    return -1;
  }
}
