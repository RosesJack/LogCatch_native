// 日志界面状态和事件：条件搜索、分页渲染、选择复制、上下文菜单及面板切换动画。
// UI state: ruleGeneration rejects stale search responses; sizeGeneration rejects stale pages.
let projectLoading = !!window.logcatch.initialTheme.loadingFiles;
const $ = (id) => document.getElementById(id),
  api = window.logcatch;
const busyOperations = new Set([
  'open-files',
  'refresh',
  'start',
  'discover-tools',
  'all-export',
  'hit-export',
  'all-export-all',
  'hit-export-all',
  'favorite-import',
  'favorite-export',
  'favorite-save',
  'clean-run',
]);
let operationOrigin = null;
document.addEventListener(
  'click',
  (event) => {
    const id = event.target.closest('button')?.id;
    operationOrigin = busyOperations.has(id) ? id : null;
    setTimeout(() => (operationOrigin = null), 0);
  },
  true,
);
let appliedRules = [],
  appliedSensitive = false,
  rules = [],
  devices = [],
  revision = 0,
  paused = false,
  ticking = false,
  dirtyRules = false,
  ruleGeneration = 0;
let queryAutoSwitch = false;
let querySubmitting = false;
let queryPending = false,
  queryCompletedRevision = -1;
let lastFetchKey = '',
  refreshTimer = null,
  refreshRequested = false,
  lastRefresh = 0,
  pollDelay = 1000;
function scheduleRefresh() {
  if (refreshTimer !== null) return;
  refreshTimer = setTimeout(
    () => {
      refreshTimer = null;
      tick();
    },
    Math.max(0, 50 - (performance.now() - lastRefresh)),
  );
}
api.onChanged(scheduleRefresh);
async function poll() {
  await tick();
  setTimeout(poll, pollDelay);
}
const headerActions = document.createElement('div');
headerActions.className = 'header-actions';
for (const id of ['open-files', 'demo', 'adb', 'hdc']) headerActions.append($(id));
const deviceToggle = document.createElement('button');
deviceToggle.textContent = L('text0293');
deviceToggle.onclick = () => {
  document.body.classList.toggle('show-device');
  window.updateDeviceConnection?.();
};
headerActions.prepend(deviceToggle);
document.querySelector('header').append(headerActions);
let pageSizes = { all: 200, hit: 200 },
  sizeGeneration = 0,
  currentPageLimits = { min: 50, max: 20000 };
