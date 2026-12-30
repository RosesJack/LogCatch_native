// 应用内通知和对话框。只在操作发生时创建浮层，排队处理同时到达的导入与升级请求。
(() => {
  const en = api.initialTheme.language === 'en',
    t = (zh, english) => (en ? english : zh);
  const el = (tag, text, cls) => {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  };
  const tip = el('div', '', 'import-tip');
  tip.setAttribute('role', 'status');
  tip.hidden = true;
  document.body.append(tip);
  // 每个项目独立保存。被遮挡或排队的 Toast 重新显示时不会重复写入。
  const bell = el('button');
  bell.id = 'project-notices';
  bell.setAttribute('aria-haspopup', 'dialog');
  bell.innerHTML =
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 9a6 6 0 0 0-12 0c0 6-3 6-3 8h18c0-2-3-2-3-8M10 20a2.5 2.5 0 0 0 4 0"/></svg>';
  document.querySelector('.statusbar').append(bell);
  const title = t('项目通知', 'Project notifications');
  function unread(value) {
    bell.classList.toggle('unread', !!value);
    bell.dataset.tip = title + (value ? t(' · 有未读消息', ' · Unread') : '');
    bell.setAttribute('aria-label', bell.dataset.tip);
  }
  const notices = (op, data = {}) => api['project-notices']({ op, ...data });
  unread(false);
  notices('status')
    .then((state) => unread(state.unread))
    .catch(console.warn);
  api.onNoticesCleared(() => unread(false));
  function record(message, folder) {
    unread(true);
    notices('push', { folder, message: String(message).slice(0, 1500), time: Date.now() }).catch(
      console.warn,
    );
  }
  // Toast 和历史消息共享行内链接，路径只传给原生目录打开接口。
  function messageContent(host, message, folder) {
    host.textContent = message;
    if (!folder) return;
    const link = el('a', t('打开目录', 'Open folder'), 'export-link');
    link.href = '#';
    link.onclick = async (event) => {
      event.preventDefault();
      try {
        await api['open-export-folder']({ folder });
      } catch (error) {
        link.replaceWith(document.createTextNode(error.message));
      }
    };
    host.append(' ', link);
  }
  bell.setAttribute('aria-expanded', 'false');
  bell.onclick = async () => {
    const box = el('dialog', '', 'app-question import-report notice-center');
    const header = el('div', '', 'report-head'),
      clear = el('button', t('清空记录', 'Clear history')),
      close = el('button', '×');
    close.setAttribute('aria-label', t('关闭', 'Close'));
    const list = el('div', '', 'notice-history');
    const count = el('span', '', 'notice-count');
    count.hidden = true;
    header.append(el('strong', title), count, clear, close);
    box.setAttribute('aria-label', title);
    close.autofocus = true;
    box.append(
      header,
      el('small', t('仅保留当前项目最近 80 条通知', 'Last 80 notifications for this project')),
      list,
    );
    box.onclose = () => {
      bell.setAttribute('aria-expanded', 'false');
      box.remove();
      if (queuedTip) {
        const message = queuedTip;
        queuedTip = null;
        displayTip(message);
      }
    };
    box.onkeydown = (e) => e.stopPropagation();
    close.onclick = () => box.close();
    document.body.append(box);
    box.showModal();
    bell.setAttribute('aria-expanded', 'true');
    ux.play(
      box,
      [
        { opacity: 0, translate: '0 6px' },
        { opacity: 1, translate: '0 0' },
      ],
      { duration: 160 },
    );
    async function load(op) {
      clear.disabled = true;
      try {
        const { rows } = await notices(op);
        unread(false);
        list.replaceChildren();
        count.textContent = String(rows.length);
        count.hidden = !rows.length;
        if (!rows.length) {
          const empty = el('p', t('本项目暂无通知', 'No notifications yet'));
          empty.prepend(bell.firstElementChild.cloneNode(true));
          list.append(empty);
        }
        // 按本地日期归组，使用原始毫秒时间，不改变项目缓存或通知顺序。
        const locale = en ? 'en' : 'zh-CN';
        const date = new Intl.DateTimeFormat(locale, {
          year: 'numeric',
          month: 'short',
          day: 'numeric',
        });
        const time = new Intl.DateTimeFormat(locale, {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
          hourCycle: 'h23',
        });
        const today = date.format(Date.now());
        let lastDay;
        const fragment = document.createDocumentFragment();
        for (const row of rows.reverse()) {
          const day = date.format(row.time);
          if (day !== lastDay) {
            fragment.append(el('h3', day === today ? t('今天', 'Today') : day));
            lastDay = day;
          }
          const item = el('article');
          const content = el('div');
          messageContent(content, row.message, row.folder);
          item.append(el('time', time.format(row.time)), content);
          fragment.append(item);
        }
        list.append(fragment);
        clear.classList.remove('confirm-clear');
        clear.disabled = !rows.length;
        clear.textContent = t('清空记录', 'Clear history');
        clear.onclick = () => {
          clear.classList.add('confirm-clear');
          clear.textContent = t('确认清空', 'Confirm clear');
          clear.onclick = () => load('clear');
        };
      } catch (error) {
        list.textContent = error.message;
      }
    }
    await load('read');
  };
  let timer,
    queuedTip,
    sequence = 0,
    pendingTip;
  // 完全不可见时等窗口重新激活，再展示最新一条，避免在后台悄悄过期。
  function resumeTip() {
    if (pendingTip && !document.hidden) displayTip(pendingTip);
  }
  window.addEventListener('focus', resumeTip);
  document.addEventListener('visibilitychange', resumeTip);
  // 短提示只显示操作结果，项目消息可以保留完整来源。
  window.showLogTip = (message, folder, historyMessage = message) => {
    record(historyMessage, folder);
    return displayTip({ message, folder });
  };
  async function displayTip(payload) {
    const { message, folder } = typeof payload === 'string' ? { message: payload } : payload;
    if (document.querySelector('.app-question[open]')) {
      queuedTip = payload;
      return;
    }
    const ticket = ++sequence;
    pendingTip = null;
    const scale = devicePixelRatio;
    const areas = await api['toast-area']().catch(() => [
      [0, 0, innerWidth * scale, innerHeight * scale],
    ]);
    if (ticket !== sequence) return;
    clearTimeout(timer);
    tip.getAnimations().forEach((a) => a.cancel());
    messageContent(tip, message, folder);
    tip.style.pointerEvents = folder ? 'auto' : 'none';
    tip.hidden = false;
    tip.style.visibility = 'hidden';
    // 在底部完整可见时，给状态栏和提示入场动画留出高度。
    const footerTop = bell.closest('.statusbar').getBoundingClientRect().top;
    // 优先底部可容纳整条消息的区域，狭窄时允许折行。
    const visible = (areas || [])
      .map((r) => r.map((n) => n / scale))
      .filter((r) => r[2] >= 120 && r[3] >= 48)
      .sort((a, b) => b[1] + b[3] - a[1] - a[3] || b[2] - a[2]);
    for (const [x, y, w, h] of visible) {
      tip.style.maxWidth = Math.min(560, w - 16) + 'px';
      if (tip.offsetHeight + 8 > h) continue;
      tip.style.left = x + w / 2 + 'px';
      const bottom = Math.max(0, innerHeight - y - h);
      const inset = Math.max(12, innerHeight - footerTop - bottom + 10);
      tip.style.bottom = bottom + Math.min(inset, (h - tip.offsetHeight) / 2) + 'px';
      tip.style.visibility = 'visible';
      break;
    }
    if (tip.style.visibility === 'hidden') {
      tip.hidden = true;
      pendingTip = payload;
      return;
    }
    const frames = [
      { opacity: 0, translate: '0 8px' },
      { opacity: 1, translate: '0 0' },
    ];
    ux.play(tip, frames, { duration: 190, easing: 'ease-out' });
    timer = setTimeout(
      () => {
        const a = ux.play(tip, frames.slice().reverse(), { duration: 160 });
        if (a) a.addEventListener('finish', () => (tip.hidden = true));
        else tip.hidden = true;
      },
      folder ? 6500 : Math.min(6000, 2400 + message.length * 26),
    );
  }
  api.onImportNotice(window.showLogTip);
  // 状态栏只保留摘要。打开明细时再取索引统计，大目录每次仅绘制 80 行。
  const summary = el('button', '', 'import-summary');
  summary.id = 'import-summary';
  summary.hidden = true;
  summary.title = t('查看导入明细', 'View import details');
  summary.setAttribute('aria-haspopup', 'dialog');
  $('metrics').before(summary);
  let plan = {},
    current = 0,
    inactive = 0,
    ready = false;
  const num = (n) => n.toLocaleString();
  const loaded = () => t('已加载 ', 'Loaded ') + num(current);
  const skipped = () => plan.skipped?.length || 0;
  const failures = () => plan.failed?.length || 0;
  function updateSummary() {
    summary.hidden = !ready && !inactive && !skipped() && !failures();
    const label =
      [
        ready || inactive
          ? loaded() + (inactive ? ' / ' + num(current + inactive) : '') + t(' 个文件', ' files')
          : t('导入明细', 'Import details'),
        skipped() ? t('跳过 ', 'Skipped ') + num(skipped()) : '',
        failures() ? t('失败 ', 'Failed ') + num(failures()) : '',
      ]
        .filter(Boolean)
        .join(' · ') + '  ›';
    if (summary.textContent !== label) summary.textContent = label;
  }
  window.recordImportPlan = (state) => {
    plan = state;
    updateSummary();
  };
  window.updateImportSummary = (stats) => {
    const done = stats.fileMode && stats.filesComplete;
    if (ready && !stats.fileMode && !shellScan) plan = {};
    const idle = stats.inactiveCount || 0;
    if (inactive === idle && ready === done && current === (done ? stats.files.length : 0)) return;
    inactive = idle;
    ready = done;
    current = done ? stats.files.length : 0;
    updateSummary();
  };
  api.onImportFinished((result) => {
    plan.failed = result.failed;
    current = result.count;
    ready = result.ok;
    updateSummary();
    if (ready && plan.requested) {
      const title = plan.append
        ? t('追加完成 · 项目', 'Appended · Project ')
        : t('索引完成 · ', 'Indexed · ');
      window.showLogTip(
        title +
          summary.textContent.slice(0, -3) +
          (plan.duplicates
            ? t(' · 跳过重复文件 ', ' · Duplicates skipped ') + num(plan.duplicates)
            : '') +
          t('，点击底部文件数查看', '. Click the file count for details.'),
      );
    }
    plan.requested = 0;
  });
  summary.onclick = async () => {
    summary.disabled = true;
    try {
      const { counts, archives } = await api['import-details']();
      const box = el('dialog', '', 'app-question import-report');
      box.id = 'import-report';
      const heading = el('strong', t('导入明细', 'Import details'));
      const close = el('button', '×');
      close.setAttribute('aria-label', t('关闭', 'Close'));
      close.onclick = () => box.close();
      const header = el('div', '', 'report-head');
      header.append(heading, close);
      const tabs = el('div', '', 'report-tabs');
      const search = el('input');
      search.type = 'search';
      const bar = el('div', '', 'file-filter'),
        scope = el('select');
      scope.append(new Option(t('文件名', 'Name')), new Option(t('完整路径', 'Path')));
      scope.onchange = render;
      search.placeholder = t('搜索文件', 'Search files');
      const field = el('div', '', 'file-search-field');
      scope.setAttribute('aria-label', t('搜索范围', 'Search scope'));
      search.setAttribute('aria-label', search.placeholder);
      field.append(search);
      bar.append(scope, field);
      const flags = ['Aa', '.*', 'W'].map((icon, i) => {
        const b = el('button', icon);
        const glyph = $('all-find-' + ['case', 'regex', 'word'][i])
          .closest('label')
          .querySelector('span');
        if (glyph) b.replaceChildren(glyph.cloneNode(true));
        b.title = [
          t('区分大小写', 'Match case'),
          t('正则表达式', 'Regex'),
          t('全词匹配', 'Whole word'),
        ][i];
        b.ariaPressed = 'false';
        b.onclick = () => {
          b.ariaPressed = String(b.ariaPressed !== 'true');
          render();
        };
        b.setAttribute('aria-label', b.title);
        field.append(b);
        return b;
      });
      const list = el('div', '', 'report-list');
      const more = el('button');
      const expand = el('button',t('全部展开','Expand all'));
      const count = el('small');
      header.insertBefore(count,close);
      expand.className = "report-expand";
      let limit=0, first=0, repaint=0;
      const height=68;
      expand.onclick=()=>{limit=matches.length; paint()};
      list.onscroll=()=>{if(!repaint) repaint=requestAnimationFrame(()=>{repaint=0;paint()})};
      const rows = [Object.keys(counts), plan.skipped || [], plan.failed || []];
      const labels = [
        t('项目文件', 'Project files'),
        t('本次跳过', 'Skipped'),
        t('本次失败', 'Failed'),
      ];
      const display = (path) => {
        const match = path.match(/^(.*[\\/]archive-[\da-f-]+)[\\/](\d+)[\\/](.*)$/i);
        const origin = match && archives[match[1]];
        return origin ? origin.path + ' › ' + (origin.members[match[2]] || match[3]) : path;
      };
      let active = failures() ? 2 : skipped() ? 1 : 0,
        matches,
        shown;
      // 空值表示停用，0 则是已加载的空文件。只提交修改过的来源。
      const initial = new Set(rows[0].filter((path) => counts[path] === null));
      const removed = new Set(initial),
        changed = new Set();
      const hint = el(
        'small',
        t(
          '勾选要在窗口显示的文件，点击“重载”生效。取消勾选会保留列表记录和原文件，可随时勾回。支持拖选和 Shift 连选。双击已加载的文件可定位首行。',
          'Select files to show and click Reload. Unchecked files stay listed and on disk. Drag or Shift-click to select a range. Double-click a loaded file to jump to its first line.',
        ),
        'report-hint',
      );
      const controls = el('div', '', 'report-selection'),
        all = el('input'),
        caption = el('label'),
        status = el('span'),
        save = el('button', t('重载', 'Reload'));
      all.type = 'checkbox';
      all.id = 'report-select-all';
      caption.append(all, document.createTextNode(t('全选', 'Select all')));
      save.id = 'report-save';
      controls.append(caption, status, save);
      let anchor = -1,
        drag = null,
        frame = 0,
        selected = 0;
      function sync() {
        all.checked = matches.length > 0 && selected === matches.length;
        all.indeterminate = selected > 0 && selected < matches.length;
        all.disabled = !matches.length;
        status.textContent =
          t('已选 ', 'Selected ') +
          num(rows[0].length - removed.size) +
          ' / ' +
          num(rows[0].length);
        save.disabled = !changed.size;
      }
      function setRange(a, b, checked) {
        for (let i = Math.min(a, b); i <= Math.max(a, b); i++) {
          const path = matches[i];
          if (removed.has(path) !== checked) continue;
          if (checked) removed.delete(path);
          else removed.add(path);
          if (initial.has(path) === checked) changed.add(path);
          else changed.delete(path);
          selected += checked ? 1 : -1;
          const input = list.children[i-first]?.querySelector('input');
          if (input) input.checked = checked;
        }
        sync();
      }
      all.onchange = () => {
        anchor = -1;
        if (matches.length) setRange(0, matches.length - 1, all.checked);
      };
      save.onclick = async () => {
        save.disabled = true;
        const paths = [...changed].filter((path) => removed.has(path));
        const restore = [...changed].filter((path) => !removed.has(path));
        try {
          const options = { restore };
          let result = await detachProjectFiles(paths, options);
          if (result.missing) {
            const answer = await window.askLog(
              'missing-source',
              t(
                '以下源文件已不存在，是否从项目文件列表中删除这些记录？',
                'These source files no longer exist. Remove their entries from this project?',
              ) +
                '\n\n' +
                result.missing.map(display).join('\n'),
            );
            if (answer.value !== 'yes') {
              sync();
              return;
            }
            result = await detachProjectFiles(paths, { ...options, forget: result.missing });
            if (result.missing) {
              sync();
              return;
            }
          }
          box.close();
          window.showLogTip(
            result.listOnly
              ? t('已删除失效记录', 'Missing entries removed')
              : t('已更新文件选择', 'File selection updated'),
          );
        } catch (error) {
          sync();
          window.showLogTip(error.message);
        }
      };
      function endDrag() {
        cancelAnimationFrame(frame);
        frame = 0;
        drag = null;
      }
      // 仅拖选靠近边缘时逐帧滚动，跨过未显示部分时继续载入下一批。
      function extend() {
        frame = 0;
        if (!drag) return;
        const r = list.getBoundingClientRect(),
          y = drag.y;
        const step = y < r.top + 20 ? -12 : y > r.bottom - 20 ? 12 : 0;
        if (
          step > 0 &&
          limit < matches.length &&
          list.scrollTop + list.clientHeight >= list.scrollHeight - 24
        )
          page();
        if (step) list.scrollTop += step;
        const row = document
          .elementFromPoint(r.left + 25, Math.max(r.top + 2, Math.min(y, r.bottom - 2)))
          ?.closest('.report-row');
        if (row && list.contains(row)) {
          const index = Number(row.dataset.index);
          if (index !== drag.last) {
            setRange(drag.last, index, drag.checked);
            anchor = drag.last = index;
          }
        }
        if (step) frame = requestAnimationFrame(extend);
      }
      list.onpointerdown = (event) => {
        const row = event.target.closest('.report-row');
        if (active || !row || event.button !== 0 || !event.isPrimary) return;
        event.preventDefault();
        const index = Number(row.dataset.index),
          checked = removed.has(matches[index]);
        const range = event.shiftKey && anchor >= 0;
        const value = range ? !removed.has(matches[anchor]) : checked;
        setRange(range ? anchor : index, index, value);
        if (!range) anchor = index;
        // 行本身接收双击，拖选事件仍冒泡到列表。复选框只负责选择。
        const capture = event.target.closest('input') ? list : row;
        capture.setPointerCapture(event.pointerId);
        drag = { last: index, checked: value, y: event.clientY };
      };
      list.onpointermove = (event) => {
        if (!drag) return;
        drag.y = event.clientY;
        if (!frame) frame = requestAnimationFrame(extend);
      };
      list.onlostpointercapture = endDrag;
      list.onpointercancel = endDrag;
      list.onpointerup = () => {
        if (frame) {
          cancelAnimationFrame(frame);
          extend();
        }
        endDrag();
      };
      function page() {
        limit=Math.min(limit+80,matches.length);
        paint();
      }
      function paint(){
        if(!matches.length){more.hidden=expand.hidden=true; return}
        const start=Math.max(0,Math.floor(list.scrollTop/height)-10);
        const until=Math.min(start+36,limit);
        if(first===start && shown===until && Number(list.dataset.limit)===limit && list.childElementCount) return;
        list.dataset.limit=limit;
        shown=first=start;
        const fragment = document.createDocumentFragment();
        for (; shown < until; shown++) {
          const path = matches[shown],
            full = display(path);
          const item = el('div', '', 'report-row');
          item.title=full;
          if(shown===first) item.style.marginTop=first*height+'px';
          if(shown===until-1) item.style.marginBottom=(limit-until)*height+'px';
          item.append(
            el('span', full.split(' › ').pop().split(/[\\/]/).pop()),
            el(
              'span',
              active
                ? labels[active]
                : initial.has(path)
                  ? t('未加载', 'Not loaded')
                  : num(counts[path]) + t(' 行', ' lines'),
            ),
            el('small', full),
          );
          if (!active) {
            const index = shown,
              check = el('input');
            check.type = 'checkbox';
            check.checked = !removed.has(path);
            check.setAttribute('aria-label', full);
            check.onclick = (event) => {
              if (event.detail) {
                event.preventDefault();
                return;
              }
              setRange(index, index, check.checked);
              anchor = index;
            };
            // 勾选只影响下一次重载。定位依据当前索引，未加载或空文件没有首行。
            item.ondblclick = (event) => {
              if (event.shiftKey || event.target === check || !counts[path]) return;
              box.close();
              action(() => locateLine({ sourcePath: path }));
            };
            item.dataset.index = index;
            item.prepend(check);
          }
          fragment.append(item);
        }
        list.replaceChildren(fragment);
        more.hidden = expand.hidden = limit >= matches.length;
        more.textContent = t('显示更多', 'Show more') + '  ' + limit + ' / ' + matches.length;
      }
      function render() {
        [...tabs.children].slice(0, labels.length).forEach((tab, i) =>
          tab.setAttribute('aria-pressed', String(active === i)),
        );
        const key = search.value.trim();
        const [sensitive, regex, whole] = flags.map((b) => b.ariaPressed === 'true');
        let pattern;
        try {
          const source = regex ? key : key.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&');
          pattern = new RegExp(
            whole ? '(?<![\\p{L}\\p{N}_])(?:' + source + ')(?![\\p{L}\\p{N}_])' : source,
            sensitive ? 'u' : 'iu',
          );
          search.setCustomValidity('');
        } catch {
          search.setCustomValidity(t('正则表达式无效', 'Invalid regular expression'));
          search.reportValidity();
        }
        matches = !key
          ? rows[active]
          : !pattern
            ? []
            : rows[active].filter((path) => {
                const full = display(path);
                return pattern.test(
                  scope.selectedIndex
                    ? full
                    : full
                        .split(/[\\\/›]/)
                        .pop()
                        .trim(),
                );
              });
        endDrag();
        hint.hidden = active !== 0;
        anchor = -1;
        controls.hidden = active !== 0;
        selected = matches.length;
        if (!active) {
          for (const path of matches) if (removed.has(path)) selected--;
          caption.lastChild.textContent = key
            ? t('全选搜索结果', 'Select matches')
            : t('全选', 'Select all');
          sync();
        }
        shown=first=limit=0;
        count.textContent=t('匹配 ','Matches ')+num(matches.length)+' / '+num(rows[active].length);
        list.replaceChildren();
        list.scrollTop = 0;
        if (!matches.length) list.append(el('p', t('没有符合条件的文件', 'No matching files')));
        page();
      }
      labels.forEach((label, i) => {
        const tab = el('button', label + ' ' + num(rows[i].length));
        tab.onclick = () => {
          active = i;
          render();
        };
        tabs.append(tab);
      });
      more.onclick = () => {
        const next = list.scrollHeight;
        page();
        list.scrollTop = next;
      };
      // 文件搜索独立保存近期确认的关键词，不为每个按键写入历史。
      const keyStore = 'file-search-recent',
        menu = el('div', '', 'file-recent');
      field.append(menu);
      menu.hidden = true;
      let cleared = null,
        recent = [],
        cursor = -1,
        options = [];
      try {
        const saved = JSON.parse(localStorage.getItem(keyStore));
        if (Array.isArray(saved))
          recent = saved.filter((v) => typeof v === 'string' && v.length <= 256).slice(0, 20);
      } catch {}
      function remember() {
        const value = search.value.trim();
        if (!value || value === cleared || value.length > 256 || !search.validity.valid) return;
        recent = [value, ...recent.filter((v) => v !== value)].slice(0, 20);
        try {
          localStorage.setItem(keyStore, JSON.stringify(recent));
        } catch {}
      }
      function suggest() {
        menu.replaceChildren();
        cursor = -1;
        const key = search.value.trim().toLowerCase();
        const values = new Set(
          recent.filter((v) => v.toLowerCase().includes(key)).slice(0, key ? 4 : 10),
        );
        if (key && flags[1].ariaPressed !== 'true') {
          for (const path of matches.slice(0, 40)) {
            const full = display(path);
            values.add(
              scope.selectedIndex
                ? full
                : full
                    .split(/[\\\/›]/)
                    .pop()
                    .trim(),
            );
            if (values.size >= 10) break;
          }
        }
        options = [...values].map((value) => {
          const item = el('button', value);
          item.onclick = () => {
            search.value = value;
            render();
            remember();
            search.focus();
            menu.hidden = true;
          };
          menu.append(item);
          return item;
        });
        if (recent.length) {
          const clear = el('button', t('清空文件搜索历史', 'Clear file search history'));
          clear.onclick = () => {
            recent = [];
            cleared = search.value.trim();
            try {
              localStorage.removeItem(keyStore);
            } catch {}
            menu.hidden = true;
          };
          menu.append(clear);
        }
        menu.hidden = !menu.childElementCount;
      }
      menu.onmousedown = (e) => e.preventDefault();
      search.oninput = () => {
        cleared = null;
        render();
        suggest();
      };
      search.onclick = suggest;
      search.onblur = () => {
        remember();
        menu.hidden = true;
      };
      search.onkeydown = (e) => {
        if (e.isComposing) return;
        if (e.key === 'Enter') {
          e.preventDefault();
          if (!menu.hidden && cursor >= 0) options[cursor].click();
          else {
            remember();
            menu.hidden = true;
          }
        } else if (e.key === 'Escape' && !menu.hidden) {
          e.preventDefault();
          e.stopPropagation();
          menu.hidden = true;
        } else if (['ArrowUp', 'ArrowDown'].includes(e.key)) {
          if (menu.hidden) suggest();
          if (!options.length) return;
          e.preventDefault();
          options[cursor]?.classList.remove('current');
          cursor =
            (cursor + (e.key === 'ArrowUp' ? (cursor < 0 ? 0 : -1) : 1) + options.length) %
            options.length;
          options[cursor].classList.add('current');
          options[cursor].scrollIntoView({ block: 'nearest' });
        }
      };
      box.append(header);
      if (plan.importPlan) {
        const totals = [t('本次扫描 ', 'Scanned ') + num(plan.found) + t(' 项', ' entries')];
        if (plan.duplicates)
          totals.push(t('跳过重复文件 ', 'Duplicates skipped ') + num(plan.duplicates));
        if (plan.unpacked) totals.push(t('其中包内文件 ', 'In archives ') + num(plan.unpacked));
        if (plan.append)
          totals.push(
            t(
              '已加载数包含原有文件，重复路径只计一次',
              'Project count includes existing files, counting each path once',
            ),
          );
        box.append(el('p', totals.join(' · ')));
      }
      tabs.append(expand);
      box.append(tabs, bar, hint, controls, list, more);
      box.onclose = () => {
        endDrag();
        cancelAnimationFrame(repaint);
        box.remove();
      };
      document.body.append(box);
      render();
      box.showModal();
      search.focus();
      ux.play(
        box,
        [
          { opacity: 0, translate: '0 6px' },
          { opacity: 1, translate: '0 0' },
        ],
        { duration: 160 },
      );
    } catch (error) {
      window.showLogTip(error.message);
    } finally {
      summary.disabled = false;
    }
  };

  // 使用现有主题对话框，长路径清单仅在加载完成后展示一次。
  api.onImportFailures((paths) => {
    const failed = [...new Set(paths)];
    record(
      t('文件打开失败，已跳过 ', 'Could not open files: ') +
        failed.length +
        '\n' +
        failed.slice(0, 10).join('\n'),
    );
    plan.failed = failed;
    updateSummary();
    window.askLog(
      'import-failures',
      t(
        '以下 ' + failed.length + ' 个文件无法打开，已跳过：',
        failed.length + ' files could not be opened and were skipped:',
      ) +
        '\n\n' +
        failed.join('\n'),
    );
  });
  function options(kind, details) {
    const append = t('追加', 'Append'),
      replace = t('覆盖', 'Replace');
    switch (kind) {
      case 'import-failures':
        return [t('文件打开失败', 'Files skipped'), details, []];
      case 'missing-source':
        return [
          t('源文件已不存在', 'Source file missing'),
          details,
          [['yes', t('从列表删除', 'Remove from list')]],
        ];
      case 'detach-source':
        return [
          t('取消勾选此文件？', 'Uncheck this file?'),
          details,
          [['yes', t('取消勾选并重载', 'Uncheck and reload')]],
        ];
      case 'delete-favorites':
        return [
          t('删除选中收藏？', 'Delete selected favorites?'),
          details,
          [['yes', t('删除', 'Delete')]],
        ];
      case 'delete-notes':
        return [
          t('删除选中标注？', 'Delete selected annotations?'),
          details,
          [['yes', t('删除', 'Delete')]],
        ];
      case 'nonLogPolicy':
        return [
          t('是否加载疑似非日志文件？', 'Include unrecognized files?'),
          details,
          [
            ['skip', t('跳过', 'Skip')],
            ['include', t('一并加载', 'Include')],
          ],
          true,
        ];
      case 'replace-live':
        return [
          t('在哪里打开本地日志？', 'Where should local logs open?'),
          t(
            '新建项目会保留当前采集记录。覆盖将停止采集，先清空本项目的日志、标注和筛选条件，再加载本地日志。即使导入失败也无法恢复。',
            'A new project keeps this window and its captured logs. Replacing stops capture and permanently clears logs, annotations and filters before loading, even if the import fails.',
          ),
          [
            ['new', t('新建项目', 'New project')],
            ['current', t('覆盖并打开', 'Replace and open')],
          ],
        ];
      case 'importPolicy':
        return [
          t('当前项目已有日志', 'This project has logs'),
          details,
          [
            ['new', t('新建项目', 'New project')],
            ['append', t('追加到当前项目', 'Append here')],
            ['replace', t('覆盖并打开', 'Replace and open')],
          ],
          false,
        ];
      case 'search-start':
        return [
          t('开始实时采集？', 'Start capture?'),
          details,
          [['yes', t('开始采集', 'Start')]],
          true,
        ];
      case 'capture':
        return [
          t('在哪里开始实时采集？', 'Where should capture start?'),
          t(
            '新建项目会保留当前窗口。选择当前项目将覆盖本窗口的本地日志视图，磁盘上的源文件不会被删除。',
            'A new project keeps this window intact. Capturing here replaces the local log view. Original files stay on disk.',
          ),
          [
            ['new', t('新建项目', 'New project')],
            ['current', t('覆盖并采集', 'Replace and start')],
          ],
        ];
      case 'favorites':
        return [
          t('导入收藏', 'Import favorites'),
          t(
            '追加时按关键词去重，保留已有的颜色和匹配设置。覆盖会替换整个收藏库。',
            'Append keeps existing keywords, colors and matching options. Replace overwrites your entire collection.',
          ),
          [
            ['append', append],
            ['replace', replace],
          ],
        ];
      case 'immersive-intro':
        return [L('immersiveIntroTitle'), L('immersiveIntroBody'), []];
      case 'update':
        return [
          t('更新 LogCatch', 'Update LogCatch'),
          details,
          [['yes', t('继续升级', 'Continue')]],
        ];
      case 'project':
        return [t('新建项目', 'New project'), details, [['yes', t('新建', 'Create')]]];
      default:
        return [t('确认清理日志', 'Clear logs?'), details, [['yes', t('确认清理', 'Clear logs')]]];
    }
  }
  function question(kind, details) {
    return new Promise((resolve) => {
      const [title, body, buttons, remember] = options(kind, details);
      const box = el('dialog', '', 'app-question');
      box.dataset.kind = kind;
      box.setAttribute('aria-label', title);
      box.append(el('strong', title), el('p', body));
      const check = el('input');
      check.type = 'checkbox';
      if (remember) {
        const label = el('label');
        label.append(
          check,
          t('不再提醒', kind === 'search-start' ? "Don't ask again" : 'Remember my choice'),
        );
        box.append(label);
      }
      const actions = el('div', '', 'question-actions');
      const cancel = el(
        'button',
        ['import-failures', 'immersive-intro'].includes(kind)
          ? t('知道了', 'OK')
          : t('取消', 'Cancel'),
      );
      cancel.onclick = () => box.close();
      actions.append(cancel);
      for (const [value, name] of buttons.slice().reverse()) {
        const b = el('button', name);
        b.dataset.value = value;
        b.className =
          ['current', 'replace'].includes(value) ||
          kind === 'clear' ||
          kind === 'delete-notes' ||
          kind === 'delete-favorites'
            ? 'danger'
            : value === buttons[0][0]
              ? 'primary'
              : '';
        b.onclick = () => box.close(value);
        actions.append(b);
      }
      box.append(actions);
      box.onclose = () => {
        const value = box.returnValue;
        box.remove();
        if (queuedTip) {
          const text = queuedTip;
          queuedTip = null;
          displayTip(text);
        }
        resolve({ value, remember: (!!value || kind === 'search-start') && check.checked });
      };
      box.onkeydown = (e) => e.stopPropagation();
      document.body.append(box);
      box.showModal();
      ux.play(box, [
        { opacity: 0, translate: '0 6px' },
        { opacity: 1, translate: '0 0' },
      ]);
      (kind === 'favorites' ? actions.lastChild : cancel).focus();
    });
  }
  let pending = Promise.resolve();
  window.askLog = (kind, details) => (pending = pending.then(() => question(kind, details)));
  api.onQuestion(async ({ token, kind, details }) => {
    const answer = await window.askLog(kind, details);
    if (kind === 'clear' && answer.value === 'yes')
      finishRangeWait = ux.beginWait(L('clearingLogs'));
    await api.answer({ token, ...answer });
  });
  // 新项目只允许采集重新枚举到的同一设备，避免设备拔出后误选其它设备。
  const target = api.initialTheme.capture;
  if (target?.kind)
    action(async () => {
      if (target.kind === 'demo') return beginCapture({ kind: 'demo' });
      await refresh(true);
      const index = devices.findIndex((d) => d.kind === target.kind && d.id === target.id);
      if (index < 0) return window.showLogTip(L('text0333'));
      $('devices').value = String(index);
      await beginCapture(devices[index]);
    });
})();

