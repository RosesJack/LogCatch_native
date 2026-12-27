// 更多菜单中的语言和偏好设置；设置保存后语言重新载入界面，项目数据与后台任务保留。
(() => {
  $('mode').title = L('joinMode');
  const en = window.logcatch.initialTheme.language === 'en';
  const button = document.createElement('button');
  button.id = 'preferences-open';
  button.textContent = L('preferences1');
  document.querySelector('.compact-menu [data-target="about-toggle"]').before(button);
  const panel = document.createElement('dialog');
  // 数字框有独立的内部编辑区，仅允许路径框接受选区操作。
  const pathField = 'input#cache-location, .export-path-pref input[type="text"]';
  panel.addEventListener('selectstart', (event) => {
    if (!event.target.closest(pathField)) event.preventDefault();
  });
  panel.addEventListener('keydown', (event) => {
    if (event.ctrlKey && event.key.toLowerCase() === 'a' && !event.target.closest(pathField))
      event.preventDefault();
  });
  panel.id = 'preferences-dialog';
  panel.innerHTML = `
    <form method="dialog">
      <strong>${L('preferences2')}</strong>
      <label>${L('preferences3')}
        <select id="preferences-language">
          <option value="zh-CN">${L('languageSimplified')}</option>
          <option value="en">English</option>
        </select>
      </label>
      <label>${L('motionLabel')}
        <select id="motion-mode">
          <option value="on">${L('motionOn')}</option>
          <option value="system">${L('motionSystem')}</option>
          <option value="off">${L('motionOff')}</option>
        </select>
      </label>
      <label>${L('immersiveLabel')}
        <select id="immersive-mode">
          <option value="off">${L('motionOff')}</option>
          <option value="on">${L('immersiveOn')}</option>
        </select>
      </label>
      <small id="immersive-hint">${L('immersiveHint')}</small>
      <label>${L('glassLabel')}
        <select id="log-glass">
          <option value="on">${L('immersiveOn')}</option>
          <option value="off">${L('motionOff')}</option>
        </select>
      </label>
      <label>${L('preferences4')}
        <input id="capture-hours" type="number" min="0.01" max="168" step="0.01" required>
      </label>
      <label>${L('preferences5')}
        <input id="capture-gib" type="number" min="0.01" max="1024" step="0.01" required>
      </label>
      <div>
        <button value="cancel" formnovalidate>${L('preferences7')}</button>
        <button type="button" id="preferences-save">${L('preferences8')}</button>
      </div>
      <p id="preferences-status" role="status"></p>
    </form>
  `;
  const manual = document.createElement('label');
  manual.innerHTML =
    '<span>' +
    L('manualSearch') +
    '</span><select id="manual-search"><option value="auto">' +
    L('searchAutomatic') +
    '</option><option value="manual">' +
    L('searchManual') +
    '</option></select>';
  const cache = document.createElement('label');
  cache.innerHTML =
    '<span>' +
    (en ? 'Project cache folder' : '项目缓存路径') +
    '</span><input id="cache-location" type="text">';
  const browse = document.createElement('button');
  browse.type = 'button';
  browse.textContent = en ? 'Browse…' : '浏览…';
  cache.className = 'export-path-pref';
  cache.append(browse);
  browse.onclick = async () => {
    try {
      const folder = await api['choose-cache']();
      if (folder) $('cache-location').value = folder;
    } catch (error) {
      $('preferences-status').textContent = error.message;
    }
  };
  const hint = document.createElement('small');
  hint.textContent = en
    ? 'Applies to new windows. Old projects stay in their original folder. Clear to reset.'
    : '新窗口生效，旧项目保留在原路径，切回即可查看。留空恢复默认。';
  const searchHint = document.createElement('small');
  searchHint.id = 'search-mode-hint';
  searchHint.textContent = L('searchModeHint');
  manual.querySelector('select').setAttribute('aria-describedby', searchHint.id);
  panel.querySelector('form>div').before(manual, searchHint, cache, hint);
  // 移动现有按钮，快捷键与原生选择器继续使用同一套处理逻辑。
  const tools = document.createElement('fieldset');
  tools.className = 'device-tool-settings';
  tools.innerHTML =
    '<legend>' +
    (en ? 'Device tools · saved immediately' : '设备工具 · 修改后立即保存') +
    '</legend>';
  for (const kind of ['adb', 'hdc']) {
    const row = document.createElement('label');
    row.className = 'export-path-pref';
    row.textContent = kind.toUpperCase();
    const path = document.createElement('input');
    path.id = 'pref-' + kind;
    path.readOnly = true;
    path.type = 'text';
    const pick = $(kind);
    pick.type = 'button';
    pick.className = '';
    pick.textContent = browse.textContent;
    pick.hidden = false;
    row.append(path, pick);
    tools.append(row);
  }
  const discoverTools = $('discover-tools');
  discoverTools.type = 'button';
  discoverTools.className = '';
  discoverTools.textContent = L('text0394');
  discoverTools.hidden = false;
  tools.append(discoverTools);
  window.showToolPaths = (data) => {
    for (const kind of ['adb', 'hdc']) {
      const field = $('pref-' + kind);
      field.title = field.value = data[kind] || L('text0397');
    }
  };
  panel.querySelector('form>div').before(tools);
  const paths = [
    ['exportDir', en ? 'Export folder' : '电脑导出目录', en ? 'Ask each time' : '留空使用上次位置'],
    ['hilogTool', 'hilogtool.exe', en ? 'Find in SDK or PATH' : '自动查找 SDK 或 PATH'],
  ];
  for (const [key, title, placeholder] of paths) {
    const row = document.createElement('label');
    row.textContent = title;
    row.className = 'export-path-pref';
    const input = document.createElement('input');
    input.id = 'pref-' + key;
    input.type = 'text';
    input.placeholder = placeholder;
    row.append(input);
    if (key === 'exportDir' || key === 'hilogTool') {
      const choose = browse.cloneNode(true);
      choose.onclick = async () => {
        try {
          const result = await api['choose-cache']({ target: key });
          if (result) input.value = result;
        } catch (error) {
          $('preferences-status').textContent = error.message;
        }
      };
      row.append(choose);
    }
    panel.querySelector('form>div').before(row);
  }
  const pathHint = document.createElement('small');
  pathHint.textContent = en
    ? 'Encoded NEXT logs require hilogtool from the SDK and the device dictionary.'
    : '解析 NEXT 编码日志需要 SDK 中的 hilogtool 和设备数据字典。';
  panel.querySelector('form>div').before(pathHint);
  // 下次打开对话框时重新读取，文件导入弹窗也可以更改非日志文件的处理方式。
  function policy(id, title, choices) {
    const row = document.createElement('label');
    row.textContent = title;
    const select = document.createElement('select');
    select.id = id;
    select.add(new Option(en ? 'Ask every time' : '每次询问', 'ask'));
    for (const [value, label] of choices) select.add(new Option(label, value));
    row.append(select);
    panel.querySelector('form>div').before(row);
    return select;
  }
  const nonLog = policy('non-log-policy', en ? 'Non-log files' : '非日志文件', [
    ['include', en ? 'Include' : '一起加载'],
    ['skip', en ? 'Skip' : '跳过'],
  ]);
  // 内容区单独滚动，标题和保存按钮始终可见。复用原控件以保留校验与快捷键。
  const form = panel.querySelector('form');
  const content = document.createElement('section');
  content.className = 'preference-sections';
  const getRow = (id) => form.querySelector('#' + id).closest('label');
  // 各页保留原表单控件，切换页签不会清空尚未保存的路径或数值。
  const nav = document.createElement('nav');
  nav.setAttribute('role', 'tablist');
  nav.setAttribute('aria-labelledby', 'preferences-title');
  const compact = matchMedia('(max-width: 700px)');
  const syncDirection = () =>
    nav.setAttribute('aria-orientation', compact.matches ? 'horizontal' : 'vertical');
  compact.addEventListener('change', syncDirection);
  syncDirection();
  function activate(index) {
    const changed = content.children[index].hidden;
    for (const [i, tab] of Array.from(nav.children).entries()) {
      tab.tabIndex = i === index ? 0 : -1;
      tab.setAttribute('aria-selected', String(i === index));
      content.children[i].hidden = i !== index;
    }
    content.scrollTop = 0;
    // 快速连续切换只保留最后一次淡入，沿用全局动画偏好。
    if (changed && panel.open)
      ux.play(content, [{ opacity: 0.76 }, { opacity: 1 }], { duration: 120 });
  }
  nav.onkeydown = (e) => {
    const count = nav.children.length;
    const index = Array.from(nav.children).indexOf(e.target);
    const next = {
      Home: 0,
      End: count - 1,
      ArrowUp: index - 1,
      ArrowLeft: index - 1,
      ArrowRight: index + 1,
      ArrowDown: index + 1,
    }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    e.stopPropagation();
    const target = (next + count) % count;
    activate(target);
    nav.children[target].focus();
  };
  // 隐藏页也需要校验。让浏览器能在出错字段上显示原生校验提示。
  form.addEventListener(
    'invalid',
    (event) => {
      const section = event.target.closest('[role="tabpanel"]');
      if (section?.hidden) activate(Array.from(content.children).indexOf(section));
    },
    true,
  );
  function group(key, title, icon, ...rows) {
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.id = 'pref-tab-' + key;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-controls', 'pref-page-' + key);
    tab.innerHTML = `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${icon}"/></svg>`;
    tab.append(title);
    const index = nav.children.length;
    tab.onclick = () => activate(index);
    nav.append(tab);
    const box = document.createElement('section');
    box.id = 'pref-page-' + key;
    box.setAttribute('role', 'tabpanel');
    box.setAttribute('aria-labelledby', tab.id);
    const caption = document.createElement('h3');
    caption.textContent = title;
    box.append(caption, ...rows);
    content.append(box);
  }
  group(
    'general',
    en ? 'General' : '常规',
    'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
    getRow('preferences-language'),
    getRow('motion-mode'),
    getRow('immersive-mode'),
    form.querySelector('#immersive-hint'),
    getRow('log-glass'),
    manual,
    searchHint,
  );
  // 滚动保留和普通采集各自保留容量设置。
  const mode = policy('rolling', en ? 'Capture mode' : '采集模式', [
    ['stop', en ? 'Stop at limit' : '达到上限自动停止'],
    ['rolling', en ? 'Rolling · discard oldest logs (NTFS)' : '滚动采集 · 自动淘汰旧日志（NTFS）'],
  ]);
  mode.remove(0);
  const searchMode = policy('ask-capture', en ? 'Capture on search' : '搜索时提示采集', [
    ['start', en ? 'Start capture' : '搜索时开启采集'],
    ['off', en ? 'Do not start' : '搜索时不开启采集'],
  ]);
  searchMode.insertBefore(searchMode.options[1], searchMode.options[0]);
  const toggle = mode.parentElement,
    prompt = searchMode.parentElement;
  const keep = getRow('capture-gib').cloneNode(true);
  keep.querySelector('input').id = 'capture-keep';
  keep.firstChild.textContent = en ? 'Retain recent logs (GiB)' : '保留最近日志（GiB）';
  const warning = document.createElement('small');
  warning.textContent = en
    ? 'Eviction permanently removes old logs and clears result history. No time limit.'
    : '不限制时长。轮转会永久删除较早的日志并清空结果历史。';
  const syncMode = () => {
    const rolling = mode.value === 'rolling';
    for (const id of ['capture-hours', 'capture-gib', 'capture-keep']) {
      const hide = id === 'capture-keep' ? !rolling : rolling;
      $(id).disabled = hide;
      getRow(id).style.display = hide ? 'none' : '';
    }
    warning.hidden = !rolling;
  };
  toggle.onchange = syncMode;
  group(
    'capture',
    en ? 'Live capture' : '实时采集',
    'M2 12h5l3-8 4 16 3-8h5',
    toggle,
    keep,
    warning,
    getRow('capture-hours'),
    getRow('capture-gib'),
    prompt,
  );
  group(
    'files',
    en ? 'Files and storage' : '文件与存储',
    'M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 10h18',
    nonLog.closest('label'),
    cache,
    hint,
    getRow('pref-exportDir'),
  );
  const sdk = getRow('pref-hilogTool');
  group(
    'tools',
    en ? 'Device tools' : '设备工具',
    'M7 3h10a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM10 17h4',
    tools,
    sdk,
    pathHint,
  );
  tools.querySelector('legend').textContent = en
    ? 'ADB and HDC paths are saved immediately'
    : 'ADB 和 HDC 路径修改后立即保存';
  form.querySelector('strong').after(nav, content);
  form.querySelector('strong').id = 'preferences-title';
  panel.setAttribute('aria-labelledby', 'preferences-title');
  form.querySelector(':scope > div').prepend(form.querySelector('#preferences-status'));
  document.body.append(panel);
  button.onclick = async () => {
    $('toolbar-more').click();
    const limits = await api['capture-limits']();
    const prefs = await api.preferences();
    window.showToolPaths(await api.settings());
    for (const [key] of paths) $('pref-' + key).value = prefs.exportPaths[key];
    $('motion-mode').value = ux.mode;
    $('log-glass').value = localStorage.getItem('log-glass') || 'on';
    $('immersive-mode').value = localStorage.getItem('immersive-mode') || 'on';
    nonLog.value = prefs.nonLogPolicy || 'include';
    mode.value = limits.rolling ? 'rolling' : 'stop';
    $('capture-keep').value = limits.keep || 3;
    searchMode.value =
      localStorage.getItem('captureSearch') ||
      (localStorage.getItem('skipCapturePrompt') ? 'off' : 'ask');
    syncMode();
    $('capture-hours').value = limits.hours;
    $('capture-gib').value = limits.gib;
    $('preferences-language').value = en ? 'en' : 'zh-CN';
    $('cache-location').defaultValue = $('cache-location').value = await api['cache-location']();
    $('preferences-status').textContent = '';
    activate(0);
    panel.showModal();
  };
  $('preferences-save').onclick = async () => {
    if (!panel.querySelector('form').reportValidity()) return;
    try {
      const path = $('cache-location');
      if (path.value !== path.defaultValue)
        await api['cache-location']({ path: path.value.trim() });
      await api['capture-limits']({
        rolling: mode.value === 'rolling',
        keep: Number($('capture-keep').value),
        hours: Number($('capture-hours').value),
        gib: Number($('capture-gib').value),
      });
      const language = $('preferences-language').value;
      window.manualSearch = $('manual-search').value === 'manual';
      await api.preferences({
        ...Object.fromEntries(paths.map(([key]) => [key, $('pref-' + key).value.trim()])),
        language,
        manualSearch: window.manualSearch,
        nonLogPolicy: nonLog.value,
      });
      localStorage.setItem('captureSearch', searchMode.value);
      localStorage.removeItem('skipCapturePrompt');
      ux.setMode($('motion-mode').value);
      localStorage.setItem('immersive-mode', $('immersive-mode').value);
      localStorage.setItem('log-glass', $('log-glass').value);
      window.setLogGlass($('log-glass').value === 'on');
      window.setImmersiveReading($('immersive-mode').value === 'on');
      panel.close();
    } catch (error) {
      $('preferences-status').textContent = error.message;
    }
  };
  // 在感知均匀的 OKLab 空间中，优先选与所有已有条件距离都较远的颜色。
  // 仅在规则变化或用户主动换色时采样，不参与日志渲染。
  function lab(hex) {
    const [r, g, b] = [1, 3, 5].map((i) => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    const l = Math.cbrt(0.41222 * r + 0.53633 * g + 0.05145 * b),
      m = Math.cbrt(0.2119 * r + 0.6807 * g + 0.1074 * b),
      s = Math.cbrt(0.0883 * r + 0.28172 * g + 0.62998 * b);
    return [
      0.21045 * l + 0.79362 * m - 0.00407 * s,
      1.978 * l - 2.429 * m + 0.451 * s,
      0.0259 * l + 0.7828 * m - 0.8087 * s,
    ];
  }
  window.randomRuleColor = () => {
    const used = rules.map((r) => lab(r.color));
    let best = '',
      score = -1;
    const light = document.body.dataset.theme === 'light';
    for (let i = 0; i < 512; i++) {
      const hex =
        '#' +
        Math.floor(Math.random() * 0x1000000)
          .toString(16)
          .padStart(6, '0');
      const [l, a, b] = lab(hex);
      if ((light ? l < 0.37 || l > 0.67 : l < 0.63 || l > 0.93) || a * a + b * b < 0.006) continue;
      const distance = Math.min(
        ...used.map(([x, y, z]) => (l - x) ** 2 + (a - y) ** 2 + (b - z) ** 2),
      );
      if (distance > 0.032) return hex;
      if (distance > score) {
        score = distance;
        best = hex;
      }
    }
    return best || '#f78241';
  };
  const color = $('color'),
    colors = document.createElement('div');
  let random = true;
  const auto = document.createElement('button'),
    custom = document.createElement('button');
  colors.className = 'compact-menu rule-color-menu';
  colors.hidden = true;
  auto.className = 'color-chip spectrum';
  custom.className = 'color-chip picker';
  custom.title = en ? 'Choose fixed color…' : '选择固定颜色…';
  colors.append(auto, custom);
  document.body.append(colors);
  window.refreshRuleColor = () => {
    if (random) color.value = window.randomRuleColor();
    const title = en ? 'Random color' : '随机颜色';
    auto.title = title;
    auto.setAttribute('aria-label', title);
    custom.setAttribute(
      'aria-label',
      custom.title || custom.dataset.tip || custom.getAttribute('aria-label'),
    );
    auto.style.setProperty('--chip', color.value);
    color.parentElement.style.setProperty('--chip', color.value);
    color.removeAttribute('title');
    color.parentElement.removeAttribute('title');
    color.parentElement.dataset.tip = random ? title : L('text0287');
    color.parentElement.classList.toggle('random-color', random);
  };
  color.addEventListener('click', (e) => {
    e.preventDefault();
    const r = color.getBoundingClientRect();
    if (!colors.hidden && !colors.dataset.uxClosing) return ux.close(colors);
    ux.open(colors);
    colors.style.left = Math.max(6, Math.min(innerWidth - colors.offsetWidth - 6, r.left)) + 'px';
    colors.style.top = r.bottom + 5 + 'px';
  });
  auto.onclick = () => {
    random = true;
    window.refreshRuleColor();
    ux.close(colors);
    action(() => api.preferences({ randomColor: true }));
  };
  custom.onclick = () => {
    ux.close(colors);
    color.showPicker();
  };
  document.addEventListener('pointerdown', (e) => {
    if (!colors.hidden && !colors.contains(e.target) && e.target !== color) ux.close(colors);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') ux.close(colors);
  });
  api.preferences().then((value) => {
    window.manualSearch = !!value.manualSearch;
    $('manual-search').value = window.manualSearch ? 'manual' : 'auto';
    $('color').value = value.queryColor;
    random = value.randomColor !== false;
    window.refreshRuleColor();
  });
  color.addEventListener('change', () => {
    random = false;
    window.refreshRuleColor();
    action(() => api.preferences({ queryColor: color.value, randomColor: false }));
  });
})();
