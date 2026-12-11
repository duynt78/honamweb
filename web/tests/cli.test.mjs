import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildLine, closest, parseArgs, quote, resolveLine, runQuery, suggest, tokenize } from '../site/assets/cli.js';

const index = {
  sites: [
    { id: 'hackernews', title: 'HackerNews', commands: [['top', 'Top stories', 'w', 0], ['search', 'Search stories', 'w', 0], ['read', 'Read a story', 'w', 0]] },
    { id: 'twitter', title: 'Twitter / X', commands: [['trending', 'Trending topics', 'b', 0], ['post', 'Post a tweet', 'b', 1]] },
    { id: 'pubmed', title: 'PubMed', commands: [['article', 'Article detail', 'w', 0, ['paper', 'read']], ['search', 'Search', 'w', 0]] },
    { id: 'hf', title: 'Hugging Face', commands: [['models', 'Top models', 'w', 0]] },
  ],
};
const search = {
  name: 'search',
  args: [
    { name: 'query', positional: true, required: true, help: 'Search query' },
    { name: 'limit', type: 'int', default: 20 },
    { name: 'sort', default: 'relevance', choices: ['relevance', 'date'] },
  ],
};
const pubmedSearch = {
  name: 'search',
  args: [
    { name: 'query', positional: true, required: true },
    { name: 'has-abstract', type: 'boolean', default: false },
    { name: 'year-from', type: 'int' },
  ],
};
const models = { name: 'models', args: [{ name: 'sort', default: 'downloads' }, { name: 'search' }, { name: 'limit', type: 'int', default: 20 }] };

test('tokenize handles quotes and escapes', () => {
  assert.deepEqual(tokenize('hackernews search "machine learning" --limit 5').tokens, ['hackernews', 'search', 'machine learning', '--limit', '5']);
  assert.deepEqual(tokenize(`wikipedia summary 'Hà Nội' --lang vi`).tokens, ['wikipedia', 'summary', 'Hà Nội', '--lang', 'vi']);
  assert.deepEqual(tokenize('a "say \\"hi\\"" b\\ c ""').tokens, ['a', 'say "hi"', 'b c', '']);
  assert.equal(tokenize('a "open').unterminated, true);
  assert.deepEqual(tokenize('   ').tokens, []);
});

test('quote round-trips through tokenize', () => {
  for (const value of ['plain', 'Hà Nội', 'two words', 'say "hi"', '', '--looks-like-flag', 'a$b`c\\d', "it's", '北京']) {
    assert.deepEqual(tokenize(quote(value)).tokens, [value], `value: ${value}`);
  }
  assert.equal(quote('BTCUSDT'), 'BTCUSDT');
  assert.equal(quote('Hà'), 'Hà');
});

test('resolveLine finds sites, commands and aliases', () => {
  assert.deepEqual(resolveLine('opencli hackernews top --limit 5', index), { kind: 'command', site: 'hackernews', command: 'top', flag: 'w', rest: ['--limit', '5'] });
  assert.deepEqual(resolveLine('pubmed paper 123', index), { kind: 'command', site: 'pubmed', command: 'article', flag: 'w', rest: ['123'] });
  assert.equal(resolveLine('twitter trending', index).flag, 'b');
  assert.deepEqual(resolveLine('', index), { kind: 'empty' });
  assert.deepEqual(resolveLine('opencli', index), { kind: 'empty' });
});

test('resolveLine handles built-ins and mistakes', () => {
  assert.deepEqual(resolveLine('opencli --version', index), { kind: 'version' });
  assert.deepEqual(resolveLine('list news', index), { kind: 'list', query: 'news' });
  assert.deepEqual(resolveLine('opencli doctor', index), { kind: 'local-only', name: 'doctor' });
  assert.deepEqual(resolveLine('hackernews', index), { kind: 'site', site: 'hackernews', rest: [] });
  assert.deepEqual(resolveLine('hackernews --help', index), { kind: 'site', site: 'hackernews', rest: [] });
  assert.deepEqual(resolveLine('hackernew top', index), { kind: 'unknown-site', name: 'hackernew', suggestions: ['hackernews'] });
  assert.deepEqual(resolveLine('hackernews tpo', index), { kind: 'unknown-command', site: 'hackernews', name: 'tpo', suggestions: ['top'] });
  assert.equal(resolveLine('hackernews "top', index).kind, 'syntax');
});

test('parseArgs maps positionals and options', () => {
  assert.deepEqual(parseArgs(['machine learning', '--limit', '5', '--sort=date'], search), {
    ok: true, values: { query: 'machine learning', limit: '5', sort: 'date' }, format: null, help: false, ignored: [],
  });
  const withFormat = parseArgs(['rust', '-f', 'yml', '-v'], search);
  assert.equal(withFormat.ok && withFormat.format, 'yaml');
  assert.deepEqual(withFormat.ok && withFormat.ignored, ['-v']);
  assert.equal(parseArgs(['--help'], search).ok && parseArgs(['--help'], search).help, true);
});

