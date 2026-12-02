// Putting the overlay's <script> into the HTML documents the dev server sends, and nowhere else.
import { promisify } from 'node:util';
import { brotliDecompress, gunzip, inflate } from 'node:zlib';
import { OVERLAY_SCRIPT_PATH } from '../shared/protocol.ts';

export const OVERLAY_TAG = `<script src="${OVERLAY_SCRIPT_PATH}" defer data-live-review></script>`;

const DECODERS: Record<string, (body: Buffer) => Promise<Buffer>> = {
  gzip: promisify(gunzip),
  'x-gzip': promisify(gunzip),
  deflate: promisify(inflate),
  br: promisify(brotliDecompress),
};

/** True when the response is HTML a browser will show as a page. */
export function isHtml(contentType: string | undefined): boolean {
  return /^\s*text\/html\b/i.test(contentType ?? '');
}

/** True when the request is for a page (a navigation), not a fetch of an HTML fragment. */
export function wantsDocument(headers: Record<string, string | string[] | undefined>): boolean {
  const dest = headers['sec-fetch-dest'];
  if (typeof dest === 'string') return dest === 'document' || dest === 'iframe';
  const accept = headers.accept;
  return typeof accept !== 'string' || accept.includes('text/html') || accept.includes('*/*');
}

/** The body without its content encoding, or undefined for an encoding this cannot undo. */
export async function decodeBody(
  body: Buffer,
  encoding: string | undefined,
): Promise<Buffer | undefined> {
  const name = (encoding ?? 'identity').trim().toLowerCase();
  if (name === '' || name === 'identity') return body;
  const decode = DECODERS[name];
  return decode ? decode(body) : undefined;
}

const DOCUMENT_MARK = /<!doctype html|<html[\s>]|<body[\s>]|<head[\s>]/i;

/** The HTML with the overlay tag before its last </body>; unchanged when it is not a document. */
export function injectOverlay(html: string): string {
  if (!DOCUMENT_MARK.test(html) || html.includes(OVERLAY_TAG)) return html;
  const close = html.toLowerCase().lastIndexOf('</body>');
  if (close === -1) return `${html}${OVERLAY_TAG}`;
  return `${html.slice(0, close)}${OVERLAY_TAG}${html.slice(close)}`;
}
