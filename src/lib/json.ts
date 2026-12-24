export type JsonTokenKind = 'key' | 'string' | 'number' | 'boolean' | 'null' | 'punct';
export interface JsonToken {
  text: string;
  kind: JsonTokenKind;
}

const TOKEN = /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false)\b|\bnull\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g;

/** Split pretty-printed JSON into coloured tokens (everything else is punctuation/whitespace). */
export function tokenizeJson(value: unknown): JsonToken[] {
  const text = JSON.stringify(value, null, 2) ?? 'undefined';
  const out: JsonToken[] = [];
  let last = 0;
  for (const m of text.matchAll(TOKEN)) {
    const i = m.index;
    if (i > last) out.push({ text: text.slice(last, i), kind: 'punct' });
    if (m[1] !== undefined) {
      out.push({ text: m[1], kind: m[2] !== undefined ? 'key' : 'string' });
      if (m[2] !== undefined) out.push({ text: m[2], kind: 'punct' });
    } else if (m[3] !== undefined) out.push({ text: m[0], kind: 'boolean' });
    else if (m[0] === 'null') out.push({ text: m[0], kind: 'null' });
    else out.push({ text: m[0], kind: 'number' });
    last = i + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last), kind: 'punct' });
  return out;
}
