import type { Attachment } from './attach.mts';

/** Text for a heading or a bullet, where a line break in it would start a line that reads as part of the log. */
export const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

/** A bullet with what the user wrote. Several lines go in a quote inside it, or a heading in them would end the bullet. */
export function written(label: string, text = ''): string[] {
  const lines = text.trim().split(/\r\n|[\n\r\u2028\u2029]/);
  if (lines.length > 1) return [`- ${label}:`, '', ...lines.map((line) => `  > ${line}`.trimEnd())];
  return lines[0] ? [`- ${label}: ${lines[0]}`] : [];
}

export const attachmentLines = (attachments: readonly Attachment[] = [], label = 'Attachment') =>
  attachments.map((a) => `- ${label}: ${oneLine(a.marker)} (\`${a.path}\`)`);
