// 严格识别已知日志格式的级别，避免将任意正文误判为级别。
/* Shared by the renderer and level filters. Only inspect bounded log headers. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LogCatchLevels = factory();
})(globalThis, () => {
  const date = '(?:(?:\\d{4}-)?(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\\d|3[01])[ T])?';
  const time = '(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:[.,]\\d{3,9})?';
  const stamp = date + time + '(?:Z|[+-]\\d{2}:?\\d{2})?';
  // Android threadtime, HiLog, and the timestamp/PID/tag form used by the demo.
  const columns = new RegExp(
    '^' + stamp + '[ \\t]+(?:\\d{1,10}[ \\t]+){1,3}([VDIWEFA])[ \\t]+[^\\s:][^:\\r\\n]{0,127}:',
  );
  // Android brief/tag and time output. A tag and colon are mandatory.
  const brief = new RegExp(
    '^(?:' +
      stamp +
      '[ \\t]+)?([VDIWEFA])/[^\\s():/][^():\\r\\n]{0,127}(?:\\([ \\t]*\\d{1,10}[ \\t]*\\))?[ \\t]*:',
  );
  // Generic files need both a timestamp and an explicit bracketed severity,
  // or an uppercase severity followed by a logger and delimiter.
  const bracketed = new RegExp(
    '^(?:' +
      stamp +
      '|\\[' +
      stamp +
      '\\])[ \\t]+\\[(VERBOSE|DEBUG|INFO|WARN|WARNING|ERROR|FATAL|TRACE)\\](?:[ \\t]|$)',
  );
  const logger = new RegExp(
    '^' +
      stamp +
      '[ \\t]+(VERBOSE|DEBUG|INFO|WARN|WARNING|ERROR|FATAL|TRACE)[ \\t]+(?:\\[[^\\]\\r\\n]{1,80}\\][ \\t]+)?[\\w.$/-]{1,128}(?:[ \\t]*:|[ \\t]+-[ \\t])',
  );
  function logLevel(text) {
    if (typeof text !== 'string') return '';
    const head = text.slice(0, 768);
    const match =
      columns.exec(head) || brief.exec(head) || bracketed.exec(head) || logger.exec(head);
    if (!match) return '';
    const value = match[1];
    return value === 'A' ? 'F' : value === 'TRACE' ? 'V' : value[0];
  }
  // 仅识别采集器生成的固定头，普通正文中出现 LogCatch 不会触发整行强调。
  function captureMarker(text) {
    if (!text.startsWith('  0  0  I  LogCatch: ', 18)) return '';
    const symbol = text[39];
    return symbol === '▶' ? 'start' : symbol === '■' ? 'stop' : '';
  }
  return { logLevel, captureMarker };
});
