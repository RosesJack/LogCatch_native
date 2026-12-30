// 可配置快捷键：命令目录、录入、冲突检查、持久化和默认绑定。
(() => {
  const commands = [
    { id: 'clear-live-window', label: L('clearLiveWindow'), run: clearLiveWindow },
    { id: 'reading-focus', label: L('toggleToolbarShortcut'), run: () => window.toggleImmersiveBars() },
    { id: 'follow-current', label: L('page0046').trim(), run: () => $(shortcutPanel() + '-follow').click() },
    {
      id: 'switch-log-view',
      label: L('text0429'),
      run: () => $(displayOptions.layout === 'hit' ? 'hit-switch-view' : 'all-switch-view').click(),
    },
  ];
  const ids = [
    'feedback',
    'process-filter',
    'open-files',
    'open-directory',
    'device-toggle',
    'refresh',
    'start',
    'stop',
    'pause',
    'clear',
    'project-cache-manager',
    'project-new',
    'apply',
    'add',
    'reset-rules',
    'search-history',
    'favorites-toggle',
    'theme-toggle',
    'fullscreen',
    'demo',
    'adb',
    'hdc',
    'discover-tools',
    'about-toggle',
    'history-oldest',
    'history-go',
    'history-back',
    'match-prev',
    'match-next',
    'all-find-toggle',
    'hit-find-toggle',
    'all-find-prev',
    'all-find-next',
    'hit-find-prev',
    'hit-find-next',
    'all-find-regex',
    'all-find-case',
    'all-find-word',
    'hit-find-regex',
    'hit-find-case',
    'hit-find-word',
    'note-sidebar-toggle',
    'note-sidebar-toggle-all',
    'all-last',
    'hit-last',
    'all-copy',
    'hit-copy',
    'all-export-all',
    'hit-export-all',
    'sensitive',
    'query-regex',
    'query-word',
    'reading-wrap',
    'reading-layout',
    'mode',
    'query-level',
  ];
  for (const id of ids) {
    const node = $(id);
    if (!node) continue;
    commands.push({
      id,
      label:
        (id === 'all-last' && L('jumpAllBottom')) ||
        (id === 'hit-last' && L('jumpHitBottom')) ||
        node.getAttribute('aria-label') ||
        node.title ||
        node.closest('label')?.textContent.trim() ||
        node.textContent.trim() ||
        id,
      run: () => {
        if (node.disabled) return;
        if (node.tagName === 'SELECT') {
          node.focus();
          try {
            if (window.openSelectPopup) window.openSelectPopup(node);
            else node.showPicker();
          } catch {}
        } else node.click();
      },
    });
  }
  commands.push({
    id: 'focus-search',
    label: L('text0430'),
    run: () => {
      $('keyword').focus();
      $('keyword').select();
    },
  });
  const defaults = {
    'switch-log-view': 'Alt+Q',
    'reading-focus': 'Ctrl+Shift+H',
    'clear-live-window': 'Ctrl+Shift+L',
  };
  let bindings = { ...defaults },
    recording = null;
  window.commandKey = (id) => bindings[['all-follow', 'hit-follow'].includes(id) ? 'follow-current' : id] || '';
  window.isToolbarShortcut = (event) => !!bindings['reading-focus'] && key(event) === bindings['reading-focus'];
  const overlay = document.createElement('div');
  overlay.className = 'shortcut-overlay';
  overlay.hidden = true;
  overlay.innerHTML = L('text0431');
  document.body.append(overlay);
  const entry = document.createElement('button');
  entry.id = 'shortcut-settings';
  entry.textContent = L('text0432');
  entry.setAttribute('role', 'menuitem');
  const about = document.querySelector('.compact-menu [data-target="about-toggle"]');
  about.before(entry);
  const close = () => {
    recording = null;
    overlay.hidden = true;
    $('toolbar-more').focus();
  };
  entry.onclick = () => {
    $('toolbar-more').click();
    overlay.hidden = false;
    render();
    $('shortcut-search').focus();
  };
  $('shortcut-close').onclick = close;
  overlay.onpointerdown = (e) => {
    if (e.target === overlay) close();
  };
  function render() {
    const root = $('shortcut-list');
    root.replaceChildren();
    const query = $('shortcut-search').value.trim().toLowerCase();
    for (const command of commands.filter((c) =>
      (c.label + ' ' + c.id).toLowerCase().includes(query),
    )) {
      const row = document.createElement('label'),
        text = document.createElement('span'),
        input = document.createElement('input');
      text.textContent = command.label;
      input.readOnly = true;
      input.value = bindings[command.id] || '';
      input.placeholder = L('text0433');
      input.setAttribute('aria-label', command.label + L('text0434'));
      input.onfocus = () => {
        recording = command.id;
        input.placeholder = L('text0435');
      };
      input.onblur = () => {
        if (recording === command.id) recording = null;
      };
      row.append(text, input);
      root.append(row);
    }
  }
  function key(e) {
    if (['Control', 'Alt', 'Shift', 'Meta'].includes(e.key)) return '';
    let value = e.key.length === 1 ? e.key.toUpperCase() : e.key;
    if (value === ' ') value = 'Space';
    return [
      e.ctrlKey ? 'Ctrl' : '',
      e.altKey ? 'Alt' : '',
      e.shiftKey ? 'Shift' : '',
      e.metaKey ? 'Meta' : '',
      value,
    ]
      .filter(Boolean)
      .join('+');
  }
  async function save(next) {
    try {
      await api.shortcuts({ bindings: next });
      bindings = next;
      $('shortcut-status').textContent = L('text0436');
      render();
    } catch (error) {
      $('shortcut-status').textContent = error.message;
    }
  }
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.isComposing || document.querySelector('.app-question[open],#json-viewer[open]')) return;
      if (!overlay.hidden) {
        if (e.key === 'Escape') {
          e.preventDefault();
          close();
          return;
        }
        if (!recording) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        if (e.repeat) return;
        const id = recording,
          combo = key(e);
        if (!combo) return;
        if (['Delete', 'Backspace'].includes(e.key) && !e.ctrlKey && !e.altKey) {
          save({ ...bindings, [id]: '' });
          return;
        }
        if (!e.ctrlKey && !e.altKey && !e.metaKey && !/^F\d{1,2}$/.test(e.key)) {
          $('shortcut-status').textContent = L('text0437');
          return;
        }
        const conflict = commands.find((c) => c.id !== id && bindings[c.id] === combo);
        if (conflict) {
          $('shortcut-status').textContent = L('text0438') + conflict.label + L('text0439');
          return;
        }
        save({ ...bindings, [id]: combo });
        return;
      }
      const combo = key(e);
      if (!combo) return;
      const command = commands.find((c) => bindings[c.id] === combo);
      if (command) {
        e.preventDefault();
        e.stopImmediatePropagation();
        // 只有切换窗口需要响应长按产生的每次按键，避免其他命令被重复执行。
        if (!e.repeat || command.id === 'switch-log-view') command.run();
      }
    },
    true,
  );
  $('shortcut-search').oninput = render;
  $('shortcut-reset').onclick = () => save({ ...defaults });
  api
    .shortcuts()
    .then((saved) => {
      // Prefer existing user bindings over new defaults, including explicit unbindings.
      const next = { ...saved };
      next['follow-current'] ??= next['all-follow'] || next['hit-follow'] || '';
      delete next['all-follow'];
      delete next['hit-follow'];
      for (const [id, combo] of Object.entries(defaults))
        next[id] ??= Object.values(next).includes(combo) ? '' : combo;
      bindings = next;
      render();
    })
    .catch((error) => notice(error.message));
})();
