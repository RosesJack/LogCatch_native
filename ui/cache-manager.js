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
  async function load() {
    rows = await api['project-caches']();
    const list = $('project-cache-list');
    list.replaceChildren();
    $('project-cache-total').textContent =
      rows.length + L('text0064') + size(rows.reduce((n, r) => n + r.bytes, 0));
    for (const row of rows) {
      const card = document.createElement('article'),
        heading = document.createElement('label'),
        check = document.createElement('input');
      check.type = 'checkbox';
      check.value = row.id;
      check.disabled = row.active && !row.current;
      const title = document.createElement('strong');
      title.textContent =
        (row.createdAt ? new Date(row.createdAt).toLocaleString() + ' · ' : '') +
        (row.files.length
          ? row.files
              .map((f) => f.split(/[\\/]/).at(-1))
              .slice(0, 2)
              .join('、') +
            (row.files.length > 2 ? L('text0065') + row.files.length + L('text0066') : '')
          : row.source);
      if (row.name) title.textContent = row.name + ' · ' + title.textContent;
      heading.append(check, title);
      const rename = document.createElement('button');
      rename.textContent = en ? 'Rename' : '重命名';
      rename.className = 'rename-project';
      rename.onclick = () => {
        const field = document.createElement('input');
        field.maxLength = 100;
        field.value = row.name || '';
        field.placeholder = en ? 'Project name' : '项目名称';
        title.replaceWith(field);
        field.focus();
        field.select();
        rename.textContent = en ? 'Save' : '保存';
        field.onkeydown = (e) => {
          if (e.key === 'Enter') rename.click();
          if (e.key === 'Escape') load();
        };
        rename.onclick = async () => {
          if (!field.value.trim()) return field.focus();
          try {
            await api['project-rename']({ id: row.id, name: field.value.trim() });
            await load();
          } catch (e) {
            $('project-cache-state').textContent = e.message;
          }
        };
      };
      const info = document.createElement('div');
      info.textContent =
        size(row.bytes) +
        (row.current ? L('text0067') : row.active ? L('text0068') : L('text0069'));
      const details = document.createElement('details'),
        summary = document.createElement('summary');
      summary.textContent = L('text0070');
      const text = document.createElement('pre');
      text.textContent =
        [...row.files, ...row.breakdown.map((f) => f.name + '  ' + size(f.bytes))].join('\n') ||
        L('text0071');
      details.append(summary, text);
      const open = document.createElement('button');
      open.textContent = row.current ? L('text0072') : row.active ? L('text0073') : L('text0074');
      open.disabled = row.current || row.id === 'legacy';
      open.dataset.open = 'true';
      open.onclick = async () => {
        open.disabled = true;
        open.textContent = L('text0075');
        try {
          let result = await api['project-open']({ id: row.id });
          // 原生端创建窗口后还要载入项目。用本次打开请求的令牌等待就绪，避免把启动误判为完成。
          const requestId = result.requestId;
          $('project-cache-state').textContent =
            result.state === 'current' ? L('text0076') : L('text0077');
          while (result.state === 'opening') {
            await new Promise((resolve) => setTimeout(resolve, 150));
            result = await api['project-window-state']({
              requestId: result.requestId || requestId,
            });
            if (result.state === 'failed') throw Error(result.message);
          }
          $('project-cache-state').textContent =
            result.state === 'current' ? L('text0076') : L('text0078');
          await load();
        } catch (e) {
          $('project-cache-state').textContent = e.message;
          open.disabled = false;
          open.textContent = row.active ? L('text0073') : L('text0074');
        }
      };
      const clear = document.createElement('button');
      clear.textContent = L('text0079');
      clear.disabled = check.disabled;
      clear.onclick = () => confirm([row.id]);
      card.append(heading, info, details, rename, open, clear);
      list.append(card);
    }
  }
  function confirm(ids) {
    if (busy) return;
    pending = ids;
    if (!ids.length) {
      $('project-cache-state').textContent = L('text0080');
      return;
    }
    $('project-cache-warning').textContent =
      L('text0081') +
      ids.length +
      L('text0082') +
      (ids.some((id) => rows.find((r) => r.id === id)?.current) ? L('text0083') : '') +
      L('text0084');
    $('project-cache-confirm').hidden = false;
    $('project-cache-accept').focus();
    $('project-cache-confirm').scrollIntoView({ block: 'nearest' });
  }
  const close = () => {
    if (busy) return;
    overlay.hidden = true;
    $('toolbar-more').focus();
  };
  button.onclick = async () => {
    $('toolbar-more').click();
    overlay.hidden = false;
    $('project-cache-state').textContent = L('text0085');
    try {
      await load();
      $('project-cache-state').textContent = '';
    } catch (e) {
      $('project-cache-state').textContent = e.message;
    }
  };
  $('project-cache-close').onclick = close;
  $('project-cache-refresh').onclick = () =>
    load().catch((e) => ($('project-cache-state').textContent = e.message));
  $('project-cache-cancel').onclick = () => {
    $('project-cache-confirm').hidden = true;
    pending = [];
  };
  $('project-cache-selected').onclick = () =>
    confirm([...overlay.querySelectorAll('input:checked')].map((n) => n.value));
  $('project-cache-all').onclick = () =>
    confirm(rows.filter((r) => !r.active || r.current).map((r) => r.id));
  $('project-cache-accept').onclick = async () => {
    if (busy) return;
    busy = true;
    $('project-cache-state').textContent = L('text0086');
    overlay.querySelectorAll('button').forEach((b) => (b.disabled = true));
    try {
      await api['project-cache-clear']({ ids: pending, confirmed: true });
      await window.reloadAnnotations?.();
      $('project-cache-confirm').hidden = true;
      await load();
      $('project-cache-state').textContent = L('text0087');
    } catch (e) {
      $('project-cache-state').textContent = e.message;
    } finally {
      busy = false;
      overlay.querySelectorAll('button').forEach((b) => (b.disabled = false));
      for (const card of $('project-cache-list').children) {
        const id = card.querySelector('input')?.value;
        const row = rows.find((r) => r.id === id);
        card
          .querySelector('[data-open]')
          ?.toggleAttribute('disabled', !!row?.active || id === 'legacy');
        if (card.querySelector('input')?.disabled)
          card.querySelectorAll('button:not([data-open])').forEach((b) => (b.disabled = true));
      }
    }
  };
  overlay.addEventListener('pointerdown', (e) => {
    if (e.target === overlay) close();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !overlay.hidden) close();
  });
})();
