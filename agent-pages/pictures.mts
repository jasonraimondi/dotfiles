// How a picture, sound, video or HTML file that an agent names gets to a page: checked, copied into the folder of the
// desk or session, and served from there.
import { isUtf8 } from 'node:buffer';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, isAbsolute, join } from 'node:path';
import type { z } from 'zod';
import { IMAGE_TYPES, InputError, isRecord, MEDIA_TYPES, sendFileIn, sendMediaIn } from './http.mts';
import { lookAtSound, lookAtVideo, type Sound, sound, type Video, video } from './media.mts';
import { absolute, object, picked, readBy, text } from './schema.mts';
import { oneLine } from './written.mts';

type Size = { width: number; height: number };
/** `image` is the file the agent names, and after `keepPictures` the name of its copy. The label is also the alt text. */
export type Picture = { image: string; label: string } & Size;
/** `html` is like `image`. The file runs in a tab of its own (`shown.mts`). */
export type Html = { html: string; label: string };
export type Media = Picture | Sound | Video | Html;

const MAX_MEGABYTES = 10;

export const folderOf = (dir: string) => join(dir, 'pictures');

/** Whether the Exif data of a JPEG makes a browser turn it on its side. */
function isTurned(segment: Buffer): boolean {
  if (segment.toString('latin1', 0, 6) !== 'Exif\0\0') return false;
  const tiff = segment.subarray(6);
  const little = tiff.toString('latin1', 0, 2) === 'II';
  const short = (at: number) => little ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at);
  const tags = little ? tiff.readUInt32LE(4) : tiff.readUInt32BE(4);
  for (let i = 0; i < short(tags); i++) {
    const tag = tags + 2 + 12 * i;
    if (short(tag) === 0x0112) return short(tag + 8) >= 5;
  }
  return false;
}

function jpegSize(bytes: Buffer): Size | null {
  let turned = false;
  for (let at = 2; bytes.readUInt8(at) === 0xff; at += 2 + bytes.readUInt16BE(at + 2)) {
    // Any number of 0xff may stand before a marker.
    while (bytes.readUInt8(at + 1) === 0xff) at++;
    const marker = bytes.readUInt8(at + 1);
    if (marker === 0xe1) turned ||= isTurned(bytes.subarray(at + 4));
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      const [height, width] = [bytes.readUInt16BE(at + 5), bytes.readUInt16BE(at + 7)];
      return turned ? { width: height, height: width } : { width, height };
    }
  }
  return null;
}

function webpSize(bytes: Buffer): Size | null {
  switch (bytes.toString('latin1', 12, 16)) {
    case 'VP8 ':
      return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
    case 'VP8L': {
      const bits = bytes.readUInt32LE(21);
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    case 'VP8X':
      return { width: bytes.readUIntLE(24, 3) + 1, height: bytes.readUIntLE(27, 3) + 1 };
    default:
      return null;
  }
}

/** The type and size that the content of a file has, whatever its name says. */
function measure(bytes: Buffer): { type: string; size: Size } | null {
  const starts = (magic: string, at = 0) => bytes.toString('latin1', at, at + magic.length) === magic;
  const sized = (type: string, size: Size | null) => size && size.width > 0 && size.height > 0 ? { type, size } : null;
  try {
    if (starts('\x89PNG\r\n\x1a\n') && starts('IHDR', 12)) {
      return sized('png', { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) });
    }
    if (starts('GIF87a') || starts('GIF89a')) {
      return sized('gif', { width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) });
    }
    if (starts('\xff\xd8\xff')) return sized('jpg', jpegSize(bytes));
    if (starts('RIFF') && starts('WEBP', 8)) return sized('webp', webpSize(bytes));
  } catch (err) {
    if (!(err instanceof RangeError)) throw err;
  }
  return null;
}

/** Runs a call on a file, and names the field when the system refuses the path. */
function reading<T>(at: string, read: () => T): T {
  try {
    return read();
  } catch (err) {
    throw new InputError(`${at}: ${(err as Error).message}`);
  }
}

function readWhole(path: string, at: string): Buffer {
  const file = reading(at, () => statSync(path, { throwIfNoEntry: false }));
  if (!file?.isFile()) throw new InputError(`${at}: no file ${path}`);
  if (file.size > MAX_MEGABYTES * 1024 * 1024) {
    const size = (file.size / 1024 / 1024).toFixed(1);
    throw new InputError(`${at}: ${path} is ${size} MB, over the limit of ${MAX_MEGABYTES} MB`);
  }
  return reading(at, () => readFileSync(path));
}

function readPicture(path: string, at: string) {
  const bytes = readWhole(path, at);
  const found = measure(bytes);
  if (!found) throw new InputError(`${at}: ${path} does not hold a png, jpg, gif or webp picture`);
  return { bytes, ...found };
}

const isImage = (path: string) => Object.hasOwn(IMAGE_TYPES, extname(path).toLowerCase());