const views = { all: { page: 'last', data: null }, hit: { page: 'last', data: null } };
api.onProjectLoad((state) => {
  projectLoading = !!state.loading;
  notice(state.error || L('text0294'));
  // 加载事件可早于首批索引，空面板立即反馈，避免出现“等待日志流入”。
  if (!views.all.data?.rows.length)
    renderView('all', views.all.data || { rows: [], count: 0, pages: 1, page: 1, revision }, true);
});
function notice(text) {
  if ($('notice').textContent === text) return;
  $('notice').textContent = text;
  ux.play(
    $('notice'),
    [
      { opacity: 0.35, transform: 'translateY(2px)' },
      { opacity: 1, transform: 'translateY(0)' },
    ],
    { duration: 140 },
  );
}
async function action(fn) {
  const id = operationOrigin;
  const node = id ? $(id) : null;
  if (node?.dataset.pending === 'true') return;
  if (node) {
    node.dataset.pending = 'true';
    operationState(id, true);
  }
  try {
    await fn();
    if (node)
      ux.play(
        node,
        [{ boxShadow: 'inset 0 0 0 1px #77dfbb' }, { boxShadow: 'inset 0 0 0 1px transparent' }],
        { duration: 240 },
      );
  } catch (e) {
    notice(e.message.replace(/^Error invoking remote method '[^']+': Error: /, ''));
    if (node)
      ux.play(
        node,
        [
          { transform: 'translateX(0)' },
          { transform: 'translateX(-2px)' },
          { transform: 'translateX(2px)' },
          { transform: 'translateX(0)' },
        ],
        { duration: 160 },
      );
  } finally {
    if (node) {
      node.dataset.pending = 'false';
      operationState(id, false);
    }
  }
}
function renderRules() {
  window.fitQuerySelects?.();
  const root = $('rules');
  root.replaceChildren();
  rules.forEach((r, i) => {
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.style.setProperty('--color', r.color);
    const color = document.createElement('input');
    color.type = 'color';
    color.value = r.color;
    color.title = L('text0295');
    color.onchange = () => {
      r.color = color.value;
      renderRules();
      action(apply);
    };
    const text = document.createElement('span');
    text.textContent = (r.negate ? '! ' : '') + r.text;
    text.className = 'rule-text';
    chip.classList.toggle('rule-disabled', !!r.disabled);
    const remove = document.createElement('button');
    remove.textContent = '×';
    remove.title = L('text0296');
    remove.onclick = () => {
      rules.splice(i, 1);
      renderRules();
      action(apply);
    };
    chip.oncontextmenu = (event) => {
      event.preventDefault();
      showRuleMenu(event, r);
    };
    if (i > 0) {
      const join = document.createElement('button');
      join.className = 'rule-join';
      join.textContent = (r.join || $('mode').value) === 'all' ? 'AND' : 'OR';
      join.title = L('text0297');
      join.onclick = () => {
        r.join = (r.join || $('mode').value) === 'all' ? 'any' : 'all';
        renderRules();
        action(apply);
      };
      chip.append(join);
    }
    chip.append(color, text, remove);
    root.append(chip);
  });
  ux.play(
    root,
    [
      { opacity: 0.5, transform: 'translateY(-2px)' },
      { opacity: 1, transform: 'translateY(0)' },
    ],
    { duration: 140 },
  );
}
async function apply(explicitSearch = false) {
  if (window.manualSearch && explicitSearch !== true) {
    dirtyRules = true;
    return;
  }
  window.searchStartedAt = performance.now();
  queryAutoSwitch = false;
  const hasConditions = !!(
    rules.some((r) => !r.disabled) ||
    $('process-filter')?.value ||
    $('query-level').value
  );
  if (!hasConditions && !explicitSearch) {
    displayGeneration++;
    applyDisplay({ ...displayOptions, layout: 'all' });
  } else if (displayOptions.layout === 'all') {
    displayGeneration++;
    applyDisplay({ ...displayOptions, layout: 'hit' });
  }
  window.releaseLocalFind?.();
  queryCompletedRevision = -1;
  navigationToken++;
  locationToReveal = null;
  showQueryState(true);
  queryPending = true;
  cancelResultAnimations();
  const generation = ++ruleGeneration;
  querySubmitting = true;
  // 提交即展示等待进度，不等待后台清理旧命中或第一次 stats 响应。
  window.updateSearchProgress?.({ queryRunning: true, indexing: true });
  renderView('hit', { rows: [], count: 0, pages: 1, page: 1, revision, indexing: hasConditions });
  const snapshot = rules.map((r) => ({ ...r }));
  const sensitive = $('sensitive').checked;
  const r = await api
    .rules({
      pid: $('process-filter')?.value || '',
      rules: snapshot,
      mode: $('mode').value,
      sensitive,
      wholeWord: $('query-word').checked,
      regex: $('query-regex').checked,
      level: $('query-level').value,
    })
    .catch((error) => {
      if (generation === ruleGeneration) {
        querySubmitting = false;
        queryPending = false;
        queryCompletedRevision = revision;
        showQueryState(false);
        window.updateSearchProgress?.({ queryRunning: false, indexing: false });
      }
      throw error;
    });
  if (generation !== ruleGeneration) return;
  querySubmitting = false;
  revision = r.revision;
  renderView('hit', { rows: [], count: 0, pages: 1, page: 1, revision, indexing: hasConditions });
  appliedRules = snapshot.filter((r) => !r.disabled && !r.negate);
  appliedSensitive = sensitive;
  dirtyRules = false;
  paused = false;
  window.updateDeviceIcons?.();
  views.hit.page = 1;
  $('hit-follow').checked = false;
  views.all.data = null;
  views.hit.data = null;
  historyCursor = 0;
  notice(L('text0298'));
  await tick();
}
function addKeyword(replace, submit = true) {
  const text = $('keyword').value.trim();
  if (text) {
    api['search-history']({ text })
      .then(window.updateSearchHistory)
      .catch(() => {});
    if (!replace && rules.length >= 30) {
      notice(L('text0123'));
      return;
    }
    const rule = { text, color: $('color').value, join: $('mode').value };
    rules = replace ? [rule] : [...rules, rule];
    $('keyword').value = '';
    renderRules();
  }
  action(() => apply(submit));
}
$('add').onclick = () => addKeyword(false, !window.manualSearch);
$('keyword').onkeydown = (e) => {
  if (e.key === 'Enter') addKeyword(false);
};
$('apply').onclick = () => addKeyword(false);
// 此选项决定下一条条件的连接关系；已有条件可点各自的 AND/OR 修改。
$('mode').onchange = () => {
  renderRules();
};
$('sensitive').onchange = () => action(apply);
$('reset-rules').onclick = () => {
  rules = [];
  $('keyword').value = '';
  renderRules();
  action(apply);
};

function highlight(root, text, ranges) {
  if (ranges) {
    let at = 0;
    for (const range of ranges) {
      root.append(document.createTextNode(text.slice(at, range.start)));
      const mark = document.createElement('mark');
      mark.style.setProperty('--color', range.color);
      mark.textContent = text.slice(range.start, range.end);
      root.append(mark);
      at = range.end;
    }
    root.append(document.createTextNode(text.slice(at)));
    return;
  }
  const sensitive = appliedSensitive,
    value = sensitive ? text : text.toLowerCase();
  const terms = appliedRules.map((r) => (sensitive ? r.text : r.text.toLowerCase()));
  let cursor = 0;
  while (cursor < text.length) {
    let next = -1,
      index = -1;
    for (let i = 0; i < terms.length; i++) {
      const at = value.indexOf(terms[i], cursor);
      if (
        at !== -1 &&
        (next === -1 || at < next || (at === next && terms[i].length > terms[index].length))
      ) {
        next = at;
        index = i;
      }
    }
    if (next < 0) {
      root.append(document.createTextNode(text.slice(cursor)));
      break;
    }
    if (next > cursor) root.append(document.createTextNode(text.slice(cursor, next)));
    const mark = document.createElement('mark');
    mark.style.setProperty('--color', appliedRules[index].color);
    mark.textContent = text.slice(next, next + terms[index].length);
    root.append(mark);
    cursor = next + terms[index].length;
  }
}
function logRowHeight() {
  return (
    Number(document.documentElement.style.getPropertyValue('--log-row-height').replace('px', '')) ||
    25
  );
}
function renderView(name, data, force = false) {
  if (!force && window.localFindHold?.(name)) return;
  data = window.continuousPage?.(name, data) || data;
  data = { ...data, loadingFiles: name === 'all' && projectLoading };
  const view = views[name],
    previous = view.data;
  view.data = data;
  $(name + '-count').textContent = data.count.toLocaleString();
  $(name + '-page').textContent = `${data.page.toLocaleString()} / ${data.pages.toLocaleString()}`;
  $(name + '-prev').disabled = data.page <= 1;
  $(name + '-next').disabled = data.page >= data.pages;
  if (
    !force &&
    previous &&
    previous.revision === data.revision &&
    previous.orderVersion === data.orderVersion &&
    previous.indexing === data.indexing &&
    previous.loadingFiles === data.loadingFiles &&
    previous.rows[0]?.id === data.rows[0]?.id &&
    previous.rows.at(-1)?.id === data.rows.at(-1)?.id &&
    previous.rows.length === data.rows.length
  )
    return;
  const body = $(name + '-body'),
    top = body.scrollTop,
    left = body.scrollLeft,
    fragment = document.createDocumentFragment();
  // 空态提示属于界面内容，不提供编辑器光标；有日志时保留跨行移动与选择。
  body.contentEditable = data.rows.length ? 'true' : 'false';
  const reusable = new Map(
    previous?.revision === data.revision && previous.orderVersion === data.orderVersion
      ? [...body.querySelectorAll('.log-row')].map((node) => [Number(node.dataset.id), node])
      : [],
  );
  if (!data.rows.length) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.contentEditable = 'false';
    empty.classList.toggle('is-loading', !!data.loadingFiles);
    const icon = document.createElement('b');
    icon.textContent = name === 'all' ? '⌁' : '⌕';
    const text = document.createElement('span');
    text.textContent = data.loadingFiles
      ? L('fileLoadingTitle')
      : name === 'all'
        ? document.body.classList.contains('file-mode')
          ? L('fileEmptyTitle')
          : L('text0299')
        : data.indexing
          ? L('text0300')
          : L('text0301');
    const small = document.createElement('small');
    small.textContent = data.loadingFiles
      ? L('fileLoadingHint')
      : name === 'all'
        ? L('text0302')
        : data.indexing
          ? L('text0303')
          : L('text0304');
    if (data.loadingFiles) small.dataset.loadingHint = 'true';
    empty.append(icon, text, small);
    fragment.append(empty);
  }
  const virtual = data.rows.length > 1000;
  body.classList.toggle('virtual-page', virtual);
  let visibleRows = data.rows,
    windowStart = 0,
    windowEnd = data.rows.length;
  if (virtual) {
    const scroll = Math.max(
      0,
      Math.min(
        Math.max(0, data.rows.length * logRowHeight() - body.clientHeight),
        !force && $(name + '-follow').checked ? data.rows.length * logRowHeight() : top,
      ),
    );
    windowStart = Math.max(0, Math.floor(scroll / logRowHeight()) - 40);
    windowEnd = Math.min(
      data.rows.length,
      windowStart + Math.max(160, Math.ceil(body.clientHeight / logRowHeight()) + 80),
    );
    const key = [
      data.revision,
      data.orderVersion,
      data.rows.length,
      data.rows[0]?.id,
      data.rows.at(-1)?.id,
      windowStart,
      windowEnd,
    ].join(':');
    if (force && body.dataset.virtualWindow === key) return;
    body.dataset.virtualWindow = key;
    visibleRows = data.rows.slice(windowStart, windowEnd);
    const spacer = document.createElement('div');
    spacer.className = 'virtual-spacer';
    spacer.style.height = windowStart * logRowHeight() + 'px';
    fragment.append(spacer);
  }
  for (const row of visibleRows) {
    const existing = reusable.get(row.id);
    if (existing) {
      window.decorateAnnotation?.(row, existing);
      fragment.append(existing);
      continue;
    }
    const line = document.createElement('div');
    line.className = 'log-row';
    const level = LogCatchLevels.logLevel(row.text);
    if (level) line.dataset.level = level;
    line.dataset.id = row.id;
    const no = document.createElement(name === 'hit' ? 'button' : 'span');
    no.className = 'line-no' + (name === 'hit' ? ' context-link' : '');
    no.contentEditable = 'false';
    if (name === 'hit') {
      no.title = L('text0305');
      no.onclick = () => action(() => locateLine({ line: row.id }));
    }
    no.textContent = row.id;
    const content = document.createElement('span');
    content.className = 'log-text';
    if (row.file) {
      const origin = document.createElement('span');
      origin.className = 'file-source';
      origin.contentEditable = 'false';
      origin.title = row.file;
      origin.textContent = row.file.split(/[\\/]/).at(-1);
      content.append(origin);
    }
    highlight(content, row.text, row.highlights);
    window.decorateFindRow?.(name, row, content);
    line.append(no, content);
    window.decorateAnnotation?.(row, line);
    fragment.append(line);
  }
  if (virtual) {
    const spacer = document.createElement('div');
    spacer.className = 'virtual-spacer';
    spacer.style.height = (data.rows.length - windowEnd) * logRowHeight() + 'px';
    fragment.append(spacer);
  }
  body.replaceChildren(fragment);
  body.scrollLeft = left;
  body.scrollTop =
    !force && $(name + '-follow').checked
      ? body.scrollHeight
      : Math.min(top, Math.max(0, body.scrollHeight - body.clientHeight));
}
const resultAnimations = new Set();
let lastResultPulse = -Infinity;
const activity = document.createElement('span');
activity.className = 'result-activity';
activity.title = L('text0306');
$('hit-panel').querySelector('.panel-head>div').append(activity);
function cancelResultAnimations() {
  for (const animation of resultAnimations) animation.cancel();
  resultAnimations.clear();
}
function playResultAnimation(node, frames, options) {
  const animation = node.animate(frames, options);
  resultAnimations.add(animation);
  const done = () => resultAnimations.delete(animation);
  animation.onfinish = done;
  animation.oncancel = done;
}
function presentResults(hit) {
  if (queryPending && queryAutoSwitch && hit.count > 0) {
    queryAutoSwitch = false;
    if (displayOptions.layout === 'all') {
      displayGeneration++;
      applyDisplay({ ...displayOptions, layout: 'hit' });
    }
  }
  const previous = views.hit.data,
    previousIds = new Set(
      previous?.revision === hit.revision ? previous.rows.map((row) => row.id) : [],
    );
  const fresh = hit.rows.filter((row) => !previousIds.has(row.id));
  const incoming =
    previous?.revision === hit.revision ? Math.max(0, hit.count - previous.count) : hit.count;
  const isNew = !previous || previous.revision !== hit.revision || incoming > 0;
  cancelResultAnimations();
  renderView('hit', hit);
  if (!isNew || !fresh.length || paused || matchMedia('(prefers-reduced-motion: reduce)').matches)
    return;
  const body = $('hit-body'),
    bounds = body.getBoundingClientRect();
  // A page rollover or a large batch stays visually stable; only the tiny activity light pulses.
  const dense = incoming > 24 || fresh.length > 12;
  if (dense) {
    const now = performance.now();
    if (now - lastResultPulse >= 900) {
      lastResultPulse = now;
      playResultAnimation(
        activity,
        [{ opacity: 0.25 }, { opacity: 1, offset: 0.3 }, { opacity: 0.25 }],
        { duration: 280, easing: 'ease-out' },
      );
    }
    return;
  }
  const freshIds = new Set(fresh.map((row) => String(row.id)));
  let i = 0;
  for (const node of body.children) {
    if (!freshIds.has(node.dataset.id)) continue;
    const rect = node.getBoundingClientRect();
    if (rect.bottom <= bounds.top || rect.top >= bounds.bottom) continue;
    playResultAnimation(
      node,
      [
        { opacity: 0, transform: 'translateY(4px)' },
        { opacity: 1, transform: 'translateY(0)' },
      ],
      {
        duration: 160,
        delay: Math.min(i++ * 12, 48),
        easing: 'cubic-bezier(.2,.7,.3,1)',
        fill: 'backwards',
      },
    );
  }
}

