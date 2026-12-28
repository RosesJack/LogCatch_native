// 图标和控件标签同步，维护设备连接指示和布局选择的图形外观。
(() => {
  const svg = (path) =>
    '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    path +
    '</svg>';
  const search = '<circle cx="10" cy="10" r="6"/><path d="m15 15 6 6"/>',
    wrap = '<path d="M3 6h18M3 11h14a4 4 0 0 1 0 8h-5m3-3-3 3 3 3M3 16h4"/>';
  const paths = {
    apply: search,
    add: '<path d="M12 4v16M4 12h16"/>',
    'reset-rules': '<path d="M3 4h18l-7 8v7l-4 2v-9ZM17 15l5 5M22 15l-5 5"/>',
    'match-prev': '<path d="M12 21V3M5 10l7-7 7 7"/>',
    'match-next': '<path d="M12 3v18M5 14l7 7 7-7"/>',
    'all-find-toggle': search,
    'hit-find-toggle': search,
  };
  const labels = {
    apply: L('text0102'),
    add: L('text0103'),
    'reset-rules': L('text0104'),
    'match-prev': L('text0105'),
    'match-next': L('text0106'),
    'all-find-toggle': L('text0107'),
    'hit-find-toggle': L('text0108'),
  };
  for (const [id, path] of Object.entries(paths)) {
    const button = $(id);
    button.classList.add('control-icon');
    button.title = labels[id];
    button.setAttribute('aria-label', labels[id]);
    button.innerHTML = svg(path);
  }
  for (const [id, label, path] of [
    [
      'sensitive',
      L('text0109'),
      '<path d="m3 19 5-14 5 14M5 14h6M16 12c6-3 6 8 0 7-4-2 5-7 5-2"/>',
    ],
    [
      'query-regex',
      L('text0110'),
      '<path d="M15 3v12M9 6l12 6M21 6l-12 6"/><circle cx="5" cy="20" r="1"/>',
    ],
    ['reading-wrap', L('text0111'), wrap],
    ['reading-wrap-hit', L('text0094'), wrap],
  ]) {
    const input = $(id),
      labelNode = input.closest('label');
    for (const node of [...labelNode.childNodes]) if (node !== input) node.remove();
    const icon = document.createElement('span');
    icon.innerHTML = svg(path);
    labelNode.append(icon);
    labelNode.title = label;
    input.setAttribute('aria-label', label);
    labelNode.classList.add('icon-check');
  }
  for (const name of ['all', 'hit']) {
    const bar = $(name + '-find'),
      scope = $(name + '-find-scope');
    // 图标和点击区域独立设置，避免箭头字形随主题字体缩小。
    for (const [key, path, shortcut] of [
      ['prev', 'M12 20V4m-7 7 7-7 7 7', 'Shift+Enter'],
      ['next', 'M12 4v16m-7-7 7 7 7-7', 'Enter'],
      ['close', 'M5 5l14 14M19 5 5 19', 'Esc'],
    ]) {
      const action = $(name + '-find-' + key);
      const label =
        action.title || (document.documentElement.lang === 'en' ? 'Close search' : '关闭查找');
      action.classList.add('find-action');
      action.title = label + ' (' + shortcut + ')';
      action.setAttribute('aria-label', label);
      action.innerHTML = svg('<path d="' + path + '"/>');
    }
    for (const [suffix, source, title] of [
      ['case', 'sensitive', L('text0109')],
      ['regex', 'query-regex', L('text0110')],
    ]) {
      const input = $(name + '-find-' + suffix),
        label = input.closest('label'),
        original = $(source).closest('label');
      for (const node of [...label.childNodes]) if (node !== input) node.remove();
      label.append(original.querySelector('span').cloneNode(true));
      label.classList.add('icon-check');
      label.title = title;
      input.setAttribute('aria-label', title);
      bar.insertBefore(label, scope);
    }
    const word = document.createElement('label');
    word.className = 'icon-check';
    word.title = L('text0112');
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.id = name + '-find-word';
    input.setAttribute('aria-label', L('text0112'));
    const icon = document.createElement('span');
    icon.innerHTML = svg('<path d="M3 15v5h18v-5M7 13l3-8 3 8M8 11h4M16 5v8h2a2 2 0 0 0 0-4h-2"/>');
    word.append(input, icon);
    scope.before(word);
    input.onchange = () => {
      scope.value = input.checked ? 'word' : 'contains';
      scope.dispatchEvent(new Event('change', { bubbles: true }));
    };
    scope.addEventListener('change', () => {
      input.checked = scope.value === 'word';
    });
    scope.hidden = true;
    scope.style.display = 'none';
    const line = document.createElement('label');
    line.className = 'icon-check';
    line.title = L('text0113');
    const exact = document.createElement('input');
    exact.type = 'checkbox';
    exact.setAttribute('aria-label', L('text0113'));
    const lineIcon = document.createElement('span');
    lineIcon.innerHTML = svg('<path d="M4 5v14M20 5v14M7 12h10"/>');
    line.append(exact, lineIcon);
    scope.before(line);
    exact.onchange = () => {
      scope.value = exact.checked ? 'line' : 'contains';
      scope.dispatchEvent(new Event('change', { bubbles: true }));
    };
    scope.addEventListener('change', () => {
      exact.checked = scope.value === 'line';
    });
    // 复用原开关和输入框，保留查找状态、快捷键及无障碍标签。
    const field = $(name + '-find-query');
    const group = document.createElement('div');
    group.className = 'find-field';
    const clear = document.createElement('button');
    clear.type = 'button';
    clear.id = name + '-find-clear';
    clear.className = 'find-clear';
    clear.title = L('findClear');
    clear.setAttribute('aria-label', clear.title);
    clear.innerHTML = svg('<path d="M6 6l12 12M18 6 6 18"/>');
    clear.onmousedown = (e) => e.preventDefault();
    clear.onclick = () => {
      field.value = '';
      field.dispatchEvent(new Event('input', { bubbles: true }));
      field.focus();
    };
    const history = document.createElement('button');
    history.type = 'button';
    history.id = name + '-find-history';
    history.className = 'find-history';
    history.title = L('text0413');
    history.setAttribute('aria-label', L('text0414'));
    history.setAttribute('aria-haspopup', 'menu');
    history.setAttribute('aria-expanded', 'false');
    history.innerHTML = svg('<path d="M3 4v5h5M3.5 9a9 9 0 1 1 .5 7M12 7v5l3 2"/>');
    history.onclick = () => window.openSearchHistory(history, field);
    field.before(group);
    group.append(
      field,
      history,
      clear,
      $(name + '-find-case').closest('label'),
      $(name + '-find-regex').closest('label'),
      word,
      line,
    );
  }
  const topWord = $('query-word'),
    topLabel = topWord.closest('label');
  for (const node of [...topLabel.childNodes]) if (node !== topWord) node.remove();
  topLabel.append($('all-find-word').closest('label').querySelector('span').cloneNode(true));
  topLabel.classList.add('icon-check');
  topLabel.title = L('text0112');
  topWord.setAttribute('aria-label', L('text0112'));
  const proxies = [];
  for (const id of ['devices', 'reading-layout']) {
    const select = $(id),
      holder = document.createElement('span'),
      face = document.createElement('span');
    holder.className = 'icon-select' + (id === 'devices' ? ' device-picker' : '');
    if (id === 'devices') face.className = 'device-glyph';
    select.before(holder);
    holder.append(face, select);
    proxies.push({ id, holder, face, select });
  }
  document.querySelector('.connection .label').hidden = true;
  const state = document.querySelector('.panel-head .section-title');
  $('all-find-toggle').before(state);
  window.updateDeviceConnection = () => {
    const selected = devices[$('devices').value],
      online = !!selected;
    const picker = $('devices').closest('.device-picker');
    picker.classList.toggle('device-online', online);
    const button = $('device-toggle');
    button?.classList.toggle('device-online', online);
    if (button) {
      const expanded = document.body.classList.contains('show-device');
      button.setAttribute('aria-expanded', String(expanded));
      const status = online ? L('text0114') + selected.label : L('text0115');
      button.title = L(expanded ? 'hideDevices' : 'showDevices') + ' · ' + status;
      button.setAttribute('aria-label', button.title);
    }
    const name = $('devices').selectedOptions[0]?.textContent || '';
    $('devices').title = name;
  };
  window.updateControlIcons = () => {
    for (const { id, holder, face, select } of proxies) {
      const stacked = select.value === 'stacked',
        path =
          id === 'devices'
            ? '<rect x="6" y="2" width="12" height="20" rx="2"/><path d="M10 18h4"/>'
            : stacked
              ? '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 12h18"/>'
              : '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M12 3v18"/>';
      face.innerHTML = svg(path);
      holder.title =
        (id === 'devices' ? L('text0116') : L('text0117')) +
        '：' +
        (select.selectedOptions[0]?.textContent || '');
      select.setAttribute('aria-label', id === 'devices' ? L('text0116') : L('text0118'));
    }
    window.updateDeviceConnection();
    const focus = $('reading-focus'),
      hidden = focus.getAttribute('aria-expanded') === 'false';
    if (focus.getAttribute('aria-pressed') === 'true') {
      focus.title = L(hidden ? 'barsLockedHidden' : 'barsLockedVisible');
      focus.setAttribute('aria-label', focus.title);
      focus.innerHTML = svg('<path d="m14 3 7 7-3 1-4 5 1 3-10-10 3 1 5-4zM10 14l-7 7"/>');
      return;
    }
    focus.title = hidden ? L('text0119') : L('text0120');
    focus.setAttribute('aria-label', hidden ? L('text0121') : L('text0122'));
    focus.innerHTML = svg(
      hidden ? '<path d="m6 12 6-6 6 6M6 18l6-6 6 6"/>' : '<path d="m6 6 6 6 6-6M6 12l6 6 6-6"/>',
    );
  };
  document.addEventListener('change', window.updateControlIcons);
  new MutationObserver(window.updateControlIcons).observe($('devices'), { childList: true });
  const old = window.updateDeviceIcons;
  window.updateDeviceIcons = (stats) => {
    old(stats);
    window.updateControlIcons();
  };
  window.updateControlIcons();
})();
