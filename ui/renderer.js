// 日志界面状态和事件：条件搜索、连续滚动渲染、选择复制、上下文菜单及面板切换动画。
// ruleGeneration 标记查询条件版本，sizeGeneration 标记取数范围的版本。异步返回时两者都须匹配。
// 外部打开在进入索引前还有枚举、检查和可能的格式确认阶段。
const importText=(zh,en)=>document.documentElement.lang==='en'?en:zh;

// Keep the scan start across the handoff from the import worker to the indexer.
let importStartedAt = window.logcatch.initialTheme.shellScan ? performance.now() : null;
let shellScan = window.logcatch.initialTheme.shellScan ? {} : null;
let indexProgress = {}, loadClock;

// Only checking and indexing have reliable denominators. Archive output counts
// are cumulative across nested packages and are not a completion percentage.
function loadDetails() {
  const t = importText;
  const size = n => (n / 1048576).toFixed(1) + ' MiB';
  const files = n => n.toLocaleString() + t(' 个文件', ' files');
  if (!shellScan) {
    const { progress = 0, queryTotal = 0 } = indexProgress;
    return [t('正在建立日志索引', 'Indexing logs'), t('建立索引后即可检索和定位日志', 'Preparing logs for search and navigation'),
      size(progress) + (queryTotal ? ' / ' + size(queryTotal) : ''), progress, queryTotal];
  }
  const { found = 0, checked = 0, checking, archive, decoding, member, unpacked = 0, expandedBytes = 0 } = shellScan;
  if (decoding) return [t('正在解码鸿蒙日志', 'Decoding HiLog'), decoding,
    t('已提取 ', 'Extracted ') + files(unpacked), 0, 0, archive];
  if (archive) return [t('正在解压日志', 'Extracting logs'), member || t('正在读取压缩包目录', 'Reading archive directory'),
    t('已提取 ', 'Extracted ') + files(unpacked) + '  ·  ' + size(expandedBytes), 0, 0, archive];
  if (checking) return [t('正在检查文件格式', 'Checking file formats'), t('识别日志和其他文件', 'Identifying logs and other files'),
    checked.toLocaleString() + ' / ' + files(found), checked, found];
  return [t('正在扫描文件', 'Scanning files'), t('查找日志和压缩包', 'Finding logs and archives'),
    t('已找到 ', 'Found ') + files(found)];
}
function scanLabel() {
  const [stage, , detail] = loadDetails();
  return stage + ' · ' + detail;
}
function paintLoad(stats) {
  if (stats) indexProgress = stats;
  const panel = document.querySelector('#all-body .import-progress');
  if (!panel) return;
  const [stage, file, detail, done, total, source] = loadDetails();
  const set = (part, value) => {
    const node = panel.querySelector('.load-' + part);
    if (node.textContent !== value) node.textContent = value;
  };
  set('stage', stage);
  set('source', source || '');
  set('file', file);
  set('detail', detail);
  const bar = panel.querySelector('.load-bar');
  const percent = total ? Math.min(100, Math.floor(done * 100 / total)) : null;
  bar.classList.toggle('indeterminate', percent === null);
  if (percent === null) bar.removeAttribute('aria-valuenow');
  else bar.setAttribute('aria-valuenow', percent);
  bar.style.setProperty('--ratio', percent === null ? 1 : percent / 100);
  set('percent', percent === null ? '' : percent + '%');
  const tick = () => {
    if (!panel.isConnected) {
      clearInterval(loadClock.id);
      loadClock = null;
      return;
    }
    const seconds = Math.floor((performance.now() - (importStartedAt ?? performance.now())) / 1000);
    set('time', Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0'));
  };
  if (panel !== loadClock?.panel) {
    clearInterval(loadClock?.id);
    tick();
    loadClock = {panel, id: setInterval(tick, 1000)};
  }
}
let projectLoading = !!window.logcatch.initialTheme.loadingFiles;
const $ = (id) => document.getElementById(id),
  api = window.logcatch;
const busyOperations = new Set([
  'open-files',
  'refresh',
  'clear',
  'start',
  'discover-tools',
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
  selectedPids = [],
  processNames = {},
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
// 普通工作台默认展开。只在切换日志来源时重置，采集轮询不覆盖手动选择。
document.body.classList.add('show-device');
let deviceMotion;
deviceToggle.onclick = () => {
  const panel = document.querySelector('.connection');
  // 保留当前帧，连续点击时从已经露出的宽度反向滑动。
  const current = getComputedStyle(panel);
  const hidden = current.display === 'none';
  const start = {
    marginRight: current.marginRight,
    clipPath: current.clipPath,
    opacity: current.opacity,
  };
  deviceMotion?.cancel();
  panel.classList.remove('device-closing');
  const show = document.body.classList.toggle('show-device');
  window.updateDeviceConnection?.();

  // 收起时保留整组控件的自然宽度，裁剪与搜索框让位同步，避免挤压设备名。
  panel.classList.toggle('device-closing', !show);
  const collapsed = {
    marginRight: '-' + panel.offsetWidth + 'px',
    clipPath: 'inset(0 100% 0 0)',
    opacity: 0,
  };
  const expanded = { marginRight: '0px', clipPath: 'inset(0 0% 0 0)', opacity: 1 };
  const animation = ux.play(panel, [hidden ? collapsed : start, show ? expanded : collapsed], {
    duration: show ? 190 : 160,
  });
  deviceMotion = animation;
  const finish = () => {
    if (deviceMotion !== animation) return;
    panel.classList.remove('device-closing');
    deviceMotion = null;
  };
  if (animation) animation.finished.then(finish, finish);
  else finish();
};
headerActions.prepend(deviceToggle);
document.querySelector('header').append(headerActions);
let sizeGeneration = 0;
// 显式取消跟随或跳转历史时同步解除固定，避免下次开启时意外锁定。
function stopFollowing(name) {
  window.pauseUnread?.(name);
  $(name + '-follow').checked = false;
  if (views[name].pinned) views[name].setPinned(false);
}
const views = { all: { page: 'last', data: null }, hit: { page: 'last', data: null } };
// 清理结束后直接衔接首次导入的扫描进度，失败时也要撤销等待层。
let finishImportClear = null;
api.onProjectLoad((state) => {
  if (state.clearingForImport) {
    finishImportClear ??= ux.beginWait(L('text0086'));
    return;
  }
  if (finishImportClear && (state.shellScan || state.scanEnded || state.error)) {
    finishImportClear();
    finishImportClear = null;
  }
  if (state.importPlan) return window.recordImportPlan?.(state);
  // 扫描取消时只撤销预扫描提示，保留原日志与正在运行的查询。
  if (state.scanEnded) {
    importStartedAt = null;
    if (shellScan) {
      shellScan = null;
      window.updateSearchProgress?.({});
      if (!views.all.data?.rows.length)
        renderView(
          'all',
          views.all.data || { rows: [], count: 0, pages: 1, page: 1, revision },
          true,
        );
      scheduleRefresh();
    }
    return;
  }
  if (state.shellScan) {
    const starting = !shellScan;
    if (starting || importStartedAt === null) {
      indexProgress = {};
      importStartedAt = performance.now();
    }
    shellScan = state;
    paintLoad();
    if (starting && !views.all.data?.rows.length)
      renderView(
        'all',
        views.all.data || { rows: [], count: 0, pages: 1, page: 1, revision },
        true,
      );
    window.updateSearchProgress?.({});
    return;
  }
  if (shellScan) {
    shellScan = null;
    window.updateSearchProgress?.({ scanning: !!state.loading });
  }
  if (state.loading) window.resultReview?.closePreview();
  projectLoading = !!state.loading;
  if (state.loading) importStartedAt ??= performance.now();
  else importStartedAt = null;
  notice(state.error || (state.loading ? L('text0294') : ''));
  // 加载事件可早于首批索引，空面板立即反馈，避免出现“等待日志流入”。
  if (!views.all.data?.rows.length)
    renderView('all', views.all.data || { rows: [], count: 0, pages: 1, page: 1, revision }, true);
});
let exportCounter = null,
  exporting = false;
let endPanelSwap = () => {};
function notice(text, animate = true) {
  if (exportCounter) return;
  if ($('notice').textContent === text) return;
  $('notice').textContent = text;
  if (!animate) return;
  ux.play(
    $('notice'),
    [
      { opacity: 0.35, transform: 'translateY(2px)' },
      { opacity: 1, transform: 'translateY(0)' },
    ],
    { duration: 140 },
  );
}
// 用户操作失败同时在状态栏与浮层提示，后台轮询不重复弹出。
let lastScanError = '';
function feedback(message) {
  notice(message);
  window.showLogTip?.(message);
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
    feedback(e.message.replace(/^Error invoking remote method '[^']+': Error: /, ''));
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
const matchFlags = () => ({
  sensitive: $('sensitive').checked,
  regex: $('query-regex').checked,
  wholeWord: $('query-word').checked,
});
const ruleOptions = [
  ['sensitive', 'text0109', 'Aa'],
  ['regex', 'text0110', '.*'],
  ['wholeWord', 'text0112', 'W'],
];
function syncRuleOptions(chip, rule) {
  chip.querySelectorAll('.rule-option').forEach((node) => node.remove());
  const color = chip.querySelector('input[type=color]');
  for (const [key, label, symbol] of ruleOptions) {
    if (!rule[key]) continue;
    const tag = document.createElement('span');
    tag.className = 'rule-join rule-option';
    tag.textContent = symbol;
    tag.title = L(label);
    color.before(tag);
  }
}
const shownRules = new WeakSet();
// 暂停的进程仍占用原来的选择位，只有生效的 PID 会交给检索引擎。
// Map 按点击顺序显示，完整路径为键，值表示是否暂停。文件之间永远取并集。
const sourceFilters = new Map();
const sourcePaths = (paused = false) =>
  Array.from(sourceFilters.keys()).filter((path) => sourceFilters.get(path) === paused);
const hasSources = () => {
  for (const paused of sourceFilters.values()) if (!paused) return true;
  return false;
};
let disabledPids = new Set(),
  pausedLevel = '',
  committedSummary = '';
// 空态与工具栏共享图形，初始日志绘制不依赖工具栏的挂载顺序。
const capturePath = '<path d="m8 4 12 8-12 8Z"/>';
const openLogsPath = '<path d="M3 6h7l2 3h9v12H3ZM3 6V3h7l2 3h7v3"/>';
const switchViewIcon =
  '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M5 8h14l-3-3m3 3-3 3M19 16H5l3-3m-3 3 3 3"/></svg>';
const filterEn = document.documentElement.lang === 'en';
// 保留暂停值供编辑和项目恢复，后台只接收当前生效的列筛选。
let dimensions = {};
const hasFields = () => !!dimensions.time && !dimensions.time.paused;
function queryFields() {
  if (!hasFields()) return {};
  const { from, until } = dimensions.time;
  return { from, until };
}
function timeLabel() {
  const { from, until } = dimensions.time;
  return (
    (filterEn ? 'AND Time ' : 'AND 时间 ') + (from || '00:00:00') + ' – ' + (until || '23:59:59')
  );
}

// 对话框按需创建，取消和 Esc 不改变已经提交的查询。
function editDimensions() {
  const dialog = document.createElement('dialog');
  dialog.className = 'app-question dimension-dialog';
  const label = (zh, en) => (filterEn ? en : zh);
  dialog.innerHTML = `<form>
    <strong>${label('按时间筛选', 'Filter by time')}</strong>
    <label>${label('开始时间', 'From')} <input name="from" type="time" step="1"></label>
    <label>${label('结束时间', 'Until')} <input name="until" type="time" step="1"></label>
    <small>${label('按每天的日志时间筛选，包含首尾秒。开始晚于结束表示跨午夜。', 'Daily, inclusive to the second. A later start crosses midnight.')}</small>
    <div><button type="button">${label('取消', 'Cancel')}</button><button type="submit">${label('确定', 'OK')}</button></div>
  </form>`;
  const form = dialog.firstElementChild;
  const inputs = form.elements;
  for (const key of ['from', 'until']) inputs[key].value = dimensions.time?.[key] || '';
  form.querySelector('button').onclick = () => dialog.close();
  dialog.onclose = () => dialog.remove();
  form.onsubmit = (event) => {
    event.preventDefault();
    const clock = (v) => (v.length === 5 ? v + ':00' : v);
    const from = clock(inputs.from.value);
    const until = clock(inputs.until.value);
    dimensions = from || until ? { time: { from, until } } : {};
    dialog.close();
    renderFilterChips();
    action(apply);
  };
  document.body.append(dialog);
  dialog.showModal();
}
const activePids = () => selectedPids.filter((id) => !disabledPids.has(id));
const levelLabels = { V: 'VERBOSE+', D: 'DEBUG+', I: 'INFO+', W: 'WARN+', E: 'ERROR+', F: 'FATAL' };
function processLabel(id) {
  return (filterEn ? 'Process: ' : '进程：') + (processNames[id] || 'PID ' + id);
}
function levelLabel(level) {
  return (filterEn ? 'Level: ' : '级别：') + levelLabels[level];
}
function filterSummary() {
  const parts = activePids().map(processLabel);
  if (hasSources()) parts.unshift(sourcePaths().join(' OR '));
  const level = $('query-level').value;
  if (level) parts.push(levelLabel(level));
  rules
    .filter((r) => !r.disabled)
    .forEach((r, i) => {
      const flags = [r.sensitive ? 'Aa' : '', r.regex ? '.*' : '', r.wholeWord ? 'W' : ''].filter(
        Boolean,
      );
      parts.push(
        (i ? ((r.join || $('mode').value) === 'all' ? 'AND ' : 'OR ') : '') +
          (r.negate ? '! ' : '') +
          r.text +
          (flags.length ? ' [' + flags.join(' ') + ']' : ''),
      );
    });
  if (hasFields()) parts.push(timeLabel());
  return parts.join('  ·  ') || (filterEn ? 'None' : '无');
}
// 单独更新结构化条件，不打断关键词的行内编辑和颜色选择。
function renderFilterChips() {
  const root = $('rules');
  for (const item of root.querySelectorAll('.scope-filter,.scope-divider,.effective-summary'))
    item.remove();
  const row = document.createDocumentFragment();
  if (dirtyRules) {
    const summary = document.createElement('div');
    summary.className = 'effective-summary';
    summary.textContent =
      (filterEn ? 'Active: ' : '生效中：') +
      committedSummary +
      (filterEn ? '   ·   Pending changes' : '   ·   修改待应用');
    row.append(summary);
  }
  function add(type, name, disabled, change, id) {
    const chip = document.createElement('span'),
      toggle = document.createElement('button'),
      remove = document.createElement('button');
    chip.className = 'scope-filter ' + type + (disabled ? ' suspended' : '');
    if (id) chip.dataset.pid = id;
    toggle.textContent = name;
    toggle.setAttribute('aria-pressed', String(!disabled));
    toggle.title =
      name +
      (id ? ' (PID ' + id + ')' : '') +
      ' · ' +
      (disabled ? (filterEn ? 'Resume' : '点击恢复') : filterEn ? 'Pause' : '点击暂停');
    remove.textContent = '×';
    remove.title = L('text0296');
    remove.setAttribute('aria-label', remove.title + ' ' + name);
    function update(drop) {
      change(drop);
      window.refreshProcessSummary?.();
      window.fitQuerySelects?.();
      renderFilterChips();
      action(apply);
    }
    toggle.onclick = () => update(false);
    remove.onclick = () => update(true);
    chip.append(toggle, remove);
    row.append(chip);
  }
  if (dimensions.time) {
    add('time-chip', timeLabel(), !!dimensions.time.paused, (drop) => {
      if (drop) delete dimensions.time;
      else dimensions.time.paused = !dimensions.time.paused;
    });
    row.lastChild.oncontextmenu = (e) => {
      e.preventDefault();
      editDimensions();
    };
  }
  let firstFile = true;
  for (const [path, paused] of sourceFilters) {
    add(
      'source-chip',
      (filterEn ? 'File: ' : '文件：') + path.split(/[\\/]/).at(-1),
      paused,
      (drop) => {
        if (drop) sourceFilters.delete(path);
        else sourceFilters.set(path, !paused);
      },
    );
    const chip = row.lastChild;
    const button = chip.firstElementChild;
    chip.oncontextmenu = (event) => {
      event.preventDefault();
      copyMenu.replaceChildren(...sourceMenuItems(path));
      positionCopyMenu(event);
    };
    button.title = path + ' · ' + button.title;
    if (!firstFile) {
      const join = document.createElement('span');
      join.className = 'source-or';
      join.textContent = 'OR';
      join.title = filterEn ? 'Any selected file' : '匹配任一选中文件，固定为 OR';
      chip.prepend(join);
    }
    firstFile = false;
  }
  for (const id of selectedPids) {
    add(
      'process-chip',
      processLabel(id),
      disabledPids.has(id),
      (drop) => {
        if (drop) {
          selectedPids = selectedPids.filter((pid) => pid !== id);
          disabledPids.delete(id);
          delete processNames[id];
        } else if (!disabledPids.delete(id)) disabledPids.add(id);
      },
      id,
    );
  }
  const level = $('query-level').value || pausedLevel;
  if (level)
    add('level-chip', levelLabel(level), !!pausedLevel, (drop) => {
      $('query-level').value = drop ? '' : pausedLevel;
      pausedLevel = drop || pausedLevel ? '' : level;
    });
  if ((dimensions.time || sourceFilters.size || selectedPids.length || level) && rules.length) {
    const line = document.createElement('span');
    line.className = 'scope-divider';
    row.append(line);
  }
  root.querySelector('.restore-combo')?.remove();
  if (soloRule) {
    const restore = document.createElement('button');
    restore.className = 'restore-combo';
    restore.textContent = filterEn ? 'Restore filters' : '恢复组合';
    restore.onclick = () => toggleSolo(soloRule);
    row.prepend(restore);
  }
  root.prepend(row);
  window.layoutRuleStrip?.();
}
// 仅在释放时更新条件，连接符留在原位置，避免首项移动时丢失 AND/OR。
let draggingRule = null;
function clearRuleDrag() {
  draggingRule = null;
  for (const chip of $('rules').querySelectorAll('.drag-before,.drag-after,.dragging-rule'))
    chip.classList.remove('drag-before', 'drag-after', 'dragging-rule');
}
function enableRuleDrag(chip, rule) {
  chip.draggable = true;
  chip.ondragstart = (e) => {
    if (chip.querySelector('.rule-editing')) {
      e.preventDefault();
      return;
    }
    draggingRule = rule;
    e.dataTransfer.setData('application/x-logcatch-rule', 'move');
    e.dataTransfer.effectAllowed = 'move';
    chip.classList.add('dragging-rule');
  };
  chip.ondragover = (e) => {
    if (!draggingRule || draggingRule === rule) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    chip.classList.add(
      rules.indexOf(draggingRule) < rules.indexOf(rule) ? 'drag-after' : 'drag-before',
    );
  };
  chip.ondragleave = (e) => {
    if (!chip.contains(e.relatedTarget)) chip.classList.remove('drag-before', 'drag-after');
  };
  chip.ondragend = clearRuleDrag;
  chip.ondrop = (e) => {
    if (!draggingRule) return;
    e.preventDefault();
    const from = rules.indexOf(draggingRule),
      to = rules.indexOf(rule);
    clearRuleDrag();
    if (from < 0 || to < 0 || from === to) return;
    const joins = rules.map((r) => r.join);
    rules.splice(to, 0, rules.splice(from, 1)[0]);
    rules.forEach((r, i) => (r.join = joins[i]));
    renderRules();
    action(apply);
  };
}
// 每个关键词按独立匹配的行数计数。仅当数值变化时更新标签，避免实时刷新时反复排版。
let countKeywords = false;
let countBadges = [];
// 独看不改写原规则的连接关系、排除和暂停状态。
let soloRule = null;
function toggleSolo(rule) {
  soloRule = soloRule === rule ? null : rule;
  renderRules();
  action(() => apply(true, false, true));
}
function updateKeywordCounts(stats) {
  const values = stats?.ruleCounts;
  const ready =
    !dirtyRules &&
    !querySubmitting &&
    !stats?.error &&
    stats?.revision === revision &&
    values?.length === countBadges.length;
  countBadges.forEach((badge, i) => {
    const value = ready ? values[i] : null;
    const label = value === null ? '…' : String(value);
    if (badge.dataset.value === label) return;
    badge.dataset.value = label;
    const next = value === null ? label : value.toLocaleString();
    if (next.length !== badge.textContent.length) window.layoutRuleStrip?.();
    badge.textContent = next;
    badge.title =
      value === null
        ? filterEn
          ? 'Waiting for search'
          : '等待查询'
        : filterEn
          ? 'Independent matching lines before AND/OR and exclusion'
          : '独立匹配行数，按行去重，在 AND / OR 和排除运算前统计';
  });
}
function renderRules() {
  if (soloRule && !rules.includes(soloRule)) soloRule = null;
  countBadges = [];
  window.refreshRuleColor?.();
  window.fitQuerySelects?.();
  const root = $('rules');
  root.replaceChildren();
  rules.forEach((r, i) => {
    const chip = document.createElement('span');
    chip.className = 'chip';
    if (soloRule) chip.classList.add(soloRule === r ? 'solo-current' : 'solo-muted');
    chip.addEventListener(
      'click',
      (e) => {
        if (e.altKey && !e.target.closest('.rule-editing')) {
          e.preventDefault();
          e.stopImmediatePropagation();
          toggleSolo(r);
        }
      },
      true,
    );
    if (rules.length > 1) enableRuleDrag(chip, r);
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
    // 与进程、级别保持相同的点击行为，编辑时不切换状态。
    text.title =
      r.text +
      ' · ' +
      (r.disabled ? (filterEn ? 'Resume' : '点击恢复') : filterEn ? 'Pause' : '点击暂停');
    text.tabIndex = 0;
    text.setAttribute('role', 'button');
    text.setAttribute('aria-pressed', String(!r.disabled));
    text.onclick = () => {
      if (text.isContentEditable) return;
      r.disabled = !r.disabled;
      renderRules();
      action(apply);
    };
    text.onkeydown = (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        e.stopPropagation();
        text.click();
      }
    };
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
      if (event.target.isContentEditable) return;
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
    chip.append(color, text);
    if (countKeywords && (soloRule ? soloRule === r : !r.disabled) && r.text.trim()) {
      const badge = document.createElement('span');
      badge.className = 'rule-count';
      badge.textContent = '…';
      countBadges.push(badge);
      chip.append(badge);
    }
    chip.append(remove);
    syncRuleOptions(chip, r);
    root.append(chip);
    // 只让新增条件入场，修改匹配选项时保留其余条件的视觉位置。
    if (
      !shownRules.has(r) &&
      document.documentElement.hasAttribute('data-starting') === false &&
      i >= rules.length - 3
    ) {
      ux.play(
        chip,
        [
          { opacity: 0, translate: '-5px 0', scale: 0.97 },
          { opacity: 1, translate: '0 0', scale: 1 },
        ],
        { duration: 155 },
      );
    }
    shownRules.add(r);
  });
  renderFilterChips();
}
async function apply(explicitSearch = false, refreshPid = false, soloAction = false) {
  if (soloRule && !soloAction && !refreshPid) {
    soloRule = null;
    renderRules();
    explicitSearch = true;
  }
  const solo = soloRule;
  if (window.manualSearch && explicitSearch !== true) {
    dirtyRules = true;
    renderFilterChips();
    return;
  }
  updateKeywordCounts();
  window.resultReview?.beforeQuery();
  window.searchStartedAt = performance.now();
  queryAutoSwitch = false;
  const hasConditions = !!(
    hasFields() ||
    hasSources() ||
    !!soloRule ||
    rules.some((r) => !r.disabled) ||
    selectedPids.length > disabledPids.size ||
    $('query-level').value
  );
  if (!hasConditions && !explicitSearch) {
    displayGeneration++;
    applyDisplay({ ...displayOptions, layout: 'all' });
  } else if (!refreshPid && displayOptions.layout === 'all') {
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
  lastFetchKey = '';
  // 提交即展示等待进度，不等待后台清理旧命中或第一次 stats 响应。
  window.updateSearchProgress?.({ queryRunning: true, indexing: true });
  renderView('hit', { rows: [], count: 0, pages: 1, page: 1, revision, indexing: hasConditions });
  const snapshot = solo
    ? [{ ...solo, disabled: false, negate: false }]
    : rules.map((r) => ({ ...r }));
  const sensitive = $('sensitive').checked;
  const summary = filterSummary();
  const r = await api
    .rules({
      temporary: !!solo,
      fields: queryFields(),
      sourceFiles: sourcePaths(),
      pids: activePids(),
      pausedFilters: {
        dimensions,
        pids: selectedPids.filter((id) => disabledPids.has(id)),
        sourceFiles: sourcePaths(true),
        level: pausedLevel,
      },
      processNames,
      countKeywords,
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
        dirtyRules = true;
        renderFilterChips();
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
  committedSummary = summary;
  dirtyRules = filterSummary() !== summary;
  renderFilterChips();
  paused = false;
  window.updateDeviceIcons?.();
  views.hit.page = $('hit-follow').checked ? 'last' : 1;
  views.all.data = null;
  views.hit.data = null;
  historyCursor = 0;
  if (hasConditions && !refreshPid && !soloAction && !solo) window.resultReview?.submitted();
  notice(L('text0298'));
  await tick();
}
let lastEvicted = 0;
function addKeyword(replace, submit = true) {
  const text = $('keyword').value.trim();
  if (text) {
    api['search-history']({ text })
      .then(window.updateSearchHistory)
      .catch(() => {});
    if (!replace && rules.length >= 30) {
      feedback(L('text0123'));
      return;
    }
    const rule = { ...matchFlags(), text, color: $('color').value, join: $('mode').value };
    rules = replace ? [rule] : [...rules, rule];
    $('keyword').value = '';
    renderRules();
  }
  action(async () => {
    await apply(submit);
    const policy =
      localStorage.getItem('captureSearch') ||
      (localStorage.getItem('skipCapturePrompt') ? 'off' : 'ask');
    if (!text || projectLoading || policy === 'off') return;
    const device = devices[$('devices').value];
    if (!device || device.kind === 'demo') return;
    const stats = await api.stats();
    if (stats.fileMode || (stats.running && !paused) || stats.scanning) return;
    const answer =
      policy === 'start' ? { value: 'yes' } : await window.askLog('search-start', device.label);
    if (answer.remember) localStorage.setItem('captureSearch', answer.value ? 'start' : 'off');
    if (answer.value) {
      const current = await api.stats();
      if (current.running && paused) {
        $('pause').click();
      } else if (!current.running && !current.fileMode && !projectLoading)
        await beginCapture(device);
    }
  });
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

$('reset-rules').onclick = () => {
  dimensions = {};
  sourceFilters.clear();
  selectedPids = [];
  processNames = {};
  disabledPids.clear();
  pausedLevel = '';
  $('query-level').value = '';
  window.refreshProcessSummary?.();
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
function findHoldsRows(name, data) {
  const shown = views[name].data;
  // 查找只需固定已有的定位结果。空面板和旧数据源都不能挡住新任务的首批行。
  return window.localFindHold?.(name) && shown?.revision === data.revision && shown.rows.length;
}
function renderView(name, data, force = false) {
  if (name === 'hit' && views.hit.data && views.hit.data.revision !== data.revision)
    window.resultReview?.closePreview();
  if (!force && findHoldsRows(name, data)) return;
  // 浏览器可滚动的像素高度有限。长日志只压缩未渲染区域的占位高度，可见行保持实际字体和行高。
  const scale = Math.min(logRowHeight(), 12000000 / Math.max(1, data.count));
  data = { ...data, scale, start: data.start || 0 };
  data = { ...data, loadingFiles: name === 'all' && (projectLoading || !!shellScan) };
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
    previous.rows.length === data.rows.length &&
    previous.lastLineId === data.lastLineId &&
    previous.count === data.count &&
    previous.scale === scale
  )
    return;
  const body = $(name + '-body'),
    top = body.scrollTop,
    left = body.scrollLeft,
    fragment = document.createDocumentFragment();
  // 阅读旧切片时仅更新末尾占位，避免每次实时追加都摘挂整屏行节点。
  if (
    !force &&
    previous &&
    !data.indexing &&
    !previous.indexing &&
    previous.revision === data.revision &&
    previous.orderVersion === data.orderVersion &&
    previous.start === data.start &&
    data.rows.length &&
    !$(name + '-follow').checked &&
    data.rows.length === previous.rows.length &&
    data.count > previous.count &&
    previous.rows[0].id === data.rows[0].id &&
    previous.rows.at(-1).id === data.rows.at(-1).id &&
    body.lastElementChild?.classList.contains('scroll-space')
  ) {
    // 超长日志的占位缩放会随总行数变化。按浏览器实际像素差补偿，避免反复舍入造成漂移。
    const firstRow = body.children[1];
    const oldTop = previous.scale !== scale ? firstRow.getBoundingClientRect().top : null;
    if (oldTop !== null) body.firstElementChild.style.height = data.start * scale + 'px';
    body.lastElementChild.style.height =
      Math.max(0, (data.count - data.start - data.rows.length) * scale) + 'px';
    if (oldTop !== null) body.scrollTop += firstRow.getBoundingClientRect().top - oldTop;
    if (String(previous.lastLineId).length !== String(data.lastLineId).length)
      body.style.setProperty('--line-number-width', String(data.lastLineId).length + 'ch');
    return;
  }
  // 以当前窗口完整结果集的最大行号定宽，ch 随日志字体和字号缩放。
  const digits = String(data.lastLineId ?? data.count).length;
  body.style.setProperty('--line-number-width', digits + 'ch');
  // 空态提示属于界面内容，不提供编辑器光标；有日志时保留跨行移动与选择。
  body.contentEditable = data.rows.length ? 'true' : 'false';
  // 记录视口内首行及其相对位置。替换相邻切片后按行 ID 恢复偏移，避免换行造成滚动跳动。
  const anchor =
    !data.seek && (force || !$(name + '-follow').checked) && previous?.revision === data.revision
      ? [...body.querySelectorAll('.log-row')].find(
          (n) => n.offsetTop + n.offsetHeight > top && n.offsetTop < top + body.clientHeight,
        )
      : null;
  const offset = anchor ? anchor.getBoundingClientRect().top : 0;
  // 相同行号在新数据源或不同排序下可能指向不同内容，只有两个版本均未变化时才复用 DOM 节点。
  if (name === 'hit') window.resultReview?.beforeRender();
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
    // 空态图标与工具栏共用描边和主题色，不依赖系统符号字体。
    icon.setAttribute('aria-hidden', 'true');
    const symbol =
      name === 'all'
        ? '<path d="M12 14h10m-10 6h20m-20 6h14M23 8H10a4 4 0 0 0-4 4v20a4 4 0 0 0 4 4h13"/><path d="M28 10h5a4 4 0 0 1 4 4v9M26 33h4l2-5 3 10 2-5h5"/>'
        : '<circle cx="20" cy="20" r="13"/><path d="m30 30 10 10M14 17h12m-12 6h7"/>';
    icon.innerHTML =
      '<svg viewBox="0 0 48 48" width="44" height="44" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">' +
      symbol +
      '</svg>';
    const text = document.createElement('span');
    text.textContent = data.loadingFiles
      ? L('fileLoadingTitle')
      : name === 'all'
        ? document.body.classList.contains('file-mode')
          ? L('fileEmptyTitle')
          : L('text0299')
        : data.indexing
          ? L('text0300')
          : '';
    // 仅在查询结束且没有命中时提供切换入口，复用标题按钮的图标与动画。
    if (name === 'hit' && !data.loadingFiles && !data.indexing && !data.count) {
      const [before, after] = L('text0301').split('{switch}');
      const swap = document.createElement('button');
      swap.type = 'button';
      swap.className = 'empty-switch';
      swap.title = L('text0423');
      swap.setAttribute('aria-label', swap.title);
      swap.innerHTML = switchViewIcon;
      swap.onclick = (event) => {
        event.stopPropagation();
        $('hit-switch-view').click();
      };
      text.classList.add('empty-hit-actions');
      text.append(before, swap, after);
    }
    // 空窗口复用工具栏操作，采集启动后即使没有新行也能切回等待提示。
    if (name === 'all' && !data.loadingFiles && !data.count) {
      text.className = 'empty-status';
      const prompt = document.createElement('span');
      prompt.className = 'empty-log-actions';
      const [prefix, middle, suffix] = L('emptyLogActions').split(/\{(?:capture|open)\}/);
      // 图标与动作文字共享点击区，连接词留给各语言自行排版。
      function link(id, caption, path, label) {
        const button = document.createElement('button');
        button.type = 'button';
        button.title = caption;
        button.setAttribute('aria-label', label);
        button.className = id === 'start' ? 'empty-capture' : 'empty-open';
        button.innerHTML =
          '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">' +
          path +
          '</svg>';
        button.append(label);
        if (id === 'toolbar-open') {
          button.setAttribute('aria-haspopup', 'menu');
          button.setAttribute('aria-expanded', 'false');
        }
        button.onclick = (event) => {
          event.stopPropagation();
          if (id === 'toolbar-open') window.toggleLogOpenMenu(button);
          else $(id).click();
        };
        return button;
      }
      prompt.append(
        prefix,
        link('start', L('text0096'), capturePath, L('emptyCaptureLabel')),
        middle,
        link('toolbar-open', L('text0280'), openLogsPath, L('emptyOpenLabel')),
        suffix,
      );
      empty.append(prompt);
    }
    const small = document.createElement('small');
    small.textContent = data.loadingFiles
      ? scanLabel()
      : name === 'all'
        ? L('text0302')
        : data.indexing
          ? L('text0303')
          : L('text0304');
    if (data.loadingFiles) small.dataset.loadingHint = 'true';
    empty.prepend(icon);
    empty.append(text, small);
    if (data.loadingFiles && name === 'all') {
      const panel = document.createElement('section');
      panel.className = 'import-progress';
      panel.dataset.loadingHint = 'true';
      panel.innerHTML =
        '<div class="load-heading"><strong class="load-stage" aria-live="polite"></strong><time class="load-time"></time></div>' +
        '<div class="load-source"></div><div class="load-file"></div>' +
        '<div class="load-bar" role="progressbar"><i></i></div>' +
        '<div class="load-summary"><span class="load-detail"></span><span class="load-percent"></span></div>';
      panel.querySelector('.load-heading').prepend(icon);
      panel.querySelector('.load-bar').setAttribute('aria-label', L('fileLoadingTitle'));
      empty.replaceChildren(panel);
      queueMicrotask(() => paintLoad());
    }
    fragment.append(empty);
  }
  const visibleRows = data.rows;
  const space = (n) => {
    const spacer = document.createElement('div');
    spacer.className = 'scroll-space';
    spacer.contentEditable = 'false';
    spacer.style.height = Math.max(0, n * scale) + 'px';
    fragment.append(spacer);
  };
  if (data.count) space(data.start);
  for (const row of visibleRows) {
    const existing = reusable.get(row.id);
    if (existing) {
      window.decorateAnnotation?.(row, existing);
      fragment.append(existing);
      continue;
    }
    const line = document.createElement('div');
    // 定位后虚拟列表可能立即重建当前行，保留定位高亮。
    line.className = name === 'all' && row.id === historyCursor ? 'log-row located-row' : 'log-row';
    const level = LogCatchLevels.logLevel(row.text);
    const marker = LogCatchLevels.captureMarker(row.text);
    if (marker) line.dataset.capture = marker;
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
    if (name === 'hit') window.resultReview?.row(line);
    window.decorateAnnotation?.(row, line);
    fragment.append(line);
  }
  if (data.count) space(data.count - data.start - data.rows.length);
  // 批量提交新节点和上下占位元素，避免先清空面板再等待下一次绘制。
  body.replaceChildren(fragment);
  body.scrollLeft = left;
  body.scrollTop =
    !force && $(name + '-follow').checked
      ? body.scrollHeight
      : anchor && body.contains(anchor)
        ? body.scrollTop + (anchor.getBoundingClientRect().top - offset)
        : Math.min(top, Math.max(0, body.scrollHeight - body.clientHeight));
  if (data.seek) {
    const { position, ratio } = data.seek;
    const row = body.children[position + 1];
    body.scrollTop = ratio >= 0.999999 ? body.scrollHeight : ratio === 0 ? 0 : row?.offsetTop || 0;
    delete data.seek;
  }
  if (fullPageSelection === body.id && data.rows.length) getSelection().selectAllChildren(body);
  if (selecting && logDrag?.name === name && data.rows.length) {
    logDrag.replaced = true;
    logDrag.crossed = true;
    restoreLogSelection(name);
    if (!logDrag.frame) logDrag.frame = requestAnimationFrame(extendLogDrag);
  }
  if (name === 'hit') window.resultReview?.rendered();
  window.trackLog?.(name);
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
  if (!isNew || !fresh.length || paused || !ux.enabled) return;
  const body = $('hit-body'),
    bounds = body.getBoundingClientRect();
  // 切片切换或大批量刷新时只让活动指示灯闪动，保持日志正文稳定。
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
  const requestedGeneration = ruleGeneration,
    requestedRevision = revision;
  try {
    const stats = await api.stats();
    // 换文件不一定改变条件版本。两者都要核对，旧轮询不能覆盖新任务的准备状态。
    if (requestedGeneration !== ruleGeneration || requestedRevision !== revision) return;
    if (stats.evicted > lastEvicted) {
      window.resultReview?.reset();
      browseHistory.length = historyCursor = 0;
      lastFetchKey = '';
    }
    lastEvicted = stats.evicted;
    updateKeywordCounts(stats);
    window.updateUnread?.(stats);
    window.updateImportSummary?.(stats);
    if (stats.scanning) projectLoading = true;
    else if (!stats.fileMode && stats.running) projectLoading = false;
    pollDelay = stats.indexing ? 100 : 1000;
    window.updateSearchProgress?.(stats);
    showQueryState(
      (stats.queryRunning ?? stats.indexing) &&
        !!(
          hasFields() ||
          hasSources() ||
          rules.length ||
          selectedPids.length > disabledPids.size ||
          $('query-level').value
        ),
    );
    const wasFileMode = document.body.classList.contains('file-mode');
    document.body.classList.toggle('file-mode', !!stats.fileMode);
    if (!!stats.fileMode !== wasFileMode)
      document.body.classList.toggle('show-device', !stats.fileMode);
    window.updateDeviceIcons?.(stats);
    if (stats.running) window.refreshProcessIds?.();
    $('all-count').textContent = stats.total.toLocaleString();
    $('source').textContent = $('source').title = stats.source;
    $('status').textContent = paused
      ? L('text0307')
      : selectionHeld()
        ? L('text0308')
        : stats.running
          ? L('text0309')
          : L('text0310');
    $('live-dot').classList.toggle('live', stats.running);
    $('running-badge').textContent = stats.running ? 'LIVE' : 'IDLE';
    $('metrics').textContent =
      `${L('text0311')}${(stats.bytes / 1048576).toFixed(1)}${L('text0312')}${stats.evicted.toLocaleString()}${L('text0313')}${stats.queued}${L('text0314')}${stats.memory} MiB`;
    const live=!!stats.running && !stats.fileMode;
    const mode = live ? (stats.captureLimits?.rolling
      ? importText('循环轮转', 'Rolling') : importText('达到上限停止', 'Stop at limit')) : '';
    if (live) $('metrics').textContent = mode + ' · ' + $('metrics').textContent;
    $('storage-text').title = mode;
    const capacity = stats.captureLimits?.rolling
      ? stats.captureLimits.keep
      : stats.captureLimits?.gib || 10;
    $('storage-fill').style.width =
      `${Math.min(100, (stats.projectBytes / (capacity * 1073741824)) * 100)}%`;
    $('storage-text').textContent = `${(stats.bytes / 1048576).toFixed(1)} MiB / ${capacity} GiB` + (live?' · '+$('storage-text').title:'');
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
    if (!shellScan && projectLoading && stats.fileMode && !stats.indexing && !stats.scanning) {
      if (importStartedAt !== null) {
        $('search-elapsed').textContent =
          L('loadElapsed') + ' ' + ((performance.now() - importStartedAt) / 1000).toFixed(2) + ' s';
        importStartedAt = null;
      }
      projectLoading = false;
      notice(
        stats.error
          ? L('text0166') + stats.error
          : L('text0323') + stats.total.toLocaleString() + L('text0324'),
      );
    }
    if (!stats.indexing && !querySubmitting) {
      window.resultReview?.complete(stats);
      queryCompletedRevision = stats.revision;
      showQueryState(false);
    }
    if (stats.error) {
      showQueryState(false);
      if (lastScanError !== stats.error) feedback(stats.error);
      else notice(stats.error);
    }
    lastScanError = stats.error || '';
    // 本地文件查询期间选中原文，只保护原文所在的面板，仍让另一侧显示新命中。
    const holdingAll = () => stats.fileMode && !selecting && selectedLogBody() === $('all-body');
    if (!paused && !querySubmitting && (!selectionHeld() || holdingAll())) {
      const fetchKey = JSON.stringify([
        stats.total,
        stats.matched,
        stats.latestId,
        stats.revision,
        stats.indexing,
        views.all.page,
        views.hit.page,
      ]);
      if (
        !stats.indexing &&
        !queryPending &&
        fetchKey === lastFetchKey &&
        views.all.data &&
        views.hit.data?.count === stats.matched
      )
        return;
      // 两个面板并行取数。等待期间用户可能换了条件或跳到了另一行，旧结果不能重置新的视口。
      const renderGeneration = ruleGeneration,
        layoutGeneration = sizeGeneration;
      const [all, hit] = await Promise.all([
        api.page({ page: views.all.page }),
        api.page({ page: views.hit.page, filtered: true }),
      ]);
      if (
        layoutGeneration !== sizeGeneration ||
        renderGeneration !== ruleGeneration ||
        requestedRevision !== revision ||
        (selectionHeld() && !holdingAll()) ||
        paused
      )
        return;
      // 条件或数据源在 stats 与任一切片之间切换时，整批丢弃，不能用旧状态缓存新页。
      if (all.revision !== stats.revision || hit.revision !== stats.revision) {
        refreshRequested = true;
        return;
      }
      if (all.revision !== revision) {
        revision = all.revision;
        views.all.data = views.hit.data = null;
      }
      showQueryState(
        hit.indexing &&
          !!(
            hasFields() ||
            hasSources() ||
            rules.length ||
            selectedPids.length > disabledPids.size ||
            $('query-level').value
          ),
      );
      if (!views.all.fetching && !selectionHeld()) renderView('all', all);
      if (!views.hit.fetching && !findHoldsRows('hit', hit)) presentResults(hit);
      revealLocatedLine();
      window.refreshFindDecorations?.();
      // 滚动或查找可能阻止了实际绘制。仅收到 IPC 回复不能证明命中窗口已更新。
      const shown = views.hit.data;
      if (
        shown?.revision !== hit.revision ||
        shown.count !== hit.count ||
        shown.indexing !== hit.indexing
      )
        return;
      if (queryPending && !hit.indexing) {
        queryPending = false;
        if (!stats.error) notice(L('text0325') + hit.count.toLocaleString() + L('text0326'));
      }
      if (!views.all.fetching && !views.hit.fetching) lastFetchKey = fetchKey;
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
      stopFollowing(name);
      action(tick);
    };
  $(name + '-last').onclick = () => {
    $(name + '-follow').checked = true;
    views[name].page = 'last';
    lastFetchKey = '';
    $(name + '-body').scrollTop = $(name + '-body').scrollHeight;
    action(tick);
  };
  $(name + '-follow').onchange = () => {
    distance = 0;
    ++sizeGeneration;
    if (!$(name + '-follow').checked) stopFollowing(name);
    else window.resetUnread?.(name);
    views[name].page = $(name + '-follow').checked ? 'last' : views[name].data?.page || 1;
    lastFetchKey = '';
    if ($(name + '-follow').checked) $(name + '-body').scrollTop = $(name + '-body').scrollHeight;
    action(tick);
  };
  // 只累计用户的快速上滚，忽略定位和轻微滚动。
  const viewport = $(name + '-body');
  let start = 0,
    distance = 0;
  function upward(pixels) {
    const follow = $(name + '-follow');
    if (
      views[name].pinned ||
      !follow.checked ||
      !$('live-dot').classList.contains('live') ||
      pixels <= 0
    ) {
      distance = 0;
      return;
    }
    const now = performance.now();
    if (!distance || now - start > 450) {
      start = now;
      distance = 0;
    }
    distance += pixels;
    if (distance >= 240) {
      follow.checked = false;
      follow.onchange();
    }
  }
  viewport.addEventListener(
    'wheel',
    (event) => {
      if (event.ctrlKey || event.shiftKey || viewport.scrollTop <= 0) return;
      const unit =
        event.deltaMode === 1 ? logRowHeight() : event.deltaMode === 2 ? viewport.clientHeight : 1;
      upward(-event.deltaY * unit);
    },
    { passive: true },
  );
  // WebView2 原生滚动条会接管按下事件，在进入轨道时记录滚动起点。
  let onTrack = false,
    last = 0;
  const detect = (e) => {
    if (e.buttons && onTrack) return;
    // 正文上的高频移动无需同步测量布局。
    if (e.target !== viewport) {
      onTrack = false;
      return;
    }
    onTrack =
      e.target === viewport &&
      e.clientX >= viewport.getBoundingClientRect().left + viewport.clientWidth;
    last = viewport.scrollTop;
  };
  viewport.addEventListener('pointerdown', detect);
  viewport.addEventListener('pointermove', detect);
  viewport.addEventListener('pointerleave', (e) => {
    if (!e.buttons) onTrack = false;
  });
  window.addEventListener('pointerup', () => {
    onTrack = false;
  });
  viewport.addEventListener(
    'scroll',
    () => {
      if (!onTrack) return;
      const top = viewport.scrollTop;
      upward(last - top);
      last = top;
    },
    { passive: true },
  );
}
let deviceRefresh = null;
async function refresh(silent = false) {
  if (deviceRefresh) return deviceRefresh;
  deviceRefresh = (async () => {
    if (!silent) notice(L('text0328'));
    const result = await api.devices();
    // 设备探测期间用户仍能切换设备，按返回时的选择匹配稳定 ID。
    const selected = devices[$('devices').value];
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
    if (!silent && !devices.length) feedback([L('text0329'), ...result.errors].join(' · '));
    else if (!silent)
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
// 清理当前项目或成功导入后显示原文。分屏已有原文窗口，不修改布局偏好。
function revealAllInSingleView() {
  queryAutoSwitch = false;
  if (displayOptions.layout !== 'hit') return;
  ++displayGeneration;
  applyDisplay({ ...displayOptions, layout: 'all' });
}

// 实时采集沿用原规则，有命中时继续查看命中结果。
function revealSourceIfHitsEmpty() {
  if (!views.hit.data?.count) revealAllInSingleView();
}

async function beginCapture(device) {
  if (!device) {
    await refresh(true);
    device = devices[$('devices').value];
    if (!device) throw Error(L('text0333'));
  }
  if (document.body.classList.contains('file-mode') || projectLoading) {
    const { value } = await window.askLog('capture');
    if (!value) return;
    if (value === 'new')
      return api['project-new']({ capture: { kind: device.kind, id: device.id } });
  }
  const result = await api.start(device);
  window.resultReview?.reset();
  if (result?.storageFull || result?.projectUnavailable) {
    const prompt = result.storageFull
      ? L('captureFullProject')
      : [L('captureUnavailableProject'), result.reason].filter(Boolean).join('\n\n');
    if ((await window.askLog('project', prompt)).value) await api['project-new']();
    return;
  }
  if (sourceFilters.size) {
    sourceFilters.clear();
    renderFilterChips();
    committedSummary = filterSummary();
  }
  // 切回实时源时解除此前的暂停和定位，避免采集已启动而界面仍停在历史文件。
  paused = false;
  projectLoading = false;
  locationToReveal = null;
  ++sizeGeneration;
  lastFetchKey = '';
  views.all.page = views.hit.page = 'last';
  $('all-follow').checked = $('hit-follow').checked = true;
  revealSourceIfHitsEmpty();
  notice(device.kind === 'demo' ? L('text0336') : L('text0334'));
  const source = device.kind === 'demo' ? L('captureDemo') : device.label || device.id;
  window.showLogTip(
    L('captureStartTip'),
    undefined,
    [L('captureStarted'), source].filter(Boolean).join(' · '),
  );
  await tick();
}
$('start').onclick = () => action(() => beginCapture(devices[$('devices').value]));
api.onCaptureStopped(() => {
  notice(L('text0335'));
  window.showLogTip(L('captureStopped'));
});
$('stop').onclick = () =>
  action(async () => {
    await api.stop();
    tick();
  });
$('demo').onclick = () => action(() => beginCapture({ kind: 'demo' }));
$('pause').onclick = () => {
  cancelResultAnimations();
  paused = !paused;
  window.updateDeviceIcons?.();
  tick();
};
// 清理按钮由 compact-layout.js 统一绑定，确认后再启动等待提示。
for (const kind of ['adb', 'hdc'])
  $(kind).onclick = () =>
    action(async () => {
      const saved = await api['tool-path'](kind);
      if (!saved) return;
      window.showToolPaths?.(saved);
      notice(`${kind.toUpperCase()}${L('text0339')}`);
    });
window.initialLayoutReady = (async () => {
  const settings = await api.settings();
  countKeywords = !!settings.countKeywords;
  window.syncKeywordCounts?.();
  const savedTime = settings.pausedFilters?.dimensions?.time;
  dimensions = savedTime ? { time: savedTime } : {};
  for (const path of settings.sourceFiles || []) sourceFilters.set(path, false);
  const pausedSources = settings.pausedFilters?.sourceFiles || [settings.pausedFilters?.sourceFile];
  for (const path of pausedSources)
    if (path && !sourceFilters.has(path)) sourceFilters.set(path, true);
  processNames = settings.processNames || {};
  selectedPids = settings.pids ?? (settings.pid ? [String(settings.pid)] : []);
  disabledPids = new Set(
    (settings.pausedFilters?.pids || [])
      .filter((id) => !selectedPids.includes(id))
      .slice(0, 10 - selectedPids.length),
  );
  selectedPids.push(...disabledPids);
  pausedLevel =
    !settings.level && levelLabels[settings.pausedFilters?.level]
      ? settings.pausedFilters.level
      : '';
  applyDisplay({ ...{ wrap: true }, ...settings.display, layout: 'all' });

  rules = settings.rules.map((r) => ({
    sensitive: !!settings.sensitive,
    regex: !!settings.regex,
    wholeWord: !!settings.wholeWord,
    ...r,
    join: r.join || settings.mode,
  }));
  appliedRules = rules.filter((r) => !r.disabled && !r.negate).map((r) => ({ ...r }));
  appliedSensitive = settings.sensitive;
  $('mode').value = settings.mode;
  $('query-word').checked = !!settings.wholeWord;
  $('query-regex').checked = !!settings.regex;
  $('query-level').value = settings.level || '';
  committedSummary = filterSummary();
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
  if (document.body.classList.contains('focus-mode') === enabled) return;
  document.body.classList.toggle('focus-mode', enabled);
  window.updateHeaderIcons?.();
  // 系统窗口切换只做一次。裁剪边缘而不缩放日志文字，避免快速切换时重排每一行。
  const main = document.querySelector('main');
  const edge = { clipPath: 'inset(1.25% 1% round 7px)', opacity: 0.94 };
  const full = { clipPath: 'inset(0% 0% round 0px)', opacity: 1 };
  const restore = { clipPath: 'inset(0% 0% 1.5% 0% round 4px)', opacity: 0.95 };
  ux.play(main, [enabled ? edge : restore, full], {
    duration: enabled ? 245 : 205,
    easing: 'cubic-bezier(.2,.75,.25,1)',
  });
}
$('fullscreen').onclick = () =>
  action(async () => {
    cancelResultAnimations();
    focusMode(await api.fullscreen());
  });
api.onFullscreen(focusMode);
// 选文件、打开目录和拖入都在原生端确认成功后切换。追加时保留筛选和草稿，覆盖时已由清理事件重置。
async function showOpenedLogs(result, reload = false) {
  if (!result) return;
  window.resultReview?.reset();
  document.body.classList.remove('show-device');
  paused = false;
  window.updateDeviceIcons?.();
  sizeGeneration++;
  lastFetchKey = '';
  queryCompletedRevision = -1;
  revision = result.revision;
  clearHistory();
  cancelResultAnimations();
  window.releaseLocalFind?.();
  selecting = false;
  fullPageSelection = null;
  if (selectedLogBody()) getSelection().removeAllRanges();
  projectLoading = !result.lastSource;
  if (!reload) revealAllInSingleView();
  else if (!result.lastSource) revealSourceIfHitsEmpty();
  for (const name of ['all', 'hit']) {
    views[name].page = 1;
    stopFollowing(name);
    renderView(name, { rows: [], count: 0, pages: 1, page: 1, revision, indexing: true }, true);
  }
  if (!result.lastSource) notice(L('text0340'));
  await tick();
}
$('open-files').onclick = () =>
  action(async () => {
    const directory = window.openLogDirectory === true;
    window.openLogDirectory = false;
    await showOpenedLogs(await api['open-files']({ directory }));
  });
window.importDroppedLogs = (files) =>
  action(async () => showOpenedLogs(await api['drop-files'](files)));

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
      stopFollowing(name);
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
// 虚拟滚动会替换 DOM，跨屏选择保存面板内的逻辑序号和 UTF-16 列号。
let logDrag = null,
  virtualSelection = null;
function logPoint(body, data, x, y) {
  const rect = body.getBoundingClientRect();
  const range = document.caretRangeFromPoint(
    Math.max(rect.left + 1, Math.min(rect.left + body.clientWidth - 2, x)),
    Math.max(rect.top + 1, Math.min(rect.top + body.clientHeight - 2, y)),
  );
  if (!range) return null;
  const node = range.startContainer;
  const row = (node.nodeType === 1 ? node : node.parentElement)?.closest('.log-row');
  if (!row || !body.contains(row)) return null;
  const index = data.rows.findIndex((r) => String(r.id) === row.dataset.id);
  if (index < 0) return null;
  const content = row.querySelector('.log-text');
  let col = 0;
  if (content.contains(node)) {
    const before = range.cloneRange();
    before.setStart(content, 0);
    col = Math.max(
      0,
      before.toString().length - (content.querySelector('.file-source')?.textContent.length || 0),
    );
  } else if (x > content.getBoundingClientRect().right) col = data.rows[index].text.length;
  return { rank: data.start + index, col, node, offset: range.startOffset };
}
function restoreLogSelection(name) {
  const drag = logDrag,
    body = $(name + '-body'),
    data = views[name].data;
  if (
    !drag ||
    drag.name !== name ||
    !selecting ||
    drag.revision !== data?.revision ||
    !data.rows.length
  )
    return;
  const point = logPoint(body, data, drag.x, drag.y);
  if (!point) return;
  const a = drag.anchor;
  const [lo, hi] =
    a.rank < point.rank || (a.rank === point.rank && a.col <= point.col) ? [a, point] : [point, a];
  if (
    !drag.manual ||
    a.rank < data.start ||
    a.rank >= data.start + data.rows.length ||
    drag.replaced
  )
    virtualSelection = {
      body,
      filtered: name === 'hit',
      revision: data.revision,
      start: lo.rank,
      end: hi.rank + 1,
      from: lo.col,
      to: hi.col,
    };
  const selection = getSelection();
  // 仅高亮当前已渲染的部分。复制时原生端读取完整区间。
  const index = a.rank - data.start;
  if (index < 0 || index >= data.rows.length) {
    selection.setBaseAndExtent(
      body,
      index < 0 ? 1 : body.children.length - 1,
      point.node,
      point.offset,
    );
  } else {
    const content = body.children[index + 1].querySelector('.log-text');
    const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
    let remaining = a.col;
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (n.parentElement.closest('.file-source')) continue;
      if (remaining <= n.length) {
        selection.setBaseAndExtent(n, remaining, point.node, point.offset);
        return;
      }
      remaining -= n.length;
    }
  }
}
function startLogDrag(name, event) {
  const body = $(name + '-body'),
    data = views[name].data;
  const anchor = data && logPoint(body, data, event.clientX, event.clientY);
  if (!anchor) return;
  logDrag = {
    name,
    anchor,
    x: event.clientX,
    y: event.clientY,
    revision: data.revision,
    crossed: false,
  };
}
// 光标停在视口外时也要继续推进。仅跨切片后接管浏览器原有的拖选。
function extendLogDrag() {
  const drag = logDrag;
  if (!selecting || !drag || !drag.crossed) return;
  const body = $(drag.name + '-body'),
    rect = body.getBoundingClientRect();
  const delta = drag.y < rect.top ? drag.y - rect.top : Math.max(0, drag.y - rect.bottom);
  if (delta && !views[drag.name].fetching)
    body.scrollTop += Math.sign(delta) * Math.min(65, Math.abs(delta) + 5);
  restoreLogSelection(drag.name);
  if (delta) drag.frame = requestAnimationFrame(extendLogDrag);
  else drag.frame = 0;
}
document.addEventListener('pointermove', (e) => {
  if (!logDrag || !selecting) return;
  if (
    logDrag.manual &&
    !logDrag.crossed &&
    Math.hypot(e.clientX - logDrag.x, e.clientY - logDrag.y) > 2
  )
    logDrag.crossed = true;
  logDrag.x = e.clientX;
  logDrag.y = e.clientY;
  if (logDrag.crossed && !logDrag.frame) logDrag.frame = requestAnimationFrame(extendLogDrag);
});
function logCopyRequest(body) {
  const name = body.id === 'hit-body' ? 'hit' : 'all',
    data = views[name].data;
  if (!data?.count) return null;
  if (fullPageSelection === body.id)
    return { filtered: name === 'hit', start: 0, end: data.count, revision: data.revision };
  if (virtualSelection?.body === body) {
    const { body: ignored, ...request } = virtualSelection;
    return request;
  }
  return null;
}
async function copyLogRange(request) {
  // 大选区复制只在状态栏提示，不抢走日志焦点或改变选区。
  const timer = setTimeout(() => notice(L('copyingLogs')), 160);
  let copied;
  try {
    copied = await api['copy-range'](request);
  } finally {
    clearTimeout(timer);
  }
  const message = copied
    ? L('text0344')
    : document.documentElement.lang === 'en'
      ? 'Selection exceeds the clipboard limit. Please export the logs.'
      : '选择内容超出复制上限，请用日志导出功能。';
  notice(message);
  window.showLogTip(message);
}
function selectionText() {
  const body = selectedLogBody();
  if (!body) return '';
  if (logCopyRequest(body)) return '';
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
    feedback(L('text0343'));
    return;
  }
  await api['copy-text'](text);
  notice(L('text0344'));
}
function visibleLogs(name) {
  const body = $(name + '-body'),
    rect = body.getBoundingClientRect();
  const rows = views[name].data?.rows || [];
  return [...body.querySelectorAll('.log-row')].flatMap((node, i) => {
    const r = node.getBoundingClientRect();
    return rows[i] && r.bottom > rect.top && r.top < rect.bottom ? [rows[i]] : [];
  });
}
function pageText(name) {
  return visibleLogs(name)
    .map((row) => row.text)
    .join('\r\n');
}
function addSubmenu(menu, title) {
  const group = document.createElement('div');
  group.className = 'submenu-group';
  const trigger = document.createElement('button');
  trigger.textContent = title;
  trigger.setAttribute('role', 'menuitem');
  trigger.setAttribute('aria-haspopup', 'menu');
  const popup = document.createElement('div');
  popup.className = 'submenu-popup search-history-menu';
  popup.setAttribute('role', 'menu');
  popup.setAttribute('aria-label', title);
  group.append(trigger, popup);
  menu.append(group);
  function hide() {
    popup.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
  }
  function show() {
    popup.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    const r = group.getBoundingClientRect();
    popup.style.left =
      (r.right + popup.offsetWidth < innerWidth - 4 ? r.width - 1 : 1 - popup.offsetWidth) + 'px';
    popup.style.top = Math.min(0, innerHeight - r.top - popup.offsetHeight - 6) + 'px';
  }
  hide();
  let leaveTimer;
  group.onmouseenter = () => clearTimeout(leaveTimer);
  trigger.onmouseenter = show;
  trigger.onclick = show;
  group.onmouseleave = () => {
    leaveTimer = setTimeout(hide, 180);
  };
  group.onfocusout = (e) => {
    if (!group.contains(e.relatedTarget)) hide();
  };
  group.onkeydown = (e) => {
    if (e.key === 'ArrowRight') {
      show();
      popup.querySelector('button').focus();
    } else if (e.key === 'ArrowLeft') {
      hide();
      trigger.focus();
    }
  };
  return popup;
}
const copyMenu = document.createElement('div');
copyMenu.className = 'copy-menu';
copyMenu.setAttribute('role', 'menu');
copyMenu.hidden = true;
document.body.append(copyMenu);
// 来源标签与日志行共用相同的移除确认流程。
// 单文件与清单批量移除共用一次原生索引重建。
async function detachProjectFiles(paths, options = {}) {
  const result = await ux.wait(L('reloadingSources'), () =>
    api['detach-source']({ paths, ...options }),
  );
  if (result.missing) return result;
  if (result.listOnly) {
    await tick();
    return result;
  }
  for (const path of paths) sourceFilters.delete(path);
  if (result.lastSource) sourceFilters.clear();
  if (!dirtyRules) committedSummary = filterSummary();
  renderFilterChips();
  if (
    result.lastSource ||
    (!hasFields() &&
      !hasSources() &&
      !rules.some((r) => !r.disabled) &&
      !activePids().length &&
      !$('query-level').value)
  )
    revealAllInSingleView();
  await showOpenedLogs(result, true);
  return result;
}
function sourceMenuItems(path) {
  const reveal = document.createElement('button');
  const archived = /[\\/]archive-[\da-f-]+[\\/]\d+[\\/]/i.test(path);
  reveal.textContent = archived
    ? filterEn
      ? 'Open original archive'
      : '打开原压缩包'
    : filterEn
      ? 'Open containing folder'
      : '打开所在目录';
  reveal.className = 'open-source-folder';
  reveal.setAttribute('role', 'menuitem');
  reveal.onclick = () => {
    closeCopyMenu();
    action(() => api['show-source-folder']({ path }));
  };
  const detach = document.createElement('button');
  detach.className = 'detach-source';
  detach.textContent = filterEn ? 'Unload this file…' : '取消勾选并重载…';
  detach.setAttribute('role', 'menuitem');
  detach.onclick = () => {
    closeCopyMenu();
    action(async () => {
      const answer = await window.askLog(
        'detach-source',
        path +
          '\n\n' +
          (filterEn
            ? 'Unload this file and remove its filter. Select it in the file list and reload to restore it.'
            : '重载后将移除此文件的日志和对应筛选条件。文件保留在列表中，可重新勾选并重载。'),
      );
      if (answer.value !== 'yes') return;
      await detachProjectFiles([path]);
      window.showLogTip((filterEn ? 'Unchecked: ' : '已取消勾选：') + path.split(/[\\/]/).at(-1));
    });
  };

  return [reveal, detach];
}
function positionCopyMenu(event) {
  ux.open(copyMenu);
  copyMenu.style.left =
    Math.max(0, Math.min(event.clientX, innerWidth - copyMenu.offsetWidth - 8)) + 'px';
  copyMenu.style.top =
    Math.max(0, Math.min(event.clientY, innerHeight - copyMenu.offsetHeight - 8)) + 'px';
}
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
  button.onmousedown = (e) => e.preventDefault();
  button.onclick = () =>
    action(() => {
      const request = logCopyRequest(body);
      return request
        ? copyLogRange(request)
        : copyText((selectedLogBody() === body && selectionText()) || pageText(name));
    });
  $(name + '-export-all').before(button);
  body.addEventListener('pointerdown', (event) => {
    focusedLog = name;
    if (name === 'all' && event.button === 0) window.resultReview?.leaveForAll();
    if (event.button === 0) {
      fullPageSelection = null;
      virtualSelection = null;
    }
    // 原生滚动条也可能触发 pointerdown，只有按住日志正文才锁定选区。
    if (
      event.button === 0 &&
      !event.altKey &&
      !event.target.closest('.file-source,.gap-toggle') &&
      event.target.closest('.log-row')
    ) {
      selecting = true;
      startLogDrag(name, event);
      cancelResultAnimations();
    }
  });
  body.addEventListener('focus', () => (focusedLog = name));
  // 禁止 Chromium 在虚拟占位元素上继续原生自动滚动。双击、键盘选词保留原生行为。
  body.addEventListener('mousedown', (event) => {
    if (
      !logDrag ||
      event.button !== 0 ||
      event.shiftKey ||
      event.detail !== 1 ||
      !event.target.closest('.log-text')
    )
      return;
    event.preventDefault();
    body.focus({ preventScroll: true });
    const a = logDrag.anchor;
    getSelection().collapse(a.node, a.offset);
    logDrag.manual = true;
  });
  // 委托到窗口，虚拟列表每次滚动无需为每个文件名绑定事件。
  body.addEventListener('click', (event) => {
    const source = event.target.closest('.file-source');
    if (!source) return;
    // Ctrl 连选时保持全部日志可见，最后一次普通点击切到命中窗口。
    sourceFilters.set(source.title, false);
    renderFilterChips();
    action(() => apply(true, event.ctrlKey));
  });
  body.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    focusedLog = name;
    copyMenu.replaceChildren();
    const preview = event.target.closest('.around-line');
    if (!preview && event.target.closest('.around')) return;
    const row = event.target.closest('.log-row');
    const target =
      preview?.previewRow ??
      views[name].data?.rows.find((item) => String(item.id) === row?.dataset.id);
    const request = preview ? null : logCopyRequest(body);
    const selection = getSelection();
    const text = preview
      ? preview.closest('.around').contains(selection.anchorNode)
        ? selection.toString()
        : ''
      : selectionText();
    const actions = [
      [L('text0349'), text, request],
      [L('text0350'), target?.text || ''],
    ];
    for (const [label, text, range] of actions) {
      const item = document.createElement('button');
      item.textContent = label;
      item.setAttribute('role', 'menuitem');
      item.disabled = !text && !range;
      item.onclick = () => {
        closeCopyMenu();
        action(() => (range ? copyLogRange(range) : copyText(text)));
      };
      copyMenu.append(item);
    }
    const selected = selectedLogBody() === body ? actions[0][1] : '';

    if (target?.file) {
      const [reveal, detach] = sourceMenuItems(target.file);
      if (event.target.closest('.file-source')) copyMenu.prepend(reveal, detach);
      else copyMenu.append(reveal, detach);
    }
    window.appendInspectActions(copyMenu, name, target, selected, preview?.sourceRank);
    window.appendSelectionSearch?.(copyMenu, selected);
    window.appendAnnotationAction?.(copyMenu, target);
    if (document.body.classList.contains('file-mode')) window.appendFilenameMenu(copyMenu);
    else if (!preview && $('live-dot').classList.contains('live') && views[name].data?.count && !window.resultReview?.active) {
      // 实时窗口仅删除该窗口当前的记录，不删除项目，也不停止后台采集。
      const clearLog = document.createElement('button');
      clearLog.textContent =
        document.documentElement.lang === 'en' ? 'Clear current logs…' : '清理当前日志…';
      const shortcut = window.commandKey?.('clear-live-window');
      if (shortcut) clearLog.textContent += '    ' + shortcut;
      clearLog.setAttribute('role', 'menuitem');
      clearLog.className = 'danger-action';
      clearLog.onclick = () => {
        closeCopyMenu();
        action(async () => {
          const rev = revision;
          // clear-range 在宿主端统一确认范围，避免重复弹窗。
          const result = await clearLogRange({
            filtered: name === 'hit',
            liveOnly: true,
            scope: 'window',
            revision: rev,
          });
          await finishLogClear(result);
        });
      };
      copyMenu.append(clearLog);
    }
    positionCopyMenu(event);
  });
}
function endLogDrag() {
  if (logDrag?.crossed) restoreLogSelection(logDrag.name);
  cancelAnimationFrame(logDrag?.frame);
  logDrag = null;
  selecting = false;
  for (const name of ['all', 'hit']) window.trackLog?.(name);
}
document.addEventListener('pointercancel', endLogDrag);
document.addEventListener('pointerup', () => {
  endLogDrag();
  if (!selectionHeld()) scheduleRefresh();
});
window.addEventListener('blur', () => {
  selecting = false;
  if (window.isSelectionColorTarget?.(document.activeElement)) return;
  closeCopyMenu();
});
document.addEventListener('selectionchange', () => {
  if (!selectionHeld()) {
    virtualSelection = null;
    fullPageSelection = null;
    lastFetchKey = '';
    scheduleRefresh();
  } else cancelResultAnimations();
});
// Ctrl+A 记录逻辑范围，Ctrl+C 直接交给原生端，不依赖可编辑区域只含当前切片的 copy 事件。
document.addEventListener(
  'keydown',
  (e) => {
    if (e.key === 'Escape') {
      fullPageSelection = null;
      virtualSelection = null;
    }
    if (
      !e.ctrlKey ||
      e.altKey ||
      e.shiftKey ||
      !['a', 'c'].includes(e.key.toLowerCase()) ||
      // plaintext-only 条件编辑器也应由浏览器处理全选与复制。
      e.target.closest(
        'input,textarea,select,dialog,[contenteditable]:not([contenteditable=false]):not(.log-body)',
      )
    )
      return;
    let body =
      e.target.closest('.log-body') ||
      selectedLogBody() ||
      $(fullPageSelection) ||
      $(focusedLog + '-body');
    // 本地日志的后台窗口也可能有布局尺寸，全选必须以当前可见窗口为准。
    if (['all', 'hit'].includes(displayOptions.layout)) body = $(displayOptions.layout + '-body');
    if (!body?.clientHeight) body = $('all-body').clientHeight ? $('all-body') : $('hit-body');
    if (!body?.clientHeight || !body.querySelector('.log-row')) return;
    if (e.key.toLowerCase() === 'a') {
      e.preventDefault();
      e.stopImmediatePropagation();
      endLogDrag();
      body.focus({ preventScroll: true });
      virtualSelection = null;
      fullPageSelection = body.id;
      getSelection().selectAllChildren(body);
    } else {
      const range = logCopyRequest(body);
      if (!range) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      action(() => copyLogRange(range));
    }
  },
  true,
);
document.addEventListener('copy', (event) => {
  if (!selectedLogBody()) return;
  event.preventDefault();
  const request = logCopyRequest(selectedLogBody());
  if (request) return action(() => copyLogRange(request));
  event.clipboardData.setData('text/plain', selectionText());
  notice(L('text0351'));
});
document.addEventListener(
  'pointerdown',
  (event) => {
    if (
      event.button === 0 &&
      !copyMenu.contains(event.target) &&
      !event.target.closest('#all-copy,#hit-copy,.log-body')
    ) {
      fullPageSelection = null;
      virtualSelection = null;
    }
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
    [favoriteItems, emptyGroups] = await Promise.all([
      api.favorites({ type: 'list' }),
      api.favorites({ type: 'groups' }),
    ]);
    $('favorite-status').textContent = '';
    renderFavorites();
    $('favorite-search').focus();
  });
document.querySelector('.section-title').append(favoritesButton);
// 手工收藏不带入当前筛选。分组来自收藏记录，可复用或直接输入新组。
let emptyGroups = [];
const favoriteGroup = document.createElement('select');
// 保留原有选项模型，供收藏编辑器和卡片的分组选择器复用。
favoriteGroup.setAttribute('aria-label', filterEn ? 'Filter by group' : '按分组筛选');
const createGroup = document.createElement('button');
createGroup.id = 'favorite-create-group';
// 仅工具栏使用线性图标，收藏列表仍使用轻量的文本操作。
function favoriteIcon(path) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = `<path d="${path}"/>`;
  return svg;
}
$('favorite-new').prepend(favoriteIcon('M12 5v14M5 12h14'));
createGroup.append(
  favoriteIcon(
    'M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM12 10v7M8.5 13.5h7',
  ),
  filterEn ? 'New group' : '新建分组',
);
document.querySelector('.favorite-save').append(createGroup);
// 使用同一套主题对话框，创建空分组时无需先创建一条收藏。
createGroup.onclick = () => editGroup('create');
function editGroup(mode, old = '') {
  const deleting = mode === 'delete';
  const title =
    mode === 'create'
      ? filterEn
        ? 'New group'
        : '新建分组'
      : deleting
        ? L('groupDelete')
        : L('groupRename');
  const dialog = document.createElement('dialog');
  dialog.className = 'app-question';
  dialog.id = 'favorite-group-dialog';
  dialog.innerHTML = `<form><strong>${title}</strong>
 <input required maxlength="48" placeholder="${filterEn ? 'Group name' : '分组名称'}">
 <div class="question-actions"><button type="button">${filterEn ? 'Cancel' : '取消'}</button><button class="primary">${filterEn ? 'Create' : '新建'}</button></div></form>`;
  const input = dialog.querySelector('input');
  const submit = dialog.querySelector('.primary');
  if (mode === 'rename') input.value = old;
  if (deleting) {
    input.disabled = input.hidden = true;
    const note = document.createElement('p');
    note.textContent = old + ' · ' + L('groupKeep');
    input.after(note);
    submit.className = 'danger';
    submit.textContent = L('text0057');
  } else if (mode === 'rename') submit.textContent = filterEn ? 'Save' : '保存';
  dialog.querySelector('button').onclick = () => dialog.close();
  dialog.onkeydown = (e) => e.stopPropagation();
  dialog.onclose = () => dialog.remove();
  dialog.onsubmit = async (e) => {
    e.preventDefault();
    const group = deleting ? old : input.value.trim();
    if (!group) return input.focus();
    try {
      submit.disabled = true;
      if (mode === 'create') emptyGroups = await api.favorites({ type: 'add-group', group });
      else {
        const result = await api.favorites({ type: mode + '-group', old, group });
        favoriteItems = result.items;
        emptyGroups = result.groups;
      }
      dialog.close();
      // 管理其他分组时保留正在查看的筛选和搜索词。
      if (mode === 'create') $('favorite-search').value = '';
      const switchGroup = mode === 'create' || favoriteGroup.value === '+' + old;
      renderFavorites(switchGroup ? (deleting ? '-' : '+' + group) : favoriteGroup.value);
    } catch (error) {
      submit.disabled = false;
      if (deleting) {
        dialog.close();
        window.showLogTip(error.message);
        return;
      }
      input.setCustomValidity(error.message);
      input.reportValidity();
    }
  };
  input.oninput = () => input.setCustomValidity('');
  document.body.append(dialog);
  dialog.showModal();
  if (deleting) dialog.querySelector('button').focus();
  else input.select();
}
// 原生 option 无法可靠承载多个按钮。只为筛选入口创建带独立操作的弹层。
const groupTrigger = document.createElement('button'),
  groupMenu = document.createElement('div');
groupTrigger.id = 'favorite-group';
groupTrigger.setAttribute('aria-expanded', 'false');
groupMenu.id = 'favorite-group-menu';
groupMenu.popover = 'manual';
document.addEventListener(
  'pointerdown',
  (e) => {
    if (
      groupMenu.matches(':popover-open') &&
      !groupTrigger.contains(e.target) &&
      !groupMenu.contains(e.target)
    )
      groupMenu.hidePopover();
  },
  true,
);
groupMenu.onfocusout = (e) => {
  if (
    e.relatedTarget &&
    !groupMenu.contains(e.relatedTarget) &&
    e.relatedTarget !== groupTrigger &&
    groupMenu.matches(':popover-open')
  )
    groupMenu.hidePopover();
};
groupTrigger.setAttribute('aria-controls', groupMenu.id);
groupMenu.ontoggle = () =>
  groupTrigger.setAttribute('aria-expanded', String(groupMenu.matches(':popover-open')));
function openGroupMenu() {
  if (groupMenu.matches(':popover-open')) return groupMenu.hidePopover();
  groupMenu.replaceChildren();
  for (const option of favoriteGroup.options) {
    const row = document.createElement('div'),
      choose = document.createElement('button');
    choose.className = 'group-name';
    choose.value = option.value;
    choose.textContent = option.text;
    choose.title = option.text;
    choose.setAttribute('aria-pressed', String(option.selected));
    choose.onclick = () => {
      groupMenu.hidePopover();
      favoriteGroup.value = option.value;
      renderFavorites();
      groupTrigger.focus({ preventScroll: true });
    };
    row.append(choose);
    if (option.value.startsWith('+')) {
      for (const [mode, label, path] of [
        ['rename', 'groupRename', 'M4 20h4L20 8l-4-4L4 16zM13 7l4 4'],
        ['delete', 'groupDelete', 'M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7'],
      ]) {
        const action = document.createElement('button');
        action.className = 'group-' + mode;
        action.title = L(label);
        action.setAttribute('aria-label', L(label) + ' ' + option.text);
        action.append(favoriteIcon(path));
        action.onclick = () => {
          groupMenu.hidePopover();
          groupTrigger.focus({ preventScroll: true });
          editGroup(mode, option.value.slice(1));
        };
        row.append(action);
      }
    }
    groupMenu.append(row);
  }
  const rect = groupTrigger.getBoundingClientRect();
  const width = Math.min(innerWidth - 16, Math.max(242, rect.width));
  const above = innerHeight - rect.bottom < 170 && rect.top > innerHeight - rect.bottom;
  Object.assign(groupMenu.style, {
    width: width + 'px',
    left: Math.min(rect.left, innerWidth - width - 8) + 'px',
    top: above ? 'auto' : rect.bottom + 4 + 'px',
    bottom: above ? innerHeight - rect.top + 4 + 'px' : 'auto',
    maxHeight: Math.min(320, (above ? rect.top : innerHeight - rect.bottom) - 12) + 'px',
  });
  groupMenu.showPopover();
  const current = groupMenu.querySelector('[aria-pressed=true]');
  current.focus({ preventScroll: true });
  current.scrollIntoView({ block: 'nearest' });
}
groupTrigger.onclick = openGroupMenu;
groupTrigger.onkeydown = (e) => {
  if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
    e.preventDefault();
    openGroupMenu();
  }
};
groupMenu.onkeydown = (e) => {
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    groupMenu.hidePopover();
    groupTrigger.focus();
    return;
  }
  const names = [...groupMenu.querySelectorAll('.group-name')];
  const index = names.indexOf(e.target.parentElement.firstElementChild);
  const next = {
    Home: 0,
    End: names.length - 1,
    ArrowDown: (index + 1) % names.length,
    ArrowUp: (index + names.length - 1) % names.length,
  }[e.key];
  if (typeof next === 'number') {
    e.preventDefault();
    names[next].focus();
  }
};
window.addEventListener('resize', () => {
  if (groupMenu.matches(':popover-open')) groupMenu.hidePopover();
});
const favoriteFilters = document.createElement('div');
favoriteFilters.className = 'favorite-filters';
$('favorite-search').before(favoriteFilters);
const favoriteField = document.createElement('div');
favoriteField.className = 'favorite-field';
favoriteField.append(
  favoriteIcon('M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0zM15 15l6 6'),
  $('favorite-search'),
);
favoriteFilters.append(groupTrigger, groupMenu, favoriteField);
function renderFavorites(selection) {
  const selectedGroup = typeof selection === 'string' ? selection : favoriteGroup.value;
  if (groupMenu.matches(':popover-open')) groupMenu.hidePopover();
  const groups = [
    ...new Set([...emptyGroups, ...favoriteItems.map((x) => x.group).filter(Boolean)]),
  ].sort();
  emptyGroups = groups;
  favoriteGroup.replaceChildren(
    new Option(filterEn ? 'All groups' : '全部分组', ''),
    new Option(filterEn ? 'Ungrouped' : '未分组', '-'),
    ...groups.map((g) => new Option(g, '+' + g)),
  );
  favoriteGroup.value = selectedGroup;
  if (favoriteGroup.selectedIndex < 0) favoriteGroup.selectedIndex = 0;
  groupTrigger.value = favoriteGroup.value;
  const caption = document.createElement('span');
  caption.textContent = groupTrigger.title = favoriteGroup.selectedOptions[0].text;
  groupTrigger.replaceChildren(caption, favoriteIcon('M6 9l6 6 6-6'));
  const list = $('favorite-list'),
    query = $('favorite-search').value.trim().toLowerCase();
  list.replaceChildren();
  const shown = favoriteItems.filter(
    (item) =>
      (!favoriteGroup.value || favoriteGroup.value === (item.group ? '+' + item.group : '-')) &&
      (item.name + ' ' + (item.description || '') + ' ' + item.rules.map((r) => r.text).join(' '))
        .toLowerCase()
        .includes(query),
  );
  // 连续套用时 WebView2 会尝试滚动聚焦的按钮。只在同一轮点击间保留锚点，
  // 鼠标滚轮、滚动条、触屏或键盘操作立即交还滚动控制权。
  let applyTop;
  const releaseAnchor = () => {
    applyTop = undefined;
  };
  list.onwheel = list.onkeydown = list.ontouchstart = releaseAnchor;
  list.onpointerdown = (event) => {
    if (!event.target.closest('.favorite-use,.favorite-append')) releaseAnchor();
    else if (applyTop === undefined) applyTop = list.scrollTop;
  };
  $('favorite-count').textContent =
    shown.length === favoriteItems.length
      ? String(shown.length)
      : shown.length + ' / ' + favoriteItems.length;
  window.favoriteMarks?.sync(shown);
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
    const tags = document.createElement('div');
    tags.className = 'favorite-tags';
    for (const [index, rule] of item.rules.entries()) {
      const tag = document.createElement('span');
      const options = [
        index ? ((rule.join || item.mode) === 'all' ? 'AND' : 'OR') : '',
        rule.negate ? '!' : '',
        rule.sensitive ? 'Aa' : '',
        rule.regex ? '.*' : '',
        rule.wholeWord ? 'W' : '',
      ].filter(Boolean);
      if (options.length) {
        const flags = document.createElement('b');
        flags.textContent = options.join(' ');
        tag.append(flags);
      }
      tag.append(document.createTextNode(rule.text));
      tag.classList.toggle('rule-disabled', !!rule.disabled);
      tag.style.setProperty('--favorite-color', rule.color);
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
    const actions = document.createElement('div');
    actions.className = 'favorite-actions';
    const english = document.documentElement.lang === 'en';
    const use = document.createElement('button');
    const add = document.createElement('button');
    add.className = 'favorite-append';
    add.textContent = english ? 'Append' : '追加';
    add.title = english
      ? 'Keep existing keywords and append new ones'
      : '保留已有关键词，只追加新条件';
    use.className = 'favorite-use';
    use.textContent = english ? 'Use' : '使用';
    use.title = english ? 'Replace current rules and search' : '替换当前条件并搜索';
    // 鼠标连续套用规则时保留列表位置，键盘导航仍由浏览器正常滚动。
    for (const button of [use, add]) {
      button.onmousedown = (event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        button.focus({ preventScroll: true });
      };
    }
    use.onclick = () => applyFavorite(false);
    add.onclick = () => applyFavorite(true);
    const applyFavorite = (append) =>
      action(async () => {
        getSelection().removeAllRanges();
        selecting = false;
        const existing = append ? rules : [];
        const seen = new Set(existing.map((r) => r.text));
        const unique = append
          ? item.rules.filter((r) => {
              if (seen.has(r.text)) return false;
              seen.add(r.text);
              return true;
            })
          : item.rules;
        if (existing.length + unique.length > 30) throw Error(L('text0123'));
        const incoming = unique.map((r) => ({
          sensitive: !!item.sensitive,
          regex: !!item.regex,
          wholeWord: !!item.wholeWord,
          ...r,
          join: r.join || item.mode,
        }));
        if (existing.length && incoming.length) incoming[0].join = $('mode').value;
        rules = [...existing, ...incoming];
        if (!existing.length) {
          if (!append) $('keyword').value = '';
          $('mode').value = item.mode;
          $('query-word').checked = !!item.wholeWord;
          $('query-regex').checked = !!item.regex;
          pausedLevel = '';
          $('query-level').value = item.level || '';
          $('sensitive').checked = item.sensitive;
        } else if (item.level && !$('query-level').value) {
          pausedLevel = '';
          $('query-level').value = item.level;
        }
        renderRules();
        // 连续应用收藏时保留面板、搜索词和列表滚动位置。
        if (applyTop !== undefined) list.scrollTop = applyTop;
        await apply(!append);
        if (applyTop !== undefined && card.isConnected) list.scrollTop = applyTop;
        notice(L('text0363') + item.name + L('text0364'));
      });
    const edit = document.createElement('button');
    edit.textContent = english ? 'Edit' : '编辑';
    edit.onclick = () => editFavorite(item);
    // 仅修改分组字段，避免重写条件或覆盖其他窗口刚更新的描述。
    const move = favoriteGroup.cloneNode(true);
    move.removeAttribute('id');
    move.className = 'favorite-move';
    move.title = item.group || (english ? 'Ungrouped' : '未分组');
    move.remove(0);
    move.value = item.group ? '+' + item.group : '-';
    move.setAttribute('aria-label', english ? 'Move to group' : '切换分组');
    move.onchange = () =>
      favoriteAction(async () => {
        try {
          favoriteItems = await api.favorites({
            type: 'move-group',
            id: item.id,
            group: move.value.slice(1),
          });
          renderFavorites();
        } finally {
          move.value = item.group ? '+' + item.group : '-';
        }
      });
    actions.append(add, use, edit, move);
    const more = document.createElement('button');
    more.className = 'favorite-more';
    function expand(on) {
      tags.classList.toggle('expanded', on);

      more.textContent = on ? (english ? 'Collapse' : '收起') : english ? 'Expand' : '展开';
      more.setAttribute('aria-expanded', String(on));
    }
    expand(false);
    more.hidden = true;
    more.onclick = () => {
      const height = tags.getBoundingClientRect().height;
      tags.getAnimations().forEach((a) => a.cancel());
      expand(!tags.classList.contains('expanded'));
      ux.play(tags, [{ height: height + 'px' }, { height: tags.offsetHeight + 'px' }], {
        duration: 190,
      });
    };
    // 只读描述和标签属于选区，编辑控件及操作按钮保留各自的点击行为。
    const check = window.favoriteMarks.checkbox(item);
    card.onclick = (event) => {
      if (
        event.target.closest(
          'button,input,select,option,textarea:not([readonly]),a,[contenteditable=true]',
        )
      )
        return;
      check.click();
    };
    card.append(check, tags, more, description, actions);
    new ResizeObserver(() => {
      if (!tags.classList.contains('expanded') && !tags.getAnimations().length)
        more.hidden = tags.scrollHeight <= tags.clientHeight + 1;
    }).observe(tags);
    list.append(card);
  }
}
async function favoriteAction(fn) {
  try {
    await fn();
  } catch (error) {
    $('favorite-status').textContent = error.message;
    window.showLogTip(error.message);
  }
}
// 三种入口共用独立草稿，保存前不修改原收藏或窗口条件。
function editFavorite(item = null, current = false) {
  const t = (zh, en) => (filterEn ? en : zh);
  const box = document.createElement('dialog');
  box.id = 'favorite-editor';
  box.className = 'app-question';
  box.innerHTML = `<form>
 <strong>${item ? t('编辑收藏', 'Edit favorite') : current ? t('收藏当前', 'Save current') : t('新增收藏', 'New favorite')}</strong>
 <label>${t('分组', 'Group')}<select name="groupChoice" required></select></label>
 <label class="new-group">${t('新分组', 'New group')}<input name="group" maxlength="48" placeholder="${t('输入分组名称', 'Enter group name')}"></label>
 <div class="draft-head"><span>${t('匹配条件', 'Match conditions')}</span><button type="button" class="draft-add">＋ ${t('添加条件', 'Add condition')}</button></div>
 <div class="draft-list"></div>
 <label>${t('描述', 'Notes')}<textarea maxlength="1000" name="description" rows="2" placeholder="${t('选填', 'Optional')}"></textarea></label>
 <small role="alert"></small>
 <div class="question-actions"><button type="button" class="draft-cancel">${t('取消', 'Cancel')}</button><button class="primary" type="submit">${t('保存', 'Save')}</button></div></form>`;
  const form = box.querySelector('form'),
    list = form.querySelector('.draft-list'),
    add = form.querySelector('.draft-add'),
    save = form.querySelector('.primary'),
    group = form.elements.group;
  // 与列表筛选共用分组顺序，新增项单独输入，切换时保留未提交的草稿。
  const choice = form.elements.groupChoice;
  const groups = Array.from(favoriteGroup.options).slice(2);
  choice.add(new Option(t('请选择分组', 'Choose a group'), ''));
  for (const option of groups) choice.add(new Option(option.text, option.value));
  choice.add(new Option(t('＋ 新建分组', '＋ New group'), 'new'));
  choice.value = item?.group
    ? '+' + item.group
    : favoriteGroup.value.startsWith('+')
      ? favoriteGroup.value
      : groups.length
        ? ''
        : 'new';
  function syncGroup() {
    const create = choice.value === 'new';
    group.closest('label').hidden = !create;
    group.disabled = !create;
    group.required = create;
  }
  syncGroup();
  choice.onchange = () => {
    syncGroup();
    if (!group.disabled) group.focus();
  };

  form.elements.description.value = item?.description || '';
  const mode = item?.mode || (current ? $('mode').value : 'any');
  const initial = item ? item.rules.slice() : current ? rules.slice() : [];
  const pending = $('keyword').value.trim();
  if (current && pending && !initial.some((r) => r.text === pending))
    initial.push({ ...matchFlags(), text: pending, color: $('color').value, join: mode });
  function sync() {
    add.disabled = list.children.length >= 30;
    for (const row of list.children)
      row.querySelector('.draft-remove').disabled = list.children.length === 1;
  }
  function append(rule = {}) {
    const row = document.createElement('div');
    row.innerHTML = `<select><option value="any">OR</option><option value="all">AND</option></select>
 <input type="color"><input type="text" maxlength="65536" required placeholder="${t('关键词', 'Keyword')}"><button type="button" class="draft-remove">×</button>`;
    const join = row.querySelector('select'),
      color = row.querySelector('[type=color]'),
      term = row.querySelector('[type=text]'),
      remove = row.querySelector('button');
    // Keep the operator slot identical when removing the first rule promotes the next one.
    const operator = document.createElement('div');
    operator.className = 'draft-operator';
    const match = document.createElement('span');
    match.textContent = t('匹配', 'Match');
    operator.append(match, join);
    const fields = document.createElement('div');
    fields.className = 'draft-fields';
    fields.append(operator, color, term);
    const actions = document.createElement('div');
    actions.className = 'draft-actions';
    actions.append(remove);
    row.append(fields, actions);
    join.setAttribute('aria-label', t('条件关系', 'Operator'));
    color.setAttribute('aria-label', t('高亮颜色', 'Highlight color'));
    remove.setAttribute('aria-label', t('移除条件', 'Remove condition'));
    remove.dataset.tip = remove.getAttribute('aria-label');
    join.value = rule.join || mode;
    color.value = rule.color || window.randomRuleColor();
    term.value = rule.text || '';
    const draft = { ...rule };
    for (const [key, label, hint] of [
      ['sensitive', 'Aa', t('区分大小写', 'Match case')],
      ['regex', '.*', t('正则表达式', 'Regex')],
      ['wholeWord', 'W', t('全词匹配', 'Whole word')],
      ['negate', '!', t('排除', 'Exclude')],
    ]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.tip = hint;
      b.setAttribute('aria-label', hint);
      b.textContent = label;
      if (key === 'wholeWord')
        b.replaceChildren(
          $('all-find-word').closest('label').querySelector('span').cloneNode(true),
        );
      draft[key] = !!(rule[key] ?? item?.[key]);
      b.ariaPressed = String(draft[key]);
      b.onclick = () => {
        draft[key] = !draft[key];
        b.ariaPressed = String(draft[key]);
      };
      actions.insertBefore(b, remove);
    }
    row.read = () => ({ ...draft, text: term.value.trim(), color: color.value, join: join.value });
    remove.onclick = () => {
      row.remove();
      sync();
    };
    list.append(row);
    sync();
    return term;
  }
  for (const r of initial) append(r);
  if (!initial.length) append();
  add.onclick = () => append().focus();
  form.querySelector('.draft-cancel').onclick = () => box.close();
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (save.disabled) return;
    const rows = Array.from(list.children, (r) => r.read());
    const error = form.querySelector('small');
    const groupName = choice.value === 'new' ? group.value.trim() : choice.value.slice(1);
    if (!groupName || rows.some((r) => !r.text)) {
      error.textContent = t('请填写分组和每个关键词', 'Enter a group and all keywords');
      return;
    }
    save.disabled = true;
    try {
      favoriteItems = await api.favorites({
        ...item,
        type: item ? 'edit' : 'save',
        name: rows
          .map((r) => r.text)
          .join(' + ')
          .slice(0, 80),
        mode,
        rules: rows,
        group: groupName,
        description: form.elements.description.value,
        level: item?.level || (current ? $('query-level').value : ''),
      });
      favoriteGroup.value = '';
      $('favorite-search').value = '';
      renderFavorites();
      box.close();
      $('favorite-status').textContent = L('text0372');
    } catch (e) {
      error.textContent = e.message;
    } finally {
      save.disabled = false;
    }
  };
  box.onkeydown = (e) => e.stopPropagation();
  box.onclose = () => box.remove();
  document.body.append(box);
  box.showModal();
  ux.play(
    box,
    [
      { opacity: 0, translate: '0 5px' },
      { opacity: 1, translate: '0 0' },
    ],
    { duration: 160 },
  );
}
$('favorite-save').onclick = () => editFavorite(null, true);
$('favorite-new').onclick = () => editFavorite();
$('favorite-search').oninput = renderFavorites;
$('favorites-close').onclick = () => ux.close($('favorites-panel'));
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !event.target.closest('select,dialog'))
    ux.close($('favorites-panel'));
});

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
  let result;
  try {
    result = await api.locate(query);
  } catch (error) {
    window.showLogTip(error.message);
    return false;
  }
  if (token !== navigationToken) return false;
  if (result.revision !== revision) {
    revision = result.revision;
    views.all.data = views.hit.data = null;
  }
  window.resultReview?.leaveForAll();
  const before = visibleLogs('all')[0];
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
  stopFollowing('all');
  historyCursor = result.id;
  $('history-line').value = result.id;
  locationToReveal = { id: result.id };
  views.all.data = null;
  lastFetchKey = '';
  $('history-back').disabled = !browseHistory.length;
  notice(L('text0384') + result.id + L('text0385'));
  // 优先交付定位所需的原文切片，避免被轮询、预读或命中窗口选区阻塞。
  let page;
  try {
    page = await api.page({ page: result.page });
  } catch (error) {
    if (token === navigationToken) locationToReveal = null;
    throw error;
  }
  if (token !== navigationToken) return false;
  if (page.revision === revision && page.rows.some((row) => row.id === result.id)) {
    renderView('all', page, true);
    revealLocatedLine();
  }
  for (let attempt = 0; attempt < 1200; attempt++) {
    if (token !== navigationToken) return false;
    revealLocatedLine();
    const node = $('all-body').querySelector('.located-row[data-id="' + result.id + '"]');
    if (node) {
      const viewport = $('all-body').getBoundingClientRect(),
        rect = node.getBoundingClientRect();
      if (rect.bottom > viewport.top && rect.top < viewport.bottom) return true;
      locationToReveal = { id: result.id };
    }
    if (!ticking) await tick();
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  locationToReveal = null;
  throw Error(L('text0386'));
}
function revealLocatedLine() {
  if (!locationToReveal) return;
  const body = $('all-body');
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
// 数字框原生微调箭头只改变输入值，避免被误认为跳转控件。
$('history-line').type = 'text';
$('history-line').inputMode = 'numeric';
for (const id of ['match-prev', 'match-next']) {
  const next = id === 'match-next';
  $(id).title =
    document.documentElement.lang === 'en'
      ? next
        ? 'Go to next matching line'
        : 'Go to previous matching line'
      : next
        ? '跳到下一条命中日志'
        : '跳到上一条命中日志';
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
// 手动切换、搜索进入命中和定位原文复用同一过渡，自动切换不额外写入偏好。
let transitionView;
// 部分 WebView2 支持 HTML inert 但不支持 CSS interactivity。
// 将交互权交给目标面板，不改变日志行继承的指针样式。
function setPanelLayout(layout) {
  document.body.dataset.layout = layout;
  $('all-panel').inert = layout === 'hit';
  $('hit-panel').inert = layout === 'all';
}
function applyDisplay(options, swapping = false) {
  if (
    !swapping &&
    transitionView &&
    options.layout !== displayOptions.layout &&
    ['all', 'hit'].includes(options.layout) &&
    ['all', 'hit'].includes(displayOptions.layout)
  ) {
    transitionView(options);
    return;
  }
  if (!swapping) endPanelSwap();
  const layoutChanged = displayOptions.layout !== options.layout;
  if (layoutChanged && options.layout === 'all') window.resultReview?.leaveForAll();
  cancelResultAnimations();
  selecting = false;
  if (getSelection().rangeCount) getSelection().removeAllRanges();
  // 等宽单窗切换不改变行高，浏览器会保留每个滚动容器的位置。
  // 避免在隐藏/显示之间同步测量所有日志行，反向连点时尤其昂贵。
  if (swapping && displayOptions.wrap === options.wrap) {
    displayOptions = options;
    setPanelLayout(options.layout);
    $('reading-layout').value = options.layout;
    window.updateControlIcons?.();
    const name = options.layout;
    requestAnimationFrame(() => {
      if (displayOptions !== options || locationToReveal) return;
      const body = $(name + '-body');
      const data = views[name].data;
      if ($(name + '-follow').checked && data && data.start + data.rows.length >= data.count)
        body.scrollTop = body.scrollHeight;
      window.trackLog?.(name, true);
    });
    return;
  }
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
  setPanelLayout(options.layout);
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
  if (layoutChanged && !swapping)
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

$('query-level').onchange = () => {
  pausedLevel = '';
  renderFilterChips();
  action(apply);
};

for (const name of ['all', 'hit']) {
  const button = $(name + '-export-all');
  button.textContent = L('text0389');
  button.onclick = () =>
    action(async () => {
      const buttons = [$('all-export-all'), $('hit-export-all')];
      buttons.forEach((b) => (b.disabled = true));
      try {
        const options = await exportSettings(name, (await api.preferences()).exportPaths);
        if (!options) return;
        exporting = true;
        const finish = ux.beginWait(filterEn ? 'Exporting logs…' : '正在导出日志…');
        const result = await api['export-all']({ filtered: name === 'hit', ...options }).finally(
          () => {
            finish();
            exporting = false;
            exportCounter = null;
          },
        );
        if (result) {
          const en = document.documentElement.lang === 'en';
          const summary = result.count
            ? L('text0390') +
              result.count +
              L('text0391') +
              ' · ' +
              result.parts +
              (en ? ' files' : ' 个文件')
            : en
              ? 'No matching logs. No file created.'
              : '没有符合时间范围的日志，未生成文件。';
          notice(summary, false);
          window.showLogTip(summary, result.count ? result.folder : null);
        }
      } finally {
        buttons.forEach((b) => (b.disabled = false));
      }
    });
}
// 本地时间控件由浏览器转换成 UTC 毫秒，原生导出线程按绝对时间比较。
function exportSettings(name, paths = {}) {
  const en = document.documentElement.lang === 'en';
  const dialog = document.createElement('dialog');
  dialog.id = 'export-settings';
  const t = (zh, english) => (en ? english : zh);
  dialog.innerHTML = `<form method="dialog">
<strong>${t('导出日志', 'Export logs')}</strong>
<label>${t('时间范围', 'Time range')}<select name="period"><option value="all">${t('全部时间', 'All time')}</option><option value="recent">${t('最近几小时', 'Recent hours')}</option><option value="range">${t('指定时间段', 'Custom range')}</option></select></label>
<label>${t('最近（小时）', 'Hours')}<input name="hours" type="number" min="0.01" step="any" value="1" required></label>
<label>${t('开始', 'From')}<input name="start" type="datetime-local" min="1970-01-02T00:00" step="1" required></label>
<label>${t('结束', 'To')}<input name="end" type="datetime-local" step="1" required></label>
<label>${t('文件方式', 'Output')}<select name="mode"><option value="one">${t('单个文件', 'Single file')}</option><option value="many">${t('多个文件', 'Multiple files')}</option></select></label>
<label>${t('每个文件（MB）', 'Size (MB)')}<input type="number" name="mb" min="1" max="1048576" required></label>
<small>${t('选择目录后按首行时间命名，重名自动加序号。', 'Files use the first timestamp and a suffix for duplicates.')}</small>
<div><button type="button">${t('取消', 'Cancel')}</button><button class="primary">${t('选择目录', 'Choose folder')}</button></div></form>`;
  document.body.append(dialog);
  const form = dialog.querySelector('form'),
    { period, hours, start, end, mode, mb } = form.elements;
  mb.value = localStorage.getItem('export-mb') || 100;
  const local = (date) =>
    new Date(date - date.getTimezoneOffset() * 60000).toISOString().slice(0, 19);
  start.value = local(new Date(Date.now() - 3600000));
  end.value = local(new Date());
  function update() {
    for (const input of [hours, start, end, mb]) {
      input.disabled = input.parentElement.hidden =
        input === mb
          ? mode.value !== 'many'
          : period.value !== (input === hours ? 'recent' : 'range');
    }
    end.min = start.value;
  }
  form.oninput = update;
  update();
  dialog.querySelector('button').onclick = () => dialog.close();
  return new Promise((resolve) => {
    let options = null;
    form.onsubmit = () => {
      options = { autoName: true, exportDir: paths.exportDir || '' };
      if (mode.value === 'many') {
        options.partBytes = Number(mb.value) * 1048576;
        localStorage.setItem('export-mb', mb.value);
      }
      if (period.value === 'recent') {
        options.to = Date.now();
        options.from = Math.max(0, options.to - Math.round(Number(hours.value) * 3600000));
      }
      if (period.value === 'range') {
        options.from = Date.parse(start.value);
        options.to = Date.parse(end.value) + 999;
      }
    };
    dialog.onclose = () => {
      dialog.remove();
      resolve(options);
    };
    dialog.showModal();
  });
}
// 进度事件每秒可达十余次。复用提示节点并预留数字宽度，避免反复淡入和布局抖动。
function showExportProgress({ written, total, stage }) {
  if (!exporting) return;
  if (stage) return notice(stage, false);
  if (!exportCounter) {
    const bar = $('notice');
    bar.getAnimations().forEach((animation) => animation.cancel());
    exportCounter = document.createElement('span');
    exportCounter.className = 'export-counter';
    const count = total.toLocaleString();
    exportCounter.style.minWidth = count.length + 'ch';
    bar.replaceChildren(L('text0392'), exportCounter, ' / ' + count + L('text0393'));
  }
  exportCounter.textContent = written.toLocaleString();
}
api.onExportProgress(showExportProgress);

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
      window.showToolPaths?.(found);
      notice(
        ['adb', 'hdc']
          .map((kind) => kind.toUpperCase() + ': ' + (found[kind] || L('text0397')))
          .join('；'),
      );
    } finally {
      discoverButton.disabled = false;
    }
  });