async function tick() {
  if (ticking) {
    refreshRequested = true;
    return;
  }
  ticking = true;
  const requestedGeneration = ruleGeneration;
  try {
    const stats = await api.stats();
    // 条件变化前发出的旧轮询不能覆盖新任务的准备状态。
    if (requestedGeneration !== ruleGeneration) return;
    if (stats.scanning) projectLoading = true;
    else if (!stats.fileMode && stats.running) projectLoading = false;
    pollDelay = stats.indexing ? 100 : 1000;
    window.updateSearchProgress?.(stats);
    showQueryState(
      (stats.queryRunning ?? stats.indexing) && !!(rules.length || $('query-level').value),
    );
    const wasFileMode = document.body.classList.contains('file-mode');
    document.body.classList.toggle('file-mode', !!stats.fileMode);
    if (stats.fileMode && !wasFileMode) document.body.classList.remove('show-device');
    window.updateDeviceIcons?.(stats);
    $('all-count').textContent = stats.total.toLocaleString();
    $('source').textContent = stats.source;
    $('status').textContent = paused
      ? L('text0307')
      : selectionHeld()
        ? L('text0308')
        : stats.running
          ? L('text0309')
          : L('text0310');
    $('live-dot').classList.toggle('live', stats.running);
    $('running-badge').textContent = stats.running ? 'LIVE' : 'IDLE';
    $('start').disabled = stats.running;
    $('stop').disabled = !(stats.running || (stats.fileMode && stats.indexing));
    $('metrics').textContent =
      `${L('text0311')}${(stats.bytes / 1048576).toFixed(1)}${L('text0312')}${stats.evicted.toLocaleString()}${L('text0313')}${stats.queued}${L('text0314')}${stats.memory} MiB`;
    $('storage-fill').style.width =
      `${Math.min(100, (stats.projectBytes / ((stats.captureLimits?.gib || 10) * 1073741824)) * 100)}%`;
    $('storage-text').textContent =
      `${(stats.bytes / 1048576).toFixed(1)} MiB / ${stats.captureLimits?.gib || 10} GiB`;
    $('filter-state').textContent = dirtyRules
      ? L('text0315')
      : stats.indexing
        ? stats.fileMode
          ? L('text0316') + (stats.progress / 1048576).toFixed(1) + L('text0317')
          : L('text0318')
        : L('text0319');
    if (stats.fileMode) {
      $('storage-text').textContent = L('text0320') + (stats.bytes / 1048576).toFixed(1) + ' MiB';
      $('storage-fill').style.width = '0%';
      $('metrics').textContent =
        L('text0321') +
        stats.total.toLocaleString() +
        L('text0322') +
        (stats.progress / 1048576).toFixed(1) +
        L('text0317');
    }
    if (projectLoading && stats.fileMode && !stats.indexing) {
      projectLoading = false;
      notice(
        stats.error
          ? L('text0166') + stats.error
          : L('text0323') + stats.total.toLocaleString() + L('text0324'),
      );
    }
    if (!stats.indexing) {
      queryCompletedRevision = stats.revision;
      showQueryState(false);
    }
    if (stats.error) {
      showQueryState(false);
      notice(stats.error);
    }
    if (!paused && !selectionHeld()) {
      const fetchKey = JSON.stringify([
        stats.total,
        stats.latestId,
        stats.revision,
        stats.indexing,
        views.all.page,
        views.hit.page,
        pageSizes.all,
        pageSizes.hit,
      ]);
      if (!stats.indexing && fetchKey === lastFetchKey && views.all.data && views.hit.data) return;
      const renderGeneration = ruleGeneration,
        layoutGeneration = sizeGeneration;
      const [all, hit] = await Promise.all([
        api.page({ page: views.all.page }),
        api.page({ page: views.hit.page, filtered: true }),
      ]);
      if (
        layoutGeneration !== sizeGeneration ||
        renderGeneration !== ruleGeneration ||
        selectionHeld() ||
        paused
      )
        return;
      if (all.revision !== revision && all.revision === hit.revision) {
        revision = all.revision;
        views.all.data = views.hit.data = null;
      }
      if (all.revision === revision && hit.revision === revision) {
        showQueryState(hit.indexing && !!(rules.length || $('query-level').value));
        renderView('all', all);
        if (!querySubmitting) presentResults(hit);
        revealLocatedLine();
        window.refreshFindDecorations?.();
        if (queryPending && !hit.indexing) {
          queryPending = false;
          notice(L('text0325') + hit.count.toLocaleString() + L('text0326'));
        }
        lastFetchKey = fetchKey;
      }
    }
  } catch (e) {
    showQueryState(false);
    window.updateSearchProgress?.({ queryRunning: false, indexing: false });
    notice(e.message);
  } finally {
    ticking = false;
    lastRefresh = performance.now();
    if (refreshRequested) {
      refreshRequested = false;
      scheduleRefresh();
    }
  }
}

for (const name of ['all', 'hit']) {
  for (const [suffix, delta] of [
    ['prev', -1],
    ['next', 1],
  ])
    $(name + '-' + suffix).onclick = () => {
      views[name].page = Math.max(1, (views[name].data?.page || 1) + delta);
      $(name + '-follow').checked = false;
      action(tick);
    };
  $(name + '-last').onclick = () => {
    $(name + '-follow').checked = true;
    views[name].page = 'last';
    action(tick);
  };
  $(name + '-follow').onchange = () => {
    views[name].page = $(name + '-follow').checked ? 'last' : views[name].data?.page || 1;
    action(tick);
  };
  $(name + '-export').onclick = () =>
    action(async () => {
      if (await api.export(views[name].data?.pageRows || views[name].data?.rows || []))
        notice(L('text0327'));
    });
}
let deviceRefresh = null;
async function refresh(silent = false) {
  if (deviceRefresh) return deviceRefresh;
  deviceRefresh = (async () => {
    if (!silent) notice(L('text0328'));
    const selected = devices[$('devices').value];
    const result = await api.devices();
    devices = result.devices;
    $('devices').replaceChildren();
    const hint = document.createElement('option');
    hint.value = '';
    hint.textContent = devices.length ? L('text0116') : L('text0329');
    $('devices').append(hint);
    devices.forEach((d, i) => {
      const option = document.createElement('option');
      option.value = i;
      option.textContent = d.label;
      $('devices').append(option);
    });
    if (devices.length) {
      const index = devices.findIndex((d) => d.kind === selected?.kind && d.id === selected?.id);
      $('devices').value = String(Math.max(0, index));
    }
    window.updateDeviceConnection?.();
    if (!silent)
      notice(
        result.errors.length
          ? L('text0330') + result.errors.join('；')
          : L('text0331') + devices.length + L('text0332'),
      );
  })().finally(() => {
    deviceRefresh = null;
  });
  return deviceRefresh;
}
setInterval(() => {
  if (!document.hidden) refresh(true).catch(() => {});
}, 5000);
$('refresh').onclick = () => action(refresh);
$('start').onclick = () =>
  action(async () => {
    const device = devices[$('devices').value];
    if (!device) throw Error(L('text0333'));
    await api.start(device);
    notice(L('text0334'));
    tick();
  });
$('stop').onclick = () =>
  action(async () => {
    await api.stop();
    notice(L('text0335'));
    tick();
  });
$('demo').onclick = () =>
  action(async () => {
    await api.start({ kind: 'demo' });
    views.all.page = views.hit.page = 'last';
    $('all-follow').checked = $('hit-follow').checked = true;
    notice(L('text0336'));
    tick();
  });
