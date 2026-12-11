import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cellText, columnLabel, displayUrl, formatCount, formatSeconds, isHttpUrl, resolveColumns, soleText, toCsv, toJson, toMarkdown, toPlain, toRows, toTsv } from '../site/assets/format.js';

const rows = [
  { rank: 1, title: 'Hello, "world"', url: 'https://example.com/a', tags: ['x', 'y'] },
  { rank: 2, title: 'Line\nbreak | pipe', url: null, tags: [] },
];

test('toRows normalizes every result shape', () => {
  assert.deepEqual(toRows(rows), rows);
  assert.deepEqual(toRows({ a: 1 }), [{ a: 1 }]);
  assert.deepEqual(toRows('text'), [{ value: 'text' }]);
  assert.deepEqual(toRows([1, 'two']), [{ value: 1 }, { value: 'two' }]);
  assert.deepEqual(toRows(null), []);
});

test('resolveColumns prefers declared columns', () => {
  assert.deepEqual(resolveColumns(rows, ['rank', 'title']), ['rank', 'title']);
  assert.deepEqual(resolveColumns(rows, null), ['rank', 'title', 'url', 'tags']);
  assert.deepEqual(resolveColumns([{ a: 1 }, { b: 2 }], []), ['a', 'b']);
});

test('csv quotes like the CLI does', () => {
  assert.equal(
    toCsv(rows, ['rank', 'title', 'url', 'tags']),
    'rank,title,url,tags\n1,"Hello, ""world""",https://example.com/a,"[""x"",""y""]"\n2,"Line\nbreak | pipe",,[]',
  );
  assert.equal(toCsv([], ['a']), '');
});

test('markdown escapes pipes and line breaks', () => {
  assert.equal(
    toMarkdown(rows, ['rank', 'title']),
    '| rank | title |\n| --- | --- |\n| 1 | Hello, "world" |\n| 2 | Line<br>break \\| pipe |',
  );
  assert.equal(toMarkdown([{ content: '# Title\n\nBody' }]), '# Title\n\nBody');
});

test('tsv keeps one row per line', () => {
  assert.equal(toTsv(rows, ['rank', 'title']), 'rank\ttitle\n1\tHello, "world"\n2\tLine break | pipe');
});

test('plain prints key: value blocks and skips empty values', () => {
  assert.equal(toPlain([{ a: 1, b: '', c: null, d: 'x' }, { a: 2 }]), 'a: 1\nd: x\n\na: 2');
  assert.equal(toPlain([{ text: 'just text' }]), 'just text');
});

test('single text field is recognized', () => {
  assert.equal(soleText([{ markdown: 'hi' }]), 'hi');
  assert.equal(soleText([{ title: 'hi' }]), null);
  assert.equal(soleText([{ text: 'a' }, { text: 'b' }]), null);
});

test('cell and label helpers', () => {
  assert.equal(cellText(null), '');
  assert.equal(cellText(0), '0');
  assert.equal(cellText(false), 'false');
  assert.equal(cellText({ a: 1 }), '{"a":1}');
  assert.equal(columnLabel('created_at'), 'Created at');
  assert.equal(columnLabel('rank'), 'Rank');
  assert.equal(isHttpUrl('https://example.com/x?y=1'), true);
  assert.equal(isHttpUrl('javascript:alert(1)'), false);
  assert.equal(isHttpUrl('see https://example.com'), false);
  assert.equal(displayUrl('https://www.example.com/path/'), 'example.com/path');
  assert.equal(displayUrl(`https://example.com/${'a'.repeat(80)}`).length, 48);
  assert.equal(toJson(undefined), 'null');
});

test('numbers are formatted for Vietnamese readers', () => {
  assert.equal(formatCount(1226), '1.226');
  assert.equal(formatSeconds(812), '0,8 giây');
  assert.equal(formatSeconds(12400), '12 giây');
});
