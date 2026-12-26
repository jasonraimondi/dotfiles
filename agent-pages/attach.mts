// Shared attachment storage and filtering for Grills and Briefs.
import { mkdirSync, writeFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { basename, dirname, join } from 'node:path';
import { isRecord, readBody } from './http.mts';

export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

export type Attachment = {
  marker: string;
  kind: 'image' | 'file';
  name: string;
  path: string;
};

export type AttachmentView = Attachment & { href: string };

export const isAttachment = (value: unknown): value is Attachment =>
  isRecord(value) && typeof value.marker === 'string' &&
  (value.kind === 'image' || value.kind === 'file') &&
  typeof value.name === 'string' && typeof value.path === 'string';

/** Reads an uploaded file body up to the attachment size limit. */
export const readAttachmentBody = (req: IncomingMessage): Promise<Buffer> =>
  readBody(req, MAX_ATTACHMENT_BYTES);

/** Stores an uploaded file directly under `<dir>/attachments/` with a sanitized filename. */
export function storeAttachment(
  dir: string,
  { prefix, number, name: rawName, contentType, data }: {
    prefix: string;
    number: number;
    name: string | null;
    contentType: string | undefined;
    data: Buffer;
  },
): Attachment {
  const name = basename(rawName || 'pasted');
  const mime = (contentType ?? '').toLowerCase();
  const isImage = mime.startsWith('image/') && !mime.includes('svg');
  const safe = name.replace(/[^\w.-]+/g, '_').replace(/^\.+$/, 'pasted') || 'pasted';
  const path = join(dir, 'attachments', `${prefix}-${number}-${safe}`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, data);
  return {
    marker: isImage ? `[Image #${number}]` : `[File #${number}: ${name}]`,
    kind: isImage ? 'image' : 'file',
    name,
    path,
  };
}

/** Keeps only the attachments whose markers are still present in `notes`. */
export const usedAttachments = (attachments: readonly Attachment[] | undefined, notes: string): Attachment[] =>
  (attachments ?? []).filter((a) => notes.includes(a.marker));