export const picture: z.ZodType<Picture> = object({
  image: text.refine(isAbsolute, 'must be absolute')
    .refine(isImage, 'must be a png, jpg, jpeg, gif or webp file')
    .pipe(readBy((path) => ({ image: path, ...readPicture(path, '').size }))),
  label: text,
}).transform(({ image: { image, ...size }, label }) => ({ image, label, ...size }));

function readHtml(path: string, at: string): Buffer {
  const bytes = readWhole(path, at);
  if (!isUtf8(bytes) || !/<[a-z!]/i.test(bytes.toString('utf8'))) throw new InputError(`${at}: ${path} does not hold HTML in UTF-8`);
  return bytes;
}

const html: z.ZodType<Html> = object({
  html: absolute.refine((path) => /\.html?$/i.test(path), 'must be an html file')
    .pipe(readBy((path) => {
      readHtml(path, '');
      return path;
    })),
  label: text,
});

/** Finds the schema of a picture, sound, video or HTML file by the field that names it. */
export const mediaFor = (sent: unknown): z.ZodType<Media> => {
  if (!isRecord(sent) || sent.image !== undefined) return picture;
  if (sent.audio !== undefined) return sound;
  if (sent.video !== undefined) return video;
  return sent.html === undefined ? picture : html;
};
export const media = picked<Media>(mediaFor);

export const isPicture = (entry: object): entry is Picture => 'image' in entry;
const isSound = (entry: object): entry is Sound => 'audio' in entry;
export const isHtml = (entry: object): entry is Html => 'html' in entry;
export const isMedia = (entry: object): entry is Media => isPicture(entry) || isSound(entry) || isHtml(entry) || 'video' in entry;

/** The hash of a file, read in parts because a video is large. */
function hashOf(path: string): string {
  const hash = createHash('sha256');
  const part = Buffer.allocUnsafe(1024 * 1024);
  const fd = openSync(path, 'r');
  try {
    for (let n = readSync(fd, part); n > 0; n = readSync(fd, part)) hash.update(part.subarray(0, n));
  } finally {
    closeSync(fd);
  }
  return hash.digest('hex').slice(0, 32);
}

/** Copies a sound or video first and looks at the copy, because the agent can still be writing the file. */
function keepLarge(dir: string, entry: Sound | Video): void {
  const [field, path] = isSound(entry) ? ['audio', entry.audio] : ['video', entry.video];
  mkdirSync(folderOf(dir), { recursive: true });
  const tmp = join(folderOf(dir), `${randomUUID()}.tmp`);
  try {
    reading(field, () => copyFileSync(path, tmp, constants.COPYFILE_FICLONE));
    const { type, ...found } = isSound(entry) ? lookAtSound(tmp, path) : lookAtVideo(tmp, path);
    const name = `${hashOf(tmp)}.${type}`;
    const copy = join(folderOf(dir), name);
    if (!existsSync(copy)) renameSync(tmp, copy);
    Object.assign(entry, { [field]: name }, 'size' in found ? found.size : {});
  } finally {
    rmSync(tmp, { force: true });
  }
}

/** Copies bytes into the folder under the name of their hash, which it returns. */
function keepBytes(dir: string, bytes: Buffer, type: string): string {
  const name = `${createHash('sha256').update(bytes).digest('hex').slice(0, 32)}.${type}`;
  const copy = join(folderOf(dir), name);
  if (!existsSync(copy)) {
    mkdirSync(folderOf(dir), { recursive: true });
    const tmp = `${copy}.${process.pid}.tmp`;
    writeFileSync(tmp, bytes);
    renameSync(tmp, copy);
  }
  return name;
}

/**
 * Copies what was just parsed into the folder of a desk or session, and makes each entry name its copy.
 * A copy is named after its content, so the same picture is there once and a new version gets a new address.
 */
export function keepPictures(dir: string, entries: Media[]): void {
  for (const picture of entries) {
    if (isHtml(picture)) {
      picture.html = keepBytes(dir, readHtml(picture.html, 'html'), 'html');
      continue;
    }
    if (!isPicture(picture)) {
      keepLarge(dir, picture);
      continue;
    }
    const { bytes, type, size } = readPicture(picture.image, 'image');
    Object.assign(picture, { image: keepBytes(dir, bytes, type), ...size });
  }
}

export function sendPicture(req: IncomingMessage, res: ServerResponse, dir: string, name: string | null): void {
  const path = join(folderOf(dir), name ?? '');
  if (Object.hasOwn(MEDIA_TYPES, extname(path))) return sendMediaIn(req, res, folderOf(dir), path);
  sendFileIn(res, folderOf(dir), path);
}

const nameOf = (entry: Media) => {
  if (isPicture(entry)) return 'Picture';
  if (isHtml(entry)) return 'HTML file';
  return isSound(entry) ? 'Sound' : 'Video';
};

/** The lines of a log that name the pictures, sounds, videos and HTML files the user got. */
export const pictureLines = (entries: object[]) => entries.filter(isMedia).map((m) => `- ${nameOf(m)}: ${oneLine(m.label)}`);
