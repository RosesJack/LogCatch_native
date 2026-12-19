// 进程筛选。展开时冻结显示顺序，连续点选时只更新勾选状态，关闭后一次提交。
(() => {
  const wrapper = document.createElement('span');
  wrapper.className = 'process-search';
  const input = document.createElement('input');
  input.id = 'process-search';
  input.placeholder = L('text0128');
  input.setAttribute('aria-label', L('text0250'));
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-expanded', 'false');
  input.setAttribute('aria-controls', 'process-options');
  const arrow = document.createElement('button');
  arrow.type = 'button';
  arrow.className = 'process-arrow';
  arrow.setAttribute('aria-label', L('text0251'));
  arrow.innerHTML =
    '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5"><path d="m4 6 4 4 4-4"/></svg>';
  const list = document.createElement('div');
  list.id = 'process-options';
  list.className = 'process-popup';
  list.setAttribute('role', 'listbox');
  list.hidden = true;
  document.body.append(list);
  wrapper.append(input, arrow);
  arrow.id = 'process-filter';
  list.setAttribute('aria-multiselectable', 'true');
  $('pause').after(wrapper);
  const en = document.documentElement.lang === 'en';
  // 将超限提示固定在列表底部，长列表滚动后仍能看到。
  const warning = document.createElement('div');
  warning.className = 'process-limit';
  warning.setAttribute('role', 'alert');
  warning.textContent = en ? 'Select up to 10 processes.' : '选择的进程不能超过 10 个';
  warning.hidden = true;
  const names = new Map();
  let request = 0,
    draft = null,
    order = [];
  const label = (id) =>
    names.get(id) || (processNames[id] ? processNames[id] + ' · ' + id : 'PID ' + id);
  window.refreshProcessSummary = summary;
  function summary() {
    const ids = draft ? [...draft] : selectedPids;
    const text =
      ids.length > 1
        ? en
          ? ids.length + ' processes'
          : '已选 ' + ids.length + ' 个进程'
        : ids.length
          ? label(ids[0])
          : '';
    input.placeholder = text || L('text0128');
    input.title = wrapper.title =
      ids
        .map((id) => label(id) + (disabledPids.has(id) ? (en ? ' (paused)' : '（已暂停）') : ''))
        .join('\n') || L('text0128');
    if (!draft) input.value = text;
  }
  function close(commit = true) {
    if (!draft) return;
    const changed =
      commit && (draft.size !== selectedPids.length || selectedPids.some((id) => !draft.has(id)));
    if (changed) {
      selectedPids = [...draft];
      disabledPids = new Set(selectedPids.filter((id) => disabledPids.has(id)));
      processNames = Object.fromEntries(
        selectedPids
          .map((id) => [id, names.get(id)?.split(' · ')[0] || processNames[id]])
          .filter(([, name]) => name && !name.startsWith('PID ')),
      );
    }
    draft = null;
    warning.hidden = true;
    request++;
    ux.close(list);
    input.setAttribute('aria-expanded', 'false');
    summary();
    if (changed) {
      renderFilterChips();
      action(apply);
    }
  }
  function checkRows() {
    for (const row of list.querySelectorAll('[data-pid]')) {
      const id = row.dataset.pid;
      row.setAttribute('aria-selected', String(id ? draft.has(id) : !draft.size));
    }
    summary();
  }
  function toggle(id) {
    if (!draft) return;
    if (!id) draft.clear();
    else if (draft.has(id)) draft.delete(id);
    else if (draft.size >= 10) {
      warning.hidden = false;
      return;
    } else draft.add(id);
    warning.hidden = true;
    checkRows();
  }
  function render() {
    const query = input.value.trim().toLowerCase();
    const fragment = document.createDocumentFragment();
    for (const id of order) {
      const text = id ? label(id) : L('text0128');
      if (query && !text.toLowerCase().includes(query)) continue;
      const row = document.createElement('button');
      row.type = 'button';
      row.dataset.pid = id;
      row.setAttribute('role', 'option');
      row.textContent = row.title =
        text + (disabledPids.has(id) ? (en ? ' (paused)' : '（已暂停）') : '');
      row.onmousedown = (e) => e.preventDefault();
      row.onclick = () => toggle(id);
      fragment.append(row);
    }
    if (!fragment.childElementCount) {
      const empty = document.createElement('span');
      empty.textContent = L('text0252');
      fragment.append(empty);
    }
    list.replaceChildren(fragment, warning);
    checkRows();
    list.scrollTop = 0;
  }
  async function open() {
    if (draft) return;
    const token = ++request;
    const device = devices[$('devices').value];
    draft = new Set(selectedPids);
    input.value = '';
    const bounds = wrapper.getBoundingClientRect();
    ux.open(list);
    list.style.left = Math.max(4, Math.min(bounds.left, innerWidth - list.offsetWidth - 6)) + 'px';
    list.style.top = bounds.bottom + 4 + 'px';
    input.setAttribute('aria-expanded', 'true');
    // 已退出的进程仍保留在已选区，便于查看和取消旧项目恢复的 PID。
    order = [...new Set([...selectedPids, '', ...names.keys()])];
    render();
    if (!device) return;
    try {
      const rows = await api.processes(device);
      if (token !== request) return;
      const keep = new Map([...draft].map((id) => [id, label(id)]));
      names.clear();
      for (const row of rows) {
        const id = String(row.pid);
        if (/^[1-9]\d{0,9}$/.test(id)) names.set(id, row.name + ' · ' + id);
      }
      for (const [id, text] of keep) if (!names.has(id)) names.set(id, text);
      order = [...new Set([...selectedPids, '', ...names.keys()])];
      render();
    } catch (error) {
      if (token === request) feedback(L('text0129') + error.message);
    }
  }
  input.onfocus = input.onclick = () => open();
  input.oninput = () => {
    if (!draft) open();
    render();
  };
  input.onkeydown = (e) => {
    if (e.isComposing) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      open();
      list.querySelector('button')?.focus();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (input.value.trim()) list.querySelector('button')?.click();
      else if (draft) {
        close();
        input.blur();
      } else open();
    }
  };
  arrow.onmousedown = (e) => e.preventDefault();
  arrow.onclick = () => {
    if (draft) {
      close();
      input.blur();
    } else {
      input.focus();
      open();
    }
  };
  document.addEventListener('keydown', (e) => {
    if (!draft) return;
    if (e.key === 'Escape') {
      close(false);
      input.blur();
    } else if (list.contains(e.target) && ['ArrowDown', 'ArrowUp'].includes(e.key)) {
      e.preventDefault();
      const next =
        e.key === 'ArrowDown' ? e.target.nextElementSibling : e.target.previousElementSibling;
      next?.focus();
    }
  });
  const outside = (e) => {
    if (!wrapper.contains(e.target) && !list.contains(e.target)) close();
  };
  document.addEventListener('pointerdown', outside);
  document.addEventListener('focusin', outside);
  window.addEventListener('resize', () => close());
  window.addEventListener('blur', () => close());
  window.resetProcessOptions = () => {
    close(false);
    names.clear();
    summary();
  };
  // 只在采集期间按需查询。优先保留仍存在的同名 PID，异步返回时复核设备与筛选状态。
  let nextCheck = 0,
    checking = false;
  window.refreshProcessIds = async () => {
    const device = devices[$('devices').value],
      ids = selectedPids;
    if (
      !device ||
      paused ||
      draft ||
      checking ||
      !ids.length ||
      dirtyRules ||
      querySubmitting ||
      performance.now() < nextCheck
    )
      return;
    nextCheck = performance.now() + 5000;
    checking = true;
    try {
      const rows = await api.processes(device);
      const current = devices[$('devices').value];
      if (
        draft ||
        ids !== selectedPids ||
        dirtyRules ||
        querySubmitting ||
        paused ||
        current?.id !== device.id ||
        current.kind !== device.kind
      )
        return;
      const next = {},
        nextDisabled = new Set(),
        used = new Set();
      for (const id of ids) {
        const name = processNames[id];
        const match =
          rows.find((row) => String(row.pid) === id && (!name || name === row.name)) ||
          rows.find(
            (row) =>
              row.name === name && !used.has(String(row.pid)) && !ids.includes(String(row.pid)),
          );
        const pid = match ? String(match.pid) : id;
        used.add(pid);
        if (disabledPids.has(id)) nextDisabled.add(pid);
        if (match || name) next[pid] = match?.name || name;
      }
      if (ids.every((id) => used.has(id) && processNames[id] === next[id])) return;
      selectedPids = [...used];
      disabledPids = nextDisabled;
      processNames = next;
      renderFilterChips();
      names.clear();
      summary();
      await apply(true, true);
    } catch (error) {
      /* 设备离线时保留选择，下一轮探测重试。 */
    } finally {
      checking = false;
    }
  };
  $('devices').addEventListener('change', () => {
    const filtered = selectedPids.length > 0;
    selectedPids = [];
    disabledPids.clear();
    renderFilterChips();
    processNames = {};
    window.resetProcessOptions();
    if (filtered) action(apply);
  });
  window.initialLayoutReady.then(summary);
  document.querySelector('.top-controls').prepend($('device-toggle'));
  function fitSelects() {
    const canvas = document.createElement('canvas'),
      ctx = canvas.getContext('2d');
    for (const id of ['mode', 'query-level']) {
      const node = $(id),
        style = getComputedStyle(node);
      ctx.font = [style.fontStyle, style.fontWeight, style.fontSize, style.fontFamily].join(' ');
      node.style.setProperty(
        'width',
        Math.ceil(ctx.measureText(node.selectedOptions[0]?.textContent || '').width) + 36 + 'px',
        'important',
      );
      node.style.setProperty('min-width', '0', 'important');
    }
  }
  // 代码赋值不会触发 change，条件操作需显式同步下拉框宽度。
  window.fitQuerySelects = fitSelects;
  document.addEventListener('change', fitSelects);
  new MutationObserver(fitSelects).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['style'],
  });
  fitSelects();
})();
