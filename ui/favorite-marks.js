// 标注范围固定为启动时的全部日志，筛选收藏只控制参与的规则，不改变日志窗口的查询。
(() => {
  const en = api.initialTheme.language === 'en',
    t = (zh, english) => (en ? english : zh);
  const bar = document.createElement('div');
  bar.id = 'favorite-mark-tools';
  bar.innerHTML =
    '<label><input type="checkbox" id="favorite-check-all"></label><span></span><button id="favorite-mark"></button><button id="favorite-delete"></button>';
  const status = document.createElement('div');
  status.id = 'favorite-mark-status';
  status.setAttribute('role', 'status');
  const progress = document.createElement('progress');
  progress.id = 'favorite-mark-progress';
  progress.hidden = true;
  $('favorite-list').before(bar, progress, status);
  const all = $('favorite-check-all'),
    run = $('favorite-mark'),
    summary = bar.querySelector('span');
  all.parentElement.append(t('全选', 'Select all'));
  run.title = t(
    '扫描全部日志，命中行用收藏描述标注。已有标注保留，同一行的描述合并。',
    'Scan all logs. Merge matching descriptions and keep existing annotations.',
  );
  const remove = $('favorite-delete');
  remove.textContent = t('删除选中', 'Delete selected');
  let deleting = false;
  const picked = new Set();
  let visible = [],
    busy = false;
  const eligible = (item) =>
    !!item.description?.trim() &&
    (item.level || item.rules.some((r) => !r.disabled && r.text.trim()));
  function update() {
    const n = picked.size;
    all.checked = !!n && n === visible.length;
    all.indeterminate = n > 0 && n < visible.length;
    all.disabled = busy || deleting || !visible.length;
    // 删除允许选择任意收藏，只有执行标注时才要求描述与有效规则。
    const valid = visible.filter((x) => picked.has(x.id) && eligible(x)).length;
    remove.disabled = busy || deleting || !n;
    run.disabled = deleting || (!busy && !valid);
    run.textContent = busy ? t('取消标注', 'Cancel') : t('一键标注', 'Annotate all logs');
    summary.textContent = t(
      '已选 ' + n + ' · 可标注 ' + valid,
      n + ' selected · ' + valid + ' annotatable',
    );
    for (const input of document.querySelectorAll('.favorite-mark-check')) {
      input.checked = picked.has(input.value);
      input.disabled = busy || deleting;
    }
  }
  window.favoriteMarks = {
    sync(shown) {
      visible = shown;
      const ids = new Set(visible.map((x) => x.id));
      for (const id of picked) if (!ids.has(id)) picked.delete(id);
      update();
    },
    checkbox(item) {
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.value = item.id;
      input.className = 'favorite-mark-check';
      input.disabled = busy || deleting;
      input.checked = picked.has(item.id);
      input.title = t('选择收藏：', 'Select favorite: ') + item.name;
      input.setAttribute('aria-label', input.title);
      input.onchange = () => {
        if (input.checked) picked.add(item.id);
        else picked.delete(item.id);
        update();
      };
      return input;
    },
  };
  all.onchange = () => {
    picked.clear();
    if (all.checked) for (const item of visible) picked.add(item.id);
    update();
  };
  remove.onclick = () =>
    favoriteAction(async () => {
      if (busy || deleting || !picked.size) return;
      const ids = [...picked];
      deleting = true;
      update();
      try {
        const answer = await window.askLog(
          'delete-favorites',
          t(
            '将永久删除 ' + ids.length + ' 条收藏，已有标注不受影响。此操作无法撤销。',
            'Permanently delete ' + ids.length + ' favorites? Existing annotations will be kept.',
          ),
        );
        if (answer.value !== 'yes') return;
        favoriteItems = await api.favorites({ type: 'delete', ids });
        picked.clear();
        renderFavorites();
        status.textContent = t(
          '已删除 ' + ids.length + ' 条收藏',
          'Deleted ' + ids.length + ' favorites',
        );
      } finally {
        deleting = false;
        update();
      }
    });
  api.onMarkProgress(({ done, total, found }) => {
    if (!busy) return;
    progress.max = Math.max(1, total);
    progress.value = done;
    status.textContent =
      t('扫描全部日志 ', 'Scanning all logs ') +
      done.toLocaleString() +
      ' / ' +
      total.toLocaleString() +
      t(' · 待标注 ', ' · Pending ') +
      found;
  });
  run.onclick = async () => {
    if (busy) {
      run.disabled = true;
      try {
        await api['mark-cancel']();
      } catch (e) {
        status.textContent = e.message;
        run.disabled = false;
      }
      return;
    }
    const items = visible.filter((x) => picked.has(x.id) && eligible(x));
    if (!items.length) return;
    busy = true;
    update();
    progress.hidden = false;
    progress.removeAttribute('value');
    status.textContent = t('准备扫描全部日志…', 'Preparing to scan all logs…');
    try {
      const result = await api['mark-favorites']({ items, revision });
      if (result.cancelled)
        status.textContent = t('已取消，本次未写入标注。', 'Cancelled. No annotations saved.');
      else {
        const { added, skipped, limited, oversized, total, scanned } = result;
        status.textContent = !total
          ? t('当前没有日志。', 'No logs to scan.')
          : t(
              '已扫描 ' +
                scanned.toLocaleString() +
                ' 行，新增 ' +
                added +
                ' 条标注，保留已有标注 ' +
                skipped +
                ' 条。',
              'Scanned ' +
                scanned.toLocaleString() +
                ' rows. Added ' +
                added +
                ', kept ' +
                skipped +
                ' existing annotations.',
            ) +
            (limited
              ? t(
                  '已达 10,000 条或本批 24 MiB 上限，未继续扫描。',
                  'Stopped at the 10,000-note or 24 MiB batch limit.',
                )
              : '') +
            (oversized
              ? t(
                  oversized + ' 行的合并描述过长，仅保留前面完整的描述。',
                  oversized +
                    ' rows exceeded the text limit. Only complete leading descriptions were kept.',
                )
              : '');
      }
    } catch (e) {
      status.textContent = t('标注失败：', 'Annotation failed: ') + e.message;
    } finally {
      busy = false;
      progress.hidden = true;
      update();
      if ($('favorites-panel').hidden) window.showLogTip(status.textContent);
    }
  };
  update();
})();