$('pause').onclick = () => {
  cancelResultAnimations();
  paused = !paused;
  window.updateDeviceIcons?.();
  tick();
};
$('clear').onclick = () =>
  action(async () => {
    if (!confirm(L('text0337'))) return;
    const result = await api.clear();
    revision = result.revision;
    views.all.page = views.hit.page = 'last';
    views.all.data = views.hit.data = null;
    notice(L('text0338'));
    tick();
  });
for (const kind of ['adb', 'hdc'])
  $(kind).onclick = () =>
    action(async () => {
      await api['tool-path'](kind);
      notice(`${kind.toUpperCase()}${L('text0339')}`);
    });
window.initialLayoutReady = (async () => {
  const settings = await api.settings();
  applyDisplay({ ...{ wrap: true }, ...settings.display, layout: 'all' });
  pageSizes = settings.pageSizes || { all: 200, hit: 200 };
  for (const name of ['all', 'hit']) $(name + '-size').value = pageSizes[name];
  updatePageSizeStatus();
  rules = settings.rules.map((r) => ({ ...r, join: r.join || settings.mode }));
  appliedRules = rules.filter((r) => !r.disabled && !r.negate).map((r) => ({ ...r }));
  appliedSensitive = settings.sensitive;
  $('mode').value = settings.mode;
  $('query-word').checked = !!settings.wholeWord;
  $('query-regex').checked = !!settings.regex;
  $('query-level').value = settings.level || '';
  $('sensitive').checked = settings.sensitive;
  renderRules();
  if (projectLoading) renderView('all', { rows: [], count: 0, pages: 1, page: 1, revision }, true);
})();
action(async () => {
  await window.initialLayoutReady;
  const stats = await api.stats();
  revision = stats.revision;
  await tick();
  setTimeout(poll, pollDelay);
});

function focusMode(enabled) {
  document.body.classList.toggle('focus-mode', enabled);
  window.updateHeaderIcons?.();
}
$('fullscreen').onclick = () =>
  action(async () => {
    cancelResultAnimations();
    focusMode(await api.fullscreen());
  });
api.onFullscreen(focusMode);
$('open-files').onclick = () =>
  action(async () => {
    const directory = window.openLogDirectory === true;
    window.openLogDirectory = false;
    const result = await api['open-files']({ directory });
    if (!result) return;
    document.body.classList.remove('show-device');
    paused = false;
    window.updateDeviceIcons?.();
    revision = result.revision;
    clearHistory();
    renderView('hit', { rows: [], count: 0, pages: 1, page: 1, revision });
    views.all.data = views.hit.data = null;
    views.all.page = views.hit.page = 1;
    $('all-follow').checked = $('hit-follow').checked = false;
    notice(L('text0340'));
    await tick();
  });

for (const name of ['all', 'hit']) {
  const input = document.createElement('input');
  input.type = 'number';
  input.min = '1';
  input.placeholder = L('text0341');
  input.className = 'page-jump';
  input.title = L('text0342');
  input.onkeydown = (e) => {
    if (e.key === 'Enter') {
      views[name].page = Math.max(1, Number(input.value) || 1);
      $(name + '-follow').checked = false;
      tick();
    }
  };
  $(name + '-page').after(input);
}
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && document.body.classList.contains('focus-mode')) {
    event.preventDefault();
    $('fullscreen').click();
  }
});

for (const id of [
  'open-files',
  'demo',
  'start',
  'clear',
  'all-prev',
  'all-next',
  'all-last',
  'hit-prev',
  'hit-next',
  'hit-last',
])
  $(id).addEventListener('click', cancelResultAnimations, true);
for (const id of ['all-follow', 'hit-follow'])
  $(id).addEventListener('change', cancelResultAnimations, true);
for (const input of document.querySelectorAll('.page-jump'))
  input.addEventListener(
    'keydown',
    (event) => {
      if (event.key === 'Enter') cancelResultAnimations();
    },
    true,
  );
window.addEventListener('resize', cancelResultAnimations);
for (const id of ['all-body', 'hit-body'])
  $(id).addEventListener('wheel', cancelResultAnimations, { passive: true });

let selecting = false,
  focusedLog = 'all';
function selectedLogBody() {
  const selection = getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
  const element = (node) => (node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement);
  const a = element(selection.anchorNode)?.closest('.log-body'),
    b = element(selection.focusNode)?.closest('.log-body');
  return a && a === b ? a : null;
}
function selectionHeld() {
  return selecting || !!selectedLogBody();
}
let fullPageSelection = null;
function selectionText() {
  const body = selectedLogBody();
  if (!body) return '';
  if (fullPageSelection === body.id) return pageText(body.id === 'all-body' ? 'all' : 'hit');
  const fragment = getSelection().getRangeAt(0).cloneContents();
  fragment
    .querySelectorAll('.line-no,.file-source,.virtual-spacer,.annotation-badge')
    .forEach((node) => node.remove());
  return fragment.querySelector('.log-row')
    ? [...fragment.childNodes].map((node) => node.textContent).join('\r\n')
    : fragment.textContent;
}
async function copyText(text) {
  if (!text) {
    notice(L('text0343'));
    return;
  }
  await api['copy-text'](text);
  notice(L('text0344'));
}
function pageText(name) {
  return (views[name].data?.rows || []).map((row) => row.text).join('\r\n');
}
const copyMenu = document.createElement('div');
copyMenu.className = 'copy-menu';
copyMenu.setAttribute('role', 'menu');
copyMenu.hidden = true;
document.body.append(copyMenu);
function closeCopyMenu() {
  window.closeSelectionColors?.();
  ux.close(copyMenu);
}
for (const name of ['all', 'hit']) {
  const body = $(name + '-body');
  body.tabIndex = 0;

  body.setAttribute('aria-label', name === 'all' ? L('text0346') : L('text0347'));
  const button = document.createElement('button');
  button.id = name + '-copy';
  button.textContent = L('text0284');
  button.title = L('text0348');
  button.onclick = () => action(() => copyText(pageText(name)));
  $(name + '-export').before(button);
  body.addEventListener('pointerdown', (event) => {
    focusedLog = name;
    fullPageSelection = null;
    if (event.button === 0) {
      selecting = true;
      cancelResultAnimations();
    }
  });
  body.addEventListener('focus', () => (focusedLog = name));
  body.addEventListener('keydown', (event) => {
    if (event.ctrlKey && event.key.toLowerCase() === 'a') {
      event.preventDefault();
      const range = document.createRange();
      range.selectNodeContents(body);
      fullPageSelection = body.id;
      getSelection().removeAllRanges();
      getSelection().addRange(range);
    }
  });
  body.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    focusedLog = name;
    copyMenu.replaceChildren();
    const row = event.target.closest('.log-row');
    const actions = [
      [L('text0349'), selectionText()],
      [
        L('text0350'),
        views[name].data?.rows.find((item) => String(item.id) === row?.dataset.id)?.text || '',
      ],
      [L('text0284'), pageText(name)],
    ];
    for (const [label, text] of actions) {
      const item = document.createElement('button');
      item.textContent = label;
      item.setAttribute('role', 'menuitem');
      item.disabled = !text;
      item.onclick = () => {
        closeCopyMenu();
        action(() => copyText(text));
      };
      copyMenu.append(item);
    }
    window.appendSelectionSearch?.(copyMenu, selectionText());
    window.appendAnnotationAction?.(
      copyMenu,
      views[name].data?.rows.find((item) => String(item.id) === row?.dataset.id),
    );
    ux.open(copyMenu);
    copyMenu.style.left =
      Math.max(0, Math.min(event.clientX, innerWidth - copyMenu.offsetWidth - 8)) + 'px';
    copyMenu.style.top =
      Math.max(0, Math.min(event.clientY, innerHeight - copyMenu.offsetHeight - 8)) + 'px';
  });
}
document.addEventListener('pointerup', () => {
  selecting = false;
  if (!selectionHeld()) scheduleRefresh();
});
window.addEventListener('blur', () => {
  selecting = false;
  if (window.isSelectionColorTarget?.(document.activeElement)) return;
  closeCopyMenu();
});
document.addEventListener('selectionchange', () => {
  if (!selectionHeld()) {
    lastFetchKey = '';
    scheduleRefresh();
  } else cancelResultAnimations();
});
document.addEventListener('copy', (event) => {
  if (!selectedLogBody()) return;
  event.preventDefault();
  event.clipboardData.setData('text/plain', selectionText());
  notice(L('text0351'));
});
document.addEventListener(
  'pointerdown',
  (event) => {
    if (!copyMenu.contains(event.target) && !window.isSelectionColorTarget?.(event.target))
      closeCopyMenu();
  },
  true,
);
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    closeCopyMenu();
    if (selectedLogBody()) {
      getSelection().removeAllRanges();
      scheduleRefresh();
    }
  }
});
// Explicit navigation releases the old selection so it cannot pin a stale page.
for (const id of [
  'open-files',
  'demo',
  'start',
  'clear',
  'apply',
  'add',
  'reset-rules',
  'all-prev',
  'all-next',
  'all-last',
  'hit-prev',
  'hit-next',
  'hit-last',
])
  $(id).addEventListener(
    'click',
    () => {
      selecting = false;
      getSelection().removeAllRanges();
    },
    true,
  );
