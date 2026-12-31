import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { sameWords } from '../agent-pages/answer.mjs';
import { context, type Context } from '../agent-pages/excerpt.mts';
import { keepPictures, sendPicture } from '../agent-pages/pictures.mts';
import { list, object, parse } from '../agent-pages/schema.mts';
import { changed, M4A, MP3, MP4, wav } from './media-files.mts';

const scratch = mkdtempSync(join(tmpdir(), 'media-test-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

const parseContext = (value: unknown): any => parse(object({ context: list(context) }), { context: [value] }).context[0];

function file(name: string, content: Buffer | string): string {
  const path = join(scratch, name);
  writeFileSync(path, content);
  return path;
}

const codec = (from: string, to: string, content = MP4) => changed(content, from, -4, Buffer.from(to));
/** A WAV whose header names another way to store the samples. */
const stored = (format: number, bits: number) => {
  const content = wav(1);
  content.writeUInt16LE(format, 20);
  content.writeUInt16LE(bits, 34);
  return content;
};
/** A WAV that names its format in the longer header, as recordings with 24 bits do. */
const extensible = (format: number) => {
  const content = stored(0xfffe, 24);
  content.writeUInt32LE(40, 16);
  const more = Buffer.alloc(24);
  more.writeUInt16LE(22, 0);
  more.writeUInt16LE(format, 8);
  return Buffer.concat([content.subarray(0, 36), more, content.subarray(36)]);
};
/** An MP4 whose last box has a size of 64 bits, as large recordings do. */
const wide = () => {
  const at = MP4.indexOf('mdat') - 4;
  const head = Buffer.from('\0\0\0\x01mdat\0\0\0\0\0\0\0\0', 'latin1');
  head.writeUInt32BE(MP4.length - at + 8, 12);
  return Buffer.concat([MP4.subarray(0, at), head, MP4.subarray(at + 8)]);
};
/** The byte of an MP4 that says which kind of sound its "mp4a" is. */
const kindOfSound = (kind: number, content: Buffer) => changed(content, 'esds', 17, Buffer.from([kind]));
const tagged = (tag: number) => {
  const head = Buffer.alloc(10 + tag);
  head.write('ID3', 0, 'latin1');
  head[3] = 3;
  head.set([tag >> 21, (tag >> 14) & 0x7f, (tag >> 7) & 0x7f, tag & 0x7f], 6);
  return Buffer.concat([head, MP3]);
};

test('a sound of each kind is known by its content, whatever its name says', () => {
  const dir = join(scratch, 'sounds');
  for (const [name, content, type] of [
    ['a.wav', wav(1), 'wav'],
    ['float.wav', stored(3, 32), 'wav'],
    ['a-law.wav', stored(6, 8), 'wav'],
    ['24-bits.wav', extensible(1), 'wav'],
    ['a.mp3', MP3, 'mp3'],
    // Longer than what one read of the start of the file would bring.
    ['cover.mp3', tagged(300_000), 'mp3'],
    ['footer.mp3', Buffer.concat([changed(tagged(20), 'ID3', 2, Buffer.from([0x10])).subarray(0, 30), Buffer.alloc(10), MP3]), 'mp3'],
    ['a.m4a', M4A, 'm4a'],
    ['mpeg-2.m4a', kindOfSound(0x67, M4A), 'm4a'],
    ['no-name', MP3, 'mp3'],
    ['wrong.mp3', wav(1), 'wav'],
  ] as const) {
    const audio = file(name, content);
    const sound = parseContext({ audio, label: 'The mix' });
    assert.deepEqual(sound, { audio, label: 'The mix' }, name);
    keepPictures(dir, [sound]);
    assert.match(sound.audio, new RegExp(`^[0-9a-f]{32}\\.${type}$`), name);
    assert.deepEqual(readFileSync(join(dir, 'pictures', sound.audio)), content, name);
  }
});

test('a video is measured as it shows, so the page can keep its place', () => {
  const quarter = Buffer.alloc(20);
  quarter.writeInt32BE(0x10000, 4);
  quarter.writeInt32BE(-0x10000, 12);
  const long = Buffer.from(MP4);
  // A size of 0 says that the last box goes on to the end of the file.
  long.writeUInt32BE(0, MP4.indexOf('mdat') - 4);
  for (const [name, content, width, height] of [
    ['a.mp4', MP4, 320, 180],
    ['turned.mp4', changed(MP4, 'tkhd', 40, quarter), 180, 320],
    ['last.mp4', long, 320, 180],
    ['wide.mp4', wide(), 320, 180],
    ['screen.mov', changed(MP4, 'ftyp', 0, Buffer.from('qt  ')), 320, 180],
  ] as const) {
    const video = file(name, content);
    assert.deepEqual(parseContext({ video, label: 'The motion' }), { video, label: 'The motion', width, height }, name);
  }
});

test('a sound or video that a browser may not play is refused with its field and with what to send', () => {
  const toM4a = /: send a wav or mp3, or make an m4a: ffmpeg -i IN -vn -c:a aac OUT\.m4a$/;
  const toMp4 = /: make an mp4 with H\.264 and AAC: ffmpeg -i IN -vf "crop=trunc\(iw\/2\)\*2:trunc\(ih\/2\)\*2" -c:v libx264 -pix_fmt yuv420p -c:a aac OUT\.mp4$/;
  const cases: [Record<string, unknown>, ...RegExp[]][] = [
    [{ audio: file('good.wav', wav(1)) }, /^context\[0\]\.label must be a non-empty string$/],
    [{ audio: 7, label: 'x' }, /^context\[0\]\.audio must be a non-empty string$/],
    [{ audio: 'mix.wav', label: 'x' }, /^context\[0\]\.audio must be absolute$/],
    [{ video: join(scratch, 'none.mp4'), label: 'x' }, /^context\[0\]\.video: no file .*none\.mp4$/],
    [{ video: scratch, label: 'x' }, /^context\[0\]\.video: no file /],
    [{ audio: file('text.wav', 'no sound'), label: 'x' }, /^context\[0\]\.audio: .*text\.wav does not hold a wav, mp3 or m4a sound/, toM4a],
    [{ audio: file('empty.wav', ''), label: 'x' }, /does not hold a wav, mp3 or m4a sound/],
    [{ audio: file('cut.wav', wav(1).subarray(0, 18)), label: 'x' }, /does not hold a wav, mp3 or m4a sound/],
    [{ audio: file('tag.mp3', tagged(200).subarray(0, 200)), label: 'x' }, /does not hold a wav, mp3 or m4a sound/],
    [{ audio: file('utf16.mp3', Buffer.from('\ufeffwords', 'utf16le')), label: 'x' }, /does not hold a wav, mp3 or m4a sound/],
    [{ audio: file('adpcm.wav', stored(2, 4)), label: 'x' }, /adpcm\.wav stores its sound in a way that not every browser plays/, toM4a],
    [{ audio: file('double.wav', stored(3, 64)), label: 'x' }, /not every browser plays/, toM4a],
    [{ audio: file('odd-bits.wav', stored(1, 64)), label: 'x' }, /not every browser plays/, toM4a],
    [{ audio: file('long-adpcm.wav', extensible(2)), label: 'x' }, /not every browser plays/, toM4a],
    [{ audio: file('mp3.m4a', kindOfSound(0x6b, M4A)), label: 'x' }, /mp3\.m4a holds a sound that is not AAC, which not every browser plays/, toM4a],
    [{ audio: file('alac.m4a', codec('mp4a', 'alac', M4A)), label: 'x' }, /alac\.m4a holds "alac", which not every browser plays/, toM4a],
    [{ audio: file('film.mp4', MP4), label: 'x' }, /^context\[0\]\.audio: .*film\.mp4 holds a video: name it as "video"$/],
    [{ video: file('sound.m4a', M4A), label: 'x' }, /^context\[0\]\.video: .*sound\.m4a holds only a sound: name it as "audio"$/],
    [{ video: file('a.webm', Buffer.from('1a45dfa39f4286810142f7810142f2810442f381084282847765626d', 'hex')), label: 'x' }, /^context\[0\]\.video: .*a\.webm does not hold an mp4 video/, toMp4],
    [{ video: file('cut.mp4', MP4.subarray(0, 600)), label: 'x' }, /does not hold an mp4 video/, toMp4],
    [{ video: file('hevc.mp4', Buffer.from(MP4).fill('hvc1', MP4.lastIndexOf('avc1'), MP4.lastIndexOf('avc1') + 4)), label: 'x' }, /hevc\.mp4 holds "hvc1", which not every browser plays/, toMp4],
    [{ video: file('444.mp4', changed(MP4, 'avcC', 1, Buffer.from([244]))), label: 'x' }, /444\.mp4 holds H\.264 with colours that not every browser plays/, toMp4],
    [{ video: file('opus.mp4', codec('mp4a', 'Opus')), label: 'x' }, /opus\.mp4 holds "Opus", which not every browser plays/, toMp4],
    [{ video: file('mp3.mp4', kindOfSound(0x6b, MP4)), label: 'x' }, /mp3\.mp4 holds a sound that is not AAC, which not every browser plays/, toMp4],
    [{ video: file('half.mp4', MP4.subarray(0, MP4.length / 2 + 900)), label: 'x' }, /half\.mp4 is cut off: copy or export it again$/],
    [{ video: file('wide-half.mp4', wide().subarray(0, -1)), label: 'x' }, /wide-half\.mp4 is cut off/],
  ];
  const big = file('big.wav', wav(1));
  truncateSync(big, 100.5 * 1024 * 1024);
  cases.push([{ audio: big, label: 'x' }, /^context\[0\]\.audio: .*big\.wav is 100\.5 MB, over the limit of 100 MB$/]);
  for (const [entry, ...messages] of cases) {
    for (const message of messages) assert.throws(() => parseContext(entry), { status: 400, message });
  }
});

test('the same sound is copied once, a new take gets a new name, and a refused one leaves nothing', () => {
  const dir = join(scratch, 'desk');
  const takes = [wav(1, 440), wav(1, 440), wav(1, 660)].map((content, i) => parseContext({ audio: file(`take-${i}.wav`, content), label: 'x' }));
  keepPictures(dir, takes);
  const [one, same, other] = takes.map(({ audio }) => audio);
  assert.equal(one, same);
  assert.deepEqual(readdirSync(join(dir, 'pictures')).sort(), [one, other].sort());

  const late = parseContext({ audio: file('late.wav', wav(1, 880)), label: 'x' });
  writeFileSync(late.audio, 'gone');
  assert.throws(() => keepPictures(dir, [late]), { status: 400, message: /^audio: .*late\.wav does not hold a wav/ });
  assert.equal(readdirSync(join(dir, 'pictures')).length, 2);
});

test('a new take of a sound or video asks the same, and another label or a sound in place of a video does not', () => {
  const ask = (entry: object) => ({ id: 'a', question: 'Good?', context: [entry as Context] });
  assert.equal(sameWords(ask({ audio: '1.wav', label: 'Mix' }), ask({ audio: '2.mp3', label: 'Mix' })), true);
  assert.equal(sameWords(ask({ audio: '1.wav', label: 'Mix' }), ask({ audio: '1.wav', label: 'Voice' })), false);
  const video = (name: string, width: number) => ({ video: name, label: 'Mix', width, height: 2 });
  assert.equal(sameWords(ask(video('1.mp4', 3)), ask(video('2.mp4', 9))), true);
  assert.equal(sameWords(ask(video('1.mp4', 3)), ask({ audio: '1.wav', label: 'Mix' })), false);
});

test('an empty file is sent as empty and does not stay open', async (t) => {
  const dir = join(scratch, 'empty');
  mkdirSync(join(dir, 'pictures'), { recursive: true });
  writeFileSync(join(dir, 'pictures', 'none.wav'), '');
  const server = createServer((req, res) => {
    try {
      sendPicture(req, res, dir, 'none.wav');
    } catch {
      res.end();
    }
  }).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const ask = async () => {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
    return [res.status, res.headers.get('content-length'), await res.text()];
  };
  const openFiles = () => readdirSync('/dev/fd').length;
  assert.deepEqual(await ask(), [200, '0', '']);
  const before = openFiles();
  for (let i = 0; i < 30; i++) await ask();
  assert.ok(openFiles() < before + 10, `${openFiles() - before} more files are open`);
});