test('parseArgs handles boolean and optional-value options', () => {
  assert.deepEqual(parseArgs(['covid', '--has-abstract'], pubmedSearch).values, { query: 'covid', 'has-abstract': 'true' });
  assert.deepEqual(parseArgs(['covid', '--has-abstract', 'false', '--year-from', '2020'], pubmedSearch).values, { query: 'covid', 'has-abstract': 'false', 'year-from': '2020' });
  // A boolean flag must not swallow the following positional.
  assert.deepEqual(parseArgs(['--has-abstract', 'covid'], pubmedSearch).values, { 'has-abstract': 'true', query: 'covid' });
  assert.deepEqual(parseArgs(['--search', 'bert', '--limit', '3'], models).values, { search: 'bert', limit: '3' });
  assert.deepEqual(parseArgs(['--', '--literal'], search).values, { query: '--literal' });
  assert.deepEqual(parseArgs(['-5'], search).values, { query: '-5' });
});

test('parseArgs reports problems in plain terms', () => {
  const missing = parseArgs([], search);
  assert.equal(missing.ok, false);
  assert.match(missing.message, /Thiếu <query>/);
  assert.equal(missing.hint, 'Search query');
  assert.match(parseArgs(['a', 'b'], search).message, /Thừa tham số: b/);
  assert.match(parseArgs(['a', '--limt', '3'], search).hint, /--limit/);
  assert.match(parseArgs(['a', '--limit', 'many'], search).message, /phải là một số/);
  assert.match(parseArgs(['a', '--sort', 'newest'], search).hint, /relevance, date/);
  assert.match(parseArgs(['a', '-f', 'xml'], search).message, /Định dạng/);
  assert.match(parseArgs(['a', '-x'], search).message, /Không hiểu tùy chọn/);
});

test('buildLine writes only what differs from the defaults', () => {
  assert.equal(buildLine('hackernews', search, { query: 'machine learning', limit: '20', sort: 'date' }), 'hackernews search "machine learning" --sort date');
  assert.equal(buildLine('hackernews', search, { query: '', limit: '5' }), 'hackernews search --limit 5');
  assert.equal(buildLine('pubmed', pubmedSearch, { query: 'covid', 'has-abstract': true }), 'pubmed search covid --has-abstract');
  assert.equal(buildLine('pubmed', pubmedSearch, { query: 'covid', 'has-abstract': false }), 'pubmed search covid');
});

test('buildLine output parses back to the same values', () => {
  const values = { query: 'say "hi" there', limit: '7', sort: 'date' };
  const line = buildLine('hackernews', search, values);
  const resolved = resolveLine(line, index);
  assert.equal(resolved.kind, 'command');
  assert.deepEqual(parseArgs(resolved.rest, search).values, values);
});

test('runQuery prefixes arguments', () => {
  assert.equal(runQuery('hackernews', 'search', { query: 'a b', limit: '5', empty: '' }), 'site=hackernews&cmd=search&a.query=a+b&a.limit=5');
});

test('suggest completes sites, commands, options and choices', () => {
  const none = () => undefined;
  assert.deepEqual(suggest('ha', index, none).map((s) => s.label), ['hackernews']);
  assert.equal(suggest('ha', index, none)[0].line, 'hackernews ');
  // Web-runnable sites come first when nothing is typed.
  assert.deepEqual(suggest('', index, none).map((s) => s.label), ['hackernews', 'hf', 'pubmed', 'twitter']);
  assert.deepEqual(suggest('opencli hackernews ', index, none).map((s) => s.label), ['read', 'search', 'top']);
  assert.equal(suggest('opencli hackernews t', index, none)[0].line, 'opencli hackernews top ');
  const detail = () => ({ commands: [search] });
  assert.deepEqual(suggest('hackernews search rust --', index, detail).map((s) => s.label), ['--limit', '--sort']);
  assert.deepEqual(suggest('hackernews search rust --limit 5 --', index, detail).map((s) => s.label), ['--sort']);
  assert.deepEqual(suggest('hackernews search rust --sort ', index, detail).map((s) => s.label), ['relevance', 'date']);
  assert.deepEqual(suggest('hackernews search ru', index, detail), []);
  assert.deepEqual(suggest('nosuchsite ', index, none), []);
});

test('closest tolerates small typos only', () => {
  assert.deepEqual(closest('wikipeda', ['wikipedia', 'wikidata', 'weibo']), ['wikipedia']);
  assert.deepEqual(closest('wiki', ['wikipedia', 'wikidata', 'weibo']), ['wikidata', 'wikipedia']);
  assert.deepEqual(closest('zzzz', ['wikipedia', 'hackernews']), []);
});