const shareTools = document.createElement('div');
shareTools.className = 'favorite-share';
for (const [type, label] of [
  ['export', L('text0402')],
  ['import', L('text0403')],
]) {
  const button = document.createElement('button');
  button.id = 'favorite-' + type;
  button.setAttribute('aria-label', label);
  button.dataset.tip = label;
  button.append(
    favoriteIcon(
      type === 'import'
        ? 'M4 15v5h16v-5M12 3v12M7 10l5 5 5-5'
        : 'M4 15v5h16v-5M12 15V3M7 8l5-5 5 5',
    ),
    type === 'import' ? (filterEn ? 'Import' : '导入') : filterEn ? 'Export' : '导出',
  );
  button.onclick = () =>
    favoriteAction(async () => {
      const result = await api['favorites-share']({ type });
      if (!result) return;
      if (result.folder)
        window.showLogTip(L('text0405') + result.count + L('text0406'), result.folder);
      if (result.items) {
        favoriteItems = result.items;
        favoriteGroup.value = '';
        $('favorite-search').value = '';
        renderFavorites();
        // 追加项位于列表末尾，覆盖导入从第一项开始展示。
        const first = Math.max(0, favoriteItems.length - result.count);
        $('favorite-list').children[first]?.scrollIntoView({ block: 'start', behavior: 'instant' });
      }
      $('favorite-status').textContent =
        (type === 'import' ? L('text0404') : L('text0405')) + result.count + L('text0406');
    });
  shareTools.append(button);
}
$('favorites-close').before(shareTools);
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
// Split view targets the last panel clicked. Recheck the capture after confirmation in native code.
let lastLogPanel = 'all';
function shortcutPanel() {
  const layout = displayOptions.layout;
  return ['hit', 'all'].includes(layout) ? layout : lastLogPanel;
}
document.addEventListener('pointerdown', (event) => {
  const panel = event.target.closest('#all-panel,#hit-panel');
  if (panel) lastLogPanel = panel.id === 'hit-panel' ? 'hit' : 'all';
}, true);
function clearLiveWindow() {
  if (document.querySelector('dialog[open]') || window.resultReview?.active ||
      !$('live-dot').classList.contains('live')) return;
  const name = shortcutPanel();
  if (!views[name].data?.count) return;
  action(async () => {
    const stats = await api.stats();
    if (!stats.running || stats.fileMode) return;
    await finishLogClear(await clearLogRange({
      scope: 'window', liveOnly: true, filtered: name === 'hit', revision: stats.revision,
    }));
  });
}
document.addEventListener('click',e=>{
  const row=e.target.closest('.log-row,.report-row');
  if(!row)return;
  row.parentElement.querySelector('.clicked-log')?.classList.remove('clicked-log');
  row.classList.add('clicked-log');
});
$('clean-close').onclick = () => ux.close(cleanBar);
$('clean-run').onclick = () =>
  action(async () => {
    const name = $('clean-panel').value;
    const result = await clearLogRange({
      filtered: name === 'hit',
      continuous: true,
      scope: $('clean-scope').value,
      from: Number($('clean-from').value),
      to: Number($('clean-to').value),
      ids: visibleLogs(name).map((row) => row.id),
      revision,
    });
    await finishLogClear(result);
  });

