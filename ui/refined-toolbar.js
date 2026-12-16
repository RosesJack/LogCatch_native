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
    function close() {
      ux.close(menu);
      button.setAttribute('aria-expanded', 'false');
    }
    button.onclick = () => {
      const opening = menu.hidden || menu.dataset.uxClosing;
      menus.forEach((m) => m.close());
      if (!opening) return;
      const r = button.getBoundingClientRect();
      ux.open(menu);
      menu.style.left =
        Math.max(8, Math.min(innerWidth - menu.offsetWidth - 8, r.right - menu.offsetWidth)) + 'px';
      menu.style.top = Math.min(innerHeight - menu.offsetHeight - 8, r.bottom + 5) + 'px';
      button.setAttribute('aria-expanded', 'true');
    };
    menus.push({ button, menu, close, items });
    return button;
  }
  const header = document.querySelector('header .header-actions');
  const more = dropdown(
    L('text0279'),
    '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
    ['theme-toggle', 'demo', 'adb', 'hdc', 'discover-tools', 'about-toggle'].map($),
  );
  more.id = 'toolbar-more';
  header.append(more);
  $('open-directory').hidden = true;
  $('open-directory').disabled = true;
  const open = dropdown(L('text0280'), '<path d="M3 6h7l2 3h9v12H3ZM16 4l3 3 3-3"/>', [
    $('open-files'),
  ]);
  open.id = 'toolbar-open';
  open.title = L('text0281');
  open.setAttribute('aria-label', L('text0282'));
  open.removeAttribute('aria-haspopup');
  open.removeAttribute('aria-expanded');
  open.innerHTML = icon('<path d="M3 6h7l2 3h9v12H3ZM3 6V3h7l2 3h7v3"/>');
  open.onclick = () => {
    $('open-files').click();
  };
  header.prepend(open);
  header.insertBefore($('favorites-toggle'), more);
  for (const name of ['all', 'hit']) {
    const copy =
      $(name + '-copy') ||
      [...$(name + '-panel').querySelectorAll('footer button')].find((b) =>
        b.textContent.includes(L('text0283')),
      );
    if (copy) {
      copy.title = L('text0284');
      copy.setAttribute('aria-label', L('text0284'));
      copy.innerHTML = icon(
        '<rect x="8" y="7" width="12" height="14" rx="2"/><path d="M15 7V3H4v14h4"/>',
      );
      copy.classList.add('compact-icon');
    }
    const exp = dropdown(L('text0285'), '<path d="M12 3v12m-4-4 4 4 4-4M4 16v5h16v-5"/>', [
      $(name + '-export'),
      $(name + '-export-all'),
    ]);
    exp.id = name + '-export-menu';
    $(name + '-panel')
      .querySelector('footer')
      .append(exp);
  }
  const history = document.querySelector('.history-bar');
  const details = document.createElement('details');
  details.className = 'history-dropdown';
  const summary = document.createElement('summary');
  summary.title = L('text0286');
  summary.setAttribute('aria-label', summary.title);
  summary.innerHTML = icon('<path d="M3 4v5h5M3 9a9 9 0 1 1 2 9M12 7v5l3 2"/>');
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
  actions.append($('apply'), $('add'), $('reset-rules'));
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
        if (!m.button.contains(event.target) && !m.menu.contains(event.target)) m.close();
    },
    true,
  );
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape')
      for (const m of menus) {
        if (!m.menu.hidden) {
          m.close();
          m.button.focus();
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
    $(name + '-last').innerHTML = icon('<path d="m5 6 6 6-6 6m8-12 6 6-6 6"/>');
    $(name + '-last').setAttribute('aria-label', L('text0292'));
  }
  document.querySelector('.top-controls').after($('rules'));
  $('rules').classList.add('rule-strip');
  $('page-size-status').after($('reading-focus'));
  $('reading-focus').classList.add('status-focus');
  const overflow = menus.find((m) => m.button === more),
    extra = overflow.items;
  for (const item of extra) header.insertBefore(item, more);
  header.insertBefore($('clear'), more);
  const adaptive = [...extra];
  $('clear').hidden = false;
  let fitting = false;
  function fitActions() {
    if (fitting) return;
    fitting = true;
    requestAnimationFrame(() => {
      fitting = false;
      const top = document.querySelector('.top-controls');
      if (!top.clientWidth) return;
      const fixed = [document.querySelector('.connection'), capsule, logic, actions].reduce(
        (n, node) =>
          n + (getComputedStyle(node).display === 'none' ? 0 : node.getBoundingClientRect().width),
        0,
      );
      const available = Math.max(40, top.clientWidth - fixed - 64),
        base = 6 * 30;
      let slots = Math.max(0, Math.floor((available - base) / 30));
      for (let i = 0; i < adaptive.length; i++) {
        adaptive[i].hidden =
          ['theme-toggle', 'demo', 'adb', 'hdc', 'discover-tools', 'about-toggle'].includes(
            adaptive[i].id,
          ) || i >= slots;
        const row = overflow.menu.querySelector('[data-target="' + adaptive[i].id + '"]');
        if (i < extra.length && row) row.hidden = !adaptive[i].hidden;
      }
      const hidden = adaptive.some((n) => n.hidden);
      more.hidden = false;
    });
  }
  new ResizeObserver(fitActions).observe(document.querySelector('.top-controls'));
  new ResizeObserver(fitActions).observe(document.querySelector('.connection'));
  new ResizeObserver(fitActions).observe(capsule);
  window.addEventListener('resize', fitActions);
  fitActions();
  window.addEventListener('resize', () => menus.forEach((m) => m.close()));
})();