let favoriteItems = [];
const favoritesButton = document.createElement('button');
favoritesButton.id = 'favorites-toggle';
favoritesButton.textContent = L('text0352');
favoritesButton.onclick = () =>
  action(async () => {
    const panel = $('favorites-panel');
    if (!panel.hidden && !panel.dataset.uxClosing) {
      ux.close(panel);
      return;
    }
    ux.open(panel);
    getSelection().removeAllRanges();
    favoriteItems = await api.favorites({ type: 'list' });
    $('favorite-name').value = (
      $('keyword').value.trim() || rules.map((r) => r.text).join(' + ')
    ).slice(0, 80);
    $('favorite-description').value = '';
    $('favorite-status').textContent = '';
    renderFavorites();
    $('favorite-search').focus();
  });
document.querySelector('.section-title').append(favoritesButton);
function renderFavorites() {
  const list = $('favorite-list'),
    query = $('favorite-search').value.trim().toLowerCase();
  list.replaceChildren();
  const shown = favoriteItems.filter((item) =>
    (item.name + ' ' + (item.description || '') + ' ' + item.rules.map((r) => r.text).join(' '))
      .toLowerCase()
      .includes(query),
  );
  if (!shown.length) {
    const empty = document.createElement('p');
    empty.className = 'favorite-empty';
    empty.textContent = favoriteItems.length ? L('text0353') : L('text0354');
    list.append(empty);
    return;
  }
  for (const item of shown) {
    const card = document.createElement('article');
    card.className = 'favorite-card';
    card.dataset.favoriteId = item.id;
    const name = document.createElement('input');
    name.className = 'favorite-item-name';
    name.value = item.name;
    name.maxLength = 80;
    name.readOnly = true;
    name.hidden = true;
    name.setAttribute('aria-label', L('text0355'));
    const tags = document.createElement('div');
    tags.className = 'favorite-tags';
    for (const [index, rule] of item.rules.entries()) {
      const tag = document.createElement('span');
      tag.textContent =
        (index ? ((rule.join || item.mode) === 'all' ? 'AND ' : 'OR ') : '') +
        (rule.negate ? '! ' : '') +
        rule.text;
      tag.classList.toggle('rule-disabled', !!rule.disabled);
      tag.style.color = rule.color;
      tags.append(tag);
    }
    const description = document.createElement('textarea');
    description.className = 'favorite-item-description';
    description.value = item.description || '';
    description.placeholder = L('text0356');
    description.maxLength = 1000;
    description.rows = 1;
    description.readOnly = true;
    description.hidden = !item.description;
    description.setAttribute('aria-label', L('text0357'));
    const meta = document.createElement('small');
    meta.textContent =
      (new Set(item.rules.slice(1).map((r) => r.join || item.mode)).size > 1
        ? L('mixedLogic')
        : (item.rules[1]?.join || item.mode) === 'all'
          ? L('text0358')
          : L('text0359')) + (item.sensitive ? L('text0360') : L('text0361'));
    const actions = document.createElement('div');
    actions.className = 'favorite-actions';
    const use = document.createElement('button');
    use.textContent = L('text0362');
    use.onclick = () =>
      action(async () => {
        getSelection().removeAllRanges();
        selecting = false;
        rules = item.rules.map((r) => ({ ...r, join: r.join || item.mode }));
        $('keyword').value = '';
        $('mode').value = item.mode;
        $('query-word').checked = !!item.wholeWord;
        $('query-regex').checked = !!item.regex;
        $('query-level').value = item.level || '';
        $('sensitive').checked = item.sensitive;
        renderRules();
        ux.close($('favorites-panel'));
        await apply();
        notice(L('text0363') + item.name + L('text0364'));
      });
    const rename = document.createElement('button');
    rename.textContent = L('text0365');
    rename.onclick = () =>
      favoriteAction(async () => {
        if (name.readOnly) {
          name.hidden = false;
          name.readOnly = false;
          name.focus();
          name.select();
          rename.textContent = L('text0366');
          return;
        }
        favoriteItems = await api.favorites({ type: 'rename', id: item.id, name: name.value });
        renderFavorites();
        $('favorite-status').textContent = L('text0367');
      });
    name.onkeydown = (event) => {
      if (event.key === 'Enter' && !name.readOnly) rename.click();
    };
    const remove = document.createElement('button');
    remove.textContent = L('text0057');
    remove.onclick = () =>
      favoriteAction(async () => {
        favoriteItems = await api.favorites({ type: 'delete', id: item.id });
        renderFavorites();
        $('favorite-status').textContent = L('text0368');
      });
    const editDescription = document.createElement('button');
    editDescription.textContent = L('text0369');
    editDescription.onclick = () =>
      favoriteAction(async () => {
        if (description.readOnly) {
          description.hidden = false;
          description.readOnly = false;
          description.focus();
          editDescription.textContent = L('text0370');
          return;
        }
        favoriteItems = await api.favorites({
          type: 'describe',
          id: item.id,
          description: description.value,
        });
        renderFavorites();
        $('favorite-status').textContent = L('text0371');
      });
    actions.append(use, rename, editDescription, remove);
    card.append(tags, name, description, meta, actions);
    list.append(card);
  }
}
async function favoriteAction(fn) {
  try {
    await fn();
  } catch (error) {
    $('favorite-status').textContent = error.message;
  }
}
$('favorite-save').onclick = () =>
  favoriteAction(async () => {
    const text = $('keyword').value.trim();
    const snapshot = rules.map((r) => ({ ...r }));
    if (text && !snapshot.some((r) => r.text === text))
      snapshot.push({ text, color: $('color').value, join: $('mode').value });
    favoriteItems = await api.favorites({
      type: 'save',
      name: $('favorite-name').value,
      description: $('favorite-description').value,
      rules: snapshot,
      mode: $('mode').value,
      sensitive: $('sensitive').checked,
      wholeWord: $('query-word').checked,
      regex: $('query-regex').checked,
      level: $('query-level').value,
    });
    $('favorite-search').value = '';
    renderFavorites();
    $('favorite-status').textContent = L('text0372');
  });
$('favorite-search').oninput = renderFavorites;
$('favorites-close').onclick = () => ux.close($('favorites-panel'));
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') ux.close($('favorites-panel'));
});

function updatePageSizeStatus() {
  $('page-size-status').textContent =
    L('text0373') +
    pageSizes.all +
    L('text0374') +
    pageSizes.hit +
    L('text0375') +
    currentPageLimits.min +
    '–' +
    currentPageLimits.max;
}
for (const name of ['all', 'hit']) {
  const label = document.createElement('label');
  label.className = 'page-size-label';
  label.textContent = L('text0376');
  const select = document.createElement('input');
  select.type = 'number';
  select.min = 50;
  select.max = 20000;
  select.step = 1;
  select.id = name + '-size';
  select.setAttribute('aria-label', name === 'all' ? L('text0377') : L('text0378'));
  select.value = pageSizes[name];
  label.append(select);
  $(name + '-panel')
    .querySelector('.panel-head')
    .append(label);
  select.addEventListener('focus', () => refreshPageLimits().catch(() => {}));
  select.title = L('text0379');
  select.onkeydown = (event) => {
    if (event.key === 'Enter') select.blur();
  };
  select.onchange = () =>
    action(async () => {
      cancelResultAnimations();
      selecting = false;
      getSelection().removeAllRanges();
      sizeGeneration++;
      const limits = await api['page-limits']();
      currentPageLimits = limits;
      updatePageSizeStatus();
      select.min = limits.min;
      select.max = limits.max;
      select.title = L('text0380') + limits.min + '–' + limits.max + L('text0381');
      const oldSize = pageSizes[name],
        newSize = Number(select.value),
        oldPage = views[name].data?.page || 1;
      try {
        pageSizes = await api['page-size']({ panel: name, size: newSize });
      } catch (error) {
        select.value = oldSize;
        throw error;
      }
      views[name].page = $(name + '-follow').checked
        ? 'last'
        : Math.floor(((oldPage - 1) * oldSize) / newSize) + 1;
      views[name].data = null;
      lastFetchKey = '';
      updatePageSizeStatus();
      notice(L('text0382'));
      await tick();
    });
}

