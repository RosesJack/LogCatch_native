// 应用内通知和对话框。只在操作发生时创建浮层，排队处理同时到达的导入与升级请求。
(() => {
  const en = api.initialTheme.language === 'en',
    t = (zh, english) => (en ? english : zh);
  const el = (tag, text, cls) => {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  };
  const tip = el('div', '', 'import-tip');
  tip.setAttribute('role', 'status');
  tip.hidden = true;
  document.body.append(tip);
  let timer, queuedTip;
  window.showLogTip = (message) => {
    if (document.querySelector('.app-question[open]')) {
      queuedTip = message;
      return;
    }
    clearTimeout(timer);
    tip.getAnimations().forEach((a) => a.cancel());
    tip.textContent = message;
    tip.hidden = false;
    const frames = [
      { opacity: 0, translate: '0 8px' },
      { opacity: 1, translate: '0 0' },
    ];
    ux.play(tip, frames, { duration: 190, easing: 'ease-out' });
    timer = setTimeout(
      () => {
        const a = ux.play(tip, frames.slice().reverse(), { duration: 160 });
        if (a) a.addEventListener('finish', () => (tip.hidden = true));
        else tip.hidden = true;
      },
      Math.min(6000, 2400 + message.length * 26),
    );
  };
  api.onImportNotice(window.showLogTip);
  // 状态栏只保留摘要。打开明细时再取索引统计，大目录每次仅绘制 80 行。
  const summary = el('button', '', 'import-summary');
  summary.id = 'import-summary';
  summary.hidden = true;
  summary.title = t('查看导入明细', 'View import details');
  summary.setAttribute('aria-haspopup', 'dialog');
  $('metrics').before(summary);
  let plan = {},
    current = 0,
    ready = false;
  const num = (n) => n.toLocaleString();
  const loaded = () => t('已加载 ', 'Loaded ') + num(current);
  const skipped = () => plan.skipped?.length || 0;
  const failures = () => plan.failed?.length || 0;
  function updateSummary() {
    summary.hidden = !ready && !skipped() && !failures();
    const label =
      [
        ready ? loaded() + t(' 个文件', ' files') : t('导入明细', 'Import details'),
        skipped() ? t('跳过 ', 'Skipped ') + num(skipped()) : '',
        failures() ? t('失败 ', 'Failed ') + num(failures()) : '',
      ]
        .filter(Boolean)
        .join(' · ') + '  ›';
    if (summary.textContent !== label) summary.textContent = label;
  }
  window.recordImportPlan = (state) => {
    plan = state;
    updateSummary();
  };
  window.updateImportSummary = (stats) => {
    const done = stats.fileMode && stats.filesComplete;
    if (ready && !stats.fileMode && !shellScan) plan = {};
    if (ready === done && current === (done ? stats.files.length : 0)) return;
    ready = done;
    current = done ? stats.files.length : 0;
    updateSummary();
  };
  api.onImportFinished((result) => {
    plan.failed = result.failed;
    current = result.count;
    ready = result.ok;
    updateSummary();
    if (ready && plan.requested) {
      const title = plan.append
        ? t('追加完成 · 项目', 'Appended · Project ')
        : t('索引完成 · ', 'Indexed · ');
      window.showLogTip(
        title +
          summary.textContent.slice(0, -3) +
          t('，点击底部文件数查看', '. Click the file count for details.'),
      );
    }
    plan.requested = 0;
  });
  summary.onclick = async () => {
    summary.disabled = true;
    try {
      const { counts, archives } = await api['import-details']();
      const box = el('dialog', '', 'app-question import-report');
      box.id = 'import-report';
      const heading = el('strong', t('导入明细', 'Import details'));
      const close = el('button', '×');
      close.setAttribute('aria-label', t('关闭', 'Close'));
      close.onclick = () => box.close();
      const header = el('div', '', 'report-head');
      header.append(heading, close);
      const tabs = el('div', '', 'report-tabs');
      const search = el('input');
      search.type = 'search';
      search.placeholder = t('搜索文件名或路径', 'Search name or path');
      const list = el('div', '', 'report-list');
      const more = el('button');
      const rows = [Object.keys(counts), plan.skipped || [], plan.failed || []];
      const labels = [
        t('项目已加载', 'In project'),
        t('本次跳过', 'Skipped'),
        t('本次失败', 'Failed'),
      ];
      const display = (path) => {
        const match = path.match(/^(.*[\\/]archive-[\da-f-]+)[\\/](\d+)[\\/](.*)$/i);
        const origin = match && archives[match[1]];
        return origin ? origin.path + ' › ' + (origin.members[match[2]] || match[3]) : path;
      };
      let active = failures() ? 2 : skipped() ? 1 : 0,
        matches,
        shown;
      function page() {
        const until = Math.min(shown + 80, matches.length);
        const fragment = document.createDocumentFragment();
        for (; shown < until; shown++) {
          const path = matches[shown],
            full = display(path);
          const item = el('div', '', 'report-row');
          item.append(
            el('span', full.split(' › ').pop().split(/[\\/]/).pop()),
            el('span', active ? labels[active] : num(counts[path]) + t(' 行', ' lines')),
            el('small', full),
          );
          fragment.append(item);
        }
        list.append(fragment);
        more.hidden = shown >= matches.length;
        more.textContent = t('显示更多', 'Show more') + '  ' + shown + ' / ' + matches.length;
      }
      function render() {
        [...tabs.children].forEach((tab, i) =>
          tab.setAttribute('aria-pressed', String(active === i)),
        );
        const key = search.value.trim().toLowerCase();
        matches = key
          ? rows[active].filter((path) => display(path).toLowerCase().includes(key))
          : rows[active];
        shown = 0;
        list.replaceChildren();
        list.scrollTop = 0;
        if (!matches.length) list.append(el('p', t('没有符合条件的文件', 'No matching files')));
        page();
      }
      labels.forEach((label, i) => {
        const tab = el('button', label + ' ' + num(rows[i].length));
        tab.onclick = () => {
          active = i;
          render();
        };
        tabs.append(tab);
      });
      more.onclick = () => {
        const next = list.scrollHeight;
        page();
        list.scrollTop = next;
      };
      search.oninput = render;
      box.append(header);
      if (plan.importPlan) {
        const totals = [t('本次扫描 ', 'Scanned ') + num(plan.found) + t(' 项', ' entries')];
        if (plan.unpacked) totals.push(t('其中包内文件 ', 'In archives ') + num(plan.unpacked));
        if (plan.append)
          totals.push(
            t(
              '已加载数包含原有文件，重复路径只计一次',
              'Project count includes existing files, counting each path once',
            ),
          );
        box.append(el('p', totals.join(' · ')));
      }
      box.append(tabs, search, list, more);
      box.onclose = () => box.remove();
      document.body.append(box);
      render();
      box.showModal();
      search.focus();
      ux.play(
        box,
        [
          { opacity: 0, translate: '0 6px' },
          { opacity: 1, translate: '0 0' },
        ],
        { duration: 160 },
      );
    } catch (error) {
      window.showLogTip(error.message);
    } finally {
      summary.disabled = false;
    }
  };

  // 使用现有主题对话框，长路径清单仅在加载完成后展示一次。
  api.onImportFailures((paths) => {
    const failed = [...new Set(paths)];
    plan.failed = failed;
    updateSummary();
    window.askLog(
      'import-failures',
      t(
        '以下 ' + failed.length + ' 个文件无法打开，已跳过：',
        failed.length + ' files could not be opened and were skipped:',
      ) +
        '\n\n' +
        failed.join('\n'),
    );
  });
  function options(kind, details) {
    const append = t('追加', 'Append'),
      replace = t('覆盖', 'Replace');
    switch (kind) {
      case 'import-failures':
        return [t('文件打开失败', 'Files skipped'), details, []];
      case 'detach-source':
        return [t('移除文件？', 'Remove file?'), details, [['yes', t('移除', 'Remove')]]];
      case 'delete-favorites':
        return [
          t('删除选中收藏？', 'Delete selected favorites?'),
          details,
          [['yes', t('删除', 'Delete')]],
        ];
      case 'delete-notes':
        return [
          t('删除选中标注？', 'Delete selected annotations?'),
          details,
          [['yes', t('删除', 'Delete')]],
        ];
      case 'nonLogPolicy':
        return [
          t('是否加载疑似非日志文件？', 'Include unrecognized files?'),
          details,
          [
            ['skip', t('跳过', 'Skip')],
            ['include', t('一并加载', 'Include')],
          ],
          true,
        ];
      case 'importPolicy':
        return [
          t('当前项目已有日志', 'This project has logs'),
          details,
          [
            ['new', t('新建项目', 'New project')],
            ['append', t('追加到当前项目', 'Append here')],
          ],
          true,
        ];
      case 'capture':
        return [
          t('在哪里开始实时采集？', 'Where should capture start?'),
          t(
            '新建项目会保留当前窗口。选择当前项目将覆盖本窗口的本地日志视图，磁盘上的源文件不会被删除。',
            'A new project keeps this window intact. Capturing here replaces the local log view. Original files stay on disk.',
          ),
          [
            ['new', t('新建项目', 'New project')],
            ['current', t('覆盖并采集', 'Replace and start')],
          ],
        ];
      case 'favorites':
        return [
          t('导入收藏', 'Import favorites'),
          t(
            '追加时按关键词去重，保留已有的颜色和匹配设置。覆盖会替换整个收藏库。',
            'Append keeps existing keywords, colors and matching options. Replace overwrites your entire collection.',
          ),
          [
            ['append', append],
            ['replace', replace],
          ],
        ];
      case 'update':
        return [
          t('更新 LogCatch', 'Update LogCatch'),
          details,
          [['yes', t('继续升级', 'Continue')]],
        ];
      case 'project':
        return [t('新建项目', 'New project'), details, [['yes', t('新建', 'Create')]]];
      default:
        return [t('确认清理日志', 'Clear logs?'), details, [['yes', t('确认清理', 'Clear logs')]]];
    }
  }
  function question(kind, details) {
    return new Promise((resolve) => {
      const [title, body, buttons, remember] = options(kind, details);
      const box = el('dialog', '', 'app-question');
      box.dataset.kind = kind;
      box.setAttribute('aria-label', title);
      box.append(el('strong', title), el('p', body));
      const check = el('input');
      check.type = 'checkbox';
      if (remember) {
        const label = el('label');
        label.append(check, t('不再提醒', 'Remember my choice'));
        box.append(label);
      }
      const actions = el('div', '', 'question-actions');
      const cancel = el(
        'button',
        kind === 'import-failures' ? t('知道了', 'OK') : t('取消', 'Cancel'),
      );
      cancel.onclick = () => box.close();
      actions.append(cancel);
      for (const [value, name] of buttons.slice().reverse()) {
        const b = el('button', name);
        b.dataset.value = value;
        b.className =
          ['current', 'replace'].includes(value) ||
          kind === 'clear' ||
          kind === 'delete-notes' ||
          kind === 'delete-favorites'
            ? 'danger'
            : value === buttons[0][0]
              ? 'primary'
              : '';
        b.onclick = () => box.close(value);
        actions.append(b);
      }
      box.append(actions);
      box.onclose = () => {
        const value = box.returnValue;
        box.remove();
        if (queuedTip) {
          const text = queuedTip;
          queuedTip = null;
          window.showLogTip(text);
        }
        resolve({ value, remember: !!value && check.checked });
      };
      box.onkeydown = (e) => e.stopPropagation();
      document.body.append(box);
      box.showModal();
      ux.play(box, [
        { opacity: 0, translate: '0 6px' },
        { opacity: 1, translate: '0 0' },
      ]);
      (kind === 'favorites' ? actions.lastChild : cancel).focus();
    });
  }
  let pending = Promise.resolve();
  window.askLog = (kind, details) => (pending = pending.then(() => question(kind, details)));
  api.onQuestion(async ({ token, kind, details }) => {
    const answer = await window.askLog(kind, details);
    await api.answer({ token, ...answer });
  });
  // 新项目只允许采集重新枚举到的同一设备，避免设备拔出后误选其它设备。
  const target = api.initialTheme.capture;
  if (target?.kind)
    action(async () => {
      if (target.kind === 'demo') return beginCapture({ kind: 'demo' });
      await refresh(true);
      const index = devices.findIndex((d) => d.kind === target.kind && d.id === target.id);
      if (index < 0) return window.showLogTip(L('text0333'));
      $('devices').value = String(index);
      await beginCapture(devices[index]);
    });
})();

