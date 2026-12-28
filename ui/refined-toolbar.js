// 组合搜索与阅读工具栏的最终布局、更多菜单和操作代理。
(() => {
  const icon = (paths) =>
    '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    paths +
    '</svg>';
  const menus = [];
  function dropdown(label, path, items) {
    const button = document.createElement('button');
    button.className = 'compact-menu-toggle';
    button.title = label;
    button.setAttribute('aria-label', label);
    button.setAttribute('aria-haspopup', 'menu');
    button.setAttribute('aria-expanded', 'false');
    button.innerHTML = icon(path);
    const menu = document.createElement('div');
    menu.className = 'compact-menu';
    menu.hidden = true;
    menu.setAttribute('role', 'menu');
    document.body.append(menu);
    for (const item of items) {
      const row = document.createElement('button');
      row.type = 'button';
      row.textContent = item.title || item.getAttribute('aria-label') || item.textContent;
      row.dataset.target = item.id;
      row.setAttribute('role', 'menuitem');
      row.onclick = () => {
        close();
        item.click();
      };
      menu.append(row);
      item.hidden = true;
    }
    // 工具栏和空窗口共用菜单，定位及 Esc 焦点跟随本次触发按钮。
    let trigger = button;
    function close() {
      ux.close(menu);
      trigger.setAttribute('aria-expanded', 'false');
    }
    function toggle(anchor) {
      const opening = trigger !== anchor || menu.hidden || menu.dataset.uxClosing;
      menus.forEach((m) => m.close());
      if (!opening) return;
      trigger = anchor;
      const r = trigger.getBoundingClientRect();
      ux.open(menu);
      menu.style.left =
        Math.max(
          8,
          Math.min(
            innerWidth - menu.offsetWidth - 8,
            button.id === 'toolbar-open' ? r.left : r.right - menu.offsetWidth,
          ),
        ) + 'px';
      menu.style.top = Math.min(innerHeight - menu.offsetHeight - 8, r.bottom + 5) + 'px';
      trigger.setAttribute('aria-expanded', 'true');
    }
    button.onclick = () => toggle(button);
    menus.push({ button, menu, close, items, toggle, anchor: () => trigger });
    return button;
  }
  const header = document.querySelector('header .header-actions');
  const more = dropdown(
    L('text0279'),
    '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
    ['theme-toggle', 'demo', 'about-toggle'].map($),
  );
  more.id = 'toolbar-more';
  header.append(more);
  const recent = document.createElement('button');
  recent.id = 'recent-projects';
  recent.textContent =
    document.documentElement.lang === 'en' ? 'Open recent projects' : '打开最近项目';
  recent.onclick = () => $('project-cache-manager').click();
  const open = dropdown(L('text0280'), '<path d="M3 6h7l2 3h9v12H3ZM16 4l3 3 3-3"/>', [
    $('open-files'),
    $('open-directory'),
    recent,
  ]);
  open.id = 'toolbar-open';
  window.toggleLogOpenMenu = menus.find((m) => m.button === open).toggle;
  open.innerHTML = icon(openLogsPath);
  header.prepend(open);
  header.insertBefore($('favorites-toggle'), more);
  for (const name of ['all', 'hit']) {
    const copy =
      $(name + '-copy') ||
      [...$(name + '-panel').querySelectorAll('footer button')].find((b) =>
        b.textContent.includes(L('text0283')),
      );
    if (copy) {
      copy.title = L('text0348');
      copy.setAttribute('aria-label', L('text0348'));
      copy.innerHTML = icon(
        '<rect x="8" y="7" width="12" height="14" rx="2"/><path d="M15 7V3H4v14h4"/>',
      );
      copy.classList.add('compact-icon');
    }
    // 直接打开导出设置。
    const exp = $(name + '-export-all');
    exp.className = 'compact-menu-toggle';
    exp.title = L('text0285');
    exp.setAttribute('aria-label', exp.title);
    exp.innerHTML = icon('<path d="M12 3v12m-4-4 4 4 4-4M4 16v5h16v-5"/>');
  }
  const history = document.querySelector('.history-bar');
  const details = document.createElement('details');
  details.className = 'history-dropdown';
  const summary = document.createElement('summary');
  summary.title = L('text0286');
  summary.setAttribute('aria-label', summary.title);
  // 箭头指向三行中的目标行，和命中结果的历史时钟区分开。
  summary.innerHTML = icon('<path d="M11 5h10M11 12h10M11 19h10M2 12h5m-3-3 3 3-3 3"/>');
  details.append(summary, history);
  $('all-panel').querySelector('.panel-head>div').append(details);
  document.addEventListener(
    'pointerdown',
    (e) => {
      if (!details.contains(e.target)) details.open = false;
    },
    true,
  );
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') details.open = false;
  });
  // Match the approved mock: one integrated query field and a separate logic/level group.
  const capsule = document.createElement('div');
  capsule.className = 'search-capsule';
  const magnifier = $('search-history');
  magnifier.className = 'search-leading history-trigger';
  magnifier.innerHTML = icon('<path d="M3 4h18l-7 8v7l-4 2v-9Z"/>');
  $('keyword').before(capsule);
  capsule.append(magnifier, $('keyword'));
  for (const id of ['sensitive', 'query-regex', 'query-word'])
    capsule.append($(id).closest('label'));
  const logic = document.createElement('div');
  logic.className = 'logic-capsule';
  $('mode').before(logic);
  logic.append($('mode'), $('query-level'));
  const actions = document.createElement('div');
  actions.className = 'search-execute';
  logic.after(actions);
  // 时间条件与关键词共用提交和重置流程。
  const fieldsButton = document.createElement('button');
  fieldsButton.id = 'field-filter';
  fieldsButton.className = 'control-icon';
  fieldsButton.innerHTML = icon('<circle cx="12" cy="12" r="9"/><path d="M12 6.5V12l4 2.5"/>');
  fieldsButton.title = filterEn ? 'Filter by time' : '按时间筛选';
  fieldsButton.setAttribute('aria-label', fieldsButton.title);
  fieldsButton.onclick = editDimensions;
  // 统计随查询提交，避免仅隐藏数字却继续计算所有关键词。
  const counts = document.createElement('button');
  counts.id = 'keyword-counts';
  counts.className = 'control-icon';
  counts.innerHTML = icon('<path d="M3 20h18M6 16v-5m6 5V4m6 12V8" stroke-width="2.3"/>');
  counts.setAttribute('aria-label', filterEn ? 'Keyword counts' : '关键词命中统计');
  window.syncKeywordCounts = () => {
    counts.setAttribute('aria-pressed', String(countKeywords));
    counts.title =
      (filterEn ? 'Independent matching lines per keyword' : '关键词独立匹配行数') +
      (countKeywords ? (filterEn ? ' · On' : ' · 已开启') : filterEn ? ' · Off' : ' · 已关闭');
  };
  window.syncKeywordCounts();
  counts.onclick = () =>
    action(async () => {
      countKeywords = !countKeywords;
      window.syncKeywordCounts();
      renderRules();
      if (window.manualSearch && dirtyRules) return;
      if (rules.some((r) => !r.disabled)) await apply(true, true);
    });
  actions.append($('apply'), $('add'), fieldsButton, counts, $('reset-rules'));
  const moreMenu = menus.find((m) => m.button === more).menu;
  const palette = document.createElement('label');
  palette.className = 'query-color';
  palette.title = L('text0287');
  $('color').setAttribute('aria-label', L('text0287'));
  palette.append($('color'));
  logic.prepend(palette);
  $('clear').hidden = false;
  document.querySelector('.statusbar').append($('notice'));
  for (const node of [
    open,
    $('device-toggle'),
    $('favorites-toggle'),
    document.querySelector('.header-reading'),
    more,
  ])
    header.append(node);
  for (const name of ['all', 'hit']) {
    $(name + '-last').textContent = L('text0288');
    $(name + '-last').title = document.documentElement.lang === 'en' ? 'Follow latest' : '跟随最新';
  }
  const prior = window.updateDeviceIcons;
  window.updateDeviceIcons = (stats) => {
    prior(stats);
    // 文件扫描可单独停止，不能把“允许停止扫描”误判成“正在采集”。
    // 在同一次状态更新中设置可见性和可点击性，不依赖上一次轮询留下的按钮属性。
    if (stats) {
      const running = !!stats.running;
      const stoppable = running || (stats.fileMode && stats.indexing);
      $('start').hidden = $('start').disabled = running;
      $('stop').hidden = $('stop').disabled = !stoppable;
    } else {
      $('stop').hidden = $('stop').disabled;
    }
    for (const [id, text] of [
      ['start', L('text0290')],
      ['stop', L('text0291')],
    ]) {
      const b = $(id);
      b.classList.add('capture-action');
      b.querySelector('.capture-caption')?.remove();
    }
  };
  window.updateDeviceIcons();
  document.addEventListener(
    'pointerdown',
    (event) => {
      for (const m of menus)
        if (!m.anchor().contains(event.target) && !m.menu.contains(event.target)) m.close();
    },
    true,
  );
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape')
      for (const m of menus) {
        if (!m.menu.hidden) {
          m.close();
          m.anchor().focus();
        }
      }
  });
  header.classList.add('inline-app-actions');
  document.querySelector('.top-controls').append(header);
  document.querySelector('header').hidden = true;
  // Move paging controls into each log header; retain nodes and handlers.
  for (const name of ['all', 'hit']) {
    const panel = $(name + '-panel'),
      head = panel.querySelector('.panel-head'),
      footer = panel.querySelector('footer');
    footer.classList.add('header-pagination');
    head.querySelector('div').append(footer);
    // 复用原查找控件，切换布局时保留焦点、匹配方式和查找位置。
    const findTools = document.createElement('div');
    findTools.className = 'panel-find-tools';
    findTools.append($(name + '-find'));
    const latest = $(name + '-last');
    latest.after(findTools);
    // 只在跨过分屏宽度阈值时切换容器，原有按钮始终留在原来的布局中。
    new ResizeObserver(([entry]) => {
      if (!entry.contentRect.width) return;
      const target = entry.contentRect.width < 860 ? head : footer;
      if (findTools.parentElement === target) return;
      const before = target === head ? null : latest.nextSibling;
      if (target.moveBefore) target.moveBefore(findTools, before);
      else {
        const focused = document.activeElement;
        target.insertBefore(findTools, before);
        if (findTools.contains(focused)) focused.focus({ preventScroll: true });
      }
    }).observe(head);
    $(name + '-last').innerHTML = icon('<path d="m5 6 6 6-6 6m8-12 6 6-6 6"/>');
    // 固定仅对当前窗口有效。复用原按钮的占位，切换图标时查找框不会移动。

    const followBox = $(name + '-follow');
    const caption = followBox.closest('label');
    const arrows = latest.innerHTML;
    const pin = icon('<path d="m14 3 7 7-3 1-4 5 1 3-10-10 3 1 5-4zM10 14l-7 7"/>');
    const pinNotice = (message) => {
      const label = $(name + '-panel').querySelector('.panel-head strong')?.textContent || name;
      window.showLogTip(message, undefined, label + ' · ' + message);
    };
    const view = views[name];
    view.setPinned = (value) => {
      view.pinned = value;
      latest.innerHTML = value ? pin : arrows;
      latest.classList.toggle('follow-pinned', value);
      caption.classList.toggle('follow-pinned', value);
      latest.setAttribute('aria-pressed', String(value));
      latest.title = L(value ? 'followPinned' : 'followHold');
      latest.setAttribute('aria-label', latest.title);
      caption.title = L(value ? 'followPinnedLabel' : 'followHold');
    };
    view.setPinned(false);
    // 长按成功后拦截同一次松手产生的 click，避免 label 再次翻转复选框。
    for (const target of [latest, caption]) {
      let timer,
        held = false,
        pointer = null;
      function cancel() {
        clearTimeout(timer);
        pointer = null;
        target.classList.remove('follow-holding');
      }
      target.addEventListener('pointerdown', (event) => {
        if (event.button !== 0 || !event.isPrimary) return;
        cancel();
        held = false;
        pointer = event.pointerId;
        target.classList.add('follow-holding');
        timer = setTimeout(() => {
          held = true;
          cancel();
          view.setPinned(!view.pinned);
          followBox.checked = true;
          followBox.dispatchEvent(new Event('change', { bubbles: true }));

          ux.play(
            latest.querySelector('svg'),
            [
              { opacity: 0.35, translate: '0 -3px' },
              { opacity: 1, translate: '0 0' },
            ],
            { duration: 160, easing: 'ease-out' },
          );
          pinNotice(L(view.pinned ? 'followPinOn' : 'followPinOff'));
        }, 550);
      });
      for (const type of ['pointerleave', 'pointercancel', 'pointerup'])
        target.addEventListener(type, (event) => {
          if (pointer === event.pointerId) cancel();
        });
      window.addEventListener('blur', cancel);
      target.addEventListener('contextmenu', (event) => {
        if (held || pointer !== null) event.preventDefault();
      });
      target.addEventListener(
        'click',
        (event) => {
          if (held && event.detail) {
            held = false;
            event.preventDefault();
            event.stopImmediatePropagation();
          } else if (target === latest && view.pinned) {
            view.setPinned(false);
            pinNotice(L('followPinOff'));
          }
        },
        true,
      );
    }
  }
  document.querySelector('.top-controls').after($('rules'));
  $('rules').classList.add('rule-strip');
  // 将收起按钮与编码信息分开，窄窗口隐藏次要文字时仍能展开工具栏。
  document.querySelector('.status-format').after($('reading-focus'));
  $('reading-focus').classList.add('status-focus');
  const overflow = menus.find((m) => m.button === more),
    extra = overflow.items;
  for (const item of extra) header.insertBefore(item, more);
  header.insertBefore($('clear'), more);
  // 固定菜单项由 dropdown 隐藏，工具栏的空间分配统一交给 responsive-toolbar。
  $('clear').hidden = false;
  window.addEventListener('resize', () => menus.forEach((m) => m.close()));
})();
