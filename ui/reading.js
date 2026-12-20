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
  // WebView2 在 drop 事件返回后会释放 DataTransfer，先同步取出文件。
  const drag = (event) => event.dataTransfer?.types.includes('Files');
  window.addEventListener('dragover', (event) => {
    if (!drag(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    document.body.classList.add('dropping-logs');
  });
  window.addEventListener('dragleave', (event) => {
    if (!event.relatedTarget) document.body.classList.remove('dropping-logs');
  });
  window.addEventListener(
    'drop',
    (event) => {
      document.body.classList.remove('dropping-logs');
      if (!drag(event)) return;
      event.preventDefault();
      const files = Array.from(event.dataTransfer.files);
      if (files.length) window.importDroppedLogs(files);
    },
    true,
  );
  // 导入提示与其他操作共用应用内通知。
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
  window.reloadAnnotations = async (updated) => {
    notes = updated || (await api.annotations());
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
  // 一次快速拖动共用一层模糊，在它下面交叠旧日志与新日志。正文和滚动条始终不透明。
  const previews = new WeakMap();
  function clearPreview(body) {
    const state = previews.get(body);
    if (!state) return;
    clearTimeout(state.timer);
    state.layer.remove();
    previews.delete(body);
  }

  // 只复制上一屏实际可见的行，保留高亮、行长、换行和水平位置。
  function snapshot(body, last, from, end) {
    const height = body.clientHeight;
    const start = Math.max(from, Math.min(body.lastLogTop ?? from, end - height));
    const copy = body.cloneNode(false);
    copy.removeAttribute('id');
    copy.removeAttribute('contenteditable');
    // 最长行可能在屏幕外，复制后仍需保留原来的横向滚动范围。
    if (body.scrollLeft) copy.style.gridTemplateColumns = body.scrollWidth + 'px';
    // 二分定位首行，自动换行时也按实际高度截取，避免扫描整段日志。
    let lo = 1,
      hi = body.children.length - 2;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (body.children[mid].offsetTop <= start) lo = mid;
      else hi = mid - 1;
    }
    const row = body.children[lo];
    for (let node = row; node && node !== last.nextElementSibling; node = node.nextElementSibling) {
      if (node.offsetTop >= start + height) break;
      copy.append(node.cloneNode(true));
    }
    copy.firstElementChild.style.marginTop = row.offsetTop - start + 'px';
    return copy;
  }

  function beginPreview(body, last, from, end) {
    let state = previews.get(body);
    if (state) {
      clearTimeout(state.timer);
      state.timer = null;
      if (!state.revealing) return;
    } else {
      const layer = document.createElement('div');
      layer.className = 'seek-preview';
      layer.inert = true;
      layer.setAttribute('aria-hidden', 'true');
      const glass = document.createElement('div');
      glass.className = 'seek-blur';
      layer.append(glass);
      state = { layer, glass };
      previews.set(body, state);
    }
    // 淡出时反向拖动，把刚才的正文补到旧画面下方，模糊程度从当前帧继续。
    const { layer, glass } = state;
    const blur = state.revealing ? getComputedStyle(glass).backdropFilter : 'blur(0px)';
    const copy = snapshot(body, last, from, end);
    Object.assign(layer.style, {
      left: body.offsetLeft + 'px',
      top: body.offsetTop + 'px',
      width: body.clientWidth + 'px',
      height: body.clientHeight + 'px',
    });
    layer.prepend(copy);
    if (!layer.isConnected) body.after(layer);
    copy.scrollLeft = body.scrollLeft;
    state.copy = copy;
    state.revealing = false;
    state.started = performance.now();
    state.motion = ux.play(glass, [{ backdropFilter: blur }, { backdropFilter: 'blur(3px)' }], {
      duration: 135,
      easing: 'ease-in-out',
    });
  }

  function revealPreview(name, body, top) {
    body.lastLogTop = top;
    const state = previews.get(body);
    if (!state || state.revealing || state.timer) return;
    if (!state.motion) return clearPreview(body);
    // 快请求不能打断入场。等目标内容稳定几帧，连续拖动时避免反复清晰、模糊。
    state.timer = setTimeout(
      () => {
        state.timer = null;
        if (body.scrollTop !== top) return window.trackLog(name);
        const { glass, copy } = state;
        state.revealing = true;
        const blur = getComputedStyle(glass).backdropFilter;
        const fade = ux.play(copy, [{ opacity: 1 }, { opacity: 0 }], {
          duration: 120,
          easing: 'ease-in-out',
          fill: 'forwards',
        });
        const focus = ux.play(glass, [{ backdropFilter: blur }, { backdropFilter: 'blur(0px)' }], {
          duration: 185,
          easing: 'cubic-bezier(.42,0,.24,1)',
          fill: 'forwards',
        });
        if (!focus || !fade) return clearPreview(body);
        const removeCopy = () => copy.remove();
        fade.finished.then(removeCopy, removeCopy);
        const finish = () => {
          if (previews.get(body)?.copy === copy) clearPreview(body);
        };
        focus.finished.then(finish, finish);
      },
      Math.max(56, 125 - (performance.now() - state.started)),
    );
  }

  // 原生 scroll 事件已随绘制帧合并，直接接住这一帧，避免先绘制空白占位。
  // 其余来源仍合并到下一帧；滚动先到时取消重复测量。
  window.trackLog = (name) => {
    if (frames[name]) return;
    frames[name] = requestAnimationFrame(() => {
      frames[name] = 0;
      trackViewport(name);
    });
  };
  function trackViewport(name) {
    if (frames[name]) {
      cancelAnimationFrame(frames[name]);
      frames[name] = 0;
    }
    const body = $(name + '-body'),
      view = views[name],
      data = view.data;
    if (!data?.rows.length || !body.clientHeight || locationToReveal) {
      clearPreview(body);
      return;
    }
    const first = body.querySelector('.log-row'),
      last = body.lastElementChild?.previousElementSibling;
    if (!first || !last) return;
    const top = body.scrollTop,
      bottom = top + body.clientHeight;
    const from = first.offsetTop,
      end = last.offsetTop + last.offsetHeight;
    // 即使上一请求尚未返回，也要在越过加载范围的第一帧保留画面。
    // 部分进入占位区也要保护画面，短文件末尾的自然留白除外。
    const uncovered =
      (data.start > 0 && top < from - 1) ||
      (data.start + data.rows.length < data.count && bottom > end + 1);
    if (uncovered) beginPreview(body, last, from, end);
    else revealPreview(name, body, top);
    if (view.fetching) return;
    // 选区只阻止本窗口的预读。视口越过已加载行时必须换行，否则只剩空白占位。
    const holdSelection = () =>
      top >= from && bottom <= end && !selecting && selectedLogBody() === body;
    if (holdSelection()) return;
    const follow = $(name + '-follow');
    if (
      follow.checked &&
      data.start + data.rows.length >= data.count &&
      body.scrollHeight - bottom <= 3
    )
      return;
    // 短日志末尾的留白不代表离开已加载区域，保留当前查找高亮。
    if (uncovered && window.localFindHold?.(name)) window.releaseLocalFind?.();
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
    const previous = view.page;
    if (!follow.checked) view.page = target;
    const requestedPage = view.page;
    view.fetching = true;
    ++sizeGeneration;
    const seek = top >= end || bottom <= from;
    const ratio = top / Math.max(1, body.scrollHeight - body.clientHeight);
    api
      .page({ page: target, filtered: name === 'hit', limit: paused ? data.count : undefined })
      .then((next) => {
        if (
          // 拖动未停时丢弃过期位置，下一帧直接请求最新位置。
          (!selecting && Math.abs(body.scrollTop - top) > 2) ||
          view.page !== requestedPage ||
          view.data !== data ||
          revision !== next.revision ||
          holdSelection()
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
        clearPreview(body);
        notice(e.message);
      })
      .finally(() => {
        view.fetching = false;
        window.trackLog(name);
      });
  }
  for (const name of ['all', 'hit']) {
    const body = $(name + '-body');
    body.addEventListener('scroll', () => trackViewport(name), { passive: true });
    new ResizeObserver(() => window.trackLog(name)).observe(body);
    $(name + '-last').title = en ? 'Follow latest' : '跟随最新';
    $(name + '-export').textContent = en ? 'Export visible rows' : '导出可见行';
    $(name + '-export-all').textContent = en ? 'Export all rows' : '导出全部日志';
    $(name + '-copy').title = L('text0348');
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
