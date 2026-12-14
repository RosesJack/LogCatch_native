// 可选差分回归，直接调用原项目的每行谓词、着色与查找函数，无需启动 Electron。
// node tests/query-diff.cjs build/test-query.exe [../logcatch]
const { spawnSync } = require('node:child_process');
const { resolve, join } = require('node:path');
const assert = require('node:assert/strict');
const [exe, original = join(__dirname, '../../logcatch')] = process.argv.slice(2);
if (!exe) throw new Error('Expected the path to the compiled query test executable.');
const source = resolve(original, 'src');
const { matches, normalizeRules } = require(join(source, 'core.cjs'));
const { ranges } = require(join(source, 'query.cjs'));
const { occurrences } = require(join(source, 'find.cjs'));
const tests = [];
const lines = [
  'a  test',
  'I/Tag(123): 中文Error',
  '12-04 12:08:10.012 123 456 E Tag: ERR 01 02 β',
  '12-04 12:08:10.012 123 456 E Tag: 安全',
  'failed 👀ERROR',
  '错误error',
  '内存',
  '中文错误',
  'test123',
  'search b',
  'ERR test',
  'a',
  '',
  '123',
  'İ',
  'K',
  'ΟΣ',
  'ɪ中ERROR',
  'κ 准备 İ- K',
  '内存不足',
  'A.  😀ERR 😀err 中文错误',
  'test error2!',
  '!ERR お',
  'ERROR4',
  'E52',
  'b123C',
  'error\r',
  '继续中文ERROR',
  'ΘΣ',
  'err alert & WARN!',
  'INFO [worker] file: hi',
  'T.  foo\tTest',
  'zzzaa',
  '一二三',
  'a中文',
  '中文',
  '中文error',
  '3ERR1',
  'A_B',
  'W/😄Tag: msg',
  '💥err22',
];
const terms = [
  '文',
  '中文',
  'b',
  'A',
  'test',
  'error',
  'i',
  'k',
  'οσ',
  '^',
  'ERR',
  '12',
  'ERROR|WARN',
  '\\d+',
  '😀',
  '[a-z]+',
  '[A-Z]{1,3}',
  'E\\d+',
  '错误',
  '123',
  'A.',
  '11',
  'end$',
  '(?:er)?r',
  'a*',
  '\\bERR',
  '\\p{L}+',
  '\\p{N}',
  'ERR|中',
];
for (const term of terms)
  for (const regex of [false, true])
    for (const wholeWord of [false, true])
      for (const sensitive of [false, true]) {
        const rules = normalizeRules([{ text: term }]);
        tests.push([{ rules, regex, wholeWord, sensitive }, lines]);
      }

// 固定种子便于在不同机器复现同一批混合 AND/OR 与禁用、排除、级别和 PID 条件。
let seed = 7531;
const rand = (n) => {
  seed = (1664525 * seed + 1013904223) >>> 0;
  return Math.floor((seed / 2 ** 32) * n);
};
const bool = () => !!rand(2);
const pick = (a) => a[rand(a.length)];
for (let n = 0; n < 500; n++) {
  const mode = pick(['all', 'any']),
    regex = bool(),
    wholeWord = bool(),
    sensitive = bool();
  const rules = normalizeRules(
    Array.from({ length: rand(6) + 1 }, () => ({
      text: pick(terms),
      negate: bool(),
      disabled: rand(6) === 0,
      join: pick(['all', 'any', undefined]),
      color: pick(['#bb0000', '#333333', '#0088ff']),
    })),
  );
  const pid = rand(10) ? '' : '123',
    level = rand(10) ? '' : pick(Array.from('VDIWEF'));
  tests.push([{ rules, mode, regex, wholeWord, sensitive, pid, level }, lines]);
}

