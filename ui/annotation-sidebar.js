// 全部标注侧栏：紧凑列表、搜索、编辑删除及可取消定位反馈。
(() => {
  const panels = document.querySelector('.panels'),
    grid = document.createElement('div');
  grid.className = 'reading-grid';
  panels.before(grid);
  grid.append(panels);
  const sidebar = document.createElement('aside');
  sidebar.id = 'annotation-sidebar';
  sidebar.innerHTML = L('text0044');
  grid.append(sidebar);
  const list = $('note-sidebar-list'),
    heights = new Map(),
    buttons = [];
  let notes = {},
    contexts = {},
    shown = [],
    loadToken = 0,
    jumpToken = 0,
    pendingKey = null,
    editing = null,
    draft = '',
    active = null,
    frame = null;
  // 勾选状态独立于虚拟列表，滚动回收卡片不会影响选区。
  const selected = new Set(),
    en = document.documentElement.lang === 'en';
  const bar = document.createElement('div'),
    all = document.createElement('input'),
    labelAll = document.createElement('label'),
    removeSelected = document.createElement('button');
  bar.className = 'note-batch';
  all.type = 'checkbox';
  all.id = 'note-select-all';
  labelAll.append(all, en ? 'Select all' : '全选');
  removeSelected.id = 'note-delete-selected';
  bar.append(labelAll, removeSelected);
  // 空状态不插入虚拟列表，避免干扰卡片定位及滚动高度计算。
  const empty = document.createElement('div');
  empty.className = 'note-empty';
  empty.hidden = true;
  empty.innerHTML =
    '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M6 3h12a2 2 0 0 1 2 2v10l-6 6H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM14 21v-6h6M8 8h8M8 12h4"/></svg>';
  const emptyTitle = document.createElement('strong'),
    emptyHint = document.createElement('span');
  empty.append(emptyTitle, emptyHint);
  list.before(bar, empty);
  function syncSelection() {
    all.disabled = !shown.length;
    all.checked = !!shown.length && selected.size === shown.length;
    all.indeterminate = !!selected.size && !all.checked;
    removeSelected.disabled = !selected.size;
    removeSelected.textContent = (en ? 'Delete' : '删除选中') + ' (' + selected.size + ')';
  }
  syncSelection();
  all.onchange = () => {
    selected.clear();
    if (all.checked) for (const [key] of shown) selected.add(key);
    for (const box of list.querySelectorAll('.note-select')) box.checked = all.checked;
    syncSelection();
  };
  removeSelected.onclick = () =>
    action(async () => {
      const keys = [...selected];
      if (!keys.length) return;
      const answer = await window.askLog(
        'delete-notes',
        en
          ? 'Permanently delete ' + keys.length + ' annotations? Log lines will be kept.'
          : '将永久删除 ' + keys.length + ' 条标注，原始日志会保留。此操作无法撤销。',
      );
      if (answer.value !== 'yes') return;
      const count = await ux.wait(L('deletingNotes'), () => api['annotation-delete']({ keys }));
      if (keys.includes(pendingKey)) {
        jumpToken++;
        pendingKey = null;
        $('note-jump-status').textContent = '';
      }
      if (keys.includes(editing)) editing = null;
      if (keys.includes(active)) active = null;
      selected.clear();
      syncSelection();
      await window.reloadAnnotations();
      window.showLogTip(en ? 'Deleted ' + count + ' annotations' : '已删除 ' + count + ' 条标注');
    });
  function schedule() {
    if (frame !== null) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      render();
    });
  }
  function setHidden(value) {
    sidebar.hidden = value;
    for (const button of buttons) {
      const label = value ? L('text0045') : L('text0046');
      button.title = label;
      button.setAttribute('aria-label', label);
      button.innerHTML =
        '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' +
        (value ? 'M15 6l-6 6 6 6' : 'M9 6l6 6-6 6') +
        '"/></svg>';
      button.setAttribute('aria-expanded', String(!value));
    }
    if (!value) schedule();
  }
  for (const name of ['all', 'hit']) {
    const button = document.createElement('button');
    button.id = name === 'hit' ? 'note-sidebar-toggle' : 'note-sidebar-toggle-all';
    button.className = 'note-sidebar-switch';
    button.setAttribute('aria-controls', 'annotation-sidebar');
    button.onclick = () => setHidden(!sidebar.hidden);
    $(name + '-follow')
      .closest('label')
      .after(button);
    buttons.push(button);
  }
  async function mutate(key, text) {
    await api.annotations({ key, text });
    editing = null;
    await window.reloadAnnotations();
  }
  async function jump(key) {
    // 加载标注和定位日志分多次异步完成。只允许最后一次点击改变滚动位置和进度提示。
    const token = ++jumpToken;
    pendingKey = key;
    navigationToken++;
    locationToReveal = null;
    heights.delete(key);
    schedule();
    $('note-jump-status').textContent = L('text0047');
    try {
      let result = await api['annotation-jump']({ key });
      if (token !== jumpToken) return;
      if (result.opened) {
        cancelResultAnimations();
        sizeGeneration++;
        revision = result.revision;
        views.all.data = views.hit.data = null;
        views.all.page = views.hit.page = 1;
        stopFollowing('all');
        stopFollowing('hit');
        lastFetchKey = '';
        paused = false;
        result = { pending: true };
      }

      while (result.pending) {
        if (token !== jumpToken) return;
        await new Promise((resolve) => setTimeout(resolve, 100));
        if (token !== jumpToken) return;
        result = await api['annotation-jump']({ key });
      }
      if (token !== jumpToken) return;
      if (!result.row) throw Error(L('text0048'));
      const located = await locateLine({ line: result.row.id });
      if (token !== jumpToken || !located) return;
      notice(L('text0049') + result.row.id);
      active = key;
    } catch (error) {
      if (token === jumpToken) feedback(error.message);
    } finally {
      if (token === jumpToken) {
        pendingKey = null;
        $('note-jump-status').textContent = '';
        schedule();
      }
    }
  }

  function render(pass = 0, retainedSelection = null) {
    if (sidebar.hidden) return;
    const offsets = [0];
    for (const [key] of shown) offsets.push(offsets.at(-1) + (heights.get(key) || 42) + 4);
    let low = 0,
      high = shown.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (offsets[mid + 1] < list.scrollTop) low = mid + 1;
      else high = mid;
    }
    const start = Math.max(0, low - 3),
      bottom = list.scrollTop + list.clientHeight + 250;
    let end = Math.min(shown.length, start + 8);
    while (end < shown.length && offsets[end] < bottom && end - start < 80) end++;
    const focused = list.querySelector('textarea:focus'),
      selection =
        retainedSelection ||
        (focused
          ? {
              key: editing,
              start: focused.selectionStart,
              end: focused.selectionEnd,
              text: focused.value,
            }
          : null);
    list.replaceChildren();
    const space = document.createElement('div');
    space.style.height = offsets.at(-1) + 'px';
    space.className = 'note-list-space';
    list.append(space);
    const cards = [];
    const button = (text, callback) => {
      const node = document.createElement('button');
      node.textContent = text;
      node.onclick = () => action(callback);
      return node;
    };
    for (let i = start; i < end; i++) {
      const [key, text] = shown[i],
        context = contexts[key],
        card = document.createElement('article');
      card.className = 'note-sidebar-card' + (active === key ? ' active' : '');
      card.dataset.key = key;
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.className = 'note-select';
      box.checked = selected.has(key);
      box.setAttribute('aria-label', (en ? 'Select ' : '选择标注 ') + notes[key].slice(0, 60));
      box.onchange = () => {
        if (box.checked) selected.add(key);
        else selected.delete(key);
        syncSelection();
      };
      card.append(box);
      card.classList.toggle('note-jump-pending', pendingKey === key);
      card.setAttribute('aria-busy', String(pendingKey === key));
      card.onclick = (event) => {
        if (!event.target.closest('button,textarea,input')) action(() => jump(key));
      };
      card.style.top = offsets[i] + 'px';
      const source = document.createElement('small');
      source.textContent = context
        ? (context.file?.split(/[\\/]/).at(-1) || L('text0050')) + L('text0051') + context.id
        : L('text0052');
      const actions = document.createElement('div');
      actions.className = 'note-card-actions';
      if (editing === key) {
        const input = document.createElement('textarea');
        input.value = selection?.key === key ? selection.text : draft;
        input.oninput = () => {
          draft = input.value;
          schedule();
        };
        input.maxLength = 2000;
        input.rows = 2;
        input.setAttribute('aria-label', L('text0053'));
        card.append(input);
        actions.append(
          button(L('text0054'), () => mutate(key, input.value)),
          button(L('text0055'), () => {
            editing = null;
            heights.delete(key);
            render();
          }),
        );
      } else {
        const label = button(text, () => jump(key));
        label.className = 'note-card-text';
        label.title = text;
        card.append(label);
        actions.append(
          button(L('text0056'), () => {
            editing = key;
            draft = text;
            heights.delete(key);
            render();
            list.querySelector('textarea')?.focus();
          }),
          button(L('text0057'), () => mutate(key, '')),
        );
      }
      const footer = document.createElement('div');
      footer.className = 'note-card-footer';
      footer.append(source, actions);
      card.append(footer);
      list.append(card);
      cards.push(card);
    }
    let changed = false;
    for (const card of cards) {
      const height = card.getBoundingClientRect().height;
      if (Math.abs((heights.get(card.dataset.key) || 42) - height) > 0.5) {
        heights.set(card.dataset.key, height);
        changed = true;
      }
    }
    if (changed && pass < 2) {
      render(pass + 1, selection);
      return;
    }
    if (selection) {
      const input = list.querySelector('textarea');
      if (input) {
        input.focus({ preventScroll: true });
        input.setSelectionRange(selection.start, selection.end);
      }
    }
  }
  function filter(reset = true) {
    const query = $('note-sidebar-search').value.toLowerCase();
    shown = Object.entries(notes).filter(
      ([key, text]) =>
        !query ||
        text.toLowerCase().includes(query) ||
        (contexts[key]?.file || '').toLowerCase().includes(query),
    );
    // 搜索后只保留仍可见的勾选，避免误删隐藏项。
    if (selected.size) {
      const visible = new Set(shown.map(([key]) => key));
      for (const key of selected) if (!visible.has(key)) selected.delete(key);
    }
    syncSelection();
    const total = Object.keys(notes).length;
    $('note-total').textContent = query ? shown.length + ' / ' + total : total;
    empty.hidden = !!shown.length;
    if (!shown.length) {
      emptyTitle.textContent = query
        ? en
          ? 'No matching annotations'
          : '没有匹配的标注'
        : en
          ? 'No annotations yet'
          : '暂无标注';
      emptyHint.textContent = query
        ? en
          ? 'Try another keyword or file name.'
          : '试试其他关键词或文件名。'
        : en
          ? 'Right-click a log line to add an annotation.'
          : '右键点击日志行即可添加标注。';
    }
    if (reset) list.scrollTop = 0;
    render();
  }
  async function load() {
    const token = ++loadToken;
    try {
      const value = await api['annotation-list']({ compact: true });
      if (token !== loadToken) return;
      notes = value.notes;
      contexts = value.contexts;
      heights.clear();
      filter(false);
    } catch (error) {
      notice(error.message);
    }
  }
  $('note-sidebar-search').oninput = () => filter();
  list.onscroll = schedule;
  window.addEventListener('annotations-updated', load);
  new ResizeObserver(() => {
    heights.clear();
    schedule();
  }).observe(list);
  setHidden(true);
  load();
})();