let historyCursor = 0,
  navigationToken = 0,
  locationToReveal = null;
const browseHistory = [];
const historyBar = document.createElement('div');
historyBar.className = 'history-bar';
historyBar.innerHTML = L('text0383');
document.querySelector('.panels').before(historyBar);
function clearHistory() {
  browseHistory.length = 0;
  historyCursor = 0;
  locationToReveal = null;
  navigationToken++;
  $('history-back').disabled = true;
}
async function locateLine(query, remember = true) {
  window.releaseLocalFind?.();
  const token = ++navigationToken;
  const result = await api.locate(query);
  if (token !== navigationToken) return false;
  if (result.revision !== revision) {
    revision = result.revision;
    views.all.data = views.hit.data = null;
  }
  const before = views.all.data?.rows[0];
  if (remember && before) {
    browseHistory.push({
      id: before.id,
      scroll: $('all-body').scrollTop,
      layout: displayOptions.layout,
    });
    if (browseHistory.length > 30) browseHistory.shift();
  }
  if (displayOptions.layout === 'hit') await changeDisplay({ ...displayOptions, layout: 'all' });
  if (token !== navigationToken) return;
  cancelResultAnimations();
  selecting = false;
  getSelection().removeAllRanges();
  paused = false;
  window.updateDeviceIcons?.();
  sizeGeneration++;
  views.all.page = result.page;
  $('all-follow').checked = false;
  historyCursor = result.id;
  $('history-line').value = result.id;
  locationToReveal = { id: result.id };
  views.all.data = null;
  lastFetchKey = '';
  $('history-back').disabled = !browseHistory.length;
  notice(L('text0384') + result.id + L('text0385'));
  await tick();
  for (let attempt = 0; attempt < 1200; attempt++) {
    if (token !== navigationToken) return false;
    revealLocatedLine();
    const node = $('all-body').querySelector('.located-row[data-id="' + result.id + '"]');
    if (node) {
      const viewport = $('all-body').getBoundingClientRect(),
        rect = node.getBoundingClientRect();
      if (rect.bottom > viewport.top && rect.top < viewport.bottom) return true;
    }
    if (!ticking) await tick();
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw Error(L('text0386'));
}
function revealLocatedLine() {
  if (!locationToReveal) return;
  const body = $('all-body');
  if (body.classList.contains('virtual-page')) {
    const index = views.all.data?.rows.findIndex((row) => row.id === locationToReveal.id);
    if (index >= 0) {
      body.scrollTop = Math.max(0, index * logRowHeight() - body.clientHeight / 2);
      renderView('all', views.all.data, true);
    }
  }
  const target = $('all-body').querySelector('[data-id="' + locationToReveal.id + '"]');
  if (!target) return;
  $('all-body')
    .querySelectorAll('.located-row')
    .forEach((row) => row.classList.remove('located-row'));
  target.classList.add('located-row');
  if (locationToReveal.scroll === undefined) {
    $('all-body').scrollTop = Math.max(
      0,
      target.offsetTop - $('all-body').clientHeight / 2 + target.offsetHeight / 2,
    );
  } else $('all-body').scrollTop = locationToReveal.scroll;
  locationToReveal = null;
}
$('history-go').onclick = () => action(() => locateLine({ line: $('history-line').value }));
$('history-line').onkeydown = (event) => {
  if (event.key === 'Enter') $('history-go').click();
};
$('history-oldest').onclick = () => action(() => locateLine({ edge: 'oldest' }));
$('match-next').onclick = () =>
  action(() => locateLine({ line: historyCursor, direction: 'next' }));
$('match-prev').onclick = () =>
  action(() => locateLine({ line: historyCursor || Number.MAX_SAFE_INTEGER, direction: 'prev' }));
$('history-back').onclick = () =>
  action(async () => {
    const previous = browseHistory.at(-1);
    if (!previous) return;
    if (!(await locateLine({ line: previous.id }, false))) return;
    browseHistory.pop();
    if (previous.layout && previous.layout !== displayOptions.layout)
      await changeDisplay({ ...displayOptions, layout: previous.layout });
    if (locationToReveal) locationToReveal.scroll = previous.scroll;
    else $('all-body').scrollTop = previous.scroll;
    $('history-back').disabled = !browseHistory.length;
  });
document.addEventListener('keydown', (event) => {
  if (event.key === 'F3') {
    event.preventDefault();
    $(event.shiftKey ? 'match-prev' : 'match-next').click();
  }
});
for (const id of ['demo', 'start']) $(id).addEventListener('click', clearHistory, true);

let displayOptions = { layout: 'all', wrap: true, splitRatio: 0.5, stackedRatio: 0.5 },
  displayGeneration = 0;
const readingTools = document.createElement('div');
readingTools.className = 'reading-tools control-group';
readingTools.setAttribute('role', 'group');
readingTools.setAttribute('aria-label', L('text0387'));
readingTools.innerHTML = L('text0388');
document.querySelector('.workspace-tools>div:last-child').prepend(readingTools);
readingTools.append($('fullscreen'));
function applyDisplay(options) {
  const layoutChanged = displayOptions.layout !== options.layout;
  cancelResultAnimations();
  selecting = false;
  getSelection().removeAllRanges();
  const anchors = {};
  for (const name of ['all', 'hit']) {
    const body = $(name + '-body'),
      bounds = body.getBoundingClientRect();
    const node = [...body.querySelectorAll('.log-row')].find(
      (row) => row.getBoundingClientRect().bottom > bounds.top,
    );
    anchors[name] = node
      ? { id: node.dataset.id, offset: node.getBoundingClientRect().top - bounds.top }
      : null;
  }
  displayOptions = options;
  document.body.dataset.layout = options.layout;
  document.body.classList.toggle('wrap-logs', options.wrap);
  $('reading-layout').value = options.layout;
  $('reading-wrap').checked = options.wrap;
  window.syncCompactLayout?.();
  window.updateControlIcons?.();
  window.updateSplitLayout?.();
  for (const name of ['all', 'hit']) {
    const body = $(name + '-body');
    if (!body.clientHeight) continue;
    if ($(name + '-follow').checked) body.scrollTop = body.scrollHeight;
    else if (anchors[name]) {
      const node = body.querySelector('[data-id="' + anchors[name].id + '"]');
      if (node) body.scrollTop = node.offsetTop - anchors[name].offset;
    }
    if (options.wrap) body.scrollLeft = 0;
  }
  if (layoutChanged)
    ux.play(
      document.querySelector('.panels'),
      [
        { opacity: 0.55, transform: 'translateY(3px)' },
        { opacity: 1, transform: 'translateY(0)' },
      ],
      { duration: 150 },
    );
}
async function changeDisplay(options) {
  queryAutoSwitch = false;
  const generation = ++displayGeneration;
  const saved = await api.display(options);
  if (generation !== displayGeneration) return;
  applyDisplay(saved);
}
$('reading-layout').onchange = () =>
  action(() => changeDisplay({ ...displayOptions, layout: $('reading-layout').value }));
$('reading-wrap').onchange = () =>
  action(() => changeDisplay({ ...displayOptions, wrap: $('reading-wrap').checked }));

$('query-word').onchange = () => action(apply);
$('query-regex').onchange = () => action(apply);
$('query-level').onchange = () => action(apply);

for (const name of ['all', 'hit']) {
  const button = document.createElement('button');
  button.id = name + '-export-all';
  button.textContent = L('text0389');
  button.onclick = () =>
    action(async () => {
      const buttons = [$('all-export-all'), $('hit-export-all')];
      buttons.forEach((b) => (b.disabled = true));
      try {
        const result = await api['export-all']({ filtered: name === 'hit' });
        if (result) notice(L('text0390') + result.count + L('text0391'));
      } finally {
        buttons.forEach((b) => (b.disabled = false));
      }
    });
  $(name + '-export').after(button);
}
api.onExportProgress((data) =>
  notice(
    L('text0392') +
      data.written.toLocaleString() +
      ' / ' +
      data.total.toLocaleString() +
      L('text0393'),
  ),
);

const discoverButton = document.createElement('button');
discoverButton.id = 'discover-tools';
discoverButton.textContent = L('text0394');
headerActions.append(discoverButton);
discoverButton.onclick = () =>
  action(async () => {
    discoverButton.disabled = true;
    try {
      notice(L('text0395'));
      const found = await api['discover-tools']();
      for (const kind of ['adb', 'hdc']) $(kind).title = found[kind] || L('text0396');
      notice(
        ['adb', 'hdc']
          .map((kind) => kind.toUpperCase() + ': ' + (found[kind] || L('text0397')))
          .join('；'),
      );
    } finally {
      discoverButton.disabled = false;
    }
  });

for (const name of ['all', 'hit']) {
  const body = $(name + '-body');
  let frame = null;
  body.addEventListener('scroll', () => {
    if (frame !== null || !body.classList.contains('virtual-page') || selectionHeld()) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      if (!selectionHeld() && views[name].data) renderView(name, views[name].data, true);
    });
  });
}
async function refreshPageLimits() {
  const limits = await api['page-limits']();
  currentPageLimits = limits;
  updatePageSizeStatus();
  for (const name of ['all', 'hit']) {
    const input = $(name + '-size');
    input.min = limits.min;
    input.max = limits.max;
    input.title =
      L('text0398') +
      limits.min +
      '–' +
      limits.max +
      L('text0399') +
      limits.freeMiB +
      L('text0400') +
      limits.budgetMiB +
      L('text0401');
  }
  return limits;
}
refreshPageLimits().catch(() => {});
const shareTools = document.createElement('div');
shareTools.className = 'favorite-share';
for (const [type, label] of [
  ['export', L('text0402')],
  ['import', L('text0403')],
]) {
  const button = document.createElement('button');
  button.id = 'favorite-' + type;
  button.textContent = label;
  button.onclick = () =>
    favoriteAction(async () => {
      const result = await api['favorites-share']({ type });
      if (!result) return;
      if (result.items) {
        favoriteItems = result.items;
        renderFavorites();
      }
      $('favorite-status').textContent =
        (type === 'import' ? L('text0404') : L('text0405')) + result.count + L('text0406');
    });
  shareTools.append(button);
}
$('favorite-search').before(shareTools);
const cleanBar = document.createElement('div');
cleanBar.className = 'clean-bar';
cleanBar.hidden = true;
cleanBar.innerHTML = L('text0407');
document.querySelector('.panels').before(cleanBar);
$('clear').textContent = L('text0408');
$('clear').onclick = () => {
  if (cleanBar.hidden || cleanBar.dataset.uxClosing) ux.open(cleanBar);
  else ux.close(cleanBar);
};
$('clean-close').onclick = () => ux.close(cleanBar);
$('clean-run').onclick = () =>
  action(async () => {
    const name = $('clean-panel').value;
    const result = await api['clear-range']({
      filtered: name === 'hit',
      scope: $('clean-scope').value,
      from: Number($('clean-from').value),
      to: Number($('clean-to').value),
      ids: (views[name].data?.pageRows || views[name].data?.rows || []).map((row) => row.id),
      revision,
    });
    if (!result) return;
    cancelResultAnimations();
    getSelection().removeAllRanges();
    selecting = false;
    sizeGeneration++;
    revision = result.revision;
    clearHistory();
    views.all.data = views.hit.data = null;
    lastFetchKey = '';
    notice(L('text0409') + result.removed + L('text0410'));
    await tick();
  });

