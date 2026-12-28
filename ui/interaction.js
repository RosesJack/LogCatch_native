// 阅读和搜索交互。使用事件委托，避免给每条虚拟日志绑定事件。
(() => {
  const tr = (a, b) => (filterEn ? b : a);
  const make = (tag, cls, text) => {
    const node = document.createElement(tag);
    node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  };
  // 复用主题菜单，使用顶层弹出层以覆盖偏好设置等模态对话框。
  const pasteMenu = make('div', 'copy-menu input-paste-menu');
  pasteMenu.popover = 'manual';
  const pasteButton = make('button', '', tr('粘贴', 'Paste'));
  pasteButton.type = 'button';
  pasteButton.append(make('span', '', 'Ctrl+V'));
  pasteMenu.append(pasteButton);
  document.body.append(pasteMenu);
  let pendingPaste;
  function finishPaste(accept = false) {
    if (!pendingPaste) return;
    const { id, field, timer } = pendingPaste;
    pendingPaste = null;
    clearTimeout(timer);
    pasteMenu.hidePopover();
    chrome.webview.postMessage({
      name: 'paste-choice',
      id,
      accept: accept && field === document.activeElement,
    });
  }
  // 不夺取输入框焦点，选区与撤销栈均由浏览器维护。
  pasteMenu.onpointerdown = (e) => {
    e.preventDefault();
    e.stopPropagation();
  };
  pasteMenu.onmousedown = (e) => e.preventDefault();
  pasteButton.onclick = () => finishPaste(true);
  chrome.webview.addEventListener('message', ({ data }) => {
    if (data.event !== 'paste-menu') return;
    finishPaste();
    const field = document.activeElement;
    pendingPaste = { id: data.id, field, timer: setTimeout(() => finishPaste(), 30000) };
    if (!field.matches('input,textarea,[contenteditable=true]')) return finishPaste();
    pasteButton.disabled = !data.enabled;
    (field.closest('dialog[open]') || document.body).append(pasteMenu);
    pasteMenu.showPopover();
    const pos = (v, max) => Math.max(4, Math.min(v / devicePixelRatio, max - 5)) + 'px';
    pasteMenu.style.left = pos(data.x, innerWidth - pasteMenu.offsetWidth);
    pasteMenu.style.top = pos(data.y, innerHeight - pasteMenu.offsetHeight);
  });
  window.addEventListener(
    'pointerdown',
    (e) => {
      if (pendingPaste && !pasteMenu.contains(e.target)) finishPaste();
    },
    true,
  );
  for (const type of ['blur', 'scroll', 'resize'])
    window.addEventListener(type, () => finishPaste());
  window.addEventListener(
    'keydown',
    (e) => {
      if (!pendingPaste) return;
      const enter = e.key === 'Enter';
      if (enter || e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
      finishPaste(enter && !pasteButton.disabled);
    },
    true,
  );
  const strip = $('rules'),
    input = $('keyword');
  // 设置和快捷键放在一起，帮助、反馈及关于放在菜单末尾。
  $('preferences-open').after($('shortcut-settings'));
  $('tour-open')?.after($('feedback'));
  // 菜单使用同一组线性图标，保留原按钮的名称、顺序与快捷操作。
  const symbols = {
    'theme-toggle':
      'M12 3a9 9 0 1 0 0 18h1a2 2 0 0 0 2-3c-1-2 0-4 2-4h2c4 0 2-11-7-11ZM7 11h.5M10 7.5h.5M15 7.5h.5M17.5 11h.5',
    'project-new': 'M3 7V5h7l2 2h9v12H3V7Zm9 3v6m-3-3h6',
    'project-cache-manager': 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
    demo: 'M6 4v16l14-8Z',
    feedback: 'M3 4h18v13H10l-5 4v-4H3ZM7 9h10M7 13h6',
    'shortcut-settings':
      'M2 5h20v14H2zM6 9h.1M10 9h.1M14 9h.1M18 9h.1M6 12h.1M10 12h.1M14 12h.1M18 12h.1M8 15h8',
    'preferences-open':
      'M3 6h6m4 0h8M3 12h11m4 0h3M3 18h3m4 0h11M9 4h4v4H9zM14 10h4v4h-4zM6 16h4v4H6z',
    'tour-open': 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm4-13-2.5 5.5L8 16l2.5-5.5Z',
    'about-toggle': 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 11v5m0-9v.5',
    'open-files': 'M5 3h9l5 5v13H5zM14 3v6h5M9 13h6m-6 4h4',
    'open-directory': 'M3 5h7l2 2h9v12H3zM3 10h18',
    'recent-projects': 'M3 4v5h5M3 9a9 9 0 1 1 2 9M12 7v5l3 2',
  };
  // 搜索建议和菜单共用线性图标。静态路径与用户输入分开构造。
  const glyph = (path) =>
    '<svg width="17" height="17" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.7" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' +
    path +
    '"/></svg>';
  for (const item of document.querySelectorAll('.compact-menu > button')) {
    const key = item.dataset.target || item.id;
    if (!Object.hasOwn(symbols, key)) continue;
    item.parentElement.classList.add('command-menu');
    item.classList.add('command-row');
    item.insertAdjacentHTML('afterbegin', glyph(symbols[key]));
  }
  // 两行内为折叠按钮留位。只在宽度或条件改变时测量。
  const fold = make('button', 'rule-fold');
  let expanded = false,
    frame = 0,
    lastWidth = -1;
  const layout = (animate = false) => {
    frame = 0;
    const old = strip.offsetHeight;
    const prior = strip.scrollTop;
    fold.remove();
    const items = [...strip.children];
    for (const item of items) item.classList.remove('folded-away');
    if (!items.length) {
      expanded = false;
      return;
    }
    if (!strip.clientWidth) return;
    const top = items[0].offsetTop;
    const second = items.find((n) => n.offsetTop > top + 12);
    if (!second) {
      expanded = false;
      return;
    }
    const cut = second.offsetTop + 12;
    let end = items.findIndex((n) => n.offsetTop > cut);
    if (end < 0) {
      expanded = false;
      return;
    }
    fold.setAttribute('aria-expanded', String(expanded));
    if (expanded) {
      fold.textContent = tr('收起 ⌃', 'Less ⌃');
      strip.prepend(fold);
      strip.scrollTop = prior;
    } else {
      for (let i = end; i < items.length; i++) items[i].classList.add('folded-away');
      strip.append(fold);
      do {
        const n = items
          .slice(end)
          .filter((el) => !el.matches('.scope-divider,.effective-summary')).length;
        fold.textContent = tr('+' + n + ' 个条件 ⌄', '+' + n + ' filters ⌄');
        if (fold.offsetTop <= cut || !end) break;
        items[--end].classList.add('folded-away');
      } while (end >= 0);
      strip.scrollTop = 0;
    }
    if (animate)
      ux.play(
        strip,
        [
          { height: old + 'px', overflow: 'hidden' },
          { height: strip.offsetHeight + 'px', overflow: 'hidden' },
        ],
        { duration: 190 },
      );
  };
  window.layoutRuleStrip = () => {
    if (!frame) frame = requestAnimationFrame(() => layout());
  };
  fold.onclick = () => {
    expanded = !expanded;
    cancelAnimationFrame(frame);
    layout(true);
  };
  new ResizeObserver(([entry]) => {
    const width = entry.contentRect.width;
    if (width !== lastWidth) {
      lastWidth = width;
      window.layoutRuleStrip();
    }
  }).observe(strip);
  // 每次聚焦按需获取一次收藏，输入过程中只检索本地字符串。
  // 输入时只克隆两个静态图标，无需反复解析 SVG。
  const icons = document.createElement('template');
  icons.innerHTML =
    glyph(symbols['recent-projects']) + glyph('M6 4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v17l-6-4-6 4z');
  const [recentGlyph, savedGlyph] = icons.content.children;
  const suggestions = make('div', 'keyword-suggestions');
  suggestions.id = 'keyword-suggestions';
  suggestions.hidden = true;
  suggestions.setAttribute('role', 'listbox');
  document.body.append(suggestions);
  // 全部日志、命中窗口和顶部关键词框共用一份候选数据及一个浮层。
  let field = input;
  const fields = [input, $('all-find-query'), $('hit-find-query')];
  for (const target of fields) {
    target.setAttribute('aria-controls', suggestions.id);
    target.setAttribute('aria-autocomplete', 'list');
    target.autocomplete = 'off';
  }
  const clearDraft = make('button', 'keyword-clear');
  clearDraft.type = 'button';
  clearDraft.dataset.tip = tr('清空输入', 'Clear input');
  clearDraft.setAttribute('aria-label', clearDraft.dataset.tip);
  clearDraft.innerHTML =
    '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="m6 6 12 12M6 18 18 6"/></svg>';
  clearDraft.onmousedown = (e) => e.preventDefault();
  clearDraft.onclick = () => {
    input.value = '';
    input.focus();
    dismiss();
  };
  input.after(clearDraft);
  let favorites = [],
    cursor = -1,
    composing = false;
  function dismiss() {
    suggestions.hidden = true;
    cursor = -1;
    field.setAttribute('aria-expanded', 'false');
    field.removeAttribute('aria-activedescendant');
  }
  function accept(text) {
    field.value = text;
    if (field !== input) field.dispatchEvent(new Event('input', { bubbles: true }));
    field.focus();
    field.setSelectionRange(text.length, text.length);
    dismiss();
  }
  function suggest() {
    dismiss();
    const q = field.value.trim().toLowerCase();
    if (!q || composing || document.activeElement !== field) return;
    const terms = new Map();
    for (const [list, source] of [
      [favorites, tr('收藏', 'Favorite')],
      [window.recentTerms || [], tr('历史', 'History')],
    ]) {
      for (const text of list) {
        const start = text.toLowerCase().indexOf(q);
        if (start >= 0 && text !== field.value && !terms.has(text))
          terms.set(text, { source, start });
        if (terms.size >= 8) break;
      }
      if (terms.size >= 8) break;
    }
    if (!terms.size) return;
    suggestions.replaceChildren();
    for (const [text, { source, start }] of terms) {
      const option = make('button', '');
      option.type = 'button';
      option.id = 'suggest-' + suggestions.childElementCount;
      option.setAttribute('role', 'option');
      option.tabIndex = -1;
      // 每次最多八项。只生成文本节点，关键词里的 HTML 或正则元字符按原文展示。
      const label = make('span', '');
      label.append(
        text.slice(0, start),
        make('mark', '', text.slice(start, start + q.length)),
        text.slice(start + q.length),
      );
      const saved = source === tr('收藏', 'Favorite');
      option.classList.toggle('from-favorites', saved);
      option.append((saved ? savedGlyph : recentGlyph).cloneNode(true));
      option.append(label, make('small', '', source));
      option.onmousedown = (e) => e.preventDefault();
      option.onclick = () => accept(text);
      suggestions.append(option);
    }
    const rect = field.closest('.search-capsule,.find-field').getBoundingClientRect();
    Object.assign(suggestions.style, {
      left: rect.left + 'px',
      top: rect.bottom + 6 + 'px',
      width: Math.min(innerWidth - rect.left - 8, Math.max(260, rect.width)) + 'px',
      maxHeight: Math.min(300, innerHeight - rect.bottom - 16) + 'px',
    });
    suggestions.hidden = false;
    field.setAttribute('aria-expanded', 'true');
  }
  window.addEventListener('resize', dismiss);
  for (const target of fields) {
    target.addEventListener('focus', () => {
      field = target;
      composing = false;
      const draft = field.value;
      const before = window.recentTerms;
      api['search-history']()
        .then((rows) => {
          if (
            field !== target ||
            document.activeElement !== target ||
            before !== window.recentTerms
          )
            return;
          window.updateSearchHistory(rows);
          if (field.value !== draft && cursor < 0 && suggestions.hidden) suggest();
        })
        .catch(() => {});
      api
        .favorites({ type: 'list' })
        .then((items) => {
          favorites = items.flatMap((item) => item.rules.map((r) => r.text));
          if (field === target && field.value !== draft && cursor < 0) suggest();
        })
        .catch(() => {});
    });
    target.addEventListener('input', () => {
      if (document.activeElement === target) suggest();
    });
    target.addEventListener('blur', dismiss);
    target.addEventListener('compositionstart', () => {
      composing = true;
      dismiss();
    });
    target.addEventListener('compositionend', () => {
      composing = false;
      suggest();
    });
    target.addEventListener(
      'keydown',
      (e) => {
        if (e.isComposing || composing) {
          if (e.key === 'Enter') e.stopImmediatePropagation();
          return;
        }
        if (suggestions.hidden) return;
        const opts = [...suggestions.children];
        if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
          cursor =
            cursor < 0
              ? e.key === 'ArrowDown'
                ? 0
                : opts.length - 1
              : (cursor + (e.key === 'ArrowDown' ? 1 : -1) + opts.length) % opts.length;
          opts.forEach((n, i) => n.setAttribute('aria-selected', String(cursor === i)));
          opts[cursor].scrollIntoView({ block: 'nearest' });
          field.setAttribute('aria-activedescendant', opts[cursor].id);
        } else if (e.key === 'Escape') dismiss();
        else if ((e.key === 'Enter' || e.key === 'Tab') && cursor >= 0)
          accept(opts[cursor].querySelector('span').textContent);
        else {
          if (e.key === 'Enter' || e.key === 'Tab') dismiss();
          return;
        }
        e.preventDefault();
        e.stopImmediatePropagation();
      },
      true,
    );
  }
  // 双击定位文本节点，跨越关键词高亮标签，跳过行号和文件名。
  const token =
    /https?:\/\/[^\s<>"'，。]+|\b\d{1,2}:\d{2}:\d{2}(?:[.,]\d+)?|[\w$]+(?:\.[\w$-]+)*/gi;
  document.addEventListener(
    'dblclick',
    (e) => {
      const root = e.target.closest('.log-text,.around-text');
      if (!root || e.target.closest('.file-source') || e.altKey) return;
      const point = document.caretRangeFromPoint(e.clientX, e.clientY);
      if (!point || !root.contains(point.startContainer)) return;
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      const nodes = [];
      let text = '',
        at = -1;
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (n.parentElement.closest('.file-source')) continue;
        if (n === point.startContainer) at = text.length + point.startOffset;
        nodes.push([n, text.length]);
        text += n.data;
      }
      for (const m of text.matchAll(token)) {
        const start = m.index,
          end = start + m[0].replace(/[),.;\]}]+$/, '').length;
        if (at < start || at > end) continue;
        const range = document.createRange();
        for (const [n, i] of nodes) {
          if (i <= start && start < i + n.length) range.setStart(n, start - i);
          if (i < end && end <= i + n.length) range.setEnd(n, end - i);
        }
        const sel = getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        break;
      }
    },
    true,
  );
  // 新日志只计算暂停后的增量，命中窗口使用自己的匹配数。
  const counters = {};
  for (const name of ['all', 'hit']) {
    const btn = make('button', 'unread-jump');
    btn.hidden = true;
    $(name + '-panel').append(btn);
    counters[name] = { btn, base: null };
    btn.onclick = () => {
      window.resetUnread(name);
      $(name + '-last').click();
    };
  }
  window.resetUnread = (name) => {
    const c = counters[name];
    c.base = null;
    c.btn.hidden = true;
  };
  window.pauseUnread = (name) => {
    const c = counters[name];
    if (c.base == null) {
      c.base = views[name].data?.count ?? null;
      c.rev = revision;
    }
  };
  window.updateUnread = (stats) => {
    for (const name of ['all', 'hit']) {
      const c = counters[name],
        count = name === 'all' ? stats.total : stats.matched;
      if (
        stats.fileMode ||
        !stats.running ||
        $(name + '-follow').checked ||
        (name === 'hit' &&
          (stats.indexing || stats.review || document.querySelector('.context-open')))
      ) {
        window.resetUnread(name);
        continue;
      }
      if (c.base == null || c.rev !== stats.revision || count < c.base) {
        c.base = count;
        c.rev = stats.revision;
      }
      const delta = count - c.base;
      if (delta > 0 && c.last !== delta)
        c.btn.textContent = '↓ ' + delta.toLocaleString() + tr(' 条新日志', ' new lines');
      c.last = delta;
      c.btn.hidden = delta <= 0;
    }
  };
  // 统一提示层按需显示，快捷键从当前绑定读取。
  const help = {
    'all-copy': ['复制选中内容或当前日志', 'Copy selection or log text'],
    'hit-copy': ['复制选中内容或匹配行', 'Copy selection or matches'],
    'all-export-all': ['按时间范围导出全部日志', 'Export all logs for a time range'],
    'hit-export-all': ['按时间范围导出命中结果', 'Export matches for a time range'],
    'all-last': ['回到底部并跟随最新日志', 'Jump to the newest logs and follow'],
    'hit-last': ['回到底部并跟随最新命中', 'Jump to the newest matches and follow'],
    'device-toggle': ['展开或收起设备和进程筛选', 'Show or hide device and process controls'],
    'reading-layout': ['选择单窗口、左右或上下分屏', 'Choose a single pane or a split layout'],
    apply: ['执行当前搜索', 'Run the current search', 'Enter'],
    add: ['将输入内容加入现有条件', 'Append the input to your filters'],
    'reset-rules': ['移除关键词和范围筛选', 'Clear keywords and scope filters'],
    'field-filter': ['限制日志起止时间', 'Limit the time range'],
    'keyword-counts': ['分别统计每个关键词匹配的行数', 'Count matching lines for each keyword'],
    'toolbar-open': ['选择文件、文件夹或最近项目', 'Choose files, folders or recent projects'],
    'favorites-toggle': ['使用、追加或管理收藏条件', 'Apply, append or organize saved filters'],
    'toolbar-more': ['偏好设置、主题和项目管理', 'Preferences, themes and projects'],
    'project-notices': ['查看当前项目最近的操作记录', 'Review recent activity in this project'],
    'search-history': ['回填最近使用的关键词', 'Reuse recent keywords'],
    'result-history': ['回看当前窗口的搜索结果', 'Revisit results in this window'],
    start: ['控制设备实时日志采集', 'Control live device capture'],
    clear: ['清理当前项目的日志数据', 'Clear log data for this project'],
    fullscreen: ['切换日志全屏阅读', 'Toggle full-screen reading'],
    'switch-log-view': ['切换窗口或交换分屏位置', 'Switch views or swap panes'],
    'panel-find': ['在当前窗口中定位文字', 'Find text in this panel', 'Ctrl+F'],
    'gap-toggle': ['原地查看上下文', 'Inspect surrounding lines', 'Alt + ' + tr('单击', 'click')],
    'rule-text': [
      '单击暂停或恢复，Alt + 单击临时独看或还原',
      'Click to pause or resume. Alt-click to isolate or restore.',
      'Alt + ' + tr('单击', 'click'),
    ],
  };
  const tip = make('div', 'app-tooltip');
  tip.hidden = true;
  tip.setAttribute('role', 'tooltip');
  document.body.append(tip);
  let target = null,
    timer = 0,
    original = '';
  function hide() {
    clearTimeout(timer);
    tip.hidden = true;
    if (target && original && !target.title) target.dataset.tip = original;
    target = null;
    original = '';
  }
  // 查找栏在两个窗口间复用提示逻辑，不让原生 title 在点击后再次冒出。
  for (const control of document.querySelectorAll('.page-find [title]')) {
    control.dataset.tip = control.title;
    control.removeAttribute('title');
  }
  document.addEventListener('pointerover', (e) => {
    const node = e.target.closest(
      '.top-controls button,.panel-head button,.page-find [data-tip],.page-find button,.page-find .icon-check,.gap-toggle,.rule-text,.history-dropdown summary,.top-controls .icon-select,[title]:not(svg *),[data-tip]',
    );
    if (target === node) return;
    hide();
    if (!node || node.closest('.rule-editing')) return;
    const id = node.matches('.icon-select')
      ? node.querySelector('select')?.id
      : node.id.endsWith('switch-view')
        ? 'switch-log-view'
        : node.matches('.gap-toggle')
          ? 'gap-toggle'
          : node.matches('.rule-text')
            ? 'rule-text'
            : node.id.endsWith('find-toggle')
              ? 'panel-find'
              : node.id;
    const info = help[id],
      label = node.getAttribute('aria-label') || node.title || node.dataset.tip || node.innerText;
    if (!label) return;
    target = node;
    original = node.title;
    node.removeAttribute('title');
    timer = setTimeout(() => {
      if (!node.isConnected || !node.matches(':hover')) return hide();
      const key = window.commandKey?.(id) || info?.[2];
      const head = make('div', '');
      head.append(make('strong', '', id === 'rule-text' ? node.textContent : label));
      if (key) head.append(make('kbd', '', key));
      tip.replaceChildren(head);
      if (node.matches('.find-field input:not([type=checkbox])'))
        tip.append(make('small', '', node.dataset.tip));
      else if (info) tip.append(make('small', '', tr(info[0], info[1])));
      const host = node.closest('dialog[open]') || document.body;
      if (tip.parentNode !== host) host.append(tip);
      tip.hidden = false;
      const box = node.getBoundingClientRect();
      tip.style.left = Math.max(6, Math.min(box.left, innerWidth - tip.offsetWidth - 8)) + 'px';
      tip.style.top =
        (box.bottom + tip.offsetHeight + 8 < innerHeight
          ? box.bottom + 6
          : box.top - tip.offsetHeight - 6) + 'px';
      ux.play(
        tip,
        [
          { opacity: 0, translate: '0 -3px' },
          { opacity: 1, translate: '0 0' },
        ],
        { duration: 130 },
      );
    }, 420);
  });
  document.addEventListener('pointerout', (event) => {
    if (target && !target.contains(event.relatedTarget)) hide();
  });
  for (const event of ['pointerdown', 'keydown', 'scroll', 'blur', 'resize'])
    window.addEventListener(event, hide, true);
})();