// 另外构造合法及畸形行首，覆盖 Android、HiLog、通用日志和 PID 的不同日期规则。
const headers = [];
seed = 133;
const ws = () => pick([' ', ' ', ' ', '    ', '\t', '\u2004', '\uFEFF', '', '\v', '\t\t']);
for (let i = 0; i < 30000; ++i) {
  const date = pick([
    '12-04 ',
    '12-01T',
    '2026-05-04T',
    '2026-12-01 ',
    '01-31 ',
    '13-15 ',
    '12-13\t',
    '',
  ]);
  const time = pick(['12:08:01', '23:59:59', '23:59:59', '24:00:00', '02:06:01']);
  const ms = pick([
    '.000',
    '.000',
    '.12000',
    '.0000000000',
    '.000000000',
    ',020',
    '.0',
    '.11111111',
    '',
  ]);
  const tz = pick(['+00:00', 'Z', '', '', '', '', '-1200', '+08:0', '']);
  const ts = date + time + ms + tz;
  const lv = pick('VDIWEFAX');
  const named = pick([
    'DEBUG',
    'INFO',
    'WARN',
    'WARNING',
    'ERROR',
    'FATAL',
    'TRACE',
    'VERBOSE',
    'F',
    'WARNINGX',
  ]);
  const tag = pick([
    'LOG',
    'Tag',
    '测试',
    '😀',
    '\u3000abc',
    '\uFEFF',
    'x'.repeat(128),
    'x'.repeat(129),
    '中'.repeat(127),
    '😀'.repeat(64),
    '😀'.repeat(65),
    '',
    '\t:',
    ':',
    '/Tag',
    'Activity Manager',
    '0/32Tag',
    'E/tag',
    'aa(test)',
    '123',
    '(202)',
  ]);
  const pid = pick(['123', '123', '123', '123', '0123', '12', '1234', '123456789012', '']);
  const tid = pick(['321', '321', '123', '11', '01', '12', '123456789012', '']);
  const cols = pick([pid, pid + ws() + tid, pid + ws() + tid, pid + ws() + tid + ws() + tid]);
  const head = pick([
    ts + ws() + cols + ws() + lv + ws() + tag + ':',
    ts + ws() + cols + ws() + lv + '/' + tag + ':',
    ts + ws() + lv + '/' + tag + '(' + ws() + pid + ws() + ')' + ws() + ':',
    lv + '/' + tag + ws() + ':',
    ts + ws() + '[' + named + ']' + ws(),
    '[' + ts + ']' + ws() + '[' + named + ']' + ws(),
    ts +
      ws() +
      named +
      ws() +
      pick(['', '[x] ', '[worker] ', '[a]', '[] ', '[x'.repeat(10)]) +
      tag +
      pick([':', ' : ', ' - ', ': ']),
    date + time + ms + ws() + pid + ws() + tid + ws() + lv + ws() + 'Tag:',
  ]);
  headers.push(head + pick(['', 'hello', '\t', ' hi']));
}
for (const level of 'VDIWEF') tests.push([{ rules: [], level }, headers]);
tests.push([{ rules: [], pid: '123' }, headers]);

const res = spawnSync(resolve(exe), ['--compare'], {
  input: tests.map((t) => JSON.stringify(t)).join('\n') + '\n',
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024,
  windowsHide: true,
});
if (res.error) throw res.error;
assert.equal(res.status, 0, res.stderr);
const actual = res.stdout
  .trim()
  .split(/\r?\n/)
  .map((x) => JSON.parse(x));
assert.equal(actual.length, tests.length);
for (let i = 0; i < tests.length; i++) {
  const [t, lines] = tests[i];
  const { rules, mode, sensitive, wholeWord, regex } = t;
  const active = rules.find((r) => !r.disabled);
  for (let j = 0; j < lines.length; j++) {
    const s = lines[j];
    const hit = matches(s, rules, mode, sensitive, t);
    const highlights = regex || wholeWord ? ranges(s, rules, sensitive, 1000, t) : null;
    const first = active
      ? (occurrences(s, active.text, {
          regex,
          sensitive,
          scope: wholeWord ? 'word' : 'contains',
        }).next().value ?? null)
      : null;
    assert.deepEqual(actual[i][j], [hit, highlights, first], JSON.stringify({ t, s }));
  }
}
console.log(
  'Query differential tests passed for',
  tests.reduce((sum, t) => sum + t[1].length, 0),
  'rows',
);