// 聚光引导不切换实际布局，也不写入用户的分屏偏好。隐藏的按钮自动退回到可见容器。
(() => {
  const en = api.initialTheme.language === 'en',
    t = (zh, english) => (en ? english : zh);
  const catalogue = [
    [
      '#all-panel .panel-head|#hit-switch-view|.panels',
      '全部日志 · 看上下文',
      'All logs · Read the context',
      '这里保留原始顺序，便于查看异常发生前后。窗口为空时，点击三角图标采集实时日志，或点击文件夹图标打开文件或文件夹。',
      'Read events before and after an issue. When empty, click the triangle to capture live logs or the folder to open files or a folder.',
    ],
    [
      '#hit-panel .panel-head|#all-switch-view|.panels',
      '命中窗口 · 看结果',
      'Matches · Review results',
      '这里只显示满足整组条件的行。Alt + 单击命中行可展开前后各最多 1000 行原文。按 Esc 收起，点行号跳回全部日志。',
      'Only rows matching the full filter appear here. Alt-click a match to preview up to 1,000 lines on either side. Esc closes the preview. Click a line number to open All logs.',
    ],
    [
      '#all-switch-view|#hit-switch-view|.header-reading',
      '两个窗口，随时切换',
      'Switch between views',
      '点击交替按钮或按默认快捷键 Alt+Q，在全部日志和命中窗口间切换。分屏时会交换两边的位置。',
      'Use the swap button or the default Alt+Q shortcut to switch views. In split mode it swaps the panels.',
    ],
    [
      '#reading-layout|.header-reading|#toolbar-more',
      '并排对照',
      'Compare side by side',
      '分屏菜单可选择单窗口或分屏，拖动分隔条调整比例。全屏或收起工具栏可以留出更多阅读空间。',
      'Pick one or both views, drag the divider to resize, or enter fullscreen for more space.',
    ],
    [
      '#toolbar-open|#toolbar-more',
      '打开文件与文件夹',
      'Open files and folders',
      '可多选文件、递归打开文件夹或拖入文件。打开最近项目可进入项目管理。可新建项目或覆盖当前窗口，查看本地日志时还可按时间追加。',
      'Open files, folders or recent projects. Start a new project or replace the current view. Local logs also support appending in time order.',
    ],
    [
      '#devices|#device-toggle|#toolbar-more',
      '连接设备',
      'Connect a device',
      '点击左侧设备图标可展开或收起设备栏，收起不影响采集。选择设备后开始采集，进程过滤最多选 10 个。暂停只冻结显示，停止才会结束采集。',
      'Use the device icon to show or hide controls without stopping capture. Select a device and filter up to 10 processes. Pause freezes the view. Stop ends capture.',
    ],
    [
      '.search-capsule|#keyword',
      '搜索与组合条件',
      'Build a filter',
      '输入时会提示收藏和历史关键词。用 ↑ ↓ 选择，Enter 回填，再按 Enter 提交。输入框的 × 只清空草稿。用 OR 匹配任一项，用 AND 要求同时满足。',
      'Use ↑ and ↓ to choose a favorite or recent term. Enter fills it in. Press Enter again to search. × clears only the draft. OR matches either rule and AND requires both.',
    ],
    [
      '#field-filter|#toolbar-more',
      '时钟 · 按时间筛选',
      'Clock · Filter by time',
      '点击时钟设置起止时间，精确到秒，可跨午夜。时间范围与其他条件同时生效。点击时间标签暂停或恢复，右键修改。',
      'Use the clock to set a time range down to the second, including across midnight. It applies alongside other filters. Click the time chip to pause or resume it, or right-click to edit.',
    ],
    [
      '#rules .chip|.search-capsule|#keyword',
      '右键条件 · 单独调整匹配方式',
      'Right-click a filter rule',
      '右键已添加的条件，展开「应用匹配选项」，可一次勾选多项。点菜单外保存，按 Esc 取消。还可以切换包含或排除、暂时禁用、修改关键词和颜色。',
      'Right-click a rule and open Apply match options. Select multiple options, then click outside to save or press Esc to cancel. You can also exclude, disable, edit or recolor this rule.',
      'rule',
    ],
    [
      '#all-body|#hit-body|.panels',
      '右键日志 · 从选中文字开始搜索',
      'Right-click a log line',
      '在全部日志或命中窗口中，选中单行内的文字后右键，可选颜色追加 AND / OR 条件。右键日志行还可复制、标注。本地文件可切换文件名显示方式，实时日志可清理当前窗口的记录。',
      'Select text within one line in either view and right-click to append a colored AND / OR rule. You can also copy or annotate a line, change file name display for local logs, or clear the current view for live logs.',
      'log',
    ],
    [
      '#all-find-toggle|#hit-find-toggle|.panels',
      '窗口内查找与定位',
      'Find and navigate',
      'Ctrl+F 只在当前窗口查找，Enter 向下，Shift+Enter 向上。用跳转到行按钮输入原始行号。命中数旁的时钟可回看最近的搜索结果。',
      'Ctrl+F searches the current view. Enter moves forward and Shift+Enter moves back. Use Go to line for an original line number. The clock beside the match count opens result history.',
    ],
    [
      '#all-last|#hit-last|.panels',
      '跟随、标注与导出',
      'Follow, annotate and export',
      '快速上滑会暂停跟随，点 » 回到底部，长按可固定跟随。右键日志可查看 JSON 或添加标注，从右侧箭头展开标注列表。导出支持时间范围和分卷。',
      'Scroll up quickly to pause following. Click » to resume or hold to pin. Right-click for JSON or annotations. The right edge arrow opens your notes. Export by time range or split files.',
    ],
    [
      '#favorites-toggle|#toolbar-more',
      '保存常用条件',
      'Save favorites',
      '「新增」从空白开始，「收藏当前」带入当前条件。用「新建分组」分类。直接使用会替换条件，追加会保留原条件。勾选带描述的收藏可一键标注。',
      'Add starts with an empty form. Save current copies your rules. Use New group to organize them. Use now replaces filters and Append keeps them. Select favorites with notes to annotate matches.',
    ],
    [
      '#toolbar-more',
      '项目与偏好设置',
      'Projects and preferences',
      '在更多菜单管理项目或重看引导。打开「语言和偏好设置」，在常规调整搜索方式，在实时采集设置容量，在文件与存储修改路径，在设备工具配置 ADB 和 HDC。',
      'Use More to manage projects or replay this tour. Under Language and preferences, choose General for search, Live capture for limits, Files and storage for paths, or Device tools for ADB and HDC.',
    ],
    [
      '#keyword-counts|#toolbar-more',
      '看懂每个关键词的计数',
      'Count matches per keyword',
      '开启柱状图后，每个数字表示这条关键词独立匹配的行数。多个关键词可能命中同一行。Alt + 单击条件可临时独看，再次操作恢复组合。',
      'Enable the bar chart to count lines for each keyword independently. One line can match multiple keywords. Alt-click a rule to isolate it and repeat to restore the combination.',
    ],
    [
      '#project-notices',
      '项目通知',
      'Project notifications',
      '红点表示有未读消息。点击铃铛可按日期查看当前项目最近 80 条通知。错过导出提示时，可从对应记录打开目录。',
      'A red dot means unread activity. The bell shows the last 80 notifications for this project by date. Open an export folder here after the toast disappears.',
    ],
    [
      '#reading-focus',
      '收起或展开工具栏',
      'Hide or show the toolbar',
      '点击底部箭头收起工具栏，给日志留出更多空间。再次点击即可展开。',
      'Click the arrow at the bottom to hide the toolbar for more reading space. Click again to restore it.',
    ],
  ];
  // 只在打开引导时读取布局。同一行从左到右，切换分屏方向后重新进入也按实际位置排列。
  function targetFor(step) {
    return (
      step[0]
        .split('|')
        .map((selector) => document.querySelector(selector))
        .find(
          (node) => node?.getClientRects().length && node.offsetWidth && !node.closest('[inert]'),
        ) || $('reading-focus')
    );
  }
  function orderedSteps() {
    const items = catalogue
      .map((step) => {
        const rect = targetFor(step).getBoundingClientRect();
        return { step, x: rect.left, y: rect.top };
      })
      .sort((a, b) => a.y - b.y);
    const result = [];
    while (items.length) {
      const top = items[0].y;
      const row = [];
      while (items.length && items[0].y < top + 16) row.push(items.shift());
      result.push(...row.sort((a, b) => a.x - b.x).map((item) => item.step));
    }
    return result;
  }
  // 用示例而非切换工作区，避免在首次索引期间重排两个真实日志列表。
  const key = 'logcatch-tour-seen';
  function start() {
    if (document.querySelector('.tour-shade')) return;
    const steps = orderedSteps();
    const shade = document.createElement('div');
    shade.className = 'tour-shade';
    shade.innerHTML =
      '<div class="tour-focus"></div><section role="dialog" aria-modal="true" aria-live="polite" class="tour-card"><small></small><strong></strong><p></p><div class="question-actions"><button></button><button></button><button class="primary"></button></div></section>';
    document.body.append(shade);
    const [focus, card] = shade.children,
      [skip, back, next] = card.querySelectorAll('button');
    const example = document.createElement('div');
    example.className = 'tour-example';
    example.innerHTML =
      '<div><b></b><code>41  I  connect</code><code>42  E  timeout</code><code>43  I  retry</code></div><span>⇄</span><div><b></b><code>42  E  timeout</code></div>';
    example.querySelector('span').innerHTML = switchViewIcon;
    example.querySelector('b').textContent = t('全部日志', 'All logs');
    example.querySelectorAll('b')[1].textContent = t('命中 · timeout', 'Matches · timeout');
    card.querySelector('strong').after(example);
    // 只在引导中展示静态示例，不触发真实菜单、改变搜索条件或写入日志。
    const preview = document.createElement('div');
    preview.className = 'tour-context';
    example.after(preview);
    function showContext(kind) {
      preview.hidden = !kind;
      if (!kind) return;
      preview.dataset.kind = kind;
      const rule = kind === 'rule';
      const sample = document.createElement('div');
      const keyword = document.createElement('mark');
      keyword.textContent = 'timeout';
      sample.append(rule ? 'OR  ' : '42  E  Network: ', keyword);
      const menu = document.createElement('div');
      const lines = rule
        ? [
            t('应用匹配选项', 'Apply match options') + '  ›',
            L('text0418'),
            L('text0420'),
            L('text0421'),
            L('text0422'),
          ]
        : [L('text0349'), L('text0496') + '  ›', L('text0497') + '  ›', L('text0277')];
      const detail = document.createElement('div');
      for (const label of lines) {
        const row = document.createElement('span');
        row.textContent = label;
        menu.append(row);
      }
      if (rule) {
        for (const [key, label] of ruleOptions) {
          const option = document.createElement('span');
          option.textContent = (key === 'regex' ? '○ ' : '✓ ') + L(label);
          detail.append(option);
        }
      } else {
        for (const color of ['#fbbf24', '#38bdf8', '#a78bfa', '#f97316', '#22c55e', '#e879f9']) {
          const swatch = document.createElement('i');
          swatch.style.background = color;
          detail.append(swatch);
        }
      }
      preview.replaceChildren(sample, menu, detail);
    }
    let i = 0;
    skip.textContent = t('跳过', 'Skip');
    back.textContent = t('上一步', 'Back');
    function place() {
      const target = targetFor(steps[i]);
      const r = target.getBoundingClientRect();
      Object.assign(focus.style, {
        top: r.top - 4 + 'px',
        left: r.left - 4 + 'px',
        width: r.width + 8 + 'px',
        height: r.height + 8 + 'px',
      });
      // 遮罩严格限制在窗口内，避免超大阴影表面。
      const x = r.left - 4 + 'px',
        y = r.top - 4 + 'px',
        right = r.right + 4 + 'px',
        bottom = r.bottom + 4 + 'px';
      shade.style.setProperty(
        '--cutout',
        'polygon(evenodd,0 0,100% 0,100% 100%,0 100%,0 0,' +
          [x + ' ' + y, right + ' ' + y, right + ' ' + bottom, x + ' ' + bottom, x + ' ' + y].join(
            ',',
          ) +
          ')',
      );
      const h = card.offsetHeight,
        w = card.offsetWidth;
      const cardTop =
        r.bottom + h + 24 < innerHeight
          ? r.bottom + 14
          : r.top > h + 24
            ? r.top - h - 14
            : (innerHeight - h) / 2;
      card.style.top = Math.max(6, cardTop) + 'px';
      card.style.left =
        Math.max(8, Math.min(innerWidth - w - 8, r.left + (r.width - w) / 2)) + 'px';
    }
    function render() {
      const [, zh, eng, desc, detail, context] = steps[i];
      showContext(context);
      // 两个窗口的示意图跟随内容，不能依赖排序后的页码。
      const sample = catalogue.indexOf(steps[i]);
      example.hidden = sample > 2;
      example.dataset.step = sample;
      card.querySelector('small').textContent = 'LogCatch   ·   ' + (i + 1) + ' / ' + steps.length;
      card.querySelector('strong').textContent = t(zh, eng);
      card.querySelector('p').textContent = t(desc, detail);
      back.hidden = i === 0;
      next.textContent = i === steps.length - 1 ? t('完成', 'Finish') : t('下一步', 'Next');
      place();
      next.focus({ preventScroll: true });
      ux.play(card, [
        { opacity: 0, translate: '0 5px' },
        { opacity: 1, translate: '0 0' },
      ]);
    }
    function end() {
      localStorage.setItem(key, '1');
      removeEventListener('resize', place);
      removeEventListener('keydown', keys, true);
      shade.remove();
    }
    function keys(e) {
      if (document.querySelector('dialog[open]')) return;
      e.stopImmediatePropagation();
      if (e.key === 'Escape') end();
      if (e.key === 'ArrowRight') next.click();
      if (e.key === 'ArrowLeft' && i) back.click();
      if (e.key === 'Tab') {
        e.preventDefault();
        const list = [skip, back, next].filter((b) => !b.hidden);
        list[
          (list.indexOf(document.activeElement) + (e.shiftKey ? -1 : 1) + list.length) % list.length
        ].focus();
      }
    }
    addEventListener('keydown', keys, true);
    addEventListener('resize', place);
    skip.onclick = end;
    back.onclick = () => {
      i--;
      render();
    };
    next.onclick = () => (++i === steps.length ? end() : render());
    render();
  }
  const button = document.createElement('button');
  button.id = 'tour-open';
  button.textContent = t('使用引导', 'Product tour');
  $('preferences-open').after(button);
  button.onclick = () => {
    ux.close(button.closest('.compact-menu'));
    start();
  };
  if (!localStorage.getItem(key) && !api.initialTheme.capture?.kind)
    Promise.resolve(window.initialLayoutReady).then(start);
})();
