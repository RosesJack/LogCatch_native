// 主题配置、选中文字追加条件及分面板查找。定位结果可以跨越当前渲染的切片。
(() => {
  // 二级菜单独立挂载到 body，避免一级菜单的滚动、边框和动画造成裁剪。
  const colorMenu = document.createElement('div');
  colorMenu.className = 'selection-color-menu';
  colorMenu.setAttribute('role', 'menu');
  colorMenu.hidden = true;
  document.body.append(colorMenu);
  let colorTimer = null,
    activeColorButton = null;
  const hideColors = () => {
    clearTimeout(colorTimer);
    colorMenu.hidden = true;
    activeColorButton?.setAttribute('aria-expanded', 'false');
    activeColorButton = null;
  };
  window.closeSelectionColors = hideColors;
  window.isSelectionColorTarget = (node) => colorMenu.contains(node);
  const scheduleHide = () => {
    clearTimeout(colorTimer);
    colorTimer = setTimeout(hideColors, 220);
  };
  colorMenu.onpointerenter = () => clearTimeout(colorTimer);
  colorMenu.onpointerleave = scheduleHide;
  window.addEventListener('resize', hideColors);
  window.appendSelectionSearch = (menu, text) => {
    hideColors();
    for (const [label, mode] of [
      [L('text0496'), 'all'],
      [L('text0497'), 'any'],
    ]) {
      const button = document.createElement('button');
      button.className = 'selection-search-action';
      button.textContent = label + ' ›';
      button.setAttribute('role', 'menuitem');
      button.setAttribute('aria-haspopup', 'menu');
      button.setAttribute('aria-expanded', 'false');
      button.disabled =
        !text ||
        text.length > 65536 ||
        text.includes(String.fromCharCode(10)) ||
        text.includes(String.fromCharCode(13));
      const execute = (selectedColor) => {
        hideColors();
        closeCopyMenu();
        action(async () => {
          let value = text;
          if ($('query-regex').checked)
            value = [...text]
              .map((char) =>
                ('.*+?^$()|[]{}' + String.fromCharCode(92)).includes(char)
                  ? String.fromCharCode(92) + char
                  : char,
              )
              .join('');
          if (value.length > 65536 || rules.length >= 30) throw Error(L('text0498'));
          rules = rules.map((r) => ({ ...r, join: r.join || $('mode').value }));
          rules.push({
            ...matchFlags(),
            text: value,
            color: selectedColor,
            join: mode,
          });
          await api['search-history']({ text }).then(window.updateSearchHistory);
          $('mode').value = mode;
          $('keyword').value = '';
          getSelection().removeAllRanges();
          selecting = false;
          renderRules();
          await apply();
        });
      };
      const open = () => {
        if (button.disabled) return;
        clearTimeout(colorTimer);
        activeColorButton?.setAttribute('aria-expanded', 'false');
        activeColorButton = button;
        button.setAttribute('aria-expanded', 'true');
        colorMenu.replaceChildren();
        for (const color of [
          '#fbbf24',
          '#fb7185',
          '#60a5fa',
          '#5eead4',
          '#c4b5fd',
          '#f97316',
          '#22c55e',
          '#e879f9',
        ]) {
          const swatch = document.createElement('button');
          swatch.type = 'button';
          swatch.className = 'selection-swatch';
          swatch.style.setProperty('--swatch', color);
          swatch.setAttribute('aria-label', L('text0499') + color);
          swatch.title = color;
          swatch.onclick = () => execute(color);
          colorMenu.append(swatch);
        }
        const random = document.createElement('button');
        random.className = 'color-chip spectrum';
        const next = window.randomRuleColor();
        random.style.setProperty('--chip', next);
        random.title = document.documentElement.lang === 'en' ? 'Random color' : '随机颜色';
        random.setAttribute('aria-label', random.title);
        random.onclick = () => execute(next);
        const custom = document.createElement('input');
        custom.type = 'color';
        custom.value = $('color').value;
        custom.hidden = true;
        custom.onchange = () => execute(custom.value);
        const picker = document.createElement('button');
        picker.className = 'color-chip picker';
        picker.title = L('text0500');
        picker.setAttribute('aria-label', picker.title);
        picker.onclick = () => custom.showPicker();
        colorMenu.append(random, picker, custom);
        colorMenu.hidden = false;
        const bounds = button.getBoundingClientRect(),
          parent = menu.getBoundingClientRect(),
          width = colorMenu.offsetWidth,
          height = colorMenu.offsetHeight;
        const left =
          parent.right + width < innerWidth - 8 ? parent.right - 1 : parent.left - width + 1;
        colorMenu.style.left = Math.max(8, Math.min(left, innerWidth - width - 8)) + 'px';
        colorMenu.style.right = 'auto';
        colorMenu.style.top = Math.max(8, Math.min(bounds.top, innerHeight - height - 8)) + 'px';
      };
      button.onpointerenter = open;
      button.onfocus = open;
      button.onclick = open;
      button.onpointerleave = (e) => {
        if (!colorMenu.contains(e.relatedTarget)) scheduleHide();
      };
      button.onkeydown = (e) => {
        if (e.key === 'ArrowRight') {
          e.preventDefault();
          open();
          colorMenu.querySelector('button').focus();
        }
      };
      menu.append(button);
    }
  };
  const themeButton = document.createElement('button');
  themeButton.id = 'theme-toggle';
  themeButton.textContent = L('text0268');
  readingTools.append(themeButton);
  const panel = document.createElement('section');
  panel.className = 'theme-panel';
  panel.id = 'theme-panel';
  panel.hidden = true;
  panel.innerHTML = L('text0503');
  document.body.append(panel);
  const sharing = document.createElement('div');
  sharing.className = 'theme-share';
  for (const type of ['export', 'import']) {
    const button = document.createElement('button');
    button.id = 'theme-' + type;
    button.textContent = type === 'export' ? L('text0504') : L('text0505');
    button.onclick = () =>
      action(async () => {
        const result = await api['theme-share']({ type });
        if (result?.folder) window.showLogTip(L('text0506'), result.folder);
        if (result && type === 'import') applyTheme(result);
        if (result)
          $('theme-status').textContent = type === 'export' ? L('text0506') : L('text0507');
      });
    sharing.append(button);
  }
  panel.querySelector('#theme-reset').before(sharing);
  const severityLevels = ['V', 'D', 'I', 'W', 'E', 'F'];
  const colorGroup = document.createElement('fieldset');
  colorGroup.className = 'level-colors';
  colorGroup.innerHTML = L('text0508');
  panel.querySelector('p').before(colorGroup);
  for (const [index, level] of severityLevels.entries()) {
    const label = document.createElement('label');
    label.textContent =
      level + ' · ' + ['Verbose', 'Debug', 'Info', 'Warn', 'Error', 'Fatal'][index];
    const input = document.createElement('input');
    input.type = 'color';
    input.id = 'theme-level-' + level;
    input.setAttribute('aria-label', level + L('text0509'));
    input.onchange = () => {
      theme = { ...theme, levelColors: { ...theme.levelColors, [level]: input.value } };
      saveTheme();
    };
    label.append(input);
    colorGroup.querySelector('.level-color-grid').append(label);
  }
  $('theme-level-reset').onclick = async () => {
    try {
      applyTheme(await api.theme({ ...theme, levelColors: {} }));
      $('theme-status').textContent = L('text0510');
    } catch (error) {
      $('theme-status').textContent = error.message;
    }
  };
  let theme = { size: 12, font: 'Consolas', preset: 'dark', background: '#0e151f' };
  function applyTheme(data) {
    const oldHeight = logRowHeight();
    const positions = {};
    for (const name of ['all', 'hit']) positions[name] = $(`${name}-body`).scrollTop / oldHeight;
    theme = data;
    const root = document.documentElement;
    root.style.setProperty('--ui-font-size', (data.uiSize || 13) + 'px');
    root.style.setProperty(
      '--ui-font',
      JSON.stringify(data.uiFont || 'Segoe UI') + ', "Microsoft YaHei", sans-serif',
    );
    root.style.backgroundColor = data.palette.surface;
    root.style.colorScheme = data.palette?.scheme || 'dark';
    for (const [key, value] of Object.entries(data.palette || {}))
      root.style.setProperty('--ui-' + key, value);
    root.style.setProperty('--log-font-size', data.size + 'px');
    root.style.setProperty('--log-font', JSON.stringify(data.font) + ', monospace');
    root.style.setProperty('--log-row-height', Math.ceil(data.size * 1.6) + 5 + 'px');
    root.style.setProperty('--log-line-height', Math.ceil(data.size * 1.6) + 4 + 'px');
    root.style.setProperty('--log-background', data.background);
    root.style.setProperty(
      '--log-foreground',
      parseInt(data.background.slice(1, 3), 16) * 0.299 +
        parseInt(data.background.slice(3, 5), 16) * 0.587 +
        parseInt(data.background.slice(5, 7), 16) * 0.114 >
        145
        ? '#263445'
        : '#a8bed4',
    );
    document.body.dataset.theme = data.preset;
    $('theme-rowDividers').checked = data.rowDividers !== false;
    root.classList.toggle('hide-log-dividers', data.rowDividers === false);
    for (const level of severityLevels)
      $('theme-level-' + level).value = data.palette['level' + level];
    for (const key of ['size', 'font', 'uiSize', 'uiFont', 'preset', 'background'])
      $('theme-' + key).value = data[key];
    for (const name of ['all', 'hit']) {
      const body = $(name + '-body');
      if (body.classList.contains('virtual-page') && views[name].data) {
        body.scrollTop = positions[name] * logRowHeight();
        delete body.dataset.virtualWindow;
        renderView(name, views[name].data, true);
      }
      if ($(name + '-follow').checked) body.scrollTop = body.scrollHeight;
    }
  }
  async function saveTheme() {
    try {
      const data = {
        levelColors: theme.levelColors || {},
        rowDividers: $('theme-rowDividers').checked,
        uiSize: Number($('theme-uiSize').value),
        uiFont: $('theme-uiFont').value,
        size: Number($('theme-size').value),
        font: $('theme-font').value,
        preset: $('theme-preset').value,
        background: $('theme-background').value,
      };
      if (!Number.isInteger(data.uiSize) || data.uiSize < 10 || data.uiSize > 22)
        throw Error(L('text0511'));
      if (!Number.isInteger(data.size) || data.size < 10 || data.size > 28)
        throw Error(L('text0512'));
      applyTheme(await api.theme(data));
      $('theme-status').textContent = L('text0436');
    } catch (error) {
      $('theme-status').textContent = error.message;
    }
  }
  themeButton.onclick = () =>
    panel.hidden || panel.dataset.uxClosing ? ux.open(panel) : ux.close(panel);
  $('theme-close').onclick = () => ux.close(panel);
  $('theme-reset').onclick = async () => {
    try {
      applyTheme(await api.theme({}));
      $('theme-status').textContent = L('text0513');
    } catch (error) {
      $('theme-status').textContent = error.message;
    }
  };
  for (const key of ['size', 'font', 'uiSize', 'uiFont', 'background', 'rowDividers'])
    $('theme-' + key).onchange = saveTheme;
  $('theme-preset').onchange = () => {
    $('theme-background').value = { dark: '#0e151f', light: '#ffffff', midnight: '#0b1730' }[
      $('theme-preset').value
    ];
    saveTheme();
  };
  api.settings().then((settings) => {
    if (settings.theme) applyTheme(settings.theme);
  });
  const finds = { all: {}, hit: {} };
  window.localFindHold = (name) => !!finds[name].pinned;
  function clearMarks(content) {
    for (const mark of content.querySelectorAll('.page-find-hit'))
      mark.replaceWith(...mark.childNodes);
    content.normalize();
  }
  window.decorateFindRow = (name, row, content) => {
    clearMarks(content);
    const state = finds[name],
      ranges = state.byId?.get(row.id);
    if (!ranges) return;
    const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT),
      nodes = [];
    let node;
    while ((node = walker.nextNode()))
      if (!node.parentElement.closest('.file-source')) nodes.push(node);
    let offset = 0;
    for (const text of nodes) {
      const value = text.nodeValue,
        start = offset,
        end = start + value.length;
      offset = end;
      const overlaps = ranges.filter((range) => range.start < end && range.end > start);
      if (!overlaps.length) continue;
      const fragment = document.createDocumentFragment();
      let at = 0;
      for (const range of overlaps) {
        const from = Math.max(0, range.start - start),
          to = Math.min(value.length, range.end - start);
        fragment.append(document.createTextNode(value.slice(at, from)));
        const mark = document.createElement('mark');
        mark.className = 'page-find-hit' + (range.index === state.index ? ' find-current' : '');
        mark.dataset.findIndex = range.index;
        mark.textContent = value.slice(from, to);
        fragment.append(mark);
        at = to;
      }
      fragment.append(document.createTextNode(value.slice(at)));
      text.replaceWith(fragment);
    }
  };
  window.refreshFindDecorations = () => {
    for (const name of ['all', 'hit']) {
      const state = finds[name];
      if (!state.pinned) continue;
      for (const node of $(name + '-body').querySelectorAll('.log-row')) {
        const row = views[name].data?.rows.find((row) => String(row.id) === node.dataset.id);
        if (row) decorateFindRow(name, row, node.querySelector('.log-text'));
      }
    }
  };
  function release(name) {
    const state = finds[name];
    state.token = (state.token || 0) + 1;
    api['find-cancel']({ channel: name }).catch(() => {});
    $(name + '-find-count').classList.remove('find-busy');
    $(name + '-body').removeAttribute('aria-busy');
    state.pinned = false;
    state.byId = null;
    state.matches = [];
    state.index = -1;
    for (const content of $(name + '-body').querySelectorAll('.log-text')) clearMarks(content);
    $(name + '-find-count').textContent = L('text0514');
  }
  const carets = { all: null, hit: null };
  let caretVersion = 0;
  document.addEventListener('selectionchange', () => {
    const selection = getSelection();
    const element = selection?.anchorNode?.parentElement;
    const row = element?.closest('.log-row');
    const panel = element?.closest('.log-body');
    if (!row || !panel) return;
    const name = panel.id === 'hit-body' ? 'hit' : 'all';
    const content = row.querySelector('.log-text');
    if (!content?.contains(selection.anchorNode)) return;
    const range = document.createRange();
    range.selectNodeContents(content);
    range.setEnd(selection.anchorNode, selection.anchorOffset);
    carets[name] = {
      id: Number(row.dataset.id),
      offset: range.toString().length,
      version: ++caretVersion,
    };
  });
  async function runFind(name, direction = 1, advance = false) {
    const state = finds[name],
      query = $(name + '-find-query').value;
    if (!query) {
      release(name);
      api['find-cancel']({ channel: name });
      return;
    }
    // 仅提交新查找时记一次，连续上一个/下一个不重复写设置。
    if (!advance && query.trim() && window.recentTerms?.[0] !== query)
      api['search-history']({ text: query })
        .then(window.updateSearchHistory)
        .catch(() => {});
    const token = (state.token = (state.token || 0) + 1);
    state.pinned = true;
    const body = $(name + '-body'),
      bounds = body.getBoundingClientRect();
    const visible = [...body.querySelectorAll('.log-row')].find(
      (row) => row.getBoundingClientRect().bottom >= bounds.top,
    );
    // 连续查找从上次命中的边界继续。用户手动移动光标后，改从新光标或首个可见行开始。
    const anchor =
      advance && state.current && state.caretVersion === carets[name]?.version
        ? { id: state.current.id, offset: direction > 0 ? state.current.end : state.current.start }
        : carets[name] || { id: Number(visible?.dataset.id || 0), offset: 0 };
    body.setAttribute('aria-busy', 'true');
    // 保留上一条结果直到慢查询确实需要显示进度，避免连续 Enter 时状态来回闪动。
    const loading = setTimeout(() => {
      if (token !== state.token) return;
      $(name + '-find-count').textContent = L('text0515');
      $(name + '-find-count').classList.add('find-busy');
    }, 180);
    state.caretVersion = carets[name]?.version;
    try {
      const result = await api['find-global']({
        channel: name,
        filtered: name === 'hit',
        query,
        anchor: anchor.id,
        offset: anchor.offset,
        direction,
        options: {
          regex: $(name + '-find-regex').checked,
          sensitive: $(name + '-find-case').checked,
          scope: $(name + '-find-scope').value,
        },
      });
      if (token !== state.token) return;
      if (!result.match) {
        state.matches = [];
        state.byId = null;
        $(name + '-find-count').textContent = result.whitespaceMismatch
          ? L('findSpacingMismatch')
          : L('text0516');
        $(name + '-find-count').dataset.tip = result.whitespaceMismatch
          ? L('findSpacingHint')
          : L('findAcrossPagesHint');
        refreshFindDecorations();
        return;
      }
      const match = result.match;
      state.current = match;
      const filtered = name === 'hit';
      let page;
      // 查询重建时排名可能继续变化，必须确认目标实际位于返回页才完成定位。
      for (;;) {
        const located = await api.locate({ line: match.id, filtered });
        if (token !== state.token) return;
        if (result.revision !== located.revision) throw Error(L('text0248'));
        page = await api.page({ page: located.page, filtered });
        if (token !== state.token) return;
        if (page.revision !== result.revision) throw Error(L('text0248'));
        if (page.rows.some((row) => row.id === match.id)) break;
        const stats = await api.stats();
        if (!stats.indexing) throw Error(L('text0386'));
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      views[name].page = page.page;
      stopFollowing(name);
      state.byId = new Map([[match.id, [{ ...match, index: 0 }]]]);
      state.matches = [match];
      state.index = 0;
      sizeGeneration++;
      window.resetContinuousPages?.();
      renderView(name, page, true);
      const targetBody = $(name + '-body');
      refreshFindDecorations();
      targetBody
        .querySelector('[data-find-index="0"]')
        ?.scrollIntoView({ block: 'center', inline: 'nearest' });
      $(name + '-find-count').textContent = L('text0517');
      $(name + '-find-count').dataset.tip = L('findAcrossPagesHint');
    } catch (error) {
      if (token === state.token) $(name + '-find-count').textContent = error.message;
    } finally {
      clearTimeout(loading);
      if (token === state.token) {
        body.removeAttribute('aria-busy');
        $(name + '-find-count').classList.remove('find-busy');
      }
    }
  }
  function moveFind(name, direction) {
    runFind(name, direction, true);
  }
  for (const name of ['all', 'hit']) {
    const logBody = $(name + '-body');
    logBody.contentEditable = logBody.querySelector('.log-text') ? 'true' : 'false';
    logBody.spellcheck = false;
    logBody.setAttribute('aria-readonly', 'true');
    logBody.addEventListener('beforeinput', (event) => event.preventDefault());
    logBody.addEventListener('paste', (event) => event.preventDefault());
    logBody.addEventListener('drop', (event) => event.preventDefault());
    const state = finds[name],
      bar = document.createElement('div');
    bar.className = 'page-find';
    bar.id = name + '-find';
    bar.hidden = true;
    bar.innerHTML =
      '<input id="' +
      name +
      L('text0518') +
      name +
      L('text0519') +
      name +
      '-find-case" type="checkbox">Aa</label><select id="' +
      name +
      L('text0520') +
      name +
      L('text0521') +
      name +
      L('text0522') +
      name +
      '-find-close">×</button><span id="' +
      name +
      L('text0523');
    $(name + '-panel')
      .querySelector('.column-head')
      .before(bar);
    const button = document.createElement('button');
    button.className = 'find-toggle';
    button.id = name + '-find-toggle';
    button.textContent = L('text0524');
    $(name + '-panel')
      .querySelector('.panel-head>div')
      .append(button);
    const field = $(name + '-find-query');
    let pendingSelection = '';
    const selected = () => (selectedLogBody() === $(name + '-body') ? selectionText() : '');
    button.onpointerdown = () => {
      pendingSelection = selected();
    };
    button.onclick = () => {
      if (!bar.hidden && !bar.dataset.uxClosing) {
        $(name + '-find-close').click();
        return;
      }
      field.value = pendingSelection || selected();
      pendingSelection = '';
      ux.open(bar);
      field.focus();
      field.select();
    };
    $(name + '-find-close').onclick = () => {
      pendingSelection = '';
      field.value = '';
      release(name);
      ux.close(bar);
      lastFetchKey = '';
      scheduleRefresh();
    };
    field.setAttribute('aria-label', field.placeholder);
    field.dataset.tip = L('findAcrossPagesHint');
    // 清空、编辑与切换匹配方式只取消旧任务，按回车或方向按钮才开始查找。
    const invalidateFind = () => {
      release(name);
      if ($(name + '-find-query').value) $(name + '-find-count').textContent = L('findReady');
      $(name + '-find-count').dataset.tip = L('findAcrossPagesHint');
    };
    $(name + '-find-query').oninput = invalidateFind;
    // 首次查找也要保留方向，键盘和按钮共用同一套定位逻辑。
    const step = (direction) =>
      state.matches?.length ? moveFind(name, direction) : runFind(name, direction);
    field.onkeydown = (event) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Enter') {
        event.preventDefault();
        event.stopPropagation();
        step(event.shiftKey ? -1 : 1);
      }
      if (event.key === 'Escape') $(name + '-find-close').click();
    };
    for (const suffix of ['regex', 'case', 'scope'])
      $(name + '-find-' + suffix).onchange = invalidateFind;
    $(name + '-find-next').onclick = () => step(1);
    $(name + '-find-prev').onclick = () => step(-1);
  }
  window.releaseLocalFind = () => {
    release('all');
    release('hit');
  };
  for (const input of document.querySelectorAll('.page-jump'))
    input.addEventListener(
      'keydown',
      (event) => {
        if (event.key === 'Enter') releaseLocalFind();
      },
      true,
    );
  for (const id of [
    'apply',
    'add',
    'reset-rules',
    'open-files',
    'demo',
    'start',
    'clear',
    'history-go',
    'history-back',
    'history-oldest',
    'match-next',
    'match-prev',
    'clean-run',
  ])
    $(id).addEventListener(
      'click',
      () => {
        release('all');
        release('hit');
      },
      true,
    );
  for (const name of ['all', 'hit']) {
    for (const suffix of ['prev', 'next', 'last'])
      $(name + '-' + suffix).addEventListener('click', () => release(name), true);
    for (const suffix of ['follow'])
      $(name + '-' + suffix).addEventListener('change', () => release(name), true);
  }
  document.addEventListener(
    'pointerdown',
    (event) => {
      if (!panel.hidden && !panel.contains(event.target) && !themeButton.contains(event.target))
        ux.close(panel);
    },
    true,
  );
  document.addEventListener('keydown', (event) => {
    if (event.ctrlKey && event.key.toLowerCase() === 'f') {
      event.preventDefault();
      const name = focusedLog || 'all';
      if ($(name + '-find').hidden || $(name + '-find').dataset.uxClosing)
        $(name + '-find-toggle').click();
      else if (selectedLogBody() === $(name + '-body'))
        $(name + '-find-query').value = selectionText();
      $(name + '-find-query').focus();
    }
    if (event.key === 'Escape') ux.close(panel);
  });
})();
