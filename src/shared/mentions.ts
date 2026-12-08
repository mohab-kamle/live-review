// #n in a comment's text points at comment number n. The overlay turns them into links and the
// CLI turns them into the words they point at; both read them from here, so they always agree.

const MENTION = /#(\d{1,6})/g;

/** How many characters of a comment a mention shows as its label. */
export const MENTION_LABEL_CHARS = 40;

export interface Mention {
  number: number;
  start: number;
  end: number;
}

/** Every #n in the text, in order. */
export function findMentions(text: string): Mention[] {
  const found: Mention[] = [];
  for (const match of text.matchAll(MENTION)) {
    const start = match.index ?? 0;
    found.push({ number: Number(match[1]), start, end: start + match[0].length });
  }
  return found;
}

export interface TextPart {
  text: string;
  /** The comment number when this part is a mention that points at a real comment. */
  number?: number;
}

/**
 * The text cut into plain runs and mentions. A #n that no comment carries stays plain text, so
 * "issue #12" never turns into a link to nothing.
 */
export function splitMentions(text: string, exists: (number: number) => boolean): TextPart[] {
  const parts: TextPart[] = [];
  let at = 0;
  for (const mention of findMentions(text)) {
    if (!exists(mention.number)) continue;
    if (mention.start > at) parts.push({ text: text.slice(at, mention.start) });
    parts.push({ text: text.slice(mention.start, mention.end), number: mention.number });
    at = mention.end;
  }
  if (at < text.length) parts.push({ text: text.slice(at) });
  return parts;
}

/** The first words of a comment, for a mention's label. */
export function firstWords(text: string, max = MENTION_LABEL_CHARS): string {
  const words = text.replace(/\s+/g, ' ').trim();
  return words.length > max ? `${words.slice(0, max).trimEnd()}…` : words;
}

/**
 * The text with every #n that points at a real comment spelled out: #3 (→ "Make the hero…").
 * `label` gives the words of comment n, or undefined when there is no such comment.
 */
export function resolveMentions(
  text: string,
  label: (number: number) => string | undefined,
): string {
  let out = '';
  let at = 0;
  for (const mention of findMentions(text)) {
    const words = label(mention.number);
    if (words === undefined) continue;
    out += text.slice(at, mention.start);
    out += `#${mention.number} (→ "${words}")`;
    at = mention.end;
  }
  return out + text.slice(at);
}

/**
 * The # being typed at the caret, for the composer's suggestions: `start` is where the # sits and
 * `query` what has been typed after it. Undefined when the caret is not right after a #.
 */
export function mentionAt(
  text: string,
  caret: number,
): { start: number; query: string } | undefined {
  const before = text.slice(0, caret);
  const match = /(?:^|[^\w#])#(\d*)$/.exec(before);
  if (!match) return undefined;
  const query = match[1] ?? '';
  return { start: before.length - query.length - 1, query };
}
