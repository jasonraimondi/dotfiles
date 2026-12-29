// How a picture that an agent names gets from its file to a page: checked, copied into the folder of the desk or
// session, and served from there.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { extname, isAbsolute, join } from 'node:path';
import { record, text } from './fields.mts';
import { IMAGE_TYPES, InputError, sendFileIn } from './http.mts';
import { oneLine } from './written.mts';

type Size = { width: number; height: number };
/** `image` is the file the agent names, and after `keepPictures` the name of its copy. The label is also the alt text. */
export type Picture = { image: string; label: string } & Size;

const MAX_MEGABYTES = 10;

const folderOf = (dir: string) => join(dir, 'pictures');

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

function readPicture(path: string, at: string) {
  const file = reading(at, () => statSync(path, { throwIfNoEntry: false }));
  if (!file?.isFile()) throw new InputError(`${at}: no file ${path}`);
  if (file.size > MAX_MEGABYTES * 1024 * 1024) {
    const size = (file.size / 1024 / 1024).toFixed(1);
    throw new InputError(`${at}: ${path} is ${size} MB, over the limit of ${MAX_MEGABYTES} MB`);
  }
  const bytes = reading(at, () => readFileSync(path));
  const found = measure(bytes);
  if (!found) throw new InputError(`${at}: ${path} does not hold a png, jpg, gif or webp picture`);
  return { bytes, ...found };
}

export function parsePicture(value: unknown, at: string): Picture {
  const p = record(value, at);
  const image = text(p, 'image', `${at}.`);
  const label = text(p, 'label', `${at}.`);
  if (!isAbsolute(image)) throw new InputError(`${at}.image must be absolute`);
  if (!Object.hasOwn(IMAGE_TYPES, extname(image).toLowerCase())) {
    throw new InputError(`${at}.image must be a png, jpg, jpeg, gif or webp file`);
  }
  return { image, label, ...readPicture(image, `${at}.image`).size };
}

export const isPicture = (entry: object): entry is Picture => 'image' in entry;

/**
 * Copies pictures that were just parsed into the folder of a desk or session, and makes each one name its copy.
 * A copy is named after its content, so the same picture is there once and a new version gets a new address.
 */
export function keepPictures(dir: string, pictures: Picture[]): void {
  for (const picture of pictures) {
    const { bytes, type, size } = readPicture(picture.image, 'image');
    const name = `${createHash('sha256').update(bytes).digest('hex').slice(0, 32)}.${type}`;
    const copy = join(folderOf(dir), name);
    if (!existsSync(copy)) {
      mkdirSync(folderOf(dir), { recursive: true });
      const tmp = `${copy}.${process.pid}.tmp`;
      writeFileSync(tmp, bytes);
      renameSync(tmp, copy);
    }
    Object.assign(picture, { image: name, ...size });
  }
}

export const sendPicture = (res: ServerResponse, dir: string, name: string | null) =>
  sendFileIn(res, folderOf(dir), join(folderOf(dir), name ?? ''));

/** The lines of a log that name the pictures the user saw. */
export const pictureLines = (entries: object[]) => entries.filter(isPicture).map((p) => `- Picture: ${oneLine(p.label)}`);