// 清理范围由宿主异步确认。用户点击确认后才显示等待层，取消不闪烁。
let finishRangeWait;
async function clearLogRange(request) {
  try {
    return await api['clear-range'](request);
  } finally {
    finishRangeWait?.();
    finishRangeWait = null;
  }
}
async function finishLogClear(result) {
  if (!result) return;
  window.resultReview?.reset();
  cancelResultAnimations();
  getSelection().removeAllRanges();
  selecting = false;
  sizeGeneration++;
  revision = result.revision;
  clearHistory();
  window.releaseLocalFind?.();
  views.all.data = views.hit.data = null;
  lastFetchKey = '';
  notice(L('text0409') + result.removed + L('text0410'));
  const wasPaused = paused;
  paused = false;
  try {
    await tick();
  } finally {
    paused = wasPaused;
  }
}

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
      // 导入和删除确认框位于顶层，点击其中的选项仍属于收藏面板内部操作。
      !event.target.closest(
        '#favorite-group-dialog,#favorite-editor,#select-popup,.app-question:is([data-kind="favorites"],[data-kind="delete-favorites"])',
      ) &&
      !$('favorites-toggle').contains(event.target)
    )
      ux.close(panel);
  },
  true,
);
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    ux.close(cleanBar);
    if (!event.target.closest('select,dialog')) ux.close($('favorites-panel'));
    closeCopyMenu();
  }
});

