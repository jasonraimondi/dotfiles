// Which sounds and videos a page takes: those that both Safari and Chrome play, known by what the file holds. Only the
// parts of a file that say so are read.
import { closeSync, fstatSync, openSync, readSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import type { z } from 'zod';
import { InputError } from './http.mts';
import { object, readBy, text } from './schema.mts';

type Size = { width: number; height: number };
/** `audio` and `video` are the file the agent names, and after `keepPictures` the name of its copy. */
export type Sound = { audio: string; label: string };
export type Video = { video: string; label: string } & Size;

/** Room for some minutes of a screen recording. A phone loads only the parts that it plays. */
const MAX_MEGABYTES = 100;

const TO_M4A = 'send a wav or mp3, or make an m4a: ffmpeg -i IN -vn -c:a aac OUT.m4a';
const TO_MP4 = 'make an mp4 with H.264 and AAC: ffmpeg -i IN -vf "crop=trunc(iw/2)*2:trunc(ih/2)*2" -c:v libx264 -pix_fmt yuv420p -c:a aac OUT.mp4';
const NOT_EVERYWHERE = 'which not every browser plays';

/** What is wrong with a file, in the words that follow its path. */
class Unfit extends Error {}

/** Reads up to `length` bytes at an offset. */
type Read = (at: number, length: number) => Buffer;
type Box = { type: string; from: number; to: number };

const PCM = 1;
const FLOAT = 3;
const EXTENSIBLE = 0xfffe;
/** A-law and µ-law, the two of telephones. */
const LAWS = [6, 7];

/** Whether both browsers play the samples of a WAV, or null when it does not say how it stores them. */
function playsWav(read: Read): boolean | null {
  for (let at = 12, chunk = read(at, 34); chunk.length >= 24; chunk = read(at, 34)) {
    const size = chunk.readUInt32LE(4);
    if (chunk.toString('latin1', 0, 4) === 'fmt ') {
      const tag = chunk.readUInt16LE(8);
      const format = tag === EXTENSIBLE && chunk.length === 34 ? chunk.readUInt16LE(32) : tag;
      const bits = chunk.readUInt16LE(22);
      return LAWS.includes(format) || (format === PCM && [8, 16, 24, 32].includes(bits)) || (format === FLOAT && bits === 32);
    }
    at += 8 + size + size % 2;
  }
  return null;
}

/** Whether a frame of an MP3 starts after the tag, which can hold a cover of any size. */
function isMp3(read: Read): boolean {
  const tag = read(0, 10);
  const size = tag.toString('latin1', 0, 3) === 'ID3' && tag.length === 10
    ? 10 + ((tag[6] << 21) | (tag[7] << 14) | (tag[8] << 7) | tag[9]) + (tag[5] & 0x10 ? 10 : 0)
    : 0;
  const [first, second, third] = read(size, 3);
  const isLayer3 = first === 0xff && (second & 0xe6) === 0xe2 && (second & 0x18) !== 0x08;
  return isLayer3 && third >> 4 !== 0xf && (third & 0x0c) !== 0x0c;
}

function* boxesIn(read: Read, { from, to }: Pick<Box, 'from' | 'to'>): Generator<Box> {
  for (let at = from; at + 8 <= to;) {
    const head = read(at, 16);
    if (head.length < 8) return;
    const short = head.readUInt32BE(0);
    if (short === 1 && head.length < 16) return;
    const size = short === 1 ? Number(head.readBigUInt64BE(8)) : short || to - at;
    const start = at + (short === 1 ? 16 : 8);
    // One that goes past the end was cut off.
    if (at + size < start || at + size > to) return;
    yield { type: head.toString('latin1', 4, 8), from: start, to: at + size };
    at += size;
  }
}

function boxAt(read: Read, inside: Pick<Box, 'from' | 'to'>, ...path: string[]): Box | undefined {
  let found: Box | undefined;
  for (const type of path) {
    found = boxesIn(read, found ?? inside).find((box) => box.type === type);
    if (!found) return undefined;
  }
  return found;
}

/** `isPlain` counts only for H.264, and `isAac` only for "mp4a", which can also hold an MP3. */
type Track = { kind: string; codec: string; isPlain: boolean; isAac: boolean; size: Size };

/** The size at which a track shows, which its matrix can turn on its side. */
function sizeOf(header: Buffer): Size {
  // Version 1 has longer times.
  const matrix = header[0] === 1 ? 52 : 40;
  const [width, height] = [36, 40].map((at) => Math.round(header.readUInt32BE(matrix + at) / 0x10000));
  const isTurned = header.readInt32BE(matrix) === 0 && header.readInt32BE(matrix + 4) !== 0;
  return isTurned ? { width: height, height: width } : { width, height };
}

/** The profiles of H.264 with 8 bits and 4:2:0 colours. */
const PLAIN_PROFILES = [66, 77, 88, 100];

/** Finds the kind of a sound in its "esds" box, whose parts give their length in one to four bytes. */
const KIND_OF_SOUND = /esds.{4}\x03[\x80-\xff]{0,3}.{4}\x04[\x80-\xff]{0,3}.(.)/s;
/** AAC of MPEG-4, and the three profiles of MPEG-2. */
const AAC_KINDS = [0x40, 0x66, 0x67, 0x68];

function trackOf(read: Read, track: Box): Track | null {
  const inTrack = (length: number, ...path: string[]) => {
    const box = boxAt(read, track, ...path);
    return box ? { box, bytes: read(box.from, Math.min(length, box.to - box.from)) } : null;
  };
  const header = inTrack(96, 'tkhd');
  const handler = inTrack(12, 'mdia', 'hdlr');
  const entries = inTrack(4096, 'mdia', 'minf', 'stbl', 'stsd');
  if (!header || !handler || !entries) return null;
  const codec = entries.bytes.toString('latin1', 12, 16);
  const [, kindOfSound = ''] = KIND_OF_SOUND.exec(entries.bytes.toString('latin1')) ?? [];
  // Boxes follow the fixed fields of the first entry.
  const settings = boxAt(read, { from: entries.box.from + 94, to: entries.box.to }, 'avcC');
  return {
    kind: handler.bytes.toString('latin1', 8, 12),
    codec,
    isPlain: settings !== undefined && PLAIN_PROFILES.includes(read(settings.from + 1, 1)[0]),
    isAac: AAC_KINDS.includes(kindOfSound.charCodeAt(0)),
    size: sizeOf(header.bytes),
  };
}

/** The tracks of an MP4, M4A or QuickTime file, or null when it is none or is cut off before it says. */
function tracksOf(read: Read, length: number): Track[] | null {
  if (read(4, 4).toString('latin1') !== 'ftyp') return null;
  const boxes = [...boxesIn(read, { from: 0, to: length })];
  const movie = boxes.find(({ type }) => type === 'moov');
  if (!movie) return null;
  if (boxes.at(-1)?.to !== length) throw new Unfit('is cut off: copy or export it again');
  return [...boxesIn(read, movie)].filter(({ type }) => type === 'trak').flatMap((box) => trackOf(read, box) ?? []);
}

function checkSound({ codec, isAac }: Track, remedy: string): void {
  if (codec !== 'mp4a') throw new Unfit(`holds "${codec}", ${NOT_EVERYWHERE}: ${remedy}`);
  if (!isAac) throw new Unfit(`holds a sound that is not AAC, ${NOT_EVERYWHERE}: ${remedy}`);
}

const NO_SOUND = `does not hold a wav, mp3 or m4a sound: ${TO_M4A}`;
const NO_VIDEO = `does not hold an mp4 video: ${TO_MP4}`;

function soundType(read: Read, length: number): 'wav' | 'mp3' | 'm4a' {
  if (read(0, 4).toString('latin1') === 'RIFF' && read(8, 4).toString('latin1') === 'WAVE') {
    const plays = playsWav(read);
    if (plays === null) throw new Unfit(NO_SOUND);
    if (!plays) throw new Unfit(`stores its sound in a way that not every browser plays: ${TO_M4A}`);
    return 'wav';
  }
  if (isMp3(read)) return 'mp3';
  const tracks = tracksOf(read, length) ?? [];
  if (tracks.some(({ kind }) => kind === 'vide')) throw new Unfit('holds a video: name it as "video"');
  const sound = tracks.find(({ kind }) => kind === 'soun');
  if (!sound) throw new Unfit(NO_SOUND);
  checkSound(sound, TO_M4A);
  return 'm4a';
}

function videoSize(read: Read, length: number): Size {
  const tracks = tracksOf(read, length) ?? [];
  const [video, sound] = ['vide', 'soun'].map((wanted) => tracks.find(({ kind }) => kind === wanted));
  if (!video && sound) throw new Unfit('holds only a sound: name it as "audio"');
  if (!video || !video.size.width || !video.size.height) throw new Unfit(NO_VIDEO);
  if (video.codec !== 'avc1') throw new Unfit(`holds "${video.codec}", ${NOT_EVERYWHERE}: ${TO_MP4}`);
  if (!video.isPlain) throw new Unfit(`holds H.264 with colours that not every browser plays: ${TO_MP4}`);
  if (sound) checkSound(sound, TO_MP4);
  return video.size;
}

/**
 * Looks into a file that an agent names in the field `at`. `path` is the file to read, and `named` the one to tell of
 * when something is wrong.
 */
function look<T>(at: string, path: string, named: string, none: string, find: (read: Read, length: number) => T): T {
  let fd: number | undefined;
  try {
    if (!statSync(path, { throwIfNoEntry: false })?.isFile()) throw new InputError(`${at}: no file ${named}`);
    const file = openSync(path, 'r');
    fd = file;
    const { size } = fstatSync(file);
    const megabytes = size / 1024 / 1024;
    if (megabytes > MAX_MEGABYTES) {
      throw new InputError(`${at}: ${named} is ${megabytes.toFixed(1)} MB, over the limit of ${MAX_MEGABYTES} MB`);
    }
    return find((from, length) => {
      const bytes = Buffer.alloc(length);
      return bytes.subarray(0, readSync(file, bytes, 0, length, from));
    }, size);
  } catch (err) {
    if (err instanceof InputError) throw err;
    if (err instanceof Unfit) throw new InputError(`${at}: ${named} ${err.message}`);
    // A read past the end of what a file holds.
    if (err instanceof RangeError) throw new InputError(`${at}: ${named} ${none}`);
    throw new InputError(`${at}: ${(err as Error).message}`);
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** What a page needs to know of the file at `path`, which a message names as `named`. */
export const lookAtSound = (path: string, named = path, at = 'audio') => ({ type: look(at, path, named, NO_SOUND, soundType) });
export const lookAtVideo = (path: string, named = path, at = 'video') => ({ type: 'mp4', size: look(at, path, named, NO_VIDEO, videoSize) });

const absolute = text.refine(isAbsolute, { error: 'must be absolute', abort: true });

export const sound: z.ZodType<Sound> = object({
  audio: absolute.pipe(readBy((path) => {
    lookAtSound(path, path, '');
    return path;
  })),
  label: text,
});

export const video: z.ZodType<Video> = object({
  video: absolute.pipe(readBy((path) => ({ video: path, ...lookAtVideo(path, path, '').size }))),
  label: text,
}).transform(({ video: { video, ...size }, label }) => ({ video, label, ...size }));
