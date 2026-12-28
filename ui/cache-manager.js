// 项目缓存管理弹框：统计、打开历史项目、确认清理及同步反馈。
(() => {
  const button = document.createElement('button');
  button.id = 'project-cache-manager';
  button.title = L('text0062');
  button.setAttribute('aria-label', button.title);
  button.textContent = button.title;
  button.setAttribute('role', 'menuitem');
  const moreMenu = document.querySelector(
    '.compact-menu [data-target="about-toggle"]',
  ).parentElement;
  const aboutItem = moreMenu.querySelector('[data-target="about-toggle"]');
  const en = document.documentElement.lang === 'en';
  // 标题栏直接编辑当前项目，不需要枚举项目或计算缓存大小。
  api.onEditProjectName((name) => {
    if (document.querySelector('dialog[open]') || !overlay.hidden) return;
    const dialog = document.createElement('dialog');
    dialog.className = 'app-question project-name-dialog';
    dialog.innerHTML = `<form>
      <label for="current-project-name"><strong>${L('editProjectName')}</strong></label>
      <input id="current-project-name" required maxlength="100" autocomplete="off">
      <div class="question-actions">
        <button type="button">${L('text0055')}</button>
        <button type="submit" class="primary">${L('text0366')}</button>
      </div>
    </form>`;
    const input = dialog.querySelector('input');
    const save = dialog.querySelector('[type=submit]');
    input.value = name || '';
    input.oninput = () => {
      save.disabled = !input.value.trim() || input.value.trim().length > 100;
    };
    input.oninput();
    dialog.querySelector('[type=button]').onclick = () => dialog.close();
    dialog.onclose = () => dialog.remove();
    dialog.querySelector('form').onsubmit = async (event) => {
      event.preventDefault();
      if (save.disabled) return;
      save.disabled = true;
      try {
        await api['project-rename']({ current: true, name: input.value.trim() });
        dialog.close();
      } catch (error) {
        notice(error.message);
        input.oninput();
      }
    };
    document.body.append(dialog);
    dialog.showModal();
    input.select();
  });
  const create = document.createElement('button');
  create.id = 'project-new';
  create.textContent = en ? 'New project' : '新建项目';
  create.onclick = () => {
    $('toolbar-more').click();
    action(() => api['project-new']());
  };
  moreMenu.querySelector('[data-target="theme-toggle"]').after(create, button);
  moreMenu.append(aboutItem);
  const overlay = document.createElement('div');
  overlay.className = 'project-cache-overlay';
  overlay.hidden = true;
  overlay.innerHTML = L('text0063');
  document.body.append(overlay);
  let rows = [],
    busy = false,
    pending = [];
  const size = (bytes) =>
    bytes < 1048576
      ? (bytes / 1024).toFixed(1) + ' KiB'
      : bytes < 1073741824
        ? (bytes / 1048576).toFixed(1) + ' MiB'
        : (bytes / 1073741824).toFixed(2) + ' GiB';
  // 所有操作共用勾选结果。切换搜索时取消隐藏项目的勾选，避免误删。
  const list = $('project-cache-list'),
    status = $('project-cache-state');
  const tools = document.createElement('div');
  tools.className = 'project-cache-actions batch-projects';
  tools.innerHTML = `<label><input type="checkbox" id="project-select-all">${en ? 'Select all' : '全选'}</label>
    <input type="search" id="project-search" placeholder="${en ? 'Search project, file or device' : '搜索项目名称、文件或设备'}">
    <span id="project-selection"></span>`;
  // 数量与缓存占用固定在标题旁，长列表滚动时仍可核对项目范围。
  $('project-cache-title').after($('project-cache-total'));
  list.before(tools);
  const search = $('project-search'),
    all = $('project-select-all'),
    clear = $('project-cache-selected');
  const open = document.createElement('button'),
    rename = document.createElement('button');
  $('project-cache-all').remove();
  clear.before(open, rename);
  const field = document.createElement('input');
  field.maxLength = 100;
  field.placeholder = en ? 'Project name' : '项目名称';
  field.hidden = true;
  rename.before(field);
  let editing = null,
    visible = [],
    selected = new Set();
  const chosen = () => visible.filter((row) => selected.has(row.id));
  const canClear = (row) => !row.active || row.current;
  function resetEdit() {
    editing = null;
    field.hidden = true;
    pending = [];
    $('project-cache-confirm').hidden = true;
  }
  function update() {
    const items = chosen();
    all.checked = !!visible.length && items.length === visible.length;
    all.indeterminate = !!items.length && !all.checked;
    all.disabled = !visible.length;
    $('project-selection').textContent = en
      ? `${items.length} of ${visible.length} selected`
      : `已选 ${items.length} / ${visible.length}`;
    open.textContent = items.length === 1 && items[0].active ? L('text0073') : L('text0074');
    open.disabled = !items.some((row) => !row.current && row.id !== 'legacy') || !!editing;
    rename.textContent = editing ? (en ? 'Save' : '保存') : en ? 'Rename' : '重命名';
    rename.disabled = items.length !== 1 || items[0].id === 'legacy';
    const count = items.filter(canClear).length;
    clear.disabled = !count || !!editing;
    clear.textContent =
      (en ? 'Clear selected' : '清理所选项目') + (count ? ' (' + count + ')' : '');
  }
  function render() {
    resetEdit();
    const query = search.value.trim().toLowerCase();
    visible = rows.filter(
      (r) =>
        !query ||
        [r.name, r.source].some((v) => v?.toLowerCase().includes(query)) ||
        r.files.some((v) => v.toLowerCase().includes(query)),
    );
    selected = new Set(chosen().map((r) => r.id));
    list.replaceChildren();
    if (!visible.length) list.textContent = en ? 'No projects found' : '没有匹配的项目';
    for (const row of visible) {
      const card = document.createElement('article'),
        heading = document.createElement('label'),
        check = document.createElement('input'),
        title = document.createElement('strong'),
        info = document.createElement('span');
      check.type = 'checkbox';
      check.value = row.id;
      check.checked = selected.has(row.id);
      check.onchange = () => {
        resetEdit();
        if (check.checked) selected.add(row.id);
        else selected.delete(row.id);
        update();
      };
      const files = row.files
        .slice(0, 2)
        .map((f) => f.split(/[\\/]/).at(-1))
        .join('、');
      title.textContent = [row.name, files || row.source].filter(Boolean).join(' · ') || row.id;
      title.title = title.textContent;
      const describe = () =>
        (info.textContent =
          (row.createdAt ? new Date(row.createdAt).toLocaleString() + ' · ' : '') +
          (row.bytes == null ? '…' : size(row.bytes)) +
          (row.archiveBytes
            ? (en ? ' · Extracted ' : ' · 解压缓存 ') + size(row.archiveBytes)
            : '') +
          (row.current ? L('text0067') : row.active ? L('text0068') : L('text0069')));
      describe();
      heading.append(check, title, info);
      const details = document.createElement('details'),
        summary = document.createElement('summary');
      summary.textContent = L('text0070');
      details.append(summary);
      details.ontoggle = () => {
        if (!details.open || details.children.length > 1) return;
        const text = document.createElement('pre');
        text.textContent =
          [...row.files, ...row.breakdown.map((f) => f.name + '  ' + size(f.bytes))].join('\n') ||
          L('text0071');
        details.append(text);
      };
      card.append(heading, details);
      card.refreshSize = () => {
        describe();
        if (details.open) {
          details.querySelector('pre')?.remove();
          details.ontoggle();
        }
      };
      list.append(card);
    }
    update();
  }
  async function load(updated, quick = false) {
    rows = updated ?? (await api['project-caches']({ quick }));
    const total = () =>
      ($('project-cache-total').textContent =
        rows.length +
        L('text0064') +
        (rows.some((r) => r.bytes == null) ? '…' : size(rows.reduce((n, r) => n + r.bytes, 0))));
    total();
    // 不重绘卡片，保留用户的搜索、展开和编辑状态。
    if (quick && rows.length) {
      const snapshot = rows;
      setTimeout(async () => {
        if (rows !== snapshot || overlay.hidden) return;
        try {
          const sizes = await api['project-caches']({ sizesOnly: true });
          if (rows !== snapshot || overlay.hidden) return;
          const index = new Map(sizes.map((r) => [r.id, r]));
          for (const row of rows) {
            const stat = index.get(row.id);
            if (stat)
              Object.assign(row, {
                bytes: stat.bytes,
                archiveBytes: stat.archiveBytes,
                breakdown: stat.breakdown,
              });
          }
          total();
          for (const card of list.children) card.refreshSize?.();
        } catch {
          if (rows === snapshot)
            $('project-cache-total').textContent = en ? 'Size unavailable' : '空间统计不可用';
        }
      }, 100);
    }
    selected.clear();
    render();
  }
  // 多窗口操作串行等待宿主确认，避免窗口请求令牌相互覆盖。
  async function run(task, label = L('loadingProjects')) {
    if (busy) return;
    busy = true;
    overlay.querySelector('section').inert = true;
    status.textContent = '';
    try {
      await ux.wait(label, task);
    } catch (e) {
      status.textContent = e.message;
    } finally {
      busy = false;
      overlay.querySelector('section').inert = false;
      update();
    }
  }
  search.oninput = render;
  all.onchange = () => {
    selected = new Set(all.checked ? visible.map((r) => r.id) : []);
    render();
  };
  open.onclick = () =>
    run(async () => {
      for (const row of chosen()) {
        if (row.current || row.id === 'legacy') continue;
        status.textContent = L('text0077');
        let result = await api['project-open']({ id: row.id });
        const requestId = result.requestId;
        while (result.state === 'opening') {
          await new Promise((resolve) => setTimeout(resolve, 150));
          result = await api['project-window-state']({ requestId: result.requestId || requestId });
        }
        if (result.state === 'failed') throw Error(result.message);
      }
      await load();
      status.textContent = L('text0078');
    }, L('text0077'));
  rename.onclick = () => {
    if (!editing) {
      resetEdit();
      editing = chosen()[0];
      field.hidden = false;
      field.value = editing.name || '';
      update();
      field.focus();
      field.select();
      return;
    }
    if (!field.value.trim()) return field.focus();
    run(async () => {
      await api['project-rename']({ id: editing.id, name: field.value.trim() });
      await load();
    });
  };
  field.onkeydown = (e) => {
    if (e.key === 'Enter') rename.click();
    if (e.key === 'Escape') {
      e.stopPropagation();
      resetEdit();
      update();
    }
  };
  const close = () => {
    if (!busy) {
      overlay.hidden = true;
      // 关闭后释放可能含数万条路径的详情及卡片闭包，使迟到的统计响应失效。
      rows = [];
      visible = [];
      selected.clear();
      resetEdit();
      list.replaceChildren();
      $('toolbar-more').focus();
    }
  };
  // 打开菜单与更多菜单共用项目管理，不额外展开另一层菜单。
  button.onclick = async () => {
    if ($('toolbar-more').getAttribute('aria-expanded') === 'true') $('toolbar-more').click();
    overlay.hidden = false;
    search.value = '';
    await run(() => load(undefined, true));
    search.focus();
  };
  $('project-cache-close').onclick = close;
  $('project-cache-refresh').onclick = () => run(load);
  $('project-cache-cancel').onclick = resetEdit;
  clear.onclick = () => {
    const items = chosen().filter(canClear);
    pending = items.map((r) => r.id);
    if (!pending.length) return;
    $('project-cache-warning').textContent =
      L('text0081') +
      items.length +
      L('text0082') +
      (items.some((r) => r.current) ? L('text0083') : '') +
      L('text0084') +
      (items.length < selected.size
        ? en
          ? ' Other active windows will be skipped.'
          : ' 跳过其他窗口使用中的项目。'
        : '');
    // 解压日志是项目的读取来源，随项目一起清理，外部原包保留。
    const extracted = items.reduce((total, row) => total + (row.archiveBytes || 0), 0);
    if (items.some((row) => row.archiveBytes == null))
      $('project-cache-warning').textContent += en
        ? ' Extracted caches will also be deleted. Original archives are kept.'
        : ' 解压缓存也会清理，原压缩包会保留。';
    else if (extracted)
      $('project-cache-warning').textContent += en
        ? ' This includes ' + size(extracted) + ' of extracted cache. Original archives are kept.'
        : ' 其中包含 ' + size(extracted) + ' 解压缓存，原压缩包会保留。';
    $('project-cache-confirm').hidden = false;
    $('project-cache-cancel').focus();
  };
  $('project-cache-accept').onclick = () =>
    run(async () => {
      if (!pending.length) return;
      status.textContent = L('text0086');
      const updated = await api['project-cache-clear']({ ids: pending, confirmed: true });
      await window.reloadAnnotations?.();
      await load(updated);
      status.textContent = L('text0087');
    }, L('text0086'));
  overlay.addEventListener('pointerdown', (e) => {
    if (e.target === overlay) close();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !overlay.hidden) close();
  });
})();