$('clean-scope').onchange = () => {
  for (const id of ['clean-from', 'clean-to']) $(id).disabled = $('clean-scope').value !== 'range';
};
$('clean-scope').onchange();

for (const name of ['all', 'hit'])
  for (const suffix of ['prev', 'next', 'last'])
    $(name + '-' + suffix).addEventListener('click', () => {
      const panel = $(name + '-panel');
      ux.play(panel.querySelector('footer'), [{ opacity: 0.5 }, { opacity: 1 }], { duration: 140 });
    });

// Wrapping the allow-listed IPC calls gives honest completion/error feedback, not a fixed delay.
function operationState(id, busy) {
  const node = $(id);
  if (!node) return;
  node.classList.toggle('operation-busy', busy);
  if (id === 'refresh') node.disabled = busy;
  node.setAttribute('aria-busy', String(busy));
}
function showQueryState(indexing) {
  if (queryCompletedRevision === revision) indexing = false;
  $('apply').title = indexing ? L('text0411') : L('text0102');
  $('apply').classList.toggle('query-indexing', indexing);
  $('apply').setAttribute('aria-busy', String(indexing));
  $('hit-panel').setAttribute('aria-busy', String(indexing));
}

// Dismiss popovers independently of animation completion, while preserving their internal controls.
document.addEventListener(
  'pointerdown',
  (event) => {
    const panel = $('favorites-panel');
    if (
      !panel.hidden &&
      !panel.contains(event.target) &&
      !$('favorites-toggle').contains(event.target)
    )
      ux.close(panel);
  },
  true,
);
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    ux.close(cleanBar);
    ux.close($('favorites-panel'));
    closeCopyMenu();
  }
});

api.onExternalFiles((result) => {
  if (result.cleared) {
    if ($('process-filter')) $('process-filter').value = '';
    rules = [];
    appliedRules = [];
    appliedSensitive = false;
    dirtyRules = false;
    queryAutoSwitch = false;
    $('keyword').value = '';
    $('mode').value = 'any';
    $('query-level').value = '';
    for (const id of ['sensitive', 'query-regex', 'query-word']) $(id).checked = false;
    renderRules();
    window.updateControlIcons?.();
    projectLoading = false;
    ruleGeneration++;
    clearHistory();
    selecting = false;
    fullPageSelection = null;
    getSelection().removeAllRanges();
    cancelResultAnimations();
    window.resetContinuousPages?.();
    window.releaseLocalFind?.();
    for (const name of ['all', 'hit']) {
      views[name].data = null;
      renderView(
        name,
        { rows: [], count: 0, pages: 1, page: 1, revision: result.revision, indexing: false },
        true,
      );
      $(name + '-body').scrollTop = 0;
      $(name + '-body').scrollLeft = 0;
    }
    $('all-count').textContent = $('hit-count').textContent = '0';
    notice(L('text0412'));
  }
  querySubmitting = false;
  queryPending = false;
  queryCompletedRevision = -1;
  showQueryState(false);
  window.updateSearchProgress?.({ indexing: false, queryRunning: false });
  paused = false;
  sizeGeneration++;
  revision = result.revision;
  views.all.page = views.hit.page = 1;
  views.all.data = views.hit.data = null;
  $('all-follow').checked = $('hit-follow').checked = false;
  lastFetchKey = '';
  window.releaseLocalFind?.();
  scheduleRefresh();
});

for (const name of ['all', 'hit']) {
  const body = $(name + '-body');
  let settle = null;
  const redraw = () => {
    if (body.classList.contains('virtual-page') && !selectionHeld() && views[name].data) {
      delete body.dataset.virtualWindow;
      renderView(name, views[name].data, true);
    }
  };
  body.addEventListener(
    'scroll',
    () => {
      clearTimeout(settle);
      settle = setTimeout(redraw, 120);
    },
    { passive: true },
  );
  body.addEventListener('scrollend', redraw);
  body.addEventListener('pointerup', () => requestAnimationFrame(redraw));
}

api.onQueryState((state) => {
  if (state.revision === revision && !state.indexing) {
    queryCompletedRevision = state.revision;
    showQueryState(false);
    window.updateSearchProgress?.({ queryRunning: false, indexing: false });
  }
});

(() => {
  const button = document.createElement('button');
  button.id = 'search-history';
  button.type = 'button';
  button.title = L('text0413');
  button.setAttribute('aria-label', L('text0414'));
  button.setAttribute('aria-haspopup', 'menu');
  button.setAttribute('aria-expanded', 'false');
  $('keyword').after(button);
  const menu = document.createElement('div');
  menu.id = 'search-history-menu';
  menu.className = 'search-history-menu';
  menu.setAttribute('role', 'menu');
  menu.hidden = true;
  document.body.append(menu);
  let history = [];
  const close = () => {
    menu.hidden = true;
    button.setAttribute('aria-expanded', 'false');
  };
  window.updateSearchHistory = (rows) => {
    history = rows;
    menu.replaceChildren();
    if (!rows.length) {
      const empty = document.createElement('span');
      empty.textContent = L('text0415');
      menu.append(empty);
    }
    for (const text of rows) {
      const item = document.createElement('button');
      item.type = 'button';
      item.textContent = text;
      item.title = text;
      item.setAttribute('role', 'menuitem');
      item.onclick = () => {
        $('keyword').value = text;
        close();
        $('keyword').focus();
      };
      menu.append(item);
    }
    if (rows.length) {
      const clear = document.createElement('button');
      clear.textContent = L('text0416');
      clear.setAttribute('role', 'menuitem');
      clear.className = 'history-clear';
      clear.onclick = () =>
        api['search-history']({ clear: true }).then((rows) => {
          updateSearchHistory(rows);
          close();
          button.focus();
        });
      menu.append(clear);
    }
  };
  button.onclick = () => {
    if (!menu.hidden) {
      close();
      return;
    }
    updateSearchHistory(history);
    const rect = button.closest('.search-capsule').getBoundingClientRect();
    menu.style.width = rect.width + 'px';
    menu.style.left = rect.left + 'px';
    menu.style.top = rect.bottom + 5 + 'px';
    menu.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    menu.querySelector('button')?.focus();
  };
  document.addEventListener('pointerdown', (e) => {
    if (!button.contains(e.target) && !menu.contains(e.target)) close();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !menu.hidden) {
      close();
      button.focus();
    }
  });
  window.addEventListener('resize', close);
  api['search-history']()
    .then(updateSearchHistory)
    .catch(() => {});
})();

