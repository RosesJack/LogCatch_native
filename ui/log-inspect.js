// 日志内容查看与原位换算。仅在用户打开菜单或双击时解析，滚动、查询时无需预处理。
(() => {
  const en = api.initialTheme.language === 'en';
  const t = (zh, english) => (en ? english : zh);
  const limit = 2 * 1024 * 1024;
  const tooLarge = t(
    'JSON 内容过大，请导出后查看。',
    'JSON is too large. Export the log to inspect it.',
  );
  // 跳过时间、级别和标签前缀。只在字符串外检查括号，支持同一行的多个 JSON 片段。
  function fragments(text) {
    if (text.length > limit) throw Error(tooLarge);
    const result = [];
    let start = -1,
      quote = false,
      escape = false;
    const stack = [];
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quote) {
        if (escape) escape = false;
        else if (c === '\\') escape = true;
        else if (c === '"') quote = false;
        continue;
      }
      if (c === '"' && stack.length) quote = true;
      else if (c === '[' || c === '{') {
        if (!stack.length) start = i;
        stack.push(c);
        if (stack.length > 128) throw Error(tooLarge);
      } else if ((c === ']' || c === '}') && stack.length) {
        if (stack.pop() !== (c === ']' ? '[' : '{')) {
          stack.length = 0;
          continue;
        }
        if (!stack.length) {
          const part = text.slice(start, i + 1);
          try {
            JSON.parse(part);
          } catch {
            continue;
          }
          result.push(part);
        }
      }
    }
    return result;
  }
  // 使用原始字面量排版，避免大整数精度丢失、重复字段被覆盖或键名重排。
  function pretty(parts) {
    let out = '',
      depth = 0;
    const nl = () => '\n' + '  '.repeat(depth);
    for (const part of parts) {
      if (out) out += '\n\n';
      const tokens = part.matchAll(/"(?:[^"\\]|\\.)*"|[^\s"{}[\],:]+|[{}[\],:]/g);
      let last = '';
      for (const [token] of tokens) {
        const close = token === ']' || token === '}';
        if (close) depth--;
        if (last === '{' || last === '[') {
          if (!close) out += nl();
        } else if (last === ',' || close) out += nl();
        out += token === ':' ? ': ' : token;
        if (token === '{' || token === '[') depth++;
        if (out.length > limit * 3) throw Error(tooLarge);
        last = token;
      }
    }
    return out;
  }
  // 语法着色沿用单文本节点，长内容跳过着色，避免为每个字段创建 DOM。
  function paintJson(pre) {
    if (!CSS.highlights || !window.Highlight || pre.textContent.length > 65536) return () => {};
    const groups = { key: new Highlight(), value: new Highlight(), literal: new Highlight() };
    const text = pre.textContent;
    let count = 0;
    for (const m of text.matchAll(/"(?:[^"\\]|\\.)*"|[\d.eE+-]+|true|false|null/g)) {
      if (++count > 1800) return () => {};
      const end = m.index + m[0].length;
      const range = new Range();
      range.setStart(pre.firstChild, m.index);
      range.setEnd(pre.firstChild, end);
      groups[text[end] === ':' ? 'key' : m[0].startsWith('"') ? 'value' : 'literal'].add(range);
    }
    for (const [name, hl] of Object.entries(groups)) CSS.highlights.set('json-' + name, hl);
    return () => {
      for (const name of Object.keys(groups)) CSS.highlights.delete('json-' + name);
    };
  }
  async function inspect(name, row, selected = '', quiet = false) {
    const data = views[name].data;
    if (!row || !data) return;
    let text = row.text;
    let values = selected ? fragments(selected) : [];
    if (/\s…\[(?:单行已截断|line truncated)\]$/.test(text) && !values.length) {
      // 菜单打开期间后台轮询可能替换 JS 行对象，用持久行键重新定位。
      const index = data.rows.findIndex((item) => item.noteKey === row.noteKey);
      if (index < 0) throw Error(L('text0246'));
      const start = data.start + index;
      text = await api['inspect-line']({
        filtered: name === 'hit',
        revision: data.revision,
        start,
        end: start + 1,
      });
      if (typeof text !== 'string') throw Error(tooLarge);
    }
    if (!values.length) values = fragments(text);
    if (!values.length) {
      if (!quiet)
        window.showLogTip(
          t(
            '未找到完整的 JSON 对象或数组，请检查内容或选区。',
            'No complete JSON object or array found. Check the line or selection.',
          ),
        );
      return;
    }
    const formatted = pretty(values);
    const box = document.createElement('dialog');
    box.id = 'json-viewer';
    box.innerHTML =
      '<div><strong></strong><button type="button"></button><button type="button">×</button></div><pre tabindex="0"></pre>';
    const [copy, close] = box.querySelectorAll('button');
    box.querySelector('strong').textContent = t(
      'JSON 格式化 · 第 ' + row.id + ' 行',
      'Formatted JSON · Line ' + row.id,
    );
    const pre = box.querySelector('pre');
    pre.textContent = formatted;
    copy.textContent = t('复制 JSON', 'Copy JSON');
    copy.onclick = async () => {
      try {
        await api['copy-text'](formatted);
        copy.textContent = t('已复制', 'Copied');
      } catch (e) {
        copy.textContent = e.message;
      }
    };
    close.setAttribute('aria-label', t('关闭', 'Close'));
    close.onclick = () => box.close();
    const clearColors = paintJson(pre);
    box.onclose = () => {
      clearColors();
      box.remove();
    };
    box.onkeydown = (e) => {
      if (e.ctrlKey && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        getSelection().selectAllChildren(pre);
      }
      e.stopPropagation();
    };
    document.body.append(box);
    box.showModal();
    pre.focus();
  }
  function viewJson(...args) {
    inspect(...args).catch((e) => window.showLogTip(e.message));
  }
  for (const name of ['all', 'hit']) {
    $(name + '-body').addEventListener('dblclick', (e) => {
      const line = e.target.closest('.log-text')?.closest('.log-row');
      if (!line || e.target.closest('.file-source')) return;
      const row = views[name].data?.rows.find((r) => String(r.id) === line.dataset.id);
      if (row) viewJson(name, row, '', true);
    });
  }
  // 时间戳只接受明确的秒、毫秒、微秒或纳秒。保留毫秒以下的原始位。
  function timestamp(value) {
    const m = value.match(
      /^(-?)(\d{1,19})(?:\.(\d{1,9}))?\s*(s|ms|us|µs|μs|ns|秒|毫秒|微秒|纳秒)?$/i,
    );
    if (!m) return;
    const unit = m[4]?.toLowerCase();
    const digits = unit
      ? { s: 0, 秒: 0, ms: 3, 毫秒: 3, us: 6, µs: 6, μs: 6, 微秒: 6, ns: 9, 纳秒: 9 }[unit]
      : { 9: 0, 10: 0, 13: 3, 16: 6, 19: 9 }[m[2].length];
    if (digits === undefined || (m[3]?.length || 0) > 9 - digits) return;
    const ns = BigInt(m[1] + m[2] + (m[3] || '').padEnd(9 - digits, '0'));
    const ms = Number((ns < 0n ? ns - 999999n : ns) / 1000000n);
    const date = new Date(ms);
    if (!Number.isFinite(date.getTime())) return;
    const offset = -date.getTimezoneOffset();
    const iso = new Date(ms + offset * 60000).toISOString();
    const sub = String(ns - BigInt(ms) * 1000000n)
      .padStart(6, '0')
      .replace(/0+$/, '');
    const pad = (x) => String(x).padStart(2, '0');
    return (
      iso.slice(0, -1).replace('T', ' ') +
      sub +
      ' UTC' +
      (offset < 0 ? '-' : '+') +
      pad(Math.floor(Math.abs(offset) / 60)) +
      ':' +
      pad(Math.abs(offset) % 60)
    );
  }
  function size(value) {
    const m = value.match(/^(\d+(?:\.\d+)?)\s*(bytes?|[kmgt]i?b|b|字节)?$/i);
    if (!m) return;
    const unit = (m[2] || 'B').toUpperCase().replace('IB', 'B');
    const power = { KB: 1, MB: 2, GB: 3, TB: 4 }[unit] || 0;
    const bytes = Number(m[1]) * 1024 ** power;
    if (!Number.isFinite(bytes)) return;
    const show = (x) => Number(x.toPrecision(10));
    return show(bytes / 1024 ** 2) + ' MB · ' + show(bytes / 1024 ** 3) + ' GB';
  }
  window.appendInspectActions = (menu, name, row, text) => {
    if (!row) return;
    const rev = views[name].data.revision;
    function add(id, label, handler) {
      const b = document.createElement('button');
      b.id = id;
      b.setAttribute('role', 'menuitem');
      b.textContent = label;
      b.onclick = () => {
        closeCopyMenu();
        handler();
      };
      menu.append(b);
      return b;
    }
    add('view-json', t('格式化查看 JSON…', 'View formatted JSON…'), () =>
      viewJson(name, row, text),
    );
    const selection = text.trim();
    if (!selection || selection.length > 48 || /[\r\n]/.test(selection)) return;
    for (const [id, label, converted] of [
      ['convert-time', t('时间戳转本地时间', 'Timestamp to local time'), timestamp(selection)],
      ['convert-size', t('大小换算为 MB / GB', 'Convert size to MB / GB'), size(selection)],
    ]) {
      if (!converted) continue;
      const note = selection + ' → ' + converted;
      const b = add(id, label + t('并标注', ' · Annotate'), async () => {
        try {
          const notes = await api.annotations({
            key: row.noteKey,
            row,
            revision: rev,
            text: note,
            appendConversion: true,
          });
          await window.reloadAnnotations(notes);
          window.showLogTip(converted);
        } catch (e) {
          window.showLogTip(e.message);
        }
      });
      b.title = note;
    }
  };
})();