api.onExternalFiles((result) => {
  window.resultReview?.reset();
  if (result.cleared && finishImportClear) shellScan = { found: 0 };
  revealAllInSingleView();
  if (result.cleared) {
    dimensions = {};
    sourceFilters.clear();
    selectedPids = [];
    disabledPids.clear();
    pausedLevel = '';
    committedSummary = filterEn ? 'None' : '无';
    processNames = {};
    window.resetProcessOptions?.();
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
  views.all.page = views.hit.page = result.cleared ? 'last' : 1;
  views.all.data = views.hit.data = null;
  for (const name of ['all', 'hit']) {
    stopFollowing(name);
    $(name + '-follow').checked = !!result.cleared;
  }
  lastFetchKey = '';
  window.releaseLocalFind?.();
  scheduleRefresh();
});

api.onQueryState((state) => {
  if (state.revision === revision && !state.indexing) {
    queryCompletedRevision = state.revision;
    showQueryState(false);
    window.updateSearchProgress?.({ queryRunning: false, indexing: false });
    scheduleRefresh();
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
  // 三个入口共享菜单和历史，回填只更新当前输入框。
  let history = [],
    owner = button,
    field = $('keyword'),
    opening = 0;
  const close = () => {
    opening++;
    menu.hidden = true;
    owner.setAttribute('aria-expanded', 'false');
  };
  window.updateSearchHistory = (rows) => {
    window.recentTerms = history = rows;
    // 窗口内查找也会更新词库，只在菜单展开时构建历史条目。
    if (menu.hidden) return;
    menu.replaceChildren();
    if (!rows.length) {
      const empty = document.createElement('span');
      empty.textContent = L('text0415');
      menu.append(empty);
    }
    // 只有列表滚动，底部清空操作始终占用独立空间。
    const list = document.createElement('div');
    list.className = 'history-list';
    if (rows.length) menu.append(list);
    for (const text of rows) {
      const item = document.createElement('button');
      item.type = 'button';
      item.textContent = text;
      item.title = text;
      item.setAttribute('role', 'menuitem');
      item.onclick = () => {
        field.value = text;
        if (field !== $('keyword')) field.dispatchEvent(new Event('input', { bubbles: true }));
        close();
        field.focus();
      };
      const row = document.createElement('div');
      row.className = 'history-entry';
      const remove = document.createElement('button');
      remove.className = 'history-remove';
      remove.title = L('text0057');
      remove.setAttribute('aria-label', remove.title + ' ' + text);
      remove.setAttribute('role', 'menuitem');
      remove.innerHTML =
        '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
      remove.onclick = () =>
        action(async () => {
          const updated = await api['search-history']({ remove: text });
          // 删除后保持阅读位置，键盘焦点交给相邻记录。
          const offset = list.scrollTop;
          const focused = document.activeElement === remove;
          updateSearchHistory(updated);
          const next = menu.querySelector('.history-list');
          if (next) next.scrollTop = offset;
          if (focused) {
            const index = Math.min(rows.indexOf(text), updated.length - 1);
            (next?.children[index]?.lastElementChild || button).focus({ preventScroll: true });
          }
        });
      row.append(item, remove);
      list.append(row);
    }
    if (rows.length) {
      const clear = document.createElement('button');
      clear.innerHTML =
        '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7"/></svg>';
      clear.append(L('text0416') + ' (' + rows.length + ')');
      clear.setAttribute('role', 'menuitem');
      clear.className = 'history-clear';
      clear.onclick = () =>
        api['search-history']({ clear: true }).then((rows) => {
          updateSearchHistory(rows);
          close();
          owner.focus();
        });
      menu.append(clear);
    }
  };
  window.openSearchHistory = (trigger, target) => {
    if (!menu.hidden && owner === trigger) return close();
    close();
    owner = trigger;
    field = target;
    const ticket = opening;
    const rect = trigger.closest('.search-capsule,.find-field').getBoundingClientRect();
    const width = Math.min(innerWidth - 16, Math.max(240, Math.min(rect.width, 560)));
    const below = innerHeight - rect.bottom - 12;
    const above = below < 185 && rect.top > below;
    Object.assign(menu.style, {
      width: width + 'px',
      left: Math.min(rect.left, innerWidth - width - 8) + 'px',
      top: above ? 'auto' : rect.bottom + 5 + 'px',
      bottom: above ? innerHeight - rect.top + 5 + 'px' : 'auto',
      maxHeight: Math.min(360, above ? rect.top - 12 : below) + 'px',
    });
    menu.hidden = false;
    updateSearchHistory(history);
    owner.setAttribute('aria-expanded', 'true');
    menu.querySelector('button')?.focus({ preventScroll: true });
    // 其他项目窗口可能添加或删除过关键词。只在打开时同步，避免每次按键访问磁盘。
    const before = history;
    api['search-history']()
      .then((rows) => {
        if (
          ticket !== opening ||
          history !== before ||
          (rows.length === before.length && rows.every((v, i) => v === before[i]))
        )
          return;
        updateSearchHistory(rows);
        menu.querySelector('button')?.focus({ preventScroll: true });
      })
      .catch(() => {});
  };
  button.onclick = () => openSearchHistory(button, $('keyword'));
  document.addEventListener('pointerdown', (e) => {
    if (!owner.contains(e.target) && !menu.contains(e.target)) close();
  });
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape' && !menu.hidden) {
        close();
        owner.focus();
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    },
    true,
  );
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
// 右键多选期间只修改草稿，关闭时一次性提交，避免每勾选一项都触发全量重查。
let finishOptions;
function closeRuleMenu(commit = true) {
  ruleMenu.hidden = true;
  const finish = finishOptions;
  finishOptions = null;
  finish?.(commit);
}
function showRuleMenu(event, rule) {
  closeRuleMenu();
  ruleMenu.replaceChildren();
  const chip = event.currentTarget;
  const rect = chip.getBoundingClientRect();
  const options = addSubmenu(
    ruleMenu,
    document.documentElement.lang === 'en' ? 'Apply match options' : '应用匹配选项',
  );
  const draft = {};
  for (const [key, label] of ruleOptions) {
    draft[key] = !!rule[key];
    const option = document.createElement('button');
    option.setAttribute('role', 'menuitemcheckbox');
    option.textContent = L(label);
    option.setAttribute('aria-checked', String(draft[key]));
    option.onclick = () => {
      draft[key] = !draft[key];
      option.setAttribute('aria-checked', String(draft[key]));
    };
    options.append(option);
  }
  finishOptions = (commit) => {
    if (!commit || !rules.includes(rule) || !Object.keys(draft).some((k) => draft[k] !== !!rule[k]))
      return;
    Object.assign(rule, draft);
    syncRuleOptions(chip, rule);
    if (rule.disabled) action(() => api['rule-state']({ rules }));
    else action(apply);
  };

  for (const [label, key, value] of [
    [rule.negate ? L('text0417') : L('text0418'), 'negate', !rule.negate],
    [rule.disabled ? L('text0419') : L('text0420'), 'disabled', !rule.disabled],
  ]) {
    const button = document.createElement('button');
    button.textContent = label;
    button.setAttribute('role', 'menuitem');
    button.onclick = () => {
      closeRuleMenu();
      if (!!rule[key] === value) return;
      const skipQuery = key !== 'disabled' && rule.disabled;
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
    closeRuleMenu();
    const text = chip.querySelector('.rule-text');
    const original = rule.text;
    text.textContent = original;
    text.removeAttribute('role');
    text.removeAttribute('aria-pressed');
    text.contentEditable = 'plaintext-only';
    text.classList.add('rule-editing');
    let finished = false;
    const finish = (cancel) => {
      if (finished) return;
      finished = true;
      const value = text.textContent.trim();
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
    closeRuleMenu();
    renderRules();
    action(apply);
  };
  colorLabel.append(L('text0422'), color);
  ruleMenu.append(colorLabel);
  ruleMenu.style.width = 'max-content';
  // 使用实际菜单宽度，兼顾大字号与英文菜单靠近右侧的情况。
  ruleMenu.hidden = false;
  ruleMenu.style.left =
    Math.max(6, Math.min(rect.left, innerWidth - ruleMenu.offsetWidth - 6)) + 'px';
  ruleMenu.style.top = Math.min(rect.bottom + 5, innerHeight - ruleMenu.offsetHeight - 6) + 'px';
  ruleMenu.querySelector('button').focus();
}
document.addEventListener('pointerdown', (event) => {
  if (!ruleMenu.hidden && !ruleMenu.contains(event.target)) closeRuleMenu();
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') closeRuleMenu(false);
  if (
    event.key === 'Enter' &&
    !ruleMenu.hidden &&
    event.target.matches('[role=menuitemcheckbox]')
  ) {
    event.preventDefault();
    closeRuleMenu();
  }
});
window.addEventListener('resize', () => closeRuleMenu());

(() => {
  const panels = document.querySelector('.panels');
  let saveTimer;
  const nodes = ['all', 'hit'].map((name) => $(name + '-panel'));
  // 每次快捷键立即切换布局，只有写入偏好设置需要合并。不能等待上次动画或保存请求完成。
  let transition = null;
  function animateSwap(options) {
    if (!options) queryAutoSwitch = false;
    const layout = displayOptions.layout;
    const split = layout === 'split' || layout === 'stacked';
    const motion = ux.enabled;
    // 中途反向时从当前画面接续，布局立即生效，不排队等待动画。
    const previous = motion && split ? nodes.map((node) => node.getBoundingClientRect()) : [];
    // 仅在中途反向时采样当前进度，不读取整屏计算样式。
    const reversing = !!transition && motion && !split;
    const starts = reversing
      ? transition.map(({ animation, from, to }) => {
          const p = animation.effect.getComputedTiming().progress ?? 1;
          return from.map((v, i) => v + (to[i] - v) * p);
        })
      : null;
    if (!reversing) panels.getAnimations().forEach((a) => a.cancel());
    endPanelSwap(reversing);
    if (split) {
      panels.classList.toggle('panes-reversed');
      window.updateSplitLayout?.();
    } else {
      if (!options) ++displayGeneration;
      applyDisplay(
        options || { ...displayOptions, layout: layout === 'all' ? 'hit' : 'all' },
        true,
      );
      clearTimeout(saveTimer);
      if (!options)
        saveTimer = setTimeout(
          () => api.display(displayOptions).catch((e) => notice(e.message)),
          80,
        );
    }
    if (split) window.dispatchEvent(new Event('resize'));
    if (!motion) return;
    panels.classList.add('panel-swap-running');
    if (!split) {
      for (const node of nodes) node.classList.toggle('swap-out', node.id === layout + '-panel');
    }
    if (!reversing) window.dispatchEvent(new Event('panel-swap-start'));
    const animations = [];
    const play = (node, frames, duration, easing = 'cubic-bezier(.28,.72,.22,1)') => {
      const animation = ux.play(node, frames, {
        duration,
        easing,
        fill: 'both',
      });
      if (animation) animations.push(animation);
      return animation;
    };
    if (split) {
      const next = nodes.map((node) => node.getBoundingClientRect());
      nodes.forEach((node, i) => {
        const old = previous[i],
          box = next[i];
        if (!box.width || !box.height) return;
        const dx = old.left - box.left,
          dy = old.top - box.top;
        const transform =
          'translate(' +
          dx +
          'px,' +
          dy +
          'px) scale(' +
          old.width / box.width +
          ',' +
          old.height / box.height +
          ')';
        play(node, [{ transform }, { transform: 'none' }], 290);
      });
    } else {
      // 只平移前景正文，工具栏和底层保持原位。反向时从同一进度继续，不读取布局。
      const rest = [1, 0];
      const layers = nodes.map((node, i) => {
        const leaving = node.classList.contains('swap-out');
        if (!reversing) node.classList.toggle('swap-front', !leaving);
        const front = node.classList.contains('swap-front');
        const edge = i ? 14 : -14;
        const from = starts?.[i] ?? (leaving ? rest : [0.2, edge]);
        const to = leaving && front ? [0, edge] : rest;
        const duration = 210,
          easing = 'cubic-bezier(.2,.75,.25,1)';
        const animation = play(node, [{ opacity: from[0] }, { opacity: to[0] }], duration, easing);
        if (front)
          play(
            $(i ? 'hit-body' : 'all-body'),
            [from, to].map(([, x]) => ({ translate: x + 'px 0' })),
            duration,
            easing,
          );
        return { animation, from, to };
      });
      if (layers.every((layer) => layer.animation)) transition = layers;
    }
    const cleanup = (reversing = false) => {
      transition = null;
      animations.forEach((animation) => animation.cancel());
      if (reversing) return;
      panels.classList.remove('panel-swap-running');
      nodes.forEach((node) => node.classList.remove('swap-out', 'swap-front'));
      // 清除动画变换后重新测量锚点。
      window.dispatchEvent(new Event('panel-swap-end'));
      endPanelSwap = () => {};
    };
    endPanelSwap = cleanup;
    Promise.allSettled(animations.map((a) => a.finished)).then(() => {
      if (endPanelSwap === cleanup) cleanup();
    });
  }
  transitionView = animateSwap;
  for (const name of ['all', 'hit']) {
    const button = document.createElement('button');
    button.id = name + '-switch-view';
    button.type = 'button';
    button.className = 'switch-log-view';
    button.title = L('text0423');
    button.setAttribute('aria-label', button.title);
    button.innerHTML = switchViewIcon;
    const title = $(name + '-panel').querySelector('.panel-head>div');
    title.querySelector('.panel-icon')?.remove();
    title.prepend(button);
    // 鼠标按下即切换，避免把按住到松开的时间算进等待。键盘和触摸仍由 click 处理。
    button.onpointerdown = (event) => {
      if (event.pointerType !== 'mouse' || event.button !== 0 || !event.isPrimary) return;
      event.preventDefault();
      animateSwap();
    };
    button.onclick = (event) => {
      if (event.pointerType !== 'mouse' || !event.detail) animateSwap();
    };
  }
})();