const ruleMenu = document.createElement('div');
ruleMenu.id = 'rule-context-menu';
ruleMenu.className = 'search-history-menu';
ruleMenu.setAttribute('role', 'menu');
ruleMenu.hidden = true;
document.body.append(ruleMenu);
function showRuleMenu(event, rule) {
  ruleMenu.replaceChildren();
  const chip = event.currentTarget;
  const rect = chip.getBoundingClientRect();
  for (const [label, key, value] of [
    [rule.negate ? L('text0417') : L('text0418'), 'negate', !rule.negate],
    [rule.disabled ? L('text0419') : L('text0420'), 'disabled', !rule.disabled],
  ]) {
    const button = document.createElement('button');
    button.textContent = label;
    button.setAttribute('role', 'menuitem');
    button.onclick = () => {
      ruleMenu.hidden = true;
      if (!!rule[key] === value) return;
      const skipQuery = key === 'negate' && rule.disabled;
      rule[key] = value;
      renderRules();
      if (skipQuery)
        api['rule-state']({ rules: rules.map((r) => ({ ...r })) }).catch((e) => notice(e.message));
      else action(apply);
    };
    ruleMenu.append(button);
  }
  const edit = document.createElement('button');
  edit.textContent = L('text0421');
  edit.setAttribute('role', 'menuitem');
  edit.onclick = () => {
    ruleMenu.hidden = true;
    const text = chip.querySelector('.rule-text');
    const original = rule.text;
    text.textContent = original;
    text.contentEditable = 'plaintext-only';
    text.classList.add('rule-editing');
    let finished = false;
    const finish = (cancel) => {
      if (finished) return;
      finished = true;
      const value = text.textContent.trim().slice(0, 200);
      if (!cancel) {
        if (value) rule.text = value;
        else rules = rules.filter((r) => r !== rule);
      }
      renderRules();
      if (cancel || value === original) return;
      api['search-history']({ text: value }).then(window.updateSearchHistory);
      if (rule.disabled) api['rule-state']({ rules }).catch((e) => notice(e.message));
      else action(apply);
    };
    text.onblur = () => finish(false);
    text.onkeydown = (e) => {
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        e.stopPropagation();
        finish(false);
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        finish(true);
      }
    };
    text.focus();
    const range = document.createRange();
    range.selectNodeContents(text);
    range.collapse(false);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
  };
  ruleMenu.append(edit);
  const colorLabel = document.createElement('label');
  colorLabel.className = 'rule-color-setting';
  const color = document.createElement('input');
  color.type = 'color';
  color.value = rule.color;
  color.setAttribute('aria-label', L('text0422'));
  color.onchange = () => {
    rule.color = color.value;
    ruleMenu.hidden = true;
    renderRules();
    action(apply);
  };
  colorLabel.append(color);
  ruleMenu.append(colorLabel);
  ruleMenu.style.width = rect.width + 'px';
  ruleMenu.style.left = rect.left + 'px';
  ruleMenu.style.top = rect.bottom + 5 + 'px';
  ruleMenu.hidden = false;
  ruleMenu.querySelector('button').focus();
}
document.addEventListener('pointerdown', (event) => {
  if (!ruleMenu.contains(event.target)) ruleMenu.hidden = true;
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') ruleMenu.hidden = true;
});
window.addEventListener('resize', () => (ruleMenu.hidden = true));

(() => {
  const panels = document.querySelector('.panels');
  let swapping = false,
    pendingSwap = false,
    activeAnimations = [];
  async function animateSwap(name) {
    queryAutoSwitch = false;
    if (swapping) {
      pendingSwap = !pendingSwap;
      for (const animation of activeAnimations) animation.updatePlaybackRate(1.8);
      return;
    }
    swapping = true;
    const nodes = ['all', 'hit'].map((kind) => $(kind + '-panel')),
      styles = nodes.map((node) => node.getAttribute('style')),
      before = nodes.map((node) => node.getBoundingClientRect()),
      split = ['split', 'stacked'].includes(displayOptions.layout),
      stacked = displayOptions.layout === 'stacked',
      reduced =
        matchMedia('(prefers-reduced-motion: reduce)').matches ||
        document.body.classList.contains('motion-off');
    const animations = [];
    activeAnimations = animations;
    try {
      if (split) panels.classList.toggle('panes-reversed');
      else await changeDisplay({ ...displayOptions, layout: name === 'all' ? 'hit' : 'all' });
      panels.getAnimations().forEach((animation) => animation.cancel());
      if (!reduced) {
        panels.classList.add('panel-swap-running');
        const parent = panels.getBoundingClientRect();
        for (let i = 0; i < nodes.length; i++) {
          const node = nodes[i],
            old = before[i],
            next = node.getBoundingClientRect();
          node.style.transformOrigin = 'center';
          node.style.willChange = 'transform, opacity';
          if (split) {
            const leading = stacked
              ? old.top === Math.min(...before.map((r) => r.top))
              : old.left === Math.min(...before.map((r) => r.left));
            node.style.zIndex = leading ? '1' : '2';
            node.style.position = 'relative';
            const dx = old.left - next.left,
              dy = old.top - next.top;
            animations.push(
              node.animate(
                [
                  {
                    transform:
                      'translate(' +
                      dx +
                      'px,' +
                      dy +
                      'px) scale(' +
                      old.width / next.width +
                      ',' +
                      old.height / next.height +
                      ')',
                    opacity: 1,
                  },
                  {
                    offset: 0.45,
                    transform:
                      'translate(' +
                      dx * 0.55 +
                      'px,' +
                      dy * 0.55 +
                      'px) scale(' +
                      (leading ? 0.95 : 1.025) +
                      ')',
                    opacity: leading ? 0.75 : 1,
                  },
                  { transform: 'translate(0,0) scale(1)', opacity: 1 },
                ],
                { duration: 420, easing: 'cubic-bezier(.22,.75,.18,1)', fill: 'both' },
              ),
            );
          } else if (old.width) {
            node.style.setProperty('display', 'flex', 'important');
            Object.assign(node.style, {
              position: 'absolute',
              left: old.left - parent.left + 'px',
              top: old.top - parent.top + 'px',
              width: old.width + 'px',
              height: old.height + 'px',
              zIndex: '1',
              pointerEvents: 'none',
            });
            animations.push(
              node.animate(
                [
                  { transform: 'translateY(0) scale(1)', opacity: 1 },
                  { transform: 'translateY(14px) scale(.94)', opacity: 0.35 },
                ],
                { duration: 360, easing: 'cubic-bezier(.2,.7,.2,1)', fill: 'both' },
              ),
            );
          } else {
            Object.assign(node.style, { position: 'relative', zIndex: '2' });
            animations.push(
              node.animate(
                [
                  { transform: 'translateY(12%) scale(1.02)', opacity: 0.2 },
                  { transform: 'translateY(0) scale(1)', opacity: 1 },
                ],
                { duration: 400, easing: 'cubic-bezier(.18,.8,.2,1)', fill: 'both' },
              ),
            );
          }
        }
        await Promise.all(animations.map((animation) => animation.finished.catch(() => {})));
      }
      if (!split)
        $(name === 'all' ? 'hit-switch-view' : 'all-switch-view').focus({ preventScroll: true });
    } finally {
      for (const animation of animations) animation.cancel();
      nodes.forEach((node, i) =>
        styles[i] === null ? node.removeAttribute('style') : node.setAttribute('style', styles[i]),
      );
      panels.classList.remove('panel-swap-running');
      swapping = false;
      activeAnimations = [];
      window.dispatchEvent(new Event('resize'));
      if (pendingSwap) {
        pendingSwap = false;
        animateSwap(
          displayOptions.layout === 'all' ? 'all' : displayOptions.layout === 'hit' ? 'hit' : name,
        ).catch((error) => notice(error.message));
      }
    }
  }
  for (const name of ['all', 'hit']) {
    const button = document.createElement('button');
    button.id = name + '-switch-view';
    button.type = 'button';
    button.className = 'switch-log-view';
    button.title = L('text0423');
    button.setAttribute('aria-label', button.title);
    button.innerHTML =
      '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M5 8h14l-3-3m3 3-3 3M19 16H5l3-3m-3 3 3 3"/></svg>';
    const title = $(name + '-panel').querySelector('.panel-head>div');
    title.querySelector('.panel-icon')?.remove();
    title.prepend(button);
    button.onclick = () => action(() => animateSwap(name));
  }
})();