// 聚光引导不切换实际布局，也不写入用户的分屏偏好。隐藏的按钮自动退回到可见容器。
(() => {
  const en = api.initialTheme.language === 'en',
    t = (zh, english) => (en ? english : zh);
  const catalogue = [
    [
      '#all-panel .panel-head|#hit-switch-view|.panels',
      '全部日志 · 看上下文',
      'All logs · Read the context',
      '这里保留原始顺序，便于查看异常发生前后。窗口为空时，点击三角图标采集实时日志，或点击文件夹图标打开文件或文件夹。',
      'Read events before and after an issue. When empty, click the triangle to capture live logs or the folder to open files or a folder.',
    ],
    [
      '#hit-panel .panel-head|#all-switch-view|.panels',
      '命中窗口 · 看结果',
      'Matches · Review results',
      '这里只展示满足整组搜索条件的行。点击命中行号查看上下文。没有命中时，点击提示中的双箭头可切换窗口。',
      'Only rows satisfying the full filter appear here. Click a line number for context. If there are no matches, click the double arrow in the message to switch views.',
    ],
    [
      '#all-switch-view|#hit-switch-view|.header-reading',
      '两个窗口，随时切换',
      'Switch between views',
      '点击交替按钮或按默认快捷键 Alt+Q，在全部日志和命中窗口间切换。分屏时会交换两边的位置。',
      'Use the swap button or the default Alt+Q shortcut to switch views. In split mode it swaps the panels.',
    ],
    [
      '#reading-layout|.header-reading|#toolbar-more',
      '并排对照',
      'Compare side by side',
      '分屏菜单可选择单窗口或分屏，拖动分隔条调整比例。全屏或收起工具栏可以留出更多阅读空间。',
      'Pick one or both views, drag the divider to resize, or enter fullscreen for more space.',
    ],
    [
      '#toolbar-open|#toolbar-more',
      '打开文件与文件夹',
      'Open files and folders',
      '可多选文件、递归打开文件夹，或直接拖入。已有日志时可新建项目或按时间追加，记住的选择可在偏好设置中重置。',
      'Select files, scan a folder including subfolders, or drop files here. Append in time order or open a new project. Reset remembered choices in Preferences.',
    ],
    [
      '#devices|#device-toggle|#toolbar-more',
      '连接设备',
      'Connect a device',
      '点击左侧设备图标可展开或收起设备栏，收起不影响采集。选择设备后开始采集，进程过滤最多选 10 个。暂停只冻结显示，停止才会结束采集。',
      'Use the device icon to show or hide controls without stopping capture. Select a device and filter up to 10 processes. Pause freezes the view. Stop ends capture.',
    ],
    [
      '.search-capsule|#keyword',
      '搜索与组合条件',
      'Build a filter',
      '输入关键词后按 Enter。漏斗查看历史，彩虹按钮分配颜色。AND 要求同时满足，OR 匹配任一项。',
      'Press Enter to search. The funnel shows history and the rainbow picks colors. AND requires both rules. OR matches either.',
    ],
    [
      '#field-filter|#toolbar-more',
      '时钟 · 按时间筛选',
      'Clock · Filter by time',
      '点击时钟设置起止时间，精确到秒，可跨午夜。时间范围与其他条件同时生效。点击时间标签暂停或恢复，右键修改。',
      'Use the clock to set a time range down to the second, including across midnight. It applies alongside other filters. Click the time chip to pause or resume it, or right-click to edit.',
    ],
    [
      '#rules .chip|.search-capsule|#keyword',
      '右键条件 · 单独调整匹配方式',
      'Right-click a filter rule',
      '右键已添加的条件，展开「应用匹配选项」，可一次勾选多项。点菜单外保存，按 Esc 取消。还可以切换包含或排除、暂时禁用、修改关键词和颜色。',
      'Right-click a rule and open Apply match options. Select multiple options, then click outside to save or press Esc to cancel. You can also exclude, disable, edit or recolor this rule.',
      'rule',
    ],
    [
      '#all-body|#hit-body|.panels',
      '右键日志 · 从选中文字开始搜索',
      'Right-click a log line',
      '在全部日志或命中窗口中，选中单行内的文字后右键，可选颜色追加 AND / OR 条件。右键日志行还可复制、标注。本地文件可切换文件名显示方式，实时日志可清理当前窗口的记录。',
      'Select text within one line in either view and right-click to append a colored AND / OR rule. You can also copy or annotate a line, change file name display for local logs, or clear the current view for live logs.',
      'log',
    ],
    [
      '#all-find-toggle|#hit-find-toggle|.panels',
      '窗口内查找与定位',
      'Find and navigate',
      'Ctrl+F 在当前窗口查找，Enter 前进，Shift+Enter 后退。历史定位可跳到原始行号，↑ / ↓ 跳转相邻命中。',
      'Ctrl+F searches this view. Enter or Shift+Enter steps through results. History jumps to a line or the previous or next match.',
    ],
    [
      '#all-last|#hit-last|.panels',
      '跟随、标注与导出',
      'Follow, annotate and export',
      '右键点击日志正文查看格式化 JSON。选中时间戳或字节数，右键换算并标注。跟随最新可自动回到底部。Ctrl+A 选择整个窗口，内容过大时可按时间段导出或拆分文件。',
      'Right-click to format JSON. Select a timestamp or byte count and right-click to annotate the conversion. Follow latest tracks new lines. Ctrl+A selects the entire view. Export large selections by time or split into files.',
    ],
    [
      '#favorites-toggle|#toolbar-more',
      '保存常用条件',
      'Save favorites',
      '直接使用会替换当前条件，追加会保留已有关键词。勾选带描述的收藏，点「一键标注」可给全部日志中的匹配行添加描述，已有标注会保留。',
      'Use now replaces your filters. Append keeps existing keywords. Select favorites with descriptions to annotate matching lines across all logs without overwriting existing notes.',
    ],
    [
      '#toolbar-more',
      '项目与偏好设置',
      'Projects and preferences',
      '点击项目名称右侧的铅笔可改名。在更多菜单新建或管理项目、切换主题、修改快捷键或检查更新。可在这里重新查看使用引导。垃圾桶清理当前项目，请先导出重要日志。',
      'Click the pencil after the project name to rename it. Use More to manage projects, themes, shortcuts and updates, or replay this tour. Export important logs before clearing a project.',
    ],
    [
      '#reading-focus',
      '收起或展开工具栏',
      'Hide or show the toolbar',
      '点击底部箭头收起工具栏，给日志留出更多空间。再次点击即可展开。',
      'Click the arrow at the bottom to hide the toolbar for more reading space. Click again to restore it.',
    ],
  ];
  // 只在打开引导时读取布局。同一行从左到右，切换分屏方向后重新进入也按实际位置排列。
  function targetFor(step) {
    return (
      step[0]
        .split('|')
        .map((selector) => document.querySelector(selector))
        .find((node) => node?.getClientRects().length && node.offsetWidth) || $('reading-focus')
    );
  }
  function orderedSteps() {
    const items = catalogue
      .map((step) => {
        const rect = targetFor(step).getBoundingClientRect();
        return { step, x: rect.left, y: rect.top };
      })
      .sort((a, b) => a.y - b.y);
    const result = [];
    while (items.length) {
      const top = items[0].y;
      const row = [];
      while (items.length && items[0].y < top + 16) row.push(items.shift());
      result.push(...row.sort((a, b) => a.x - b.x).map((item) => item.step));
    }
    return result;
  }
  // 用示例而非切换工作区，避免在首次索引期间重排两个真实日志列表。
  const key = 'logcatch-tour-seen';
  function start() {
    if (document.querySelector('.tour-shade')) return;
    const steps = orderedSteps();
    const shade = document.createElement('div');
    shade.className = 'tour-shade';
    shade.innerHTML =
      '<div class="tour-focus"></div><section role="dialog" aria-modal="true" aria-live="polite" class="tour-card"><small></small><strong></strong><p></p><div class="question-actions"><button></button><button></button><button class="primary"></button></div></section>';
    document.body.append(shade);
    const [focus, card] = shade.children,
      [skip, back, next] = card.querySelectorAll('button');
    const example = document.createElement('div');
    example.className = 'tour-example';
    example.innerHTML =
      '<div><b></b><code>41  I  connect</code><code>42  E  timeout</code><code>43  I  retry</code></div><span>⇄</span><div><b></b><code>42  E  timeout</code></div>';
    example.querySelector('span').innerHTML = switchViewIcon;
    example.querySelector('b').textContent = t('全部日志', 'All logs');
    example.querySelectorAll('b')[1].textContent = t('命中 · timeout', 'Matches · timeout');
    card.querySelector('strong').after(example);
    // 只在引导中展示静态示例，不触发真实菜单、改变搜索条件或写入日志。
    const preview = document.createElement('div');
    preview.className = 'tour-context';
    example.after(preview);
    function showContext(kind) {
      preview.hidden = !kind;
      if (!kind) return;
      preview.dataset.kind = kind;
      const rule = kind === 'rule';
      const sample = document.createElement('div');
      const keyword = document.createElement('mark');
      keyword.textContent = 'timeout';
      sample.append(rule ? 'OR  ' : '42  E  Network: ', keyword);
      const menu = document.createElement('div');
      const lines = rule
        ? [
            t('应用匹配选项', 'Apply match options') + '  ›',
            L('text0418'),
            L('text0420'),
            L('text0421'),
            L('text0422'),
          ]
        : [L('text0349'), L('text0496') + '  ›', L('text0497') + '  ›', L('text0277')];
      const detail = document.createElement('div');
      for (const label of lines) {
        const row = document.createElement('span');
        row.textContent = label;
        menu.append(row);
      }
      if (rule) {
        for (const [key, label] of ruleOptions) {
          const option = document.createElement('span');
          option.textContent = (key === 'regex' ? '○ ' : '✓ ') + L(label);
          detail.append(option);
        }
      } else {
        for (const color of ['#fbbf24', '#38bdf8', '#a78bfa', '#f97316', '#22c55e', '#e879f9']) {
          const swatch = document.createElement('i');
          swatch.style.background = color;
          detail.append(swatch);
        }
      }
      preview.replaceChildren(sample, menu, detail);
    }
    let i = 0;
    skip.textContent = t('跳过', 'Skip');
    back.textContent = t('上一步', 'Back');
    function place() {
      const target = targetFor(steps[i]);
      const r = target.getBoundingClientRect();
      Object.assign(focus.style, {
        top: r.top - 4 + 'px',
        left: r.left - 4 + 'px',
        width: r.width + 8 + 'px',
        height: r.height + 8 + 'px',
      });
      // 遮罩严格限制在窗口内，避免超大阴影表面。
      const x = r.left - 4 + 'px',
        y = r.top - 4 + 'px',
        right = r.right + 4 + 'px',
        bottom = r.bottom + 4 + 'px';
      shade.style.setProperty(
        '--cutout',
        'polygon(evenodd,0 0,100% 0,100% 100%,0 100%,0 0,' +
          [x + ' ' + y, right + ' ' + y, right + ' ' + bottom, x + ' ' + bottom, x + ' ' + y].join(
            ',',
          ) +
          ')',
      );
      const h = card.offsetHeight,
        w = card.offsetWidth;
      const cardTop =
        r.bottom + h + 24 < innerHeight
          ? r.bottom + 14
          : r.top > h + 24
            ? r.top - h - 14
            : (innerHeight - h) / 2;
      card.style.top = Math.max(6, cardTop) + 'px';
      card.style.left =
        Math.max(8, Math.min(innerWidth - w - 8, r.left + (r.width - w) / 2)) + 'px';
    }
    function render() {
      const [, zh, eng, desc, detail, context] = steps[i];
      showContext(context);
      // 两个窗口的示意图跟随内容，不能依赖排序后的页码。
      const sample = catalogue.indexOf(steps[i]);
      example.hidden = sample > 2;
      example.dataset.step = sample;
      card.querySelector('small').textContent = 'LogCatch   ·   ' + (i + 1) + ' / ' + steps.length;
      card.querySelector('strong').textContent = t(zh, eng);
      card.querySelector('p').textContent = t(desc, detail);
      back.hidden = i === 0;
      next.textContent = i === steps.length - 1 ? t('完成', 'Finish') : t('下一步', 'Next');
      place();
      next.focus({ preventScroll: true });
      ux.play(card, [
        { opacity: 0, translate: '0 5px' },
        { opacity: 1, translate: '0 0' },
      ]);
    }
    function end() {
      localStorage.setItem(key, '1');
      removeEventListener('resize', place);
      removeEventListener('keydown', keys, true);
      shade.remove();
    }
    function keys(e) {
      if (document.querySelector('dialog[open]')) return;
      e.stopImmediatePropagation();
      if (e.key === 'Escape') end();
      if (e.key === 'ArrowRight') next.click();
      if (e.key === 'ArrowLeft' && i) back.click();
      if (e.key === 'Tab') {
        e.preventDefault();
        const list = [skip, back, next].filter((b) => !b.hidden);
        list[
          (list.indexOf(document.activeElement) + (e.shiftKey ? -1 : 1) + list.length) % list.length
        ].focus();
      }
    }
    addEventListener('keydown', keys, true);
    addEventListener('resize', place);
    skip.onclick = end;
    back.onclick = () => {
      i--;
      render();
    };
    next.onclick = () => (++i === steps.length ? end() : render());
    render();
  }
  const button = document.createElement('button');
  button.id = 'tour-open';
  button.textContent = t('使用引导', 'Product tour');
  $('preferences-open').after(button);
  button.onclick = () => {
    ux.close(button.closest('.compact-menu'));
    start();
  };
  if (!localStorage.getItem(key) && !api.initialTheme.capture?.kind)
    Promise.resolve(window.initialLayoutReady).then(start);
})();
