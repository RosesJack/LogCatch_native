// 日志阅读扩展：行标注编辑及基于有限行切片的连续滚动。
(() => {
  const directory = document.createElement('button');
  directory.id = 'open-directory';
  directory.textContent = L('text0271');
  directory.onclick = () => {
    window.openLogDirectory = true;
    $('open-files').click();
  };
  $('open-files').after(directory);
  const focus = document.createElement('button');
  focus.id = 'reading-focus';
  focus.textContent = L('text0122');
  focus.title = L('text0272');
  document.body.append(focus);
  focus.setAttribute('aria-expanded', 'true');
  let transition = 0;
  const toggle = () => {
    const hidden = focus.getAttribute('aria-expanded') === 'true';
    const token = ++transition;
    const toolbar = document.querySelector('.top-controls'),
      rules = $('rules');
    const grid = document.querySelector('.reading-grid');
    // 从当前帧的实际位置继续，连续点击反向时不用等上一次动画结束。
    const start = grid.getBoundingClientRect().top;
    const opacity = document.body.classList.contains('reading-focus')
      ? 0
      : getComputedStyle(toolbar).opacity;
    for (const node of [toolbar, rules]) node.getAnimations().forEach((a) => a.cancel());
    focus.setAttribute('aria-expanded', String(!hidden));
    const finish = () => {
      if (token !== transition) return;
      document.body.classList.toggle('reading-focus', hidden);
      toolbar.inert = rules.inert = false;
      window.updateControlIcons?.();
    };
    if (!ux.enabled || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      finish();
      return;
    }
    document.body.classList.remove('reading-focus');
    const expanded = grid.getBoundingClientRect().top;
    const edge = toolbar.closest('main').getBoundingClientRect().top + 5;
    const from = start - expanded,
      to = hidden ? edge - expanded : 0;
    // 只移动工具栏的上边距，让日志视口自然伸缩，正文行和标注仍保持原始比例。
    const timing = { duration: hidden ? 175 : 220, easing: 'cubic-bezier(.2,.75,.25,1)' };
    toolbar.inert = rules.inert = hidden;
    const endOpacity = hidden ? 0 : 1;
    const slide = ux.play(
      toolbar,
      [
        { marginTop: from + 'px', opacity },
        { marginTop: to + 'px', opacity: endOpacity },
      ],
      timing,
    );
    if (rules.childElementCount) ux.play(rules, [{ opacity }, { opacity: endOpacity }], timing);
    window.updateControlIcons?.();
    if (slide) slide.finished.then(finish, finish);
    else finish();
  };
  focus.onclick = toggle;
  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey && e.shiftKey && e.code === 'KeyH') {
      e.preventDefault();
      toggle();
    }
  });
  let notes = {},
    editing = null;
  const panel = document.createElement('section');
  panel.id = 'annotation-panel';
  panel.className = 'annotation-panel';
  panel.hidden = true;
  panel.innerHTML = L('text0273');
  document.body.append(panel);
  const open = (row) => {
    if (!row?.noteKey) return;
    editing = row;
    $('annotation-line').textContent = row.text.slice(0, 500);
    $('annotation-text').value = notes[row.noteKey] || '';
    ux.open(panel);
    $('annotation-text').focus();
  };
  window.decorateAnnotation = (row, line) => {
    const text = notes[row.noteKey];
    line.classList.toggle('annotated', !!text);
    line.querySelector('.annotation-badge')?.remove();
    if (!text) return;
    const badge = document.createElement('button');
    badge.className = 'annotation-badge';
    badge.contentEditable = 'false';
    badge.textContent = '';
    badge.dataset.note = text;
    badge.dataset.key = row.noteKey;
    badge.title = L('text0274') + text;
    badge.setAttribute('aria-label', L('text0275'));
    badge.onclick = (event) => {
      event.stopPropagation();
      open(row);
    };
    line.append(badge);
  };
  api.onAnnotationsChanged(() => window.reloadAnnotations?.());
  window.editAnnotation = open;
  window.reloadAnnotations = async () => {
    notes = await api.annotations();
    if (editing && !notes[editing.noteKey]) {
      editing = null;
      ux.close(panel);
    }
    refresh();
  };
  const refresh = () => {
    for (const badge of document.querySelectorAll('.annotation-badge'))
      if (!notes[badge.dataset.key]) {
        badge.closest('.log-row')?.classList.remove('annotated');
        badge.remove();
      }
    for (const bubble of document.querySelectorAll('.annotation-float'))
      if (!notes[bubble.dataset.noteKey]) bubble.remove();
    if (!Object.keys(notes).length) {
      for (const layer of document.querySelectorAll('.annotation-floats')) layer.replaceChildren();
    }
    window.dispatchEvent(new Event('annotations-updated'));
    for (const name of ['all', 'hit'])
      for (const line of $(name + '-body').querySelectorAll('.log-row')) {
        const row = views[name].data?.rows.find((r) => String(r.id) === line.dataset.id);
        if (row) window.decorateAnnotation(row, line);
      }
  };
  api
    .annotations()
    .then((value) => {
      notes = value;
      refresh();
    })
    .catch((e) => notice(e.message));
  window.appendAnnotationAction = (menu, row) => {
    if (!row?.noteKey) return;
    const button = document.createElement('button');
    button.textContent = notes[row.noteKey] ? L('text0276') : L('text0277');
    button.setAttribute('role', 'menuitem');
    button.onclick = () => {
      closeCopyMenu();
      open(row);
    };
    menu.append(button);
  };
  $('annotation-close').onclick = () => ux.close(panel);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !panel.hidden) ux.close(panel);
  });
  const save = (text) =>
    action(async () => {
      if (!editing) return;
      notes = await api.annotations({ key: editing.noteKey, text, row: editing });
      refresh();
      ux.close(panel);
      notice(L('text0278'));
    });
  $('annotation-save').onclick = () => save($('annotation-text').value);
  $('annotation-remove').onclick = () => save('');
})();
// 滚动条覆盖整个日志。只在接近预读区边缘时请求下一个原生行窗口。
(() => {
  const en = document.documentElement.lang === 'en';
  const frames = {};
  // 每个面板每帧最多测量一次。选择文本或定位期间保留当前 DOM，防止丢失选区和定位目标。
  window.trackLog = (name) => {
    if (frames[name]) return;
    frames[name] = requestAnimationFrame(() => {
      frames[name] = 0;
      const body = $(name + '-body'),
        view = views[name],
        data = view.data;
      if (
        view.fetching ||
        !data?.rows.length ||
        !body.clientHeight ||
        selectionHeld() ||
        locationToReveal
      )
        return;
      const first = body.querySelector('.log-row'),
        last = body.lastElementChild?.previousElementSibling;
      if (!first || !last) return;
      const top = body.scrollTop,
        bottom = top + body.clientHeight;
      const from = first.offsetTop,
        end = last.offsetTop + last.offsetHeight;
      const follow = $(name + '-follow');
      if (
        follow.checked &&
        data.start + data.rows.length >= data.count &&
        body.scrollHeight - bottom <= 3
      )
        return;
      if (window.localFindHold?.(name) && (top < from || bottom > end)) window.releaseLocalFind?.();
      // 靠近切片边缘时提前加载相邻行。长距离拖动越过占位区域时，用压缩比例把像素距离换算成行数。
      const edge = Math.min(40, data.size / 4) * logRowHeight();
      let rank;
      if (data.start && top < from + edge) {
        rank = top < from ? data.start - Math.ceil((from - top) / data.scale) : data.start;
      } else if (data.start + data.rows.length < data.count && bottom > end - edge) {
        rank = data.start + data.rows.length + Math.max(0, Math.floor((bottom - end) / data.scale));
      } else return;
      const target = Math.max(1, Math.min(data.pages, Math.floor(rank / data.size) + 1));
      // 滚动只临时浏览历史。跟随开启时保留 'last' 作为下一批实时数据的请求位置，
      // 用当前切片的页码判断滚动边界，避免滚轮事件和布局变化改写复选框。
      if (data.page === target && top < end && bottom > from) return;
      if (view.fetching) return;
      const previous = view.page;
      if (!follow.checked) view.page = target;
      const requestedPage = view.page;
      view.fetching = true;
      ++sizeGeneration;
      const seek = top >= end || bottom <= from;
      const ratio = top / Math.max(1, body.scrollHeight - body.clientHeight);
      // 拖动到远处时只重新分配上下占位高度，保持滚动范围不变，新数据到达前仍显示旧行。
      let restorePadding = () => {};
      if (seek) {
        const pad = body.firstElementChild,
          tail = body.lastElementChild;
        const before = pad.style.height,
          after = tail.style.height;
        restorePadding = () => {
          pad.style.height = before;
          tail.style.height = after;
        };
        const total = pad.offsetHeight + tail.offsetHeight;
        const start = Math.min(top, total);
        pad.style.height = start + 'px';
        tail.style.height = total - start + 'px';
      }
      api
        .page({ page: target, filtered: name === 'hit', limit: paused ? data.count : undefined })
        .then((next) => {
          if (
            // 拖动未停时丢弃过期位置，恢复真实占位高度供下一帧重新计算。
            Math.abs(body.scrollTop - top) > 2 ||
            view.page !== requestedPage ||
            view.data !== data ||
            revision !== next.revision ||
            selectionHeld()
          ) {
            if (view.page === requestedPage && view.data === data) view.page = previous;
            return;
          }
          if (seek) {
            const position = Math.max(
              0,
              Math.min(next.rows.length - 1, Math.floor(rank) - next.start),
            );
            next.seek = { position, ratio };
          }
          renderView(name, next, true);
          window.refreshFindDecorations?.();
        })
        .catch((e) => {
          if (view.page === requestedPage && view.data === data) view.page = previous;
          notice(e.message);
        })
        .finally(() => {
          if (view.data === data) restorePadding();
          view.fetching = false;
          window.trackLog(name);
        });
    });
  };
  for (const name of ['all', 'hit']) {
    const body = $(name + '-body');
    body.addEventListener('scroll', () => window.trackLog(name), { passive: true });
    new ResizeObserver(() => window.trackLog(name)).observe(body);
    $(name + '-last').title = en ? 'Follow latest' : '跟随最新';
    $(name + '-export').textContent = en ? 'Export visible rows' : '导出可见行';
    $(name + '-export-all').textContent = en ? 'Export all rows' : '导出全部日志';
    $(name + '-copy').title = en ? 'Copy visible rows' : '复制可见行';
  }
  document.body.dataset.filenames = localStorage.getItem('file-label-mode') || 'short';
  window.appendFilenameMenu = (menu) => {
    const popup = addSubmenu(menu, en ? 'File name' : '文件名');
    const labels = en
      ? ['Short names', 'Full names', 'Hide names']
      : ['简短文件名', '完整文件名', '隐藏文件名'];
    ['short', 'full', 'hidden'].forEach((value, i) => {
      const item = document.createElement('button');
      item.textContent = labels[i];
      item.dataset.mode = value;
      item.setAttribute('role', 'menuitemradio');
      item.setAttribute('aria-checked', String(document.body.dataset.filenames === value));
      item.onclick = () => {
        document.body.dataset.filenames = value;
        localStorage.setItem('file-label-mode', value);
        closeCopyMenu();
      };
      popup.append(item);
    });
  };
})();
