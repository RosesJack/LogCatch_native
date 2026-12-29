// 当前项目窗口的结果回看。只在查询完成后封存索引，实时追加不会反复生成历史。
(() => {
  const en = document.documentElement.lang === 'en',
    t = (a, b) => (en ? b : a);
  const hit = $('hit-body'),
    follow = $('hit-follow'),
    view = views.hit;
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }
  function btn(label, title, run, cls = '') {
    const n = el('button', cls, label);
    n.type = 'button';
    n.title = title;
    n.setAttribute('aria-label', title);
    n.onclick = (e) => {
      e.stopPropagation();
      run(e);
    };
    return n;
  }
  const call = (op, data = {}) => api['result-history']({ op, ...data });
  const title = t('结果历史', 'Result history');
  const clock = btn('', title, () => showMenu(), 'result-clock');
  clock.id = 'result-history';
  clock.innerHTML =
    '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 4v5h5M3.5 9a9 9 0 1 1 .5 7M12 7v5l3 2"/></svg>';
  $('hit-count').after(clock);
  const menu = el('section', 'result-menu');
  menu.popover = 'auto';
  const head = el('div', 'result-head'),
    search = el('input', 'result-search'),
    list = el('div', 'result-list');
  search.placeholder = t('搜索条件或名称', 'Search filters or names');
  search.type = 'search';
  head.append(
    el('strong', '', title),
    btn(
      t('保存此刻', 'Save now'),
      t('记录此刻的命中结果', 'Snapshot current matches'),
      () =>
        action(async () => {
          await save(capture());
          draw();
        }),
      'save-result',
    ),
    btn('×', t('关闭', 'Close'), () => menu.hidePopover()),
  );
  menu.append(
    head,
    search,
    list,
    el(
      'small',
      '',
      t(
        '当前窗口最多 20 次 · 索引超过 64 MiB 时优先保留最新结果 · 重载后重置',
        'Up to 20 in this window · Newest kept above 64 MiB · Resets on reload',
      ),
    ),
  );
  document.body.append(menu);
  const back = btn(
    '',
    t('返回当前搜索', 'Return to current search'),
    () => action(() => select(null)),
    'review-back',
  );
  clock.after(back);
  back.hidden = true;
  let records = [],
    pending = null,
    active = null,
    home = null,
    epoch = 0,
    busy = false,
    restoreAt = null;
  const time = (r) =>
    new Date(r.time).toLocaleTimeString(en ? 'en-GB' : 'zh-CN', { hour12: false });
  function capture() {
    return structuredClone({
      rules,
      dimensions,
      selectedPids,
      disabledPids,
      processNames,
      pausedLevel,
      sources: [...sourceFilters],
      mode: $('mode').value,
      soloIndex: rules.indexOf(soloRule),
      countKeywords,
      level: $('query-level').value,
      keyword: $('keyword').value,
      sensitive: $('sensitive').checked,
      regex: $('query-regex').checked,
      word: $('query-word').checked,
      summary: filterSummary(),
      committedSummary,
      dirtyRules,
      appliedRules,
      appliedSensitive,
    });
  }
  function restore(data) {
    const x = structuredClone(data);
    ({
      rules,
      dimensions,
      selectedPids,
      disabledPids,
      processNames,
      pausedLevel,
      committedSummary,
      dirtyRules,
      appliedRules,
      appliedSensitive,
    } = x);
    sourceFilters.clear();
    for (const [p, v] of x.sources) sourceFilters.set(p, v);
    $('keyword').value = x.keyword;
    $('mode').value = x.mode;
    soloRule = rules[x.soloIndex] || null;
    countKeywords = !!x.countKeywords;
    window.syncKeywordCounts?.();
    $('query-level').value = x.level;
    $('sensitive').checked = x.sensitive;
    $('query-regex').checked = x.regex;
    $('query-word').checked = x.word;
    renderRules();
  }
  function position() {
    return {
      page: view.data?.page || 1,
      top: hit.scrollTop,
      left: hit.scrollLeft,
      follow: follow.checked,
      pin: view.pinned,
      context: gap && { id: gap.id, y: gap.scroller.scrollTop, x: gap.scroller.scrollLeft },
    };
  }
  async function save(data) {
    const generation = epoch;
    if (active || soloRule || dirtyRules || querySubmitting) return;
    const entry = await call('save', { revision });
    if (!entry || generation !== epoch) return;
    records = records.filter((r) => r.key >= entry.first);
    records.unshift({ ...entry, data, time: Date.now(), pos: position() });
    clock.classList.add('has-records');
  }
  function draw() {
    list.replaceChildren();
    const q = search.value.trim().toLowerCase();
    const rows = records.filter((r) =>
      ((r.title || '') + ' ' + r.data.summary).toLowerCase().includes(q),
    );
    if (!rows.length)
      list.append(
        el(
          'div',
          'result-empty',
          q
            ? t('没有匹配记录', 'No matches')
            : t('完成搜索后，结果会自动保存在这里', 'Completed searches appear here'),
        ),
      );
    for (const r of rows) {
      const card = el('div', 'result-card');
      const open = btn('', r.data.summary, () => action(() => select(r)), 'review-item');
      open.classList.toggle('selected', r === active);
      const summary = el('span', 'review-summary', r.title || r.data.summary);
      summary.style.setProperty(
        '--stripe',
        r.data.rules.find((x) => !x.disabled)?.color || 'var(--ui-accent)',
      );
      open.append(
        summary,
        el('b', '', r.count.toLocaleString()),
        el(
          'small',
          '',
          time(r) +
            '  ·  ' +
            r.total.toLocaleString() +
            t(' 行日志', ' lines') +
            (r.title ? '  ·  ' + r.data.summary : ''),
        ),
      );
      const more = el('div', 'review-actions');
      const rename = btn(t('重命名', 'Rename'), '', () => {
        const input = el('input', 'result-search');
        input.value = r.title || r.data.summary;
        input.maxLength = 80;
        more.replaceChildren(input);
        input.focus();
        input.select();
        input.onkeydown = (e) => {
          if (e.key === 'Enter') {
            r.title = input.value.trim();
            draw();
          }
        };
        input.onblur = () => {
          if (input.isConnected) {
            r.title = input.value.trim();
            draw();
          }
        };
      });
      more.append(
        btn(t('重新搜索', 'Run again'), '', () =>
          action(async () => {
            menu.hidePopover();
            restore(r.data);
            await apply(true);
          }),
        ),
        rename,
        btn(t('删除', 'Delete'), '', () =>
          action(async () => {
            if (active === r) await select(null);
            await call('delete', { key: r.key });
            records = records.filter((x) => x !== r);
            clock.classList.toggle('has-records', !!records.length);
            draw();
          }),
        ),
      );
      more.hidden = true;
      const toggle = () => {
        more.hidden = !more.hidden;
      };
      card.oncontextmenu = (e) => {
        e.preventDefault();
        toggle();
      };
      card.append(open, btn('···', t('更多', 'More'), toggle, 'review-more'), more);
      list.append(card);
    }
  }
  search.oninput = draw;
  function showMenu() {
    if (menu.matches(':popover-open')) return menu.hidePopover();
    search.value = '';
    draw();
    menu.showPopover();
    const rect = clock.getBoundingClientRect();
    menu.style.left =
      Math.max(8, Math.min(innerWidth - menu.offsetWidth - 8, rect.left - 16)) + 'px';
    menu.style.top =
      Math.max(8, Math.min(innerHeight - menu.offsetHeight - 8, rect.bottom + 6)) + 'px';
    head.querySelector('button').disabled =
      !!active || !!soloRule || !views.hit.data || !committedSummary || dirtyRules || queryPending;
    ux.play(menu, [
      { opacity: 0, translate: '0 -5px' },
      { opacity: 1, translate: '0 0' },
    ]);
    search.focus();
  }
  function label() {
    back.hidden = !active;
    back.textContent = active ? '↩ ' + time(active) + t(' 返回当前', ' Back') : '';
    back.title = t('返回当前搜索', 'Back to current search');
    clock.classList.toggle('reviewing', !!active);
  }
  async function select(r) {
    if (busy || querySubmitting) return;
    menu.hidePopover();
    if (r === active) return;
    busy = true;
    try {
      const pos = position();
      if (active) active.pos = pos;
      else home = { data: capture(), pos };
      await call('select', { key: r?.key || 0 });
      closeGap(false);
      window.releaseLocalFind?.();
      getSelection().removeAllRanges();
      active = r;
      label();
      const target = active || home;
      restore(target.data);
      const anchor = target.pos;
      stopFollowing('hit');
      view.page = anchor.page;
      if (!active && anchor.follow) {
        follow.checked = true;
        view.setPinned(!!anchor.pin);
        view.page = 'last';
      }
      if (!active) home = null;
      if (displayOptions.layout === 'all')
        await changeDisplay({ ...displayOptions, layout: 'hit' });
      sizeGeneration++;
      view.data = null;
      lastFetchKey = '';
      paused = false;
      restoreAt = anchor;
      await tick();
    } finally {
      busy = false;
    }
  }
  function reset() {
    epoch++;
    pending = null;
    restoreAt = null;
    closeGap(false);
    records = [];
    list.replaceChildren();
    clock.classList.remove('has-records');
    if (home) restore(home.data);
    home = active = null;
    label();
    menu.hidePopover();
  }

  // 跳转原文只保留命中列表的位置，返回时不再打开预览。
  let gap = null,
    ticket = 0,
    returnSpot = null;
  const goBack = btn(
    t('← 返回命中', '← Matches'),
    t('返回命中列表', 'Return to matches'),
    () => action(returnToHit),
    'review-back',
  );
  $('all-count').after(goBack);
  goBack.hidden = true;
  const rowFor = (id) => hit.querySelector('.log-row[data-id="' + id + '"]');
  async function jump(id) {
    if (!gap) return;
    const prev = { layout: displayOptions.layout, top: gap.top, left: gap.left };
    if (await locateLine({ line: id })) {
      returnSpot = prev;
      goBack.hidden = false;
    }
  }
  async function returnToHit() {
    if (!returnSpot) return;
    const prev = returnSpot;
    returnSpot = null;
    goBack.hidden = true;
    if (displayOptions.layout !== prev.layout)
      await changeDisplay({ ...displayOptions, layout: prev.layout });
    hit.scrollTop = prev.top;
    hit.scrollLeft = prev.left;
    hit.focus({ preventScroll: true });
  }
  // 手动关闭反向播放位移与裁剪。导航或换源可立即打断，旧动画不能关闭新预览。
  function collapse() {
    const ctx = gap;
    if (!ctx || ctx.closing) return;
    const line = rowFor(ctx.id);
    if (!line || !ctx.panel.isConnected) return closeGap();
    ctx.closing = true;
    const h = line.offsetHeight;
    const a = Math.max(0, Math.min(h - ctx.originalHeight, hit.scrollTop - ctx.top));
    const b = Math.max(0, h - ctx.originalHeight - a);
    const animation = animateGap(ctx, line, hit.getBoundingClientRect(), a, b, true);
    if (!animation) return closeGap();
    const finish = () => {
      if (gap === ctx) closeGap();
    };
    animation.finished.then(finish, finish);
  }
  // 收起后让原命中行恢复原有高度和选区行为。
  function closeGap(resume = true) {
    ticket++;
    returnSpot = null;
    goBack.hidden = true;
    if (!gap) return;
    const old = gap;
    gap = null;
    rowFor(old.id)?.querySelector('.gap-toggle')?.setAttribute('aria-expanded', 'false');
    old.observer.disconnect();
    for (const animation of old.motion || []) animation.cancel();
    old.panel.parentElement?.classList.remove('context-open');
    const restoreFocus = old.panel.contains(document.activeElement);
    old.panel.remove();
    if (resume && restoreFocus) hit.focus({ preventScroll: true });
    if (resume) {
      hit.scrollTop = old.top;
      hit.scrollLeft = old.left;
      if (old.follow) {
        follow.checked = true;
        view.setPinned(old.pin);
        view.page = 'last';
        lastFetchKey = '';
        scheduleRefresh();
      }
    }
  }
  function contextRow(r, ctx, index) {
    const line = el('div', 'around-line');
    line.style.top = index * ctx.height + 'px';
    line.dataset.id = r.id;
    // 右键操作使用当前预览行及其原文排名，不能取外部命中行。
    line.previewRow = r;
    line.sourceRank = ctx.base + index;
    line.classList.toggle('around-target', r.id === ctx.id);
    const number = btn(
      r.id,
      t('定位原文', 'Go to source'),
      () => action(() => jump(r.id)),
      'around-id',
    );
    const text = el('span', 'around-text');
    if (r.file) {
      const file = el('span', 'file-source', r.file.split(/[\\/]/).at(-1));
      file.title = r.file;
      text.append(file);
    }
    highlight(text, r.text, r.highlights);
    const level = LogCatchLevels.logLevel(r.text);
    const marker = LogCatchLevels.captureMarker(r.text);
    if (marker) line.dataset.capture = marker;
    if (level) line.style.color = 'var(--ui-level' + level + ',var(--log-foreground))';
    line.append(number, text);
    return line;
  }
  // 同一时刻只发一个请求，快速拖动后优先补齐最新视口，旧回复不能覆盖新预览。
  async function paint(ctx) {
    if (gap !== ctx || returnSpot || !ctx.panel.isConnected || ctx.closing) return;
    const { scroller, height, count, canvas, rows } = ctx;
    const top = Math.floor(scroller.scrollTop / height);
    const visible = Math.ceil(scroller.clientHeight / height) + 1;
    const start = Math.max(0, top - 12),
      end = Math.min(count, top + visible + 12);
    const center = Math.min(
      count - 1,
      Math.floor((scroller.scrollTop + scroller.clientHeight / 2) / height),
    );
    ctx.cursor = rows[center]?.id ?? ctx.id;
    ctx.jump.disabled = !rows[center];
    for (const [i, node] of ctx.nodes) {
      if (i < start || i >= end) {
        node.remove();
        ctx.nodes.delete(i);
      }
    }
    let missing = -1;
    for (let i = start; i < end; i++) {
      if (!rows[i]) {
        if (missing < 0) missing = i;
        continue;
      }
      if (ctx.nodes.has(i)) continue;
      const node = contextRow(rows[i], ctx, i);
      ctx.nodes.set(i, node);
      canvas.append(node);
    }
    if (ctx.loading || missing < 0) return;
    ctx.loading = true;
    try {
      const data = await api.page({ aroundId: ctx.id, aroundIndex: Math.max(0, missing - 96) });
      if (gap !== ctx) return;
      if (data.revision !== revision || data.preview.pivot !== ctx.pivot || !data.rows.length) {
        closeGap();
        return;
      }
      data.rows.forEach((row, i) => {
        const k = data.preview.offset + i;
        if (k < count) rows[k] = row;
      });
      // 仅缓存相邻分段，防止超长日志滚动后长期占用内存。
      for (let i = 0; i < count; i++) if (Math.abs(i - missing) > 400) rows[i] = undefined;
      if (!rows[missing]) {
        closeGap();
        return;
      }
    } finally {
      ctx.loading = false;
    }
    await paint(ctx);
  }
  // 保留命中行本身作为容器，避免改变虚拟列表的节点顺序。内层有独立的滚动位置。
  // 玻璃工具栏覆盖在滚动层上方。用实际留白计算可读范围，兼容分屏和手动收起。
  function previewBounds() {
    const rect = hit.getBoundingClientRect(),
      style = getComputedStyle(hit);
    const top = rect.top + hit.clientTop + parseFloat(style.paddingTop);
    const bottom = rect.top + hit.clientTop + hit.clientHeight - parseFloat(style.paddingBottom);
    return { top, bottom, height: Math.max(0, bottom - top) };
  }
  function place(ctx) {
    if (gap !== ctx || !hit.clientWidth || !hit.clientHeight) return;
    const line = rowFor(ctx.id);
    if (!line) return;
    if (ctx.panel.parentNode !== line) {
      line.classList.add('context-open');
      line.append(ctx.panel);
    }
    const available = previewBounds().height;
    const h = Math.min(
      Math.max(0, available - 4),
      Math.max(108, Math.min(available * 0.54, ctx.count * ctx.height + 53)),
    );
    ctx.panel.style.width = hit.clientWidth + 'px';
    ctx.panel.style.height = h + 'px';
  }
  // 只做一次布局，再用位移和裁剪让上下相邻行从原来的位置让开。
  // 只动画视口内的行，避免对整份命中索引逐行操作。
  function unfold(ctx, previous) {
    const line = rowFor(ctx.id);
    if (!line) return;
    const rect = previewBounds();
    const h = line.offsetHeight;
    const upper = Math.max(
      0,
      Math.min(h - previous.height, previous.top - rect.top, (h - previous.height) / 2),
    );
    const aim = Math.max(rect.top, Math.min(previous.top - upper, rect.bottom - h));
    hit.scrollTop += line.getBoundingClientRect().top - aim;
    const current = line.getBoundingClientRect();
    const a = Math.max(0, Math.min(h - previous.height, previous.top - current.top));
    const b = Math.max(0, h - previous.height - a);
    animateGap(ctx, line, rect, a, b, false);
  }
  function animateGap(ctx, line, rect, a, b, closing) {
    const opts = { duration: closing ? 190 : 235, easing: 'cubic-bezier(.22,.75,.25,1)' };
    const neighbors = [];
    for (const [dir, dy] of [
      ['previousElementSibling', a],
      ['nextElementSibling', -b],
    ]) {
      for (let node = line[dir]; node?.classList.contains('log-row'); node = node[dir]) {
        const bounds = node.getBoundingClientRect();
        if (
          bounds.bottom + Math.max(0, dy) < rect.top ||
          bounds.top + Math.min(0, dy) > rect.bottom
        )
          break;
        if (dy) neighbors.push([node, dy]);
      }
    }
    // 连续开关时从当前帧接续，避免先跳到完全展开状态。
    const clip = 'inset(' + a + 'px 0 ' + b + 'px 0)';
    const frames = neighbors.map(([node, dy]) => {
      const shift = '0 ' + dy + 'px';
      return [
        node,
        closing
          ? [{ translate: getComputedStyle(node).translate }, { translate: shift }]
          : [{ translate: shift }, { translate: '0 0' }],
      ];
    });
    const current = getComputedStyle(ctx.panel).clipPath;
    const open = current === 'none' ? 'inset(0 0 0 0)' : current;
    ctx.motion = frames.map(([node, keys]) => ux.play(node, keys, opts)).filter(Boolean);
    const animation = ux.play(
      ctx.panel,
      closing
        ? [{ clipPath: open }, { clipPath: clip }]
        : [{ clipPath: clip }, { clipPath: 'inset(0 0 0 0)' }],
      opts,
    );
    if (animation) ctx.motion.push(animation);
    return animation;
  }
  async function expand(id, saved) {
    if (gap?.id === id && !saved) {
      collapse();
      return;
    }
    const n = ++ticket;
    const data = await api.page({ aroundId: id });
    if (n !== ticket || data.revision !== revision || !rowFor(id)) return;
    const { count, pivot, offset } = data.preview;
    if (data.rows[pivot - offset]?.id !== id) return;
    const previous = rowFor(id).getBoundingClientRect();
    const old = gap;
    if (old) closeGap(false);
    returnSpot = null;
    goBack.hidden = true;
    const panel = el('section', 'around'),
      header = el('div', 'around-bar'),
      scroller = el('div', 'around-scroll'),
      canvas = el('div', 'around-canvas');
    const ctx = (gap = {
      id,
      count,
      pivot,
      base: data.start - offset,
      panel,
      scroller,
      canvas,
      originalHeight: previous.height,
      height: logRowHeight(),
      rows: new Array(count),
      nodes: new Map(),
      top: old?.top ?? hit.scrollTop,
      left: old?.left ?? hit.scrollLeft,
      follow: old?.follow ?? follow.checked,
      pin: old?.pin ?? view.pinned,
    });
    data.rows.forEach((row, i) => (ctx.rows[offset + i] = row));
    follow.checked = false;
    rowFor(id)?.querySelector('.gap-toggle')?.setAttribute('aria-expanded', 'true');
    view.page = view.data.page;
    panel.setAttribute('role', 'region');
    panel.setAttribute('aria-label', t('全部日志预览', 'All logs preview'));
    panel.style.setProperty('--number-width', String(data.lastLineId).length + 2 + 'ch');
    ctx.jump = btn(
      t('↗ 全部日志', '↗ All logs'),
      t('在全部日志中定位当前视野中心行', 'Open centered line in all logs'),
      () => action(() => jump(ctx.cursor)),
    );
    const center = () => {
      scroller.scrollTop = (pivot + 0.5) * ctx.height - scroller.clientHeight / 2;
    };
    header.append(
      el('strong', '', t('全部日志预览', 'All logs preview')),
      btn('#' + id, t('回到命中行', 'Center match'), center),
      el(
        'span',
        'around-caption',
        t(
          '前 ' + pivot + ' 行 · 后 ' + (count - pivot - 1) + ' 行',
          pivot + ' before · ' + (count - pivot - 1) + ' after',
        ),
      ),
      ctx.jump,
      btn('×', t('收起预览（Esc）', 'Close preview (Esc)'), collapse),
    );
    canvas.style.height = count * ctx.height + 'px';
    // 方向键和翻页键只控制内层预览，避免同时触发外层导航。
    scroller.addEventListener('keydown', (event) => {
      if (event.ctrlKey || event.altKey || event.shiftKey) return;
      const step = scroller.clientHeight - ctx.height;
      const moves = {
        ArrowUp: -ctx.height,
        ArrowDown: ctx.height,
        PageUp: -step,
        PageDown: step,
        Home: -scroller.scrollHeight,
        End: scroller.scrollHeight,
      };
      if (!Object.hasOwn(moves, event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      scroller.scrollTop += moves[event.key];
    });
    scroller.tabIndex = 0;
    scroller.append(canvas);
    panel.append(header, scroller);
    panel.contentEditable = 'false';
    // 预览中的滚动、选区和文件名点击不能触发外层命中列表的处理器。
    for (const type of ['pointerdown', 'click', 'wheel'])
      panel.addEventListener(type, (event) => event.stopPropagation());
    place(ctx);
    if (saved) {
      scroller.scrollTop = saved.y;
      scroller.scrollLeft = saved.x;
    } else center();
    ctx.observer = new ResizeObserver(() => {
      place(ctx);
      action(() => paint(ctx));
    });
    ctx.observer.observe(hit);
    scroller.onscroll = () => action(() => paint(ctx));
    // 只在继续越界时提示，滚轮惯性不会连续触发通知或带动下层日志。
    scroller.addEventListener(
      'wheel',
      (e) => {
        if (!e.deltaY || e.shiftKey || e.ctrlKey) return;
        const up = e.deltaY < 0;
        if (
          up
            ? scroller.scrollTop > 0
            : scroller.scrollTop + scroller.clientHeight < scroller.scrollHeight - 1
        )
          return;
        if (Date.now() - ctx.warned < 2000) return;
        ctx.warned = Date.now();
        window.showLogTip(
          t(
            '已到预览边界，请前往「全部日志」查看',
            'Preview limit reached. Open All logs to continue.',
          ),
        );
      },
      { passive: true },
    );
    await paint(ctx);
    if (gap !== ctx) return;
    scroller.focus({ preventScroll: true });
    if (!saved) unfold(ctx, previous);
  }
  // 箭头和 Alt + 左键共用预览入口，行号单击仍定位到原文。
  hit.addEventListener(
    'click',
    (e) => {
      if (
        e.target.closest('.around') ||
        e.button !== 0 ||
        (!e.altKey && !e.target.closest('.gap-toggle'))
      )
        return;
      const line = e.target.closest('.log-row');
      if (!line) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      action(() => expand(Number(line.dataset.id)));
    },
    true,
  );
  document.addEventListener(
    'keydown',
    (e) => {
      if (
        e.key !== 'Escape' ||
        document.querySelector('dialog[open]') ||
        e.target.closest('input,textarea,.rule-editing') ||
        menu.matches(':popover-open')
      )
        return;
      if (returnSpot) action(returnToHit);
      else if (gap) collapse();
      else if (active) action(() => select(null));
      else return;
      e.preventDefault();
      e.stopImmediatePropagation();
    },
    true,
  );
  window.resultReview = {
    reset,
    get active() {
      return !!active;
    },
    leaveForAll() {
      // 同时取消尚在读取中的预览请求，避免切换完成后又被异步回复展开。
      if (gap) closeGap();
      else ticket++;
      if (restoreAt) restoreAt.context = null;
    },
    closePreview: () => closeGap(false),
    beforeQuery() {
      pending = restoreAt = null;
      closeGap();
      if (active) {
        active = home = null;
        label();
        void call('select', { key: 0 });
      }
    },
    submitted() {
      pending = { rev: revision, data: capture() };
    },
    complete(stats) {
      if (!pending || stats.revision !== pending.rev || stats.indexing || stats.error || active)
        return;
      const data = pending.data;
      pending = null;
      void save(data).catch(console.warn);
    },
    row(line) {
      const toggle = el('button', 'gap-toggle');
      toggle.contentEditable = 'false';
      toggle.tabIndex = -1;
      toggle.title = t('预览全部日志（Alt + 单击）', 'Preview all logs (Alt + click)');
      toggle.setAttribute('aria-label', toggle.title);
      toggle.setAttribute('aria-expanded', String(gap?.id === Number(line.dataset.id)));
      line.prepend(toggle);
    },
    beforeRender() {
      // 外层虚拟列表替换行时，WebView2 会清零脱离文档的内层滚动容器。
      // 暂时滚出当前切片也保留最后一次可见位置。
      if (!gap?.panel.isConnected) return;
      const { scrollTop, scrollLeft } = gap.scroller;
      gap.viewport = { scrollTop, scrollLeft };
    },
    rendered() {
      if (gap) {
        place(gap);
        if (gap.viewport && gap.panel.isConnected) {
          // 在本帧绘制前恢复位置，不能依赖下一次用户滚动来补齐可见行。
          Object.assign(gap.scroller, gap.viewport);
          gap.viewport = null;
          void paint(gap).catch((error) => window.showLogTip(error.message));
        }
      }
      if (restoreAt && view.data && !view.data.indexing) {
        const pos = restoreAt;
        restoreAt = null;
        if (!follow.checked) hit.scrollTop = pos.top;
        hit.scrollLeft = pos.left;
        if (pos.context) action(() => expand(pos.context.id, pos.context));
      }
    },
  };
})();
