import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { asksSame, sameWords } from '../agent-pages/answer.mjs';
import { context } from '../agent-pages/excerpt.mts';
import { keepPictures, picture } from '../agent-pages/pictures.mts';
import { list, object, parse } from '../agent-pages/schema.mts';
import { png } from './picture-files.mts';

const scratch = mkdtempSync(join(tmpdir(), 'pictures-test-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

const parseContext = (value: unknown) => parse(object({ context: list(context) }), { context: [value] }).context[0];

function file(name: string, content: Buffer | string): string {
  const path = join(scratch, name);
  writeFileSync(path, content);
  return path;
}

/** Each picture is 3 pixels wide and 2 high, as the program that made it says. */
const FILES = {
  'a.png': 'iVBORw0KGgoAAAANSUhEUgAAAAMAAAACAQMAAACnuvRZAAAAA1BMVEX/AAAZ4gk3AAAADElEQVQI12NgYGAAAAAEAAEnNCcKAAAAAElFTkSuQmCC',
  'a.gif': 'R0lGODlhAwACAPAAAP8AAAAAACH5BAAAAAAALAAAAAADAAIAAAIChF8AOw==',
  'a.JPG': '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/2wBDAQMDAwQDBAgEBAgQCwkLEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBD/wAARCAACAAMDAREAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAACP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAVAQEBAAAAAAAAAAAAAAAAAAAHCf/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/ADoDFU3/2Q==',
  'lossy.webp': 'UklGRjwAAABXRUJQVlA4IDAAAADQAQCdASoDAAIAAgA0JaACdLoB+AADsAD+8MQL/yC5YXXI1/8gP+QH/ID/+PIAAAA=',
  'lossless.webp': 'UklGRhwAAABXRUJQVlA4TA8AAAAvAkAAAAcQ/Y/+ByKi/wEA',
  'alpha.webp': 'UklGRl4AAABXRUJQVlA4WAoAAAAQAAAAAgAAAQAAQUxQSAcAAAAAgICAgICAAFZQOCAwAAAA0AEAnQEqAwACAAIANCWgAnS6AfgAA7AA/vDEC/8guWF1yNf/ID/kB/yA//jyAAAA',
};
/** The same JPEG with Exif data that turns it by 90 degrees. */
const TURNED = '/9j/4AAQSkZJRgABAQAAAQABAAD/4QBiRXhpZgAATU0AKgAAAAgABQESAAMAAAABAAYAAAEaAAUAAAABAAAASgEbAAUAAAABAAAAUgEoAAMAAAABAAEAAAITAAMAAAABAAEAAAAAAAAAAAABAAAAAQAAAAEAAAAB/9sAQwADAgICAgIDAgICAwMDAwQGBAQEBAQIBgYFBgkICgoJCAkJCgwPDAoLDgsJCQ0RDQ4PEBAREAoMEhMSEBMPEBAQ/9sAQwEDAwMEAwQIBAQIEAsJCxAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQ/8AAEQgAAgADAwERAAIRAQMRAf/EABQAAQAAAAAAAAAAAAAAAAAAAAj/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAABwn/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwA6AxVN/9k=';

test('a picture of each format is measured, so the page can keep its place', () => {
  for (const [name, content] of Object.entries(FILES)) {
    const image = file(name, Buffer.from(content, 'base64'));
    assert.deepEqual(parse(picture, { image, label: 'After' }), { image, label: 'After', width: 3, height: 2 }, name);
  }
  const { width, height } = parse(picture, { image: file('turned.jpg', Buffer.from(TURNED, 'base64')), label: 'After' });
  assert.deepEqual([width, height], [2, 3]);
});

test('a JPEG with fill bytes before its markers is measured', () => {
  const jpeg = Buffer.from(FILES['a.JPG'], 'base64');
  const fill = Buffer.from([0xff, 0xff, 0xff]);
  const filled = Buffer.concat([jpeg.subarray(0, 2), fill, jpeg.subarray(2)]);
  const { width, height } = parse(picture, { image: file('filled.jpg', filled), label: 'After' });
  assert.deepEqual([width, height], [3, 2]);
});

test('a path that the system refuses is refused with its field', () => {
  const loop = join(scratch, 'loop.png');
  symlinkSync(loop, loop);
  const locked = file('locked.png', png(4, 4, 0));
  chmodSync(locked, 0);
  for (const image of ['/a\0.png', loop, locked, `/${'a'.repeat(300)}.png`]) {
    assert.throws(() => parseContext({ image, label: 'x' }), { status: 400, message: /^context\[0\]\.image: / });
  }
});

test('an entry with code or a file range stays what it is, whatever else it holds', () => {
  assert.deepEqual(parseContext({ label: 'x', code: 'y', image: 7 }), { label: 'x', code: 'y' });
  assert.deepEqual(parseContext({ path: '/a.ts', image: 7 }), { path: '/a.ts' });
});

test('a picture that cannot be shown is refused with its field', () => {
  const good = file('good.png', png(4, 4, 0));
  mkdirSync(join(scratch, 'folder.png'));
  const cases: [Record<string, unknown>, RegExp][] = [
    [{ image: good }, /^context\[0\]\.label must be a non-empty string$/],
    [{ image: 7, label: 'x' }, /^context\[0\]\.image must be a non-empty string$/],
    [{ image: 'good.png', label: 'x' }, /^context\[0\]\.image must be absolute$/],
    [{ image: join(scratch, 'none.png'), label: 'x' }, /^context\[0\]\.image: no file .*none\.png$/],
    [{ image: join(scratch, 'folder.png'), label: 'x' }, /^context\[0\]\.image: no file .*folder\.png$/],
    [{ image: file('a.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>'), label: 'x' }, /^context\[0\]\.image must be a png, jpg, jpeg, gif or webp file$/],
    [{ image: file('text.png', '<svg xmlns="http://www.w3.org/2000/svg"/>'), label: 'x' }, /^context\[0\]\.image: .*text\.png does not hold a png/],
    [{ image: file('cut.png', png(4, 4, 0).subarray(0, 18)), label: 'x' }, /^context\[0\]\.image: .*cut\.png does not hold a png/],
    [{ image: file('cut.jpg', Buffer.from('ffd8ffe000', 'hex')), label: 'x' }, /^context\[0\]\.image: .*cut\.jpg does not hold a png/],
    [{ image: file('flat.png', png(0, 4, 0)), label: 'x' }, /^context\[0\]\.image: .*flat\.png does not hold a png/],
    [
      { image: file('big.png', Buffer.concat([png(4, 4, 0), Buffer.alloc(10.5 * 1024 * 1024)])), label: 'x' },
      /^context\[0\]\.image: .*big\.png is 10\.5 MB, over the limit of 10 MB$/,
    ],
  ];
  for (const [entry, message] of cases) assert.throws(() => parseContext(entry), { status: 400, message });
});

test('an HTML file that cannot be shown is refused with its field', () => {
  const page = '<!doctype html><p>Hi';
  const good = file('good.html', page);
  mkdirSync(join(scratch, 'folder.html'));
  execFileSync('mkfifo', [join(scratch, 'pipe.html')]);
  symlinkSync(join(scratch, 'pipe.html'), join(scratch, 'link-to-pipe.html'));
  const cases: [Record<string, unknown>, RegExp][] = [
    [{ html: good }, /^context\[0\]\.label must be a non-empty string$|needs an absolute/],
    [{ html: 7, label: 'x' }, /^context\[0\]\.html must be a non-empty string$/],
    [{ html: 'good.html', label: 'x' }, /^context\[0\]\.html must be absolute$/],
    [{ html: file('page.txt', page), label: 'x' }, /^context\[0\]\.html must be an html file$/],
    [{ html: join(scratch, 'none.html'), label: 'x' }, /^context\[0\]\.html: no file .*none\.html$/],
    ...['folder.html', 'pipe.html', 'link-to-pipe.html'].map((name): [Record<string, unknown>, RegExp] =>
      [{ html: join(scratch, name), label: 'x' }, new RegExp(`^context\\[0\\]\\.html: no file .*${name}$`)]),
    [{ html: file('words.html', 'Only words'), label: 'x' }, /^context\[0\]\.html: .*words\.html does not hold HTML in UTF-8$/],
    [{ html: file('image.html', png(4, 4, 0)), label: 'x' }, /^context\[0\]\.html: .*image\.html does not hold HTML in UTF-8$/],
    [{ html: file('big.html', page + ' '.repeat(10.5 * 1024 * 1024)), label: 'x' }, /^context\[0\]\.html: .*big\.html is 10\.5 MB, over the limit of 10 MB$/],
  ];
  for (const [entry, message] of cases) assert.throws(() => parseContext(entry), { status: 400, message });
  for (const html of [good, file('good.HTM', page)]) assert.deepEqual(parseContext({ html, label: 'x' }), { html, label: 'x' });
});

test('the same content is copied once, and named by what it holds and not by what its name says', () => {
  const dir = join(scratch, 'desk');
  const images = [
    file('one.png', png(4, 4, 1)),
    file('same.png', png(4, 4, 1)),
    file('other.png', png(4, 4, 2)),
    file('really-a-gif.png', Buffer.from(FILES['a.gif'], 'base64')),
  ];
  const pictures = images.map((image) => parse(picture, { image, label: 'x' }));
  keepPictures(dir, pictures);
  const [one, same, other, gif] = pictures.map((p) => p.image);
  assert.equal(one, same);
  assert.match(gif, /\.gif$/);
  assert.deepEqual(readdirSync(join(dir, 'pictures')).sort(), [one, other, gif].sort());
  assert.deepEqual(readFileSync(join(dir, 'pictures', other)), png(4, 4, 2));
});

test('a picture taken again asks the same, and another label, one more picture or changed code does not', () => {
  const ask = (...context: object[]) => ({ id: 'a', question: 'Good?', context });
  const picture = (image: string, label = 'After', width = 3) => ({ image, label, width, height: 2 });
  assert.equal(sameWords(ask(picture('1.png')), ask(picture('2.png', 'After', 9))), true);
  assert.equal(sameWords(ask(picture('1.png')), ask(picture('1.png', 'Before'))), false);
  assert.equal(sameWords(ask(picture('1.png')), ask(picture('1.png'), picture('2.png'))), false);
  assert.equal(sameWords(ask({ label: 'After', code: 'a' }), ask({ label: 'After', code: 'b' })), false);
  const file = (path: string, lines?: string, highlight?: string) => ask({ path, lines, highlight });
  assert.equal(sameWords(file('/a', '1-2'), file('/a', '3-4')), false);
  assert.equal(asksSame(file('/a', '1-2', '1'), file('/a', '3-4', '4')), true);
  assert.equal(asksSame(file('/a', '1-2'), file('/a')), true);
  assert.equal(asksSame(file('/a', '1-2'), file('/b', '1-2')), false);
  const act = (image: string) => ({ id: 'a', text: 'Look.', images: [picture(image)] });
  assert.equal(sameWords(act('1.png'), act('2.png')), true);
  assert.equal(sameWords(act('1.png'), { ...act('1.png'), text: 'Look again.' }), false);
  const shown = (html: string, label = 'The list') => ask({ html, label });
  assert.equal(sameWords(shown('1.html'), shown('2.html')), true);
  assert.equal(sameWords(shown('1.html'), shown('1.html', 'The map')), false);
});
