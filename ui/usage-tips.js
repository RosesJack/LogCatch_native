// 空日志页面的功能技巧目录及淡入淡出轮播；功能变更时需同步维护目录。
// Maintain this feature catalogue alongside README whenever workflows change.
(() => {
  const tips = [
    L('tipEmptyStart'),
    L('tipLegal'),
    L('tipLiveClear'),
    L('tipImportProgress'),
    L('tipToolbarKeys'),
    L('tipCaptureMarkers'),
    L('tipImmersive'),
    L('tipSharedHistory'),
    L('tipGroupActions'),
    L('tipHistoryDelete'),
    L('tipAutoAll'),
    L('tipQuickGuide'),
    L('tipSuggest'),
    L('tipNotifications'),
    L('tipRolling'),
    L('tipSearchStart'),
    L('tipReportSearch'),
    L('tipGroupEditor'),
    L('tipExportLink'),
    L('tipEmptySwitch'),
    L('tipSolo'),
    L('tipTotals'),
    L('tipFoldRules'),
    L('tipTokens'),
    L('tipUnread'),
    L('tipMotion'),
    L('tipPinBars'),
    L('tipSdk'),
    L('tipPaste'),
    L('tipInline'),
    L('tipResults'),
    L('tipLoaded'),
    L('tipReplace'),
    L('tipTimeFilter'),
    L('tipPanelFind'),
    L('tipDeviceToggle'),
    L('tipLocalHiLog'),
    L('tipArchive'),
    L('tipArchiveCache'),
    L('tipImportReport'),
    L('tipFavoriteChain'),
    L('tipScrollFollow'),
    L('tipFollowPin'),
    L('text0472'),
    L('text0473'),
    L('text0474'),
    L('text0475'),
    L('text0476'),
    L('text0477'),
    L('text0478'),
    L('tipFileFilter'),
    L('tipDragRules'),
    L('tipFavoriteDelete'),
    L('tipIncludeFiles'),
    L('tipSkippedFiles'),
    ...[
      [
        '点击时间、进程、级别或关键词标签可暂停和恢复筛选，点击 × 移除单项。',
        'Click a time range, process, level or keyword to pause or resume it. Click × to remove it.',
      ],
      [
        '标注侧栏可多选删除。搜索后，全选只勾选搜索结果。',
        'Select multiple annotations to delete. After a search, Select all covers only matching annotations.',
      ],
      [
        '右键点击日志正文，选择格式化查看 JSON。',
        'Right-click a log with JSON to open the formatted viewer.',
      ],
      [
        '选中时间戳或字节数后右键，换算结果可直接标注在这一行。',
        'Select a timestamp or byte count and right-click to annotate the conversion.',
      ],
      [
        '收藏可直接使用或追加条件。勾选带描述的收藏可一键标注全部日志中的匹配行。',
        'Use or append favorites, or select favorites with descriptions to annotate matching lines.',
      ],
      [
        '安装版支持在资源管理器中右键打开文件夹，子文件夹也会扫描。',
        'With the installed app, right-click a folder in Explorer to scan it and its subfolders.',
      ],
      [
        '默认一并加载非日志文件。偏好设置中可改为每次询问或自动跳过，跳过时会提示数量。',
        'Non-log files are included by default. Choose Ask or Skip in Preferences. A toast reports skipped files.',
      ],
      [
        '打开菜单中的“打开最近项目”可直接进入项目管理。',
        'Choose Open recent projects from the Open menu to manage projects.',
      ],
      [
        '用打开菜单扫描整个文件夹，也可将文件拖入窗口。',
        'Scan a folder from Open or drop files into a window.',
      ],
      [
        '查看实时日志时，打开本地文件可新建项目保留采集，或覆盖当前窗口。',
        'Open files in a new project to keep capture running, or replace the live view.',
      ],
      [
        '已有日志时每次打开文件都会询问。非日志文件的处理方式可在偏好设置中修改。',
        'Opening files with existing logs always prompts. Configure non-log handling in Preferences.',
      ],
      [
        '彩虹色块会避开已有条件的颜色，右下角预览下一种颜色。',
        'The rainbow avoids existing colors. Its lower corner previews the next one.',
      ],
      [
        '全部日志保留上下文，命中窗口只显示满足整组条件的行。',
        'All logs shows context. Matches shows rows satisfying the complete filter.',
      ],
      [
        'Ctrl+A 选中当前窗口全部日志，复制超限时可导出。',
        'Ctrl+A selects the whole view. Export if the selection exceeds the copy limit.',
      ],
      [
        '导出可选择时间段，也能按指定大小分成多个文件。',
        'Export a time range or split output into files by size.',
      ],
      [
        '项目管理可搜索名称、文件或设备，勾选后批量操作。',
        'Find projects by name, file or device and manage a selection together.',
      ],
      [
        '追加收藏时按关键词去重，保留已有颜色和匹配设置。',
        'Appending favorites preserves existing keywords and their settings.',
      ],
      ['进程重启后，可按名称重新匹配新的 PID。', 'Processes are matched by name after a restart.'],
      [
        '实时日志可右键清理，清理的记录不可恢复。',
        'Right-click live logs to clear records permanently.',
      ],
      [
        '偏好设置可修改项目缓存路径，也可选择手动或自动搜索。',
        'Change the project cache location and search mode in Preferences.',
      ],
      [
        '在更多菜单选择使用引导，可重新查看各个按钮的功能。',
        'Replay the product tour from More to review controls.',
      ],
      [
        '从本地文件切换到采集时，新建项目可保留当前窗口。',
        'Start capture in a new project to keep local files open.',
      ],
      [
        '跳转到行菜单中的上下箭头跳到相邻命中，也可按 Shift+F3 或 F3。',
        'Use the Go to line menu arrows or Shift+F3 and F3 to navigate matches.',
      ],
    ].map((pair) => pair[api.initialTheme.language === 'en' ? 1 : 0]),
    L('text0480'),
    L('text0481'),
    L('text0482'),
    L('text0483'),
    L('text0484'),
    L('text0485'),
    L('text0486'),
    L('text0487'),
    L('text0488'),
    L('text0489'),
    L('text0490'),
    L('text0491'),
    L('text0492'),
    L('text0493'),
    L('text0494'),
  ];
  let index = 0;
  const panels = document.querySelector('.panels');
  function update() {
    for (const node of document.querySelectorAll(
      '.log-body .empty small:not([data-loading-hint])',
    )) {
      const text = tips[index % tips.length];
      if (node.textContent !== text) node.textContent = text;
    }
  }
  // 仅空态需要更新，滚动加载有数据的窗口时不遍历日志行。
  const watch = new MutationObserver((records) => {
    if (records.some((r) => r.target.firstElementChild?.classList.contains('empty'))) update();
  });
  for (const body of panels.querySelectorAll('.log-body')) watch.observe(body, { childList: true });
  setInterval(() => {
    const nodes = [...document.querySelectorAll('.log-body .empty small:not([data-loading-hint])')];
    if (!nodes.length || document.hidden) return;
    if (!ux.enabled) {
      index++;
      update();
      return;
    }
    for (const node of nodes)
      node.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 450, fill: 'forwards' });
    setTimeout(() => {
      index++;
      update();
      for (const node of nodes) {
        node.getAnimations().forEach((a) => a.cancel());
        node.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 650 });
      }
    }, 450);
  }, 7000);
  update();
})();
