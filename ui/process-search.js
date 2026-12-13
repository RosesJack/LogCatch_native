// 可搜索进程下拉层：名称/PID 过滤、滚动列表、焦点状态及选择同步。
// Searchable, bounded popup; the hidden select owns the selected PID.
(() => {
  $('query-logic-help')?.remove();
  const select = $('process-filter');
  select.hidden = true;
  const wrapper = document.createElement('span');
  wrapper.className = 'process-search';
  const input = document.createElement('input');
  input.id = 'process-search';
  input.placeholder = L('text0128');
  input.setAttribute('aria-label', L('text0250'));
  input.setAttribute('role', 'combobox');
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
  select.after(wrapper);
  let opened = false,
    query = '';
  function close() {
    opened = false;
    list.hidden = true;
    input.setAttribute('aria-expanded', 'false');
  }
  function render() {
    list.replaceChildren();
    for (const source of [...select.options].filter(
      (o) =>
        !query ||
        ((o.textContent || '') + ' ' + o.value).toLowerCase().includes(query.toLowerCase()),
    )) {
      const row = document.createElement('button');
      row.type = 'button';
      row.textContent = source.value ? source.textContent : L('text0128');
      row.title = row.textContent;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(source.value === select.value));
      row.onmousedown = (e) => e.preventDefault();
      row.onclick = () => {
        select.value = source.value;
        input.value = source.value ? source.textContent : '';
        close();
        input.blur();
        select.dispatchEvent(new Event('change'));
      };
      list.append(row);
    }
    if (!list.children.length) {
      const empty = document.createElement('span');
      empty.textContent = L('text0252');
      list.append(empty);
    }
  }
  function open() {
    opened = true;
    query = '';
    const bounds = wrapper.getBoundingClientRect();
    list.style.left = bounds.left + 'px';
    list.style.top = bounds.bottom + 4 + 'px';
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    render();
    select.onfocus?.();
  }
  input.onfocus = () => {
    if (!opened) open();
  };
  input.oninput = () => {
    if (!opened) open();
    query = input.value;
    render();
  };
  input.onkeydown = (e) => {
    if (e.key === 'Escape') {
      close();
      input.blur();
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!opened) open();
      list.querySelector('button')?.focus();
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      list.querySelector('button')?.click();
    }
  };
  arrow.onmousedown = (e) => e.preventDefault();
  arrow.onclick = () => {
    if (opened) close();
    else open();
  };
  new MutationObserver(() => {
    if (opened) render();
  }).observe(select, { childList: true });
  select.addEventListener('change', () => {
    input.value = select.value ? select.selectedOptions[0]?.textContent || '' : '';
    wrapper.title = input.title = input.value || L('text0128');
  });
  document.addEventListener('pointerdown', (e) => {
    if (!wrapper.contains(e.target) && !list.contains(e.target)) close();
  });
  window.addEventListener('resize', close);
  $('devices').addEventListener('change', () => {
    input.value = '';
    close();
  });
  api.onExternalFiles((result) => {
    if (result.cleared) {
      input.value = '';
      close();
    }
  });
  wrapper.addEventListener('pointerenter', () => {
    wrapper.title = input.title = select.value
      ? select.selectedOptions[0]?.textContent || ''
      : L('text0128');
  });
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
