// WebView2 端到端回归。使用隔离的用户目录，首个参数可指定待测 EXE。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn, spawnSync } = require('node:child_process');
const { chromium } = require(
  require.resolve('playwright', { paths: [__dirname, path.resolve(__dirname, '../../logcatch')] }),
);
const { setTimeout: sleep } = require('node:timers/promises');
const exe = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.resolve(__dirname, '../dist/LogCatchNative-1.18.35-win-x64.exe');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-native-'));
const profile = path.join(root, '配置');
const files = Array.from({ length: 350 }, (_, i) => {
  const file = path.join(root, i + '样本.log');
  fs.writeFileSync(
    file,
    '12-12 10:00:00.000  1357  2468 I ActivityManager: 中文测试 ' +
      i +
      '\n' +
      '12-12 10:00:00.123  1357  2468 ' +
      (i % 3 === 0 ? 'E Network: error ' : 'D Renderer: frame ') +
      'needle' +
      i +
      '\n',
  );
  return file;
});
const errors = [];
let child, browser, p;
async function open(args) {
  const port = await new Promise((resolve) => {
    const server = require('node:net').createServer();
    server.listen(0, '127.0.0.1', () => {
      const number = server.address().port;
      server.close(() => resolve(number));
    });
  });
  const before = performance.now();
  child = spawn(exe, ['--user-data-dir=' + profile, ...args], {
    windowsHide: true,
    env: {
      ...process.env,
      LOGCATCH_STARTUP_TRACE: '1',
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=' + port,
    },
  });
  for (let n = 0; n < 150 && !browser; n++) {
    if (child.exitCode !== null) throw Error('App exited ' + child.exitCode);
    try {
      browser = await chromium.connectOverCDP('http://127.0.0.1:' + port, { timeout: 1000 });
    } catch {
      await sleep(80);
    }
  }
  assert.ok(browser, 'WebView2 connection');
  const ctx = browser.contexts()[0];
  p = ctx.pages()[0] || (await ctx.waitForEvent('page', { timeout: 5000 }));
  p.setDefaultTimeout(7000);
  p.on('pageerror', (e) => {
    errors.push(e.message);
    console.error('pageerror', e.message);
  });
  p.on('console', (m) => {
    if (m.type() === 'error') console.error(m.text());
  });
  await p.waitForFunction(
    () => typeof views !== 'undefined' && !document.documentElement.hasAttribute('data-starting'),
  );
  // 等待初始布局触发首次引导，避免下一次打开时与导入确认框重叠。
  await p.evaluate(() => window.initialLayoutReady);
  // 快速重启可能使用临时 WebView 配置，导入确认框会盖住已在首次启动验证过的引导。
  if (args.length && ['report', 'recover'].includes(process.argv[3])) {
    await p.evaluate(() => document.querySelector('.tour-card .question-actions button')?.click());
  }
  if (await p.locator('.tour-card').count()) {
    await p.click('.tour-card .primary');
    await p.waitForFunction(() =>
      document.querySelector('.tour-card small')?.textContent.includes('2 /'),
    );
    // 引导根据窗口布局排序，验证内容而非依赖固定页码。
    const seen = new Set();
    const count = Number((await p.innerText('.tour-card small')).split('/').pop());
    await p.keyboard.press('ArrowLeft');
    for (let i = 0; i < count; i++) {
      const item = await p.evaluate(() => ({
        title: document.querySelector('.tour-card strong').textContent,
        kind: document.querySelector('.tour-context:not([hidden])')?.dataset.kind,
      }));
      if (process.argv[3] === 'midnight') console.log(item.title);
      seen.add(item.title);
      if (item.kind) seen.add(item.kind);
      if (i + 1 < count) await p.keyboard.press('ArrowRight');
    }
    for (const key of [
      'rule',
      'log',
      '时钟 · 按时间筛选',
      '看懂每个关键词的计数',
      '项目通知',
      '收起或展开工具栏',
    ])
      assert.ok(seen.has(key), key);
    await p.keyboard.press('Escape');
  }
  console.log('First usable window detected after', Math.round(performance.now() - before), 'ms');
}
// 只向测试进程在隔离项目中登记的窗口发出关闭请求，避免影响用户已经打开的日志窗口。
async function close() {
  if (browser) await browser.close().catch(() => {});
  if (child && child.exitCode === null) {
    const meta = fs
      .readdirSync(path.join(profile, 'projects'))
      .map((key) => {
        const file = path.join(profile, 'projects', key, 'project.json');
        return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
      })
      .find((x) => x.pid === child.pid);
    const stop = spawnSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        'Add-Type -Name Ui -Namespace LogCatchTest -MemberDefinition \'[DllImport("user32.dll")] public static extern bool PostMessage(System.IntPtr hwnd, int message, System.IntPtr w, System.IntPtr l);\'; ' +
          '[LogCatchTest.Ui]::PostMessage(' +
          Number(meta?.window) +
          ',16,0,0)',
      ],
      { windowsHide: true },
    );
    if (stop.status) console.error(stop.stderr.toString());
    for (let i = 0; i < 100 && child.exitCode === null; i++) await sleep(50);
    if (child.exitCode === null) {
      child.kill();
      child = null;
      throw Error('Window did not close');
    }
    assert.equal(child.exitCode, 0);
  }
  p = child = browser = null;
}
// 只模拟设备枚举，日志筛选、缓存与恢复仍走实际的原生引擎。
async function mockDevice() {
  await p.evaluate(async () => {
    if (deviceRefresh) await deviceRefresh;
    api.devices = async () => ({
      devices: [{ kind: 'demo', id: 'test', label: 'Test device' }],
      errors: [],
    });
    api.processes = async () =>
      Array.from({ length: 12 }, (_, i) => ({ pid: String(1350 + i), name: 'Worker' + i }));
    await refresh(true);
    if (!document.body.classList.contains('show-device')) $('device-toggle').click();
  });
}

// 同窗导入时沿用已提交的条件。取消任务后，不能因高亮仍在就认定命中索引也已恢复。
async function checkMultiFileQuery() {
  await p.evaluate(async () => {
    const input = document.createElement('input');
    input.id = 'reopen-multiple';
    input.type = 'file';
    input.multiple = input.hidden = true;
    document.body.append(input);
    await api.preferences({ nonLogPolicy: 'include' });
    rules.push(
      ...Array.from({ length: 28 }, (_, i) => ({
        ...rules[0],
        join: 'any',
        text: 'absent-' + i,
      })),
      { ...rules[0], join: 'all', text: 'needle' },
    );
    renderRules();
    const pending = apply(true);
    // 选中原文期间仍需接收另一侧的最终命中，原选区也不能被轮询刷新破坏。
    const text = $('all-body').querySelector('.log-text').lastChild;
    getSelection().setBaseAndExtent(text, 0, text, 3);
    await pending;
  });
  await p.waitForFunction(() => !queryPending && views.hit.data?.count === 117);
  assert.equal(await p.evaluate(() => selectedLogBody() === $('all-body')), true);
  // WebView2 附加对象只接受真实磁盘文件，不能使用 Playwright 的内存文件。
  const session = await p.context().newCDPSession(p);
  const { root } = await session.send('DOM.getDocument');
  const { nodeId } = await session.send('DOM.querySelector', {
    nodeId: root.nodeId,
    selector: '#reopen-multiple',
  });
  await session.send('DOM.setFileInputFiles', { nodeId, files: [files[0], files[349]] });
  await session.detach();
  await p.evaluate(async () => {
    window.updateSearchProgress({ queryRunning: true });
    await $('search-task-cancel').onclick();
    if (views.hit.data?.count !== 0) throw Error('Expected empty hits after cancellation');
    window.manualSearch = true;
    rules[0].text = 'unsubmitted-draft';
    renderRules();
    await apply();
    const input = $('reopen-multiple');
    void window.importDroppedLogs(input.files);
    input.remove();
  });
  await chooseAppend();
  await p.waitForFunction(
    () =>
      views.all.data?.count === 700 &&
      views.hit.data?.count === 117 &&
      !views.hit.data.indexing &&
      $('all-body').querySelector('mark') &&
      $('hit-body').querySelector('.log-row'),
  );
  await p.evaluate(async () => {
    if (!dirtyRules || rules[0].text !== 'unsubmitted-draft') throw Error('Lost manual draft');
    const settings = await api.settings();
    if (settings.rules.length !== 30 || settings.rules[0].text !== 'error')
      throw Error('Wrong submitted query after importing files');
    await api.preferences({ nonLogPolicy: 'ask' });
    window.manualSearch = false;
    rules = settings.rules.slice(0, 1);
    renderRules();
    // 等待停止旧加载时又提交了新条件，停止响应迟到不能再发取消请求清空新命中。
    const stop = api.stop;
    let finish;
    api.stop = () => new Promise((resolve) => (finish = resolve));
    window.updateSearchProgress({ scanning: true });
    const cancel = $('search-task-cancel').onclick();
    api.stop = stop;
    const submit = apply(true);
    finish();
    await Promise.all([cancel, submit]);
  });
  await p.waitForFunction(() => !queryPending && views.hit.data?.count === 117);
}

async function checkImportUi() {
  await p.evaluate(() => {
    $('toolbar-open').click();
  });
  await p.waitForSelector('[data-target="open-directory"]');
  await p.keyboard.press('Escape');
  await p.evaluate(() => {
    $('toolbar-more').click();
    $('preferences-open').click();
  });
  await p.waitForSelector('#preferences-dialog[open]');
  assert.equal(await p.inputValue('#non-log-policy'), 'ask');
  assert.equal(await p.locator('#import-policy').count(), 0);
  await p.evaluate(() => $('preferences-dialog').close());
  await p.evaluate(() => {
    $('toolbar-more').click();
    $('project-cache-manager').click();
  });
  await p.waitForSelector('#project-cache-list article');
  assert.ok(
    await p.evaluate(
      () =>
        Math.abs(
          $('project-select-all').getBoundingClientRect().left -
            $('project-cache-list').querySelector('input').getBoundingClientRect().left,
        ) < 1,
    ),
  );
  await p.fill('#project-search', 'wide.log');
  await p.check('#project-select-all');
  assert.ok((await p.locator('#project-cache-list input:checked').count()) > 0);
  await p.fill('#project-search', 'does-not-exist-xyz');
  assert.equal(await p.locator('#project-cache-list input:checked').count(), 0);
  assert.equal(await p.isDisabled('#project-cache-selected'), true);
  await p.click('#project-cache-close');
  await p.click('#color');
  await p.click('.rule-color-menu button:first-child');
  await p.evaluate(async () => {
    const saved = rules;
    rules = [];
    for (let i = 0; i < 30; i++) {
      const color = randomRuleColor();
      if (rules.some((r) => r.color === color)) throw Error('duplicate random color');
      rules.push({ color });
    }
    rules = saved;
    $('favorites-toggle').click();
  });
  await p.waitForSelector('.favorite-actions button');
  // 模拟系统选完收藏文件后的返回值，点击真实确认框，检查筛选与面板状态。
  await p.fill('#favorite-search', 'hidden-before-import');
  await p.evaluate(() => {
    window.originalShare = api['favorites-share'];
    api['favorites-share'] = async () => {
      await window.askLog('favorites');
      return {
        items: [...favoriteItems, { ...favoriteItems[0], id: 'test-import', name: 'Imported' }],
        count: 1,
      };
    };
  });
  await p.click('#favorite-import');
  await p.click('.app-question [data-value="append"]');
  await p.waitForSelector('[data-favorite-id="test-import"]');
  assert.equal(await p.inputValue('#favorite-search'), '');
  assert.equal(await p.evaluate(() => $('favorites-panel').dataset.uxClosing), undefined);
  await p.evaluate(() => {
    api['favorites-share'] = window.originalShare;
  });
  const count = await p.evaluate(() => {
    rules = [
      { text: 'absent', color: '#cc2200', join: 'any' },
      { text: favoriteItems[0].rules[0].text, color: '#119922', join: 'any' },
    ];
    renderRules();
    return favoriteItems[0].rules.length;
  });
  await p.locator('.favorite-append').first().click();
  await p.waitForFunction(
    (n) => rules.length === n + 1 && !queryPending && !$('favorites-panel').hidden,
    count,
  );
  assert.equal(await p.evaluate(() => rules[1].color), '#119922');
  await p.locator('.favorite-use').first().click();
  await p.waitForFunction((n) => rules.length === n && !queryPending, count);
  assert.ok(await p.isVisible('#favorites-panel'));
  await p.click('#favorites-close');
  // 从磁盘取得真实 File，将拖放事件送入窗口，检查未知格式策略、去重与时间排序。
  const extra = path.join(root, 'early.log'),
    other = path.join(root, 'other.md');
  fs.writeFileSync(extra, '2020-01-01 10:00:01.000 ERROR earlier\n');
  fs.writeFileSync(other, 'readme contents\n');
  const session = await p.context().newCDPSession(p);
  await p.evaluate(() => {
    const input = document.createElement('input');
    input.id = 'drop-test';
    input.type = 'file';
    input.multiple = input.hidden = true;
    document.body.append(input);
  });
  const doc = await session.send('DOM.getDocument');
  const { nodeId } = await session.send('DOM.querySelector', {
    nodeId: doc.root.nodeId,
    selector: '#drop-test',
  });
  await session.send('DOM.setFileInputFiles', { nodeId, files: [extra, other] });
  await session.detach();
  for (const [policy, total] of [
    ['skip', 100001],
    ['include', 100002],
  ]) {
    await p.evaluate(async (nonLogPolicy) => {
      await api.preferences({
        nonLogPolicy: nonLogPolicy === 'skip' ? 'ask' : nonLogPolicy,
      });
      const dataTransfer = new DataTransfer();
      for (const file of $('drop-test').files) dataTransfer.items.add(file);
      $('hit-body').dispatchEvent(
        new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }),
      );
    }, policy);
    if (policy === 'skip') {
      for (const value of ['append', 'skip']) {
        await p.waitForSelector('.app-question [data-value="' + value + '"]');
        // 必须先决定项目，遍历完成后才询问文件格式。
        assert.equal(await p.evaluate(() => !!shellScan), value === 'skip');
        if (value === 'skip') assert.match(await p.innerText('#search-task-label'), /2 \/ 2/);
        if (value === 'skip') await p.click('.app-question input[type=checkbox]');
        await p.click('.app-question [data-value="' + value + '"]');
      }
      await p.waitForSelector('.import-tip:not([hidden])');
      await p.waitForFunction(async () => (await api.preferences()).nonLogPolicy === 'skip');
      await p.waitForFunction(() => views.all.data?.count === 100001 && !views.all.data.indexing);
      await p.evaluate(() => {
        void api['drop-files']([$('drop-test').files[1]]);
      });
      await chooseAppend();
      await p.waitForFunction(() =>
        /Skipped 1|跳过 1/.test(document.querySelector('.import-tip').textContent),
      );
      assert.equal(await p.evaluate(() => views.all.data.count), 100001);
    } else await chooseAppend();
    await p.waitForFunction((n) => views.all.data?.count === n && !views.all.data.indexing, total);
    assert.match(await p.evaluate(() => views.all.data.rows[0].text), /earlier/);
  }
  await p.evaluate(() => api.preferences({ nonLogPolicy: 'ask' }));
  console.log('Import preferences, project search, selection, random colors and favorites passed');
}
// 真实窗口交互验证 JSON 保真、两种换算共存、勾选和批量标注。
async function checkLogActions() {
  const file = path.join(root, 'actions.log');
  fs.writeFileSync(
    file,
    [
      '[tag] response {"id":9007199254740993123,"items":[1,"a}b",false]}',
      'stamp 1700000000123 size 1073741824',
      'warn connection',
      'warn network',
      'skip this',
      'large ' + JSON.stringify({ s: 'a'.repeat(18000), tail: true }),
    ].join('\n'),
  );
  await open([file]);
  await p.waitForFunction(() => views.all.data?.count === 6 && !views.all.data.indexing);
  const rows = p.locator('#all-body .log-row .log-text');
  await rows.first().dblclick({ position: { x: 90, y: 6 } });
  assert.equal(await p.locator('#json-viewer[open]').count(), 0);
  await rows.first().click({ button: 'right', position: { x: 90, y: 6 } });
  await p.click('#view-json');
  await p.waitForSelector('#json-viewer[open]');
  const content = await p.innerText('#json-viewer pre');
  assert.match(content, /9007199254740993123/);
  assert.equal(JSON.parse(content).items[1], 'a}b');
  await p.keyboard.press('Escape');
  await rows.last().click({ button: 'right', position: { x: 90, y: 6 } });
  await p.click('#view-json');
  await p.waitForSelector('#json-viewer[open]');
  assert.equal(JSON.parse(await p.innerText('#json-viewer pre')).tail, true);
  await p.keyboard.press('Escape');
  for (const [value, id] of [
    ['1700000000123', 'convert-time'],
    ['1073741824', 'convert-size'],
  ]) {
    await p.evaluate((value) => {
      const el = $('all-body').querySelectorAll('.log-row .log-text')[1];
      const node = el.lastChild,
        start = node.textContent.indexOf(value);
      $('all-body').focus();
      getSelection().setBaseAndExtent(node, start, node, start + value.length);
      el.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: 180,
          clientY: 185,
        }),
      );
    }, value);
    await p.click('#' + id);
    await p.waitForFunction(
      async (v) => Object.values(await api.annotations()).some((s) => s.includes(v)),
      value,
    );
  }
  const text = await p.evaluate(async () => Object.values(await api.annotations())[0]);
  assert.match(text, /UTC/);
  // 连续切换打断过渡后，浮层必须与最终窗口重合。
  await p.evaluate(async () => {
    await changeDisplay({ ...displayOptions, layout: 'split' });
    for (let i = 0; i < 3; i++) {
      $('all-switch-view').click();
      await new Promise((resolve) => setTimeout(resolve, 70));
    }
  });
  await p.waitForFunction(
    () => {
      const layer = document.querySelector('.annotation-floats[data-panel="all"]');
      const box = $('all-body').getBoundingClientRect();
      const rect = layer.getBoundingClientRect();
      return (
        !document.querySelector('.panel-swap-running') &&
        layer.childElementCount &&
        Math.abs(box.left - rect.left) < 1 &&
        Math.abs(box.top - rect.top) < 1
      );
    },
    null,
    { timeout: 4000 },
  );
  await p.evaluate(async () => changeDisplay({ ...displayOptions, layout: 'all' }));
  assert.match(text, /1024 MB · 1 GB/);
  await p.evaluate(async () => {
    for (const [name, word, description] of [
      ['desc', 'warn', 'Check transport'],
      ['none', 'skip', ''],
      ['other', 'network', 'Network issue'],
    ]) {
      await api.favorites({
        type: 'save',
        name,
        rules: [{ text: word, color: '#cd2244' }],
        description,
        mode: 'any',
      });
    }
    $('favorites-toggle').click();
  });
  await p.waitForSelector('#favorite-check-all');
  await p.check('#favorite-check-all');
  assert.equal(await p.locator('.favorite-mark-check:not(:checked)').count(), 0);
  await p.click('#favorite-mark');
  await p.waitForFunction(async () =>
    Object.values(await api.annotations()).some((s) => s.includes('Check transport')),
  );
  const notes = await p.evaluate(async () => Object.values(await api.annotations()));
  assert.equal(notes.length, 3);
  assert.ok(notes.some((s) => s.includes('Network issue') && s.includes('Check transport')));
  await p.waitForSelector('#favorite-mark-progress', { state: 'hidden' });
  // 卡片内容可勾选，编辑按钮不冒泡；无描述项也能批量删除。
  await p.uncheck('#favorite-check-all');
  const cards = p.locator('.favorite-card');
  const before = await cards.count();
  await cards.first().locator('.favorite-tags').click();
  await cards.nth(1).locator('.favorite-tags').click();
  await cards.first().locator('.favorite-actions button').last().click();
  assert.equal(await p.locator('.favorite-mark-check:checked').count(), 2);
  await p.click('#favorite-delete');
  await p.click('.question-actions button:first-child');
  await p.click('#favorite-delete');
  await p.click('.question-actions [data-value=yes]');
  await p.waitForFunction(
    async (count) => (await api.favorites({ type: 'list' })).length === count,
    before - 2,
  );
  assert.equal(await p.locator('.favorite-mark-check:checked').count(), 0);
  // 搜索后的全选仅作用于可见结果，取消确认保留勾选。
  await p.evaluate(() => {
    $('favorites-close').click();
    $('note-sidebar-toggle-all').click();
  });
  await p.waitForFunction(() => document.querySelectorAll('.note-select').length === 3);
  await p.locator('.note-select').first().check();
  assert.ok(await p.locator('#note-select-all').evaluate((b) => b.indeterminate));
  await p.fill('#note-sidebar-search', 'Network issue');
  await p.check('#note-select-all');
  const n = await p.locator('.note-select:checked').count();
  assert.ok(n > 0 && n < 3);
  await p.click('#note-delete-selected');
  await p.click('.question-actions button:first-child');
  await p.click('#note-delete-selected');
  await p.click('.question-actions [data-value=yes]');
  await p.waitForFunction(
    async (count) => Object.keys(await api.annotations()).length === count,
    3 - n,
  );
  await p.fill('#note-sidebar-search', '');
  await p.click('#note-sidebar-toggle-all');
  await p.selectOption('#query-level', 'W');
  await p.waitForFunction(async () => (await api.settings()).level === 'W');
  await p.click('.level-chip button:first-child');
  await p.waitForFunction(async () => (await api.settings()).pausedFilters?.level === 'W');
  await p.click('.level-chip button:first-child');
  await p.waitForFunction(async () => (await api.settings()).level === 'W');
  await p.evaluate(() => (window.manualSearch = true));
  await p.click('.level-chip button:last-child');
  assert.match(await p.innerText('.effective-summary'), /WARN\+/);
  await p.evaluate(() => {
    window.manualSearch = false;
    return apply(true);
  });
  assert.equal(await p.locator('.level-chip,.effective-summary').count(), 0);
  await p.evaluate(() => {
    $('keyword').value = 'warn';
    addKeyword(true);
  });
  await p.waitForFunction(() => !querySubmitting);
  await p.click('#rules .rule-text');
  await p.waitForFunction(async () => (await api.settings()).rules[0]?.disabled);
  await p.click('#rules .rule-text');
  await p.waitForFunction(async () => !(await api.settings()).rules[0]?.disabled);
  await p.click('#reset-rules');
  await p.waitForFunction(() => !querySubmitting);
  console.log('Batch annotation deletion and level filter chips passed');
  console.log('JSON, long lines, timestamp and size conversion, favorite annotation batch passed');
}
async function checkMultiSources() {
  const originals = files.slice(0, 3).map((path) => fs.readFileSync(path));
  await open(files.slice(0, 3));
  await p.waitForFunction(() => views.all.data?.count === 6 && !projectLoading);
  const names = p.locator('#all-body .file-source');
  await names.first().click({ modifiers: ['Control'] });
  await p.waitForFunction(() => !querySubmitting && displayOptions.layout === 'all');
  await names.nth(2).click();
  await p.waitForFunction(() => views.hit.data?.count === 4);
  assert.equal(await p.locator('.source-chip').count(), 2);
  assert.equal(await p.innerText('.source-or'), 'OR');
  const detach = async (selector, confirm) => {
    await p
      .locator(selector + ' .file-source')
      .first()
      .click({ button: 'right' });
    await p.click('.detach-source');
    await p.click(
      confirm
        ? '.app-question [data-value=yes]'
        : '.app-question .question-actions button:first-child',
    );
  };
  await p.locator('.source-chip').first().click({ button: 'right' });
  await p.click('.detach-source');
  await p.click('.app-question .question-actions button:first-child');
  assert.equal(await p.locator('.source-chip').count(), 2);
  await detach('#hit-body', true);
  await p.waitForFunction(
    () => views.hit.data?.count === 2 && sourceFilters.size === 1 && !projectLoading,
  );
  await detach('#hit-body', true);
  await p.waitForFunction(
    () => views.all.data?.count === 2 && sourceFilters.size === 0 && !projectLoading,
  );
  await detach('#all-body', true);
  await p.waitForFunction(() => views.all.data?.count === 0 && !projectLoading);
  for (let i = 0; i < 3; i++) assert.deepEqual(fs.readFileSync(files[i]), originals[i]);
  console.log('Multi-file OR, cancel, remove through last source and originals passed');
}
async function checkSourceAndDrag() {
  await open(files.slice(0, 3));
  await p.waitForFunction(() => views.all.data?.count === 6 && !projectLoading);
  const file = p.locator('#all-body .file-source').first();
  await file.click({ button: 'right' });
  await p.waitForSelector('.open-source-folder');
  await p.keyboard.press('Escape');
  await file.click();
  await p.waitForFunction(() => views.hit.data?.count === 2);
  assert.equal(await p.locator('.source-chip').count(), 1);
  await p.evaluate(() => {
    $('keyword').value = 'needle';
    addKeyword(true);
  });
  await p.waitForFunction(() => views.hit.data?.count === 1);
  await p.click('.source-chip button:last-child');
  await p.waitForFunction(() => views.hit.data?.count === 3);
  await p.evaluate(() => {
    $('keyword').value = 'ActivityManager';
    addKeyword(false);
  });
  await p.waitForFunction(() => !querySubmitting);
  const chips = p.locator('#rules .chip');
  await chips.first().dragTo(chips.last());
  await p.waitForFunction(async () => (await api.settings()).rules[0].text === 'ActivityManager');
  await p.evaluate(async () => {
    const original = api.devices;
    api.devices = async () => ({ devices: [], errors: [] });
    try {
      await action(() => beginCapture(null));
    } finally {
      api.devices = original;
    }
  });
  await p.waitForSelector('.import-tip:visible');
  assert.equal(await p.innerText('.import-tip'), await p.evaluate(() => L('text0333')));
  await close();
  const empty = path.join(root, 'empty-folder');
  fs.mkdirSync(empty);
  await open([empty]);
  await p.waitForSelector('.import-tip:visible');
  assert.match(await p.innerText('.import-tip'), /没有找到可读取的文件|No files found/);
  console.log('File filter, context menu, drag order and toast passed');
}
// 独立配置启动，验证字段条件经 UI、项目配置和后台索引往返后仍然一致。
async function checkDimensions() {
  await open(files.slice(0, 3));
  await p.waitForFunction(() => views.all.data?.count === 6 && !projectLoading);
  assert.equal(await p.evaluate(async () => (await api.preferences()).nonLogPolicy), 'include');
  await p.click('#field-filter');
  await p.fill('.dimension-dialog [name=from]', '10:00:00');
  await p.fill('.dimension-dialog [name=until]', '10:00:00');
  await p.click('.dimension-dialog [type=submit]');
  await p.waitForFunction(() => !queryPending && views.hit.data?.count === 6);
  await p.click('.time-chip button:first-child');
  await p.waitForFunction(() => !queryPending && views.hit.data?.count === 0);
  await close();
  await open([]);
  await p.waitForSelector('.time-chip.suspended');
  await p.click('.time-chip button:first-child');
  await p.waitForFunction(() => !queryPending && views.hit.data?.count === 6);
  await p.click('#field-filter');
  await p.fill('.dimension-dialog [name=from]', '11:00:00');
  await p.fill('.dimension-dialog [name=until]', '12:00:00');
  await p.click('.dimension-dialog [type=submit]');
  await p.waitForSelector('#hit-body .empty-switch svg');
  await p.click('#hit-body .empty-switch');
  await p.waitForFunction(() => displayOptions.layout === 'all');
  // 精简菜单后仍应保留追加条件，避免覆盖已有搜索。
  await p.locator('#all-body .log-text').first().click({ button: 'right' });
  const menu = await p.innerText('.copy-menu');
  assert.doesNotMatch(menu, /复制可见行|用选中文本搜索/);
  assert.match(menu, /追加为 AND 条件/);
  assert.match(menu, /追加为 OR 条件/);
  console.log('PASS time filters, empty switch and context menu');
}

// 拦截工具栏入口，避免测试时弹出系统选文件框或连接真实设备。
async function checkEmptyActions() {
  await open([]);
  await p.evaluate(() => {
    window.emptyClicks = [];
    for (const id of ['start', 'open-files', 'open-directory'])
      $(id).onclick = () => window.emptyClicks.push(id);
  });
  const links = p.locator('#all-body .empty-log-actions button');
  // 空态文字保持可读，彩色图标不带按钮底色或边框。
  assert.equal(await links.locator('svg').count(), 2);
  assert.equal(await p.textContent('.empty-log-actions'), '点击采集实时日志或打开本地日志');
  const positions = await links.evaluateAll((nodes) =>
    nodes.map((n) => n.getBoundingClientRect().top),
  );
  assert.equal(positions[0], positions[1]);
  const tip = p.locator('#all-body .empty small');
  const first = await tip.innerText();
  await p.waitForFunction(
    (value) => document.querySelector('#all-body .empty small')?.textContent !== value,
    first,
    { timeout: 11000 },
  );
  assert.ok(await tip.innerText());
  await links.first().click();
  for (const target of ['open-files', 'open-directory']) {
    await links.last().click();
    await p.click('.compact-menu [data-target="' + target + '"]');
  }
  assert.deepEqual(await p.evaluate(() => window.emptyClicks), [
    'start',
    'open-files',
    'open-directory',
  ]);
  console.log('PASS empty actions');
}

// 使用独立项目模拟标题栏发来的编辑请求，核对取消、保存和原生窗口重启后的名称。
async function checkTitleRename() {
  await open([]);
  const edit = async () => {
    // 只向隔离实例的非客户区发送标题栏点击，不移动系统指针。
    await p.waitForFunction(
      async () => (await api['project-caches']()).some((r) => r.current && r.window),
      null,
      { timeout: 4000 },
    );
    const hwnd = await p.evaluate(
      async () => (await api['project-caches']()).find((r) => r.current).window,
    );
    const targetX = (await p.evaluate(() => api.initialTheme.projectName)) ? 160 : 182;
    const click = spawnSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        `$h = ${hwnd}
      Add-Type -Name Caption -Namespace Test -MemberDefinition '
      [System.Runtime.InteropServices.DllImport("user32.dll")] public static extern System.IntPtr SetThreadDpiAwarenessContext(System.IntPtr c);
      [System.Runtime.InteropServices.DllImport("user32.dll")] public static extern int GetDpiForWindow(System.IntPtr h);
      [System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool ClientToScreen(System.IntPtr h, ref long point);
      [System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool PostMessage(System.IntPtr h,int msg,int w,int l);'
      [Test.Caption]::SetThreadDpiAwarenessContext([IntPtr](-4))
      [long]$point = 0
      [Test.Caption]::ClientToScreen($h,[ref]$point)
      $x = ($point -band 65535) + [int](${targetX} * [Test.Caption]::GetDpiForWindow($h) / 96)
      [Test.Caption]::PostMessage($h,161,2,($x -band 65535))`,
      ],
      { windowsHide: true },
    );
    assert.equal(click.stderr.length, 0, click.stderr.toString());
    assert.equal(click.status, 0, click.stderr.toString());
    await p.waitForSelector('#current-project-name', { timeout: 3000 });
  };
  await edit();
  await p.fill('#current-project-name', '    ');
  assert.ok(await p.isDisabled('.project-name-dialog [type=submit]'));
  await p.keyboard.press('Escape');
  await p.waitForSelector('.project-name-dialog', { state: 'detached' });
  await edit();
  await p.fill('#current-project-name', '  设备调试 A  ');
  await p.keyboard.press('Enter');
  await p.waitForSelector('.project-name-dialog', { state: 'detached', timeout: 3000 });
  assert.equal(
    await p.evaluate(async () => (await api['project-caches']()).find((r) => r.current).name),
    '设备调试 A',
  );
  await close();
  await open([]);
  assert.equal(await p.evaluate(() => api.initialTheme.projectName), '设备调试 A');
  await edit();
  assert.equal(await p.inputValue('#current-project-name'), '设备调试 A');
  await p.keyboard.press('Escape');
  console.log('PASS title rename');
}

// 测量设备区域显隐以及窗口缩放时工具栏的实际占位。
async function checkToolbarWidth() {
  await open(files.slice(0, 1));
  await p.waitForSelector('body.file-mode');
  for (const width of [1480, 1050, 1150, 1250, 1320, 1920]) {
    await p.setViewportSize({ width, height: 740 });
    for (const show of [false, true]) {
      await p.evaluate((show) => {
        if (document.body.classList.contains('show-device') !== show) $('device-toggle').click();
      }, show);
      await p.waitForFunction(() => !deviceMotion);
      const dims = await p.evaluate(async () => {
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const box = (sel) => document.querySelector(sel).getBoundingClientRect();
        return [
          innerWidth,
          box('#device-toggle').left,
          innerWidth - box('#toolbar-more').right,
          ...[
            '.top-controls',
            '.connection',
            '.search-capsule',
            '#keyword',
            '.logic-capsule',
            '.search-execute',
            '.inline-app-actions',
          ].map((sel) => box(sel).width),
        ];
      });
      console.log(show, dims.join(' '));
      assert.ok(Math.abs(dims[1] - dims[2]) <= 1);
      assert.ok(dims[5] >= 270);
      assert.ok(dims[6] >= 149);
      if (!show) assert.equal(await p.locator('.responsive-menu-setting:not([hidden])').count(), 0);
    }
  }
  // 保持设备区展开，来回跨过媒体查询和按钮收纳临界点。
  for (const width of [1302, 1301, 1201, 1200, 1151, 1150, 1034, 1151, 1201, 1303, 1480]) {
    await p.setViewportSize({ width, height: 740 });
    const [left, right, size] = await p.evaluate(async () => {
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return [
        $('device-toggle').getBoundingClientRect().left,
        innerWidth - $('toolbar-more').getBoundingClientRect().right,
        document.querySelector('.search-capsule').offsetWidth,
      ];
    });
    assert.ok(Math.abs(left - right) <= 1 && size >= 270, [width, left, right, size].join(' '));
  }
  console.log('PASS adaptive toolbar');
}

// 验证双面板查找栏在单窗、分屏及极窄窗口下的可用宽度。
async function checkHeaderFind() {
  await open(files.slice(0, 3));
  await p.waitForFunction(() => views.all.data?.count === 6);
  for (const name of ['all', 'hit']) {
    await p.evaluate((name) => {
      applyDisplay({ ...displayOptions, layout: name });
      $(name + '-find-toggle').click();
    }, name);
    await p.waitForSelector('#' + name + '-find-query');
    await p.waitForFunction((name) => !$(name + '-find').getAnimations().length, name);
    for (const width of [1400, 1050, 820, 720, 510, 360, 240]) {
      const dims = await p.evaluate(
        async ({ name, width }) => {
          const panel = $(name + '-panel');
          panel.style.width = width + 'px';
          await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
          const head = panel.querySelector('.panel-head');
          const info = (n) => {
            const r = n.getBoundingClientRect();
            return [
              n.id || n.className || n.tagName,
              Math.round(r.left - head.getBoundingClientRect().left),
              Math.round(r.width),
              Math.round(r.top + r.height / 2 - head.getBoundingClientRect().top),
            ];
          };
          return [
            head.offsetHeight,
            head.scrollWidth - head.clientWidth,
            ...[
              $(name + '-last'),
              $(name + '-find-query'),
              $(name + '-find-prev'),
              $(name + '-find-count'),
              head.querySelector('.note-sidebar-switch'),
            ].map(info),
          ];
        },
        { name, width },
      );
      console.log(width, JSON.stringify(dims));
      assert.ok(dims[1] <= 1);
      if (width >= 1050) {
        assert.equal(dims[2][3], dims[3][3]);
        assert.equal(dims[3][3], dims[4][3]);
        assert.equal(dims[4][3], dims[6][3]);
        assert.ok(Math.abs(dims[3][1] - dims[2][1] - dims[2][2] - 8) <= 1);
      }
      if (width >= 510) assert.ok(dims[3][2] >= 90);
    }
    await p.evaluate((name) => $(name + '-panel').style.removeProperty('width'), name);
    if (name === 'all') {
      await p.waitForFunction(() => document.querySelectorAll('#all-body .log-row').length === 6);
      await p.fill('#all-find-query', 'needle');
      await p.press('#all-find-query', 'Enter');
      await p.waitForSelector('#all-body .find-current', { timeout: 4000 });
    }
    await p.press('#' + name + '-find-query', 'Escape');
    await p.waitForSelector('#' + name + '-find', { state: 'hidden' });
  }
}

// 每次追加都必须明确选择，不能保存下一次的项目处理方式。
async function chooseAppend() {
  const dialog = p.locator('[data-kind="importPolicy"]');
  await dialog.waitFor();
  assert.equal(await dialog.locator('input').count(), 0);
  await dialog.locator('[data-value="append"]').click();
}
// 通过 WebView 的文件投放入口追加真实磁盘文件。
async function appendBatch(batch) {
  await p.evaluate(async () => {
    await api.preferences({ nonLogPolicy: 'include' });
    const input = document.createElement('input');
    input.id = 'drop-test';
    input.type = 'file';
    input.multiple = input.hidden = true;
    document.body.append(input);
  });
  const session = await p.context().newCDPSession(p);
  const doc = await session.send('DOM.getDocument');
  const { nodeId } = await session.send('DOM.querySelector', {
    nodeId: doc.root.nodeId,
    selector: '#drop-test',
  });
  await session.send('DOM.setFileInputFiles', { nodeId, files: batch });
  await session.detach();
  await p.evaluate(() => {
    const dataTransfer = new DataTransfer();
    for (const file of $('drop-test').files) dataTransfer.items.add(file);
    $('hit-body').dispatchEvent(
      new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }),
    );
  });
}

// 压缩包经过正常启动路径导入，检查嵌套来源和原始包关联。
async function checkArchive() {
  const pack = (name, ...inputs) => {
    const result = spawnSync('tar.exe', ['-acf', name, ...inputs], { cwd: root });
    assert.equal(result.status, 0, result.stderr.toString());
    return path.join(root, name);
  };
  pack('inner.zip', path.basename(files[0]));
  pack('inner.tar.gz', path.basename(files[1]));
  fs.writeFileSync(
    path.join(root, 'stream.log.gz'),
    require('node:zlib').gzipSync(fs.readFileSync(files[2])),
  );
  const file = pack('outer.zip', 'inner.zip', 'inner.tar.gz', 'stream.log.gz');
  await open([file]);
  await p.waitForFunction(() => views.all.data?.count === 6, null, { timeout: 7000 });
  const source = await p.evaluate(() => views.all.data.rows[0].file);
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(path.dirname(source), '../origin.json'))).path,
    file,
  );
  assert.equal(
    await p.evaluate((src) => sourceMenuItems(src)[0].textContent, source),
    '打开原压缩包',
  );
  await p.click('#import-summary', { timeout: 3000 });
  await p.waitForSelector('#import-report[open]', { timeout: 3000 });
  assert.equal(await p.locator('.report-row').count(), 3);
  assert.match(await p.innerText('#import-report p'), /本次扫描 3 项.*包内文件 3/);
  assert.match(await p.innerText('.report-list'), /outer.zip › inner.zip › 0样本.log/);
  await p.fill('#import-report input', 'stream.log');
  assert.equal(await p.locator('.report-row').count(), 1);
  assert.match(await p.innerText('.report-list'), /2 行/);
  await p.click('.report-row input');
  await p.click('#report-save');
  await p.waitForFunction(() => views.all.data?.count === 4 && !projectLoading);
  await appendBatch([file]);
  await chooseAppend();
  await p.waitForFunction(() => views.all.data?.count === 6 && !projectLoading);
  await p.click('#import-summary');
  assert.equal(await p.locator('.report-row input:checked').count(), 3);
  assert.equal(await p.locator('.report-row').count(), 3);
  await p.click('#import-report .report-head button');
  await p.click('#all-export-all');
  await p.waitForSelector('#export-settings[open]', { timeout: 3000 });
  await p.keyboard.press('Escape');
  await p.evaluate(() => api.clear({ confirmed: true }));
  assert.ok(fs.existsSync(file) && !fs.existsSync(source));
  console.log('PASS archive and export');
}

// 合并验证正常、跳过与失败三类来源。
async function checkFolderReport() {
  const folder = path.join(root, 'shell-test');
  fs.mkdirSync(path.join(folder, 'child'), { recursive: true });
  fs.writeFileSync(path.join(folder, 'child', 'nested.log'), 'log line\n');
  fs.writeFileSync(path.join(folder, 'readme.md'), 'not a log\n');
  // 使用扩展路径创建真实的 Windows 保留文件名，常规路径无法打开它。
  fs.writeFileSync(path.toNamespacedPath(path.join(folder, 'NUL')), 'bad');
  await open([folder]);
  // 外部打开等待格式确认时，保留加载提示和已检查文件数。
  await p.waitForSelector('.app-question [data-value="include"]');
  assert.ok(!(await p.evaluate(() => views.all.data?.count)));
  assert.ok(await p.isVisible('#all-body .is-loading'));
  assert.match(await p.innerText('#search-task-label'), /3 \/ 3/);
  await p.click('.app-question [data-value="skip"]');
  await p.waitForSelector('.app-question[data-kind="import-failures"]');
  assert.ok((await p.innerText('.app-question p')).includes(path.join(folder, 'NUL')));
  await p.click('.app-question button');
  await p.waitForFunction(() => views.all.data?.count === 1);
  await p.click('#import-summary');
  await p.waitForSelector('#import-report');
  assert.match(await p.innerText('.report-list'), /NUL/);
  await p.locator('.report-tabs button').nth(1).click();
  assert.match(await p.innerText('.report-list'), /readme.md/);
  await p.locator('.report-tabs button').first().click();
  assert.match(await p.innerText('.report-list'), /nested.log/);
}
// 坏包前后的日志都必须保留。重新打开时只回收未被项目引用的目录。
async function checkArchiveRecovery() {
  await open([]);
  await p.evaluate(() => api.preferences({ nonLogPolicy: 'skip' }));
  fs.writeFileSync(path.join(root, 'bad.zip'), 'not a zip');
  fs.writeFileSync(path.join(root, 'skip.bin'), Buffer.alloc(100));
  const args = [
    '-acf',
    'mixed.zip',
    path.basename(files[0]),
    'bad.zip',
    'skip.bin',
    path.basename(files[1]),
  ];
  assert.equal(spawnSync('tar.exe', args, { cwd: root }).status, 0);
  await close();
  const zip = path.join(root, 'mixed.zip');
  await open([zip]);
  await p.waitForSelector('.app-question[data-kind="import-failures"]');
  assert.match(await p.innerText('.app-question p'), /mixed.zip › bad.zip.*损坏/);
  await p.click('.app-question button');
  await p.waitForFunction(() => views.all.data?.count === 4);
  const source = await p.evaluate(() => views.all.data.rows[0].file);
  const cache = path.resolve(source, '../..');
  assert.ok(!fs.readdirSync(cache, { recursive: true }).some((f) => /skip.bin|bad.zip/.test(f)));
  assert.ok(
    await p.evaluate(async () =>
      (await api['project-caches']()).some((r) => r.current && r.archiveBytes > 0),
    ),
  );
  const orphan = path.join(path.dirname(cache), 'archive-' + require('node:crypto').randomUUID());
  fs.mkdirSync(orphan);
  fs.copyFileSync(path.join(cache, 'origin.json'), path.join(orphan, 'origin.json'));
  await close();
  await open([]);
  await p.waitForFunction(() => views.all.data?.count === 4);
  assert.ok(!fs.existsSync(orphan) && fs.existsSync(source));
  await p.evaluate(() => api.clear({ confirmed: true }));
  assert.ok(!fs.existsSync(cache) && fs.existsSync(zip));
  console.log('PASS partial archive, skip, cache size, recovery, clear');
}
// 同名普通 gzip、不同目录的日志和后出现的字典不能互相干扰。
async function checkLocalHiLog(mode) {
  fs.mkdirSync(profile, { recursive: true });
  const tool = path.join(root, 'hilogtool.exe');
  fs.copyFileSync(path.resolve(__dirname, '../build/release/devices-test.exe'), tool);
  fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ hilogTool: tool }));
  const dir = path.join(root, 'mixed');
  fs.mkdirSync(dir);
  const gzip = require('node:zlib').gzipSync;
  const encoded = 'hilog.001.20260101-120000.gz',
    dict = 'hilog_dict.20260101.zip';
  fs.writeFileSync(path.join(dir, encoded), gzip(Buffer.from([1, 0, 3, 4, 0, 6])));
  fs.writeFileSync(path.join(dir, 'hilog.002.20260101-120000.gz'), gzip('plain text\n'));
  fs.writeFileSync(path.join(dir, 'ordinary.log'), 'ordinary\n');
  function pack(file, ...entries) {
    assert.equal(spawnSync('tar.exe', ['-acf', file, ...entries], { cwd: dir }).status, 0);
  }
  pack(dict, 'ordinary.log');
  pack('normal.zip', 'ordinary.log');
  const entries = [encoded, 'ordinary.log', 'normal.zip', 'hilog.002.20260101-120000.gz', dict];
  let args = entries.map((n) => path.join(dir, n));
  if (mode === 'local-folder') args = [dir];
  if (mode === 'local-zip') {
    fs.mkdirSync(path.join(dir, 'other'));
    fs.writeFileSync(path.join(dir, 'other', encoded), gzip('unrelated\n'));
    const file = path.join(root, 'outer.zip');
    const harmony = path.join(dir, 'harmony');
    fs.mkdirSync(harmony);
    for (const entry of entries) fs.copyFileSync(path.join(dir, entry), path.join(harmony, entry));
    // 多层压缩包内的普通文本目录与 HiLog 目录并列，覆盖同名文件和跨页清单。
    fs.mkdirSync(path.join(dir, 'plain'));
    for (let i = 0; i < 120; i++)
      fs.writeFileSync(path.join(dir, 'plain', i + '.txt'), 'sibling' + i + '\n');
    pack('inner.zip', 'harmony', 'other', 'plain');
    pack('level.zip', 'inner.zip');
    pack('nested.zip', 'level.zip');
    pack(file, 'nested.zip');
    args = [file];
  }
  await open(args);
  await p.waitForFunction(
    () => views.all.data?.rows.some((r) => r.text.includes('decoded')),
    null,
    { timeout: 5000 },
  );
  const rows = await p.evaluate(() => views.all.data.rows.map((r) => r.text));
  assert.equal(rows.filter((s) => s.includes('ordinary')).length, 2);
  assert.ok(rows.includes('plain text'));
  if (mode === 'local-zip') {
    assert.ok(rows.includes('unrelated'));
    assert.equal(rows.filter((r) => r.startsWith('sibling')).length, 120);
  }
  console.log('PASS', mode);
}
async function run() {
  // 验证新增偏好、文件范围过滤和手动收藏的保存路径。
  if (process.argv[3] === 'library') {
    await open(files.slice(0, 3));
    p.setDefaultTimeout(5000);
    await p.waitForFunction(() => views.all.data?.count === 6 && !projectLoading);
    await p.evaluate(() => $('preferences-open').click());
    await p.waitForSelector('#pref-tab-general[aria-selected=true]');
    await p.press('#pref-tab-general', 'ArrowDown');
    await p.waitForSelector('#rolling');
    await p.click('#pref-tab-files');
    // 验证路径与普通控件的选择行为。
    await p.evaluate(() => {
      for (const node of document.querySelectorAll(
        '#preferences-dialog :is(input,select,label,button,small,h3)',
      )) {
        const path = node.matches('input[type=text]');
        if (getComputedStyle(node).userSelect !== (path ? 'text' : 'none'))
          throw Error('Unexpected selection style ' + node.outerHTML.slice(0, 90));
      }
    });
    await p.fill('#cache-location', 'C:/logs');
    await p.press('#cache-location', 'Control+a');
    assert.equal(
      await p.evaluate(() => $('cache-location').selectionEnd - $('cache-location').selectionStart),
      7,
    );
    await p.evaluate(() => {
      $('cache-location').value = $('cache-location').defaultValue;
    });
    await p.click('#pref-tab-capture');
    assert.equal(await p.inputValue('#capture-keep'), '3');
    assert.equal(await p.inputValue('#ask-capture'), 'ask');
    // 在其他分区保存时，无效的采集参数应自动返回并定位到出错项。
    await p.fill('#capture-hours', '0');
    await p.click('#pref-tab-general');
    await p.click('#preferences-save');
    await p.waitForSelector('#pref-tab-capture[aria-selected=true]');
    assert.ok(await p.isVisible('#capture-hours'));
    await p.fill('#capture-hours', '2');
    await p.selectOption('#ask-capture', 'start');
    await p.selectOption('#rolling', 'rolling');
    assert.ok(await p.isVisible('#capture-keep'));
    assert.ok(await p.isHidden('#capture-hours'));
    await p.click('#preferences-save');
    await p.waitForFunction(() => !$('preferences-dialog').open);
    assert.ok(await p.evaluate(async () => (await api['capture-limits']()).rolling));
    await p.click('#import-summary');
    // 先验证联想和历史，再切换正则和范围，确认选项按钮不受弹层影响。
    await p.fill('.file-filter input', '1');
    await p.waitForSelector('.file-recent button');
    await p.keyboard.press('Enter');
    await p.fill('.file-filter input', '');
    assert.equal(await p.locator('.file-recent button').first().textContent(), '1');
    await p.locator('.file-recent button').last().click();
    await p.fill('.file-filter input', '^1');
    assert.ok(
      await p.evaluate(() => {
        const field = document.querySelector('.file-search-field');
        return (
          field.contains(document.activeElement) && field.querySelectorAll('button').length === 3
        );
      }),
    );
    await p.click('.file-filter button:nth-of-type(2)');
    assert.equal(await p.locator('.report-row[data-index]').count(), 1);
    await p.selectOption('.file-filter select', { index: 1 });
    assert.equal(await p.locator('.report-row[data-index]').count(), 0);
    await p.click('.report-head button');
    await p.evaluate(() => $('favorites-toggle').click());
    await p.click('#favorite-new');
    assert.equal(await p.inputValue('#favorite-editor select[name=groupChoice]'), 'new');
    await p.fill('#favorite-editor [name=group]', 'HTTP');
    await p.fill('.draft-list input[type=text]', 'network');
    await p.click('.draft-add');
    await p.fill('.draft-list > div:last-child input[type=text]', 'failed');
    await p.selectOption('.draft-list > div:last-child select', 'all');
    await p.click('.draft-list > div:last-child button:first-of-type');
    await p.click('#favorite-editor .primary');
    await p.click('.favorite-actions button:nth-child(3)');
    assert.equal(await p.inputValue('#favorite-editor select[name=groupChoice]'), '+HTTP');
    assert.ok(await p.isHidden('#favorite-editor [name=group]'));
    assert.equal(await p.inputValue('.draft-list > div:last-child select'), 'all');
    assert.equal(
      await p.getAttribute('.draft-list > div:last-child button:first-of-type', 'aria-pressed'),
      'true',
    );
    await p.fill('.draft-list > div:first-child input[type=text]', 'timeout');
    await p.click('#favorite-editor .primary');
    await p.waitForFunction(() =>
      document.querySelector('.favorite-tags').textContent.includes('timeout'),
    );
    assert.equal(
      await p.evaluate(async () => (await api.favorites({ type: 'list' }))[0].group),
      'HTTP',
    );
    await p.evaluate(() => {
      $('keyword').value = 'prefill';
      $('favorite-save').click();
    });
    assert.equal(await p.inputValue('.draft-list input[type=text]'), 'prefill');
    assert.equal(await p.evaluate(() => localStorage.getItem('captureSearch')), 'start');
    await p.click('.draft-cancel');
    await p.evaluate(async (dir) => {
      $('favorites-close').click();
      await window.showLogTip('Export completed', dir);
      $('project-notices').click();
    }, root);
    await p.waitForSelector('.notice-history article .export-link');
    assert.equal(await p.evaluate(() => getComputedStyle($('project-notices')).userSelect), 'none');
    await p.evaluate(() => document.querySelector('.notice-center').close());
    await p.evaluate(() => $('favorites-toggle').click());
    await p.click('#favorite-create-group');
    await p.fill('#favorite-group-dialog input', 'Other');
    await p.click('#favorite-group-dialog .primary');
    await p.waitForFunction(() => $('favorite-group').value === '+Other');
    await p.click('#favorite-group');
    await p.click('#favorite-group-menu .group-name[value="+HTTP"]');
    await p.selectOption('.favorite-move', '+Other');
    await p.waitForFunction(() => !document.querySelector('.favorite-card'));
    await p.click('#favorite-group');
    await p.click('#favorite-group-menu .group-name[value="+Other"]');
    await p.waitForSelector('.favorite-card');
    assert.equal(await p.inputValue('.favorite-move'), '+Other');
    // 删除分组不能删除该组的条件。
    await p.click('#favorite-group');
    await p.click('#favorite-group-menu .group-name[value=""]');
    await p.click('#favorite-group');
    assert.equal(await p.locator('#favorite-group-menu .group-rename').count(), 2);
    await p.click('#favorite-group-menu [value="+Other"] ~ .group-rename');
    assert.equal(await p.inputValue('#favorite-group-dialog input'), 'Other');
    await p.fill('#favorite-group-dialog input', 'Network');
    await p.click('#favorite-group-dialog .primary');
    await p.waitForFunction(() => document.querySelector('.favorite-move')?.value === '+Network');
    assert.equal(await p.evaluate(() => $('favorite-group').value), '');
    await p.click('#favorite-group');
    await p.click('#favorite-group-menu [value="+Network"]');
    assert.equal(await p.inputValue('.favorite-move'), '+Network');
    await p.click('#favorite-group');
    await p.click('#favorite-group-menu [value="+Network"] ~ .group-delete');
    await p.click('#favorite-group-dialog .danger');
    await p.waitForFunction(() => $('favorite-group').value === '-');
    await p.waitForSelector('.favorite-card');
    assert.equal(
      await p.evaluate(async () => (await api.favorites({ type: 'list' }))[0].group),
      '',
    );
    for (const theme of ['midnight', 'dark']) {
      await p.selectOption('#theme-preset', theme, { force: true });
      await p.waitForFunction((t) => document.body.dataset.theme === t, theme);
      await p.waitForSelector('#favorite-group');
      await p.evaluate(() => {
        const c = getComputedStyle($('favorite-group'));
        if (c.color === c.backgroundColor || c.backgroundColor === 'rgb(255, 255, 255)')
          throw Error('Unreadable group');
      });
    }
    await p.click('#favorites-close');
    await p.waitForSelector('#favorites-panel', { state: 'hidden' });
    await p.evaluate(() => $('favorites-toggle').click());
    await p.click('#favorite-group');
    await p.keyboard.press('Escape');
    assert.ok(await p.isVisible('#favorites-panel'));
    await p.click('#favorite-group');
    await p.keyboard.press('Home');
    await p.keyboard.press('ArrowDown');
    await p.keyboard.press('ArrowDown');
    await p.keyboard.press('Enter');
    await p.waitForFunction(
      () =>
        $('favorite-group').value === '+HTTP' &&
        !$('favorites-panel').hidden &&
        !$('favorites-panel').dataset.uxClosing,
    );
    console.log('PASS library');
    return;
  }
  // 空命中单窗应展示新数据源，取消打开和分屏不应被自动切换。
  // Exercise both native clear paths and the same successful import callback used by file pickers.
  // Verify the portable app can show both agreements and complete bundled notices offline.
  if (process.argv[3] === 'legal') {
    await open([]);
    p.setDefaultTimeout(6000);
    for (const lang of ['zh-CN', 'en']) {
      if (lang === 'en') {
        await p.evaluate(() => api.preferences({ language: 'en' }));
        await p.waitForFunction(() => document.documentElement.lang === 'en' && window.logcatch && document.getElementById('about-toggle'));
      }
      await p.evaluate(() => document.getElementById('about-toggle').click());
      for (const [section, id] of [['agreement', 'agreement-text'], ['licenses', 'license-text']]) {
        await p.click('#' + section + ' summary');
        await p.waitForFunction(key => document.getElementById(key).dataset.loaded === 'true', id);
        const content = await p.textContent('#' + id);
        const sources = section === 'agreement'
          ? [lang === 'en' ? 'INSTALLER-AGREEMENT.en.txt' : 'INSTALLER-AGREEMENT.txt']
          : ['LICENSE', 'NOTICE', 'third_party/RE2-LICENSE.txt', 'third_party/WebView2-LICENSE.txt',
            'third_party/WebView2-NOTICE.txt', 'third_party/nlohmann/LICENSE.MIT',
            'third_party/unrar/license.txt', 'third_party/NSIS-COPYING.txt'];
        for (const source of sources)
          assert.ok(content.includes(fs.readFileSync(path.resolve(__dirname, '..', source), 'utf8').replace(/^\uFEFF/, '')), source);
        await p.click('#' + section + ' summary');
      }
      console.log('PASS offline notices', lang);
    }
    return;
  }
  if (process.argv[3] === 'project-layout') {
    await open([]);
    p.setDefaultTimeout(5000);
    for (const layout of ['hit', 'split', 'stacked']) {
      const expected = layout === 'hit' ? 'all' : layout;
      await p.evaluate(async layout => {
        applyDisplay({ ...displayOptions, layout });
        views.hit.data = { ...views.hit.data, count: 5 };
        await showOpenedLogs(null);
        if (displayOptions.layout !== layout) throw Error('Cancelled open changed layout');
      }, layout);
      await appendBatch([files[0]]);
      await p.waitForFunction(() => views.all.data?.count === 2);
      assert.equal(await p.evaluate(() => displayOptions.layout), expected);
      await p.evaluate(async layout => {
        applyDisplay({ ...displayOptions, layout });
        await api.clear({ confirmed: true });
      }, layout);
      await p.waitForFunction(() => views.all.data?.count === 0);
      assert.equal(await p.evaluate(() => displayOptions.layout), expected);
      await appendBatch([files[0]]);
      await p.waitForFunction(() => views.all.data?.count === 2);
      await p.evaluate(async layout => {
        applyDisplay({ ...displayOptions, layout });
        const current = (await api['project-caches']()).find(row => row.current);
        await api['project-cache-clear']({ ids: [current.id], confirmed: true });
      }, layout);
      await p.waitForFunction(() => views.all.data?.count === 0);
      assert.equal(await p.evaluate(() => displayOptions.layout), expected);
    }
    console.log('PASS project-layout');
    return;
  }
  if (['empty-hit-file', 'empty-hit-capture'].includes(process.argv[3])) {
    await open([]);
    await p.waitForFunction(() => views.all.data?.count === 0);
    await p.evaluate(async () => {
      applyDisplay({ ...displayOptions, layout: 'split' });
      revealSourceIfHitsEmpty();
      if (displayOptions.layout !== 'split') throw Error('Split layout changed');
      applyDisplay({ ...displayOptions, layout: 'hit' });
      await showOpenedLogs(null);
      if (displayOptions.layout !== 'hit') throw Error('Cancelled open changed layout');
    });
    if (process.argv[3] === 'empty-hit-file') {
      await appendBatch([files[0]]);
    } else {
      await p.evaluate(() => $('demo').click());
    }
    await p.waitForFunction(() => displayOptions.layout === 'all' && views.all.data?.count > 0);
    console.log('PASS', process.argv[3]);
    return;
  }
  // 长按只切换锁定，不得在松手时再切换一次工具栏。
  if (process.argv[3] === 'immersive-pin') {
    await open(files.slice(0, 150));
    await p.waitForFunction(() => views.all.data?.count === 300);
    const button = p.locator('#reading-focus');
    const hold = async (pinned, expanded) => {
      await button.click({ delay: 700 });
      assert.equal(await button.getAttribute('aria-pressed'), String(pinned));
      assert.equal(await button.getAttribute('aria-expanded'), String(expanded));
    };
    await hold(true, true);
    await p.mouse.move(380, 300);
    await p.mouse.wheel(0, 1200);
    await p.waitForTimeout(400);
    assert.equal(await button.getAttribute('aria-expanded'), 'true');
    await hold(false, true);
    await button.click();
    await hold(true, false);
    await p.mouse.move(340, 2);
    await p.keyboard.press('Escape');
    await p.keyboard.press('Control+Shift+h');
    await button.click();
    assert.equal(await button.getAttribute('aria-expanded'), 'false');
    await hold(false, false);
    await button.click();
    assert.equal(await button.getAttribute('aria-expanded'), 'true');
    console.log('PASS immersive pin');
    return;
  }
  // 验证长行的原生滚动条确实可拖动，且沉浸时靠近底边不会退出。
  if (process.argv[3] === 'immersive-scrollbar') {
    fs.writeFileSync(files[0], ('trace '.repeat(680) + '\n').repeat(120));
    await open([files[0]]);
    await p.waitForFunction(() => views.all.data?.count === 120);
    await p.evaluate(() => applyDisplay({ ...displayOptions, wrap: false }));
    await p.waitForFunction(() => $('all-body').scrollWidth > $('all-body').clientWidth);
    await p.waitForSelector('#all-panel .log-horizontal-rail:visible');
    const [x, y] = await p.evaluate(() => {
      const log = $('all-body');
      // 滚动轨道沿用容器的箭头，正文仍提供文本选择光标。
      if (
        getComputedStyle(log).cursor !== 'default' ||
        getComputedStyle(log, '::-webkit-scrollbar-thumb').cursor !== 'default' ||
        getComputedStyle(log.querySelector('.log-text')).cursor !== 'text'
      )
        throw Error('Unexpected cursor on log scrollbar or text');
      const box = $('all-panel').querySelector('.log-horizontal-rail').getBoundingClientRect();
      const status = document.querySelector('.statusbar');
      if (log.getBoundingClientRect().bottom < status.getBoundingClientRect().bottom - 2)
        throw Error('No log content behind status bar');
      if (box.bottom > status.getBoundingClientRect().top + 1)
        throw Error('Scrollbar covered by status bar');
      return [box.left + 44, box.bottom - 6];
    });
    await p.mouse.move(x, y);
    await p.mouse.down();
    await p.mouse.move(x + 250, y, { steps: 12 });
    await p.mouse.up();
    await p.waitForFunction(() => $('all-body').scrollLeft > 0);
    await p.click('#reading-focus');
    await p.mouse.move(300, await p.evaluate(() => innerHeight - 3));
    await p.waitForTimeout(350);
    assert.equal(await p.isVisible('#all-panel .log-horizontal-rail'), false);
    assert.ok(await p.evaluate(() => $('all-body').offsetWidth > $('all-body').clientWidth));
    assert.equal(await p.locator('[data-kind="immersive-intro"]').count(), 0);
    await p.evaluate(() => ($('all-body').scrollLeft = 160));
    await p.click('#reading-focus');
    await p.waitForFunction(() => getComputedStyle($('all-body')).scrollbarWidth === 'auto');
    await p.waitForFunction(
      () => Math.abs($('all-panel').querySelector('.log-horizontal-rail').scrollLeft - 160) < 1,
    );
    assert.ok(await p.evaluate(() => $('all-body').scrollLeft > 0));
    console.log('PASS immersive scrollbar');
    return;
  }
  // 验证合成滚动、边缘恢复以及禁用后的状态清理。
  if (process.argv[3] === 'immersive') {
    await open(files.slice(0, 150));
    await p.waitForFunction(() => views.all.data?.count === 300);
    const setMode = async (mode, glass = 'on') => {
      await p.evaluate(() => $('preferences-open').click());
      await p.waitForSelector('#preferences-dialog[open]');
      await p.selectOption('#immersive-mode', mode);
      await p.selectOption('#log-glass', glass);
      await p.click('#preferences-save');
      await p.waitForSelector('#preferences-dialog[open]', { state: 'detached' });
    };
    // 新用户无需先打开偏好设置即可触发自动收起。
    await p.waitForFunction(() => $('all-body').clientHeight > innerHeight - 5);
    await p.evaluate(() => ($('all-body').scrollTop = 1200));
    await p.waitForTimeout(300);
    const away = 'body.immersive-away';
    assert.equal(await p.locator(away).count(), 0);
    await p.mouse.move(360, 300);
    await p.mouse.wheel(0, 1100);
    await p.waitForSelector(away);
    const intro = p.locator('dialog[data-kind="immersive-intro"]');
    await intro.locator('button').click();
    await intro.waitFor({ state: 'detached' });
    const position = () =>
      p.evaluate(() => {
        const log = $('all-body');
        return log.scrollTop - parseFloat(getComputedStyle(log).paddingTop);
      });
    const pos = await position();
    await p.mouse.move(360, 4);
    await p.waitForSelector(away, { state: 'detached' });
    assert.ok(Math.abs((await position()) - pos) < 1);
    await p.mouse.move(360, 300);
    await p.mouse.wheel(0, -1100);
    await p.waitForSelector(away);
    assert.equal(await intro.count(), 0);
    // 首末行不应再为已隐藏的上下栏留白。
    await p.waitForTimeout(350);
    await p.evaluate(() => {
      $('all-body').scrollTop = 0;
    });
    await p.waitForFunction(() => $('all-body').querySelector('.log-row')?.offsetTop < 2);
    await p.evaluate(() => {
      const log = $('all-body');
      log.scrollTop = log.scrollHeight;
    });
    // 虚拟切片用实测行高替换占位后，继续滚到实际末端。
    await p.waitForFunction(() => {
      const data = views.all.data;
      return data.start + data.rows.length === data.count;
    });
    await p.mouse.wheel(0, 260);
    await p.waitForFunction(() => {
      const log = $('all-body');
      const last =
        log.querySelector('.log-row:last-of-type') || [...log.querySelectorAll('.log-row')].at(-1);
      return (
        last &&
        Math.abs(last.getBoundingClientRect().bottom - log.getBoundingClientRect().bottom) < 2
      );
    });
    await p.keyboard.press('Escape');
    await p.waitForSelector(away, { state: 'detached' });
    await setMode('off');
    await p.mouse.wheel(0, 1100);
    await p.waitForTimeout(300);
    assert.equal(await p.locator(away).count(), 0);
    assert.match(
      await p.evaluate(
        () => getComputedStyle(document.querySelector('main'), '::before').backdropFilter,
      ),
      /blur/,
    );
    // 手动收起不依赖自动开关，关闭毛玻璃也不影响按钮与快捷键。
    await setMode('off', 'off');
    assert.equal(
      await p.evaluate(() => getComputedStyle(document.querySelector('.statusbar')).backdropFilter),
      'none',
    );
    await p.click('#reading-focus');
    await p.waitForSelector(away);
    await p.click('#reading-focus');
    await p.waitForSelector(away, { state: 'detached' });
    await p.keyboard.press('Control+Shift+h');
    await p.waitForSelector(away);
    await p.keyboard.press('Control+Shift+h');
    await p.waitForSelector(away, { state: 'detached' });
    await setMode('on', 'on');
    assert.match(
      await p.evaluate(() => getComputedStyle(document.querySelector('.statusbar')).backdropFilter),
      /blur/,
    );
    console.log('PASS immersive');
    return;
  }
  // 隔离目录中模拟上次异常退出，验证轮转、页面故障和敏感文本隔离。
  if (process.argv[3] === 'diagnostics') {
    const dir = path.join(profile, 'diagnostics');
    fs.mkdirSync(dir, { recursive: true });
    for (let i = 10; i < 22; i++) fs.writeFileSync(path.join(dir, 'session-' + i + '-1.log'), '');
    const stale = path.join(dir, 'session-99-2');
    fs.writeFileSync(stale + '.running', '');
    await open(files.slice(0, 1));
    assert.match(fs.readFileSync(stale + '.log', 'utf8'), /missing-exit/);
    assert.equal(fs.readdirSync(dir).filter((x) => x.endsWith('.log')).length, 10);
    await p.fill('#keyword', 'private-search-123');
    await p.evaluate(() => {
      window.dispatchEvent(
        new ErrorEvent('error', {
          filename: 'https://logcatch.invalid/app.bundle.js',
          message: 'private-error-456',
          lineno: 17,
          colno: 9,
        }),
      );
    });
    await close();
    const log = fs
      .readdirSync(dir)
      .map((x) => fs.readFileSync(path.join(dir, x), 'utf8'))
      .join('');
    assert.match(log, /script-location 2 17 9/);
    assert.match(log, /exit 0 0 0/);
    assert.doesNotMatch(log, /private-|needle|app.bundle|sample/i);
    console.log('PASS diagnostics');
    return;
  }
  // 长历史独立滚动；删除单项不回填关键词，也不应误删其他条目。
  // 窗内查找和全局搜索共享词库，回填不自动执行，也不改变另一个输入框。
  if (process.argv[3] === 'shared-history') {
    await open(files.slice(0, 3));
    p.setDefaultTimeout(4500);
    await p.waitForFunction(() => views.all.data?.count === 6 && !projectLoading);
    await p.fill('#keyword', 'needle');
    await p.press('#keyword', 'Enter');
    await p.waitForFunction(() => views.hit.data?.count === 3 && !queryPending);
    for (const name of ['hit', 'all']) {
      await p.evaluate((name) => {
        applyDisplay({ ...displayOptions, layout: name });
        $(name + '-find-toggle').click();
      }, name);
      const field = '#' + name + '-find-query';
      await p.waitForSelector(field);
      await p.fill(field, 'nee');
      await p.waitForSelector('#keyword-suggestions button');
      await p.press(field, 'ArrowDown');
      await p.press(field, 'Enter');
      assert.equal(await p.inputValue(field), 'needle');
      const value = name === 'hit' ? 'ActivityManager' : 'sample';
      await p.fill(field, value);
      await p.press(field, 'Enter');
      await p.waitForFunction((v) => window.recentTerms?.[0] === v, value);
      await p.click('#' + name + '-find-history');
      await p.locator('.history-entry button:first-child').last().click();
      assert.equal(await p.inputValue(field), 'needle');
      await p.click('#' + name + '-find-close');
    }
    await p.evaluate(() => api['search-history']({ text: 'outside' }));
    await p.click('#search-history');
    await p.waitForFunction(() => document.querySelectorAll('.history-entry').length === 4);
    assert.deepEqual(await p.locator('.history-entry button:first-child').allTextContents(), [
      'outside',
      'sample',
      'ActivityManager',
      'needle',
    ]);
    console.log('PASS shared history');
    return;
  }
  if (process.argv[3] === 'history-delete') {
    await open([]);
    await p.evaluate(async () => {
      await api['search-history']({ clear: true });
      for (let i = 0; i < 24; i++) await api['search-history']({ text: 'Network ' + i });
      updateSearchHistory(await api['search-history']());
      $('search-history').click();
      document.querySelector('.history-list').scrollTop = 205;
    });
    const list = p.locator('.history-list');
    const clear = p.locator('.history-clear');
    const box = await list.boundingBox();
    assert.ok(box.y + box.height <= (await clear.boundingBox()).y);
    await p.locator('.history-remove').nth(9).click();
    await p.waitForFunction(() => window.recentTerms.length === 23);
    assert.ok((await list.evaluate((node) => node.scrollTop)) > 0);
    assert.equal(await p.inputValue('#keyword'), '');
    const rows = await p.evaluate(() => api['search-history']());
    assert.equal(rows.length, 23);
    assert.ok(!rows.includes('Network 14'));
    await clear.click();
    await p.waitForFunction(() => !window.recentTerms.length);
    console.log('PASS history deletion');
    return;
  }
  // 用动画时间轴模拟中途反向，不依赖测试机的帧率。
  if (process.argv[3] === 'motion') {
    await open(files.slice(0, 3));
    p.setDefaultTimeout(5000);
    await p.waitForFunction(() => views.all.data?.count === 6 && !projectLoading);
    await p.fill('#keyword', 'needle');
    await p.press('#keyword', 'Enter');
    await p.waitForFunction(
      () => views.hit.data?.count === 3 && !document.querySelector('.panel-swap-running'),
    );
    await p.evaluate(() => {
      // 旧版 WebView2 不识别 CSS interactivity，后台窗口也应保留排版并禁止焦点。
      if (ux.enabled && (!$('all-panel').inert || !$('all-body').clientWidth))
        throw Error('Inactive panel lost its layout or accepted input');
      $('all-body').focus();
      if ($('all-panel').contains(document.activeElement)) throw Error('Inactive panel took focus');
      $('hit-switch-view').click();
      if ($('all-panel').inert || !$('hit-panel').inert) throw Error('Wrong active panel');
      const outgoing = $('hit-panel').getAnimations()[0];
      const incoming = $('all-panel').getAnimations()[0];
      assertDuration(outgoing, 210);
      assertDuration(incoming, 210);
      if (
        !$('all-body')
          .getAnimations()
          .some((a) => a.effect.getKeyframes()[0].translate?.includes('-14px'))
      )
        throw Error('Missing directional transition');
      function assertDuration(animation, ms) {
        if (animation.effect.getTiming().duration !== ms) throw Error('Unexpected swap timing');
      }
      incoming.currentTime = 90;
      const opacity = 0.2 + 0.8 * incoming.effect.getComputedTiming().progress;
      $('all-switch-view').click();
      const back = $('all-panel').getAnimations()[0];
      if (Math.abs(Number(back.effect.getKeyframes()[0].opacity) - opacity) > 0.001)
        throw Error('Opacity jumped on reversal');
      for (let i = 0; i < 20; i++) {
        document.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'q', altKey: true, bubbles: true, repeat: i > 0 }),
        );
        if (displayOptions.layout !== (i % 2 ? 'hit' : 'all')) throw Error('Dropped ' + i);
      }
    });
    await p.waitForFunction(() => !document.querySelector('.panel-swap-running,.swap-out'));
    await p.evaluate(() => {
      applyDisplay({ ...displayOptions, layout: 'all' });
      if (!document.querySelector('.swap-out')) throw Error('missing auto transition');
    });
    await p.waitForFunction(() => !document.querySelector('.panel-swap-running'));
    await p.evaluate(() => {
      applyDisplay({ ...displayOptions, layout: 'split' });
      $('all-switch-view').click();
    });
    await p.waitForFunction(() => !document.querySelector('.panel-swap-running'));
    // 即使系统要求减少动态效果，显式开启动画仍应同时恢复 CSS 和窗口过渡。
    await p.emulateMedia({ reducedMotion: 'reduce' });
    for (const mode of ['system', 'off', 'on']) {
      await p.evaluate(() => $('preferences-open').click());
      await p.waitForSelector('#preferences-dialog[open]');
      await p.selectOption('#motion-mode', mode);
      await p.click('#preferences-save');
      await p.waitForSelector('#preferences-dialog[open]', { state: 'detached' });
      await p.waitForTimeout(350);
      const state = await p.evaluate(() => {
        $('all-switch-view').click();
        return [
          ux.mode,
          ux.enabled,
          !!document.querySelector('.panel-swap-running'),
          document.body.classList.contains('motion-off'),
        ];
      });
      assert.deepEqual(state, [mode, mode === 'on', mode === 'on', mode !== 'on']);
    }
    console.log('motion OK');
    return;
  }
  // 三套外观均检查菜单、偏好设置内容滚动和固定的保存操作。
  if (process.argv[3] === 'polish') {
    await open([]);
    p.setDefaultTimeout(4000);
    for (const theme of ['dark', 'light', 'midnight']) {
      await p.selectOption('#theme-preset', theme, { force: true });
      await p.waitForFunction((theme) => document.body.dataset.theme === theme, theme);
      await p.waitForTimeout(450);
      await p.screenshot({ path: 'build/lc-' + theme + '.png', scale: 'css' });
      // 普通按钮的悬停背景不能盖住收藏主按钮的主题底色。
      await p.click('#favorites-toggle');
      const save = p.locator('#favorite-save');
      const colors = () =>
        save.evaluate((node) => {
          const style = getComputedStyle(node);
          return [style.backgroundColor, style.color];
        });
      await p.waitForSelector('#favorite-search:focus');
      const normal = await colors();
      assert.notEqual(normal[0], normal[1]);
      await p.focus('#favorite-new');
      await p.keyboard.press('Tab');
      assert.ok(await save.evaluate((node) => node === document.activeElement));
      assert.deepEqual(await colors(), normal);
      await save.hover();
      await p.waitForTimeout(200);
      assert.deepEqual(await colors(), normal);
      await p.mouse.down();
      assert.deepEqual(await colors(), normal);
      await p.mouse.move(10, 200);
      await p.mouse.up();
      await p.click('#favorites-close');
      await p.click('#toolbar-more');
      await p.waitForTimeout(300);
      await p
        .locator('.compact-menu:has(#preferences-open)')
        .screenshot({ path: 'build/menu-' + theme + '.png', scale: 'css' });
      await p.click('#preferences-open');
      const dialog = p.locator('#preferences-dialog');
      await dialog.waitFor();
      await p.waitForTimeout(200);
      await dialog.screenshot({ path: 'build/settings-' + theme + '.png', scale: 'css' });
      await p.click('#pref-tab-tools');
      await p.locator('#discover-tools').scrollIntoViewIfNeeded();
      await p.locator('#preferences-save').click();
      await dialog.waitFor({ state: 'hidden' });
    }
    console.log('polish OK');
    return;
  }
  // 验证临时查询、独立选区、条件折叠与暂停计数不会互相干扰。
  if (process.argv[3] === 'ux') {
    await open(files.slice(0, 3));
    p.setDefaultTimeout(4500);
    await p.waitForFunction(() => views.all.data?.count === 6 && !projectLoading);
    await p.hover('#apply');
    await p.waitForSelector('.app-tooltip:visible');
    for (const term of ['needle', 'ActivityManager']) {
      await p.fill('#keyword', term);
      await p.press('#keyword', 'Enter');
      await p.waitForFunction(() => !querySubmitting && !queryPending);
    }
    await p.waitForFunction(() => views.hit.data?.count === 6);
    const first = p.locator('#rules .rule-text').first();
    await first.click({ modifiers: ['Alt'] });
    await p.waitForFunction(() => views.hit.data?.count === 3);
    await first.click({ modifiers: ['Alt'] });
    await p.waitForFunction(() => views.hit.data?.count === 6);
    await p.fill('#keyword', 'nee');
    await p.waitForSelector('.keyword-suggestions button');
    await p.press('#keyword', 'ArrowDown');
    await p.press('#keyword', 'Enter');
    assert.equal(await p.inputValue('#keyword'), 'needle');
    // 清除输入只取消未提交的草稿，不能清掉已生效的筛选条件。
    await p.click('.keyword-clear');
    assert.equal(await p.inputValue('#keyword'), '');
    assert.equal(await p.locator('#rules .rule-text').count(), 2);
    assert.ok(await p.isHidden('.keyword-clear'));
    assert.equal(await p.evaluate(() => document.activeElement.id), 'keyword');
    const text = p.locator('#hit-body .log-text').first();
    const pos = await text.evaluate((el) => {
      const node = el.querySelector('.file-source').nextSibling;
      const r = document.createRange();
      r.setStart(node, 9);
      r.setEnd(node, 10);
      const b = r.getBoundingClientRect();
      return [b.x + 2, b.y + 5];
    });
    await p.mouse.dblclick(...pos);
    assert.equal(await p.evaluate(() => getSelection().toString()), '10:00:00.000');
    await p.evaluate(() => {
      rules = Array.from({ length: 27 }, (_, i) => ({
        ...rules[0],
        text: 'com.example.app.module' + i,
      }));
      renderRules();
    });
    await p.waitForSelector('.rule-fold');
    await p.click('.rule-fold');
    await p.waitForTimeout(300);
    assert.equal(await p.locator('.chip:visible').count(), 27);
    await p.click('.rule-fold');
    await p.waitForTimeout(300);
    await p.hover('#apply');
    await p.waitForTimeout(600);
    await p.screenshot({ path: 'build/ux.png', clip: { x: 0, y: 0, width: 1420, height: 245 } });
    await p.evaluate(() => {
      const s = { running: true, total: 10, matched: 5, revision };
      $('hit-follow').checked = false;
      window.resetUnread('hit');
      updateUnread(s);
      updateUnread({ ...s, matched: 8 });
    });
    assert.match(await p.innerText('#hit-panel .unread-jump'), /3/);
    await p.click('#hit-panel .unread-jump');
    assert.ok(await p.isChecked('#hit-follow'));
    await p.evaluate(() => {
      api.favorites = async () => [{ rules: [{ text: 'mySavedFilter' }] }];
    });
    await p.fill('#keyword', 'mySaved');
    await p.waitForSelector('.keyword-suggestions button');
    await p.click('.keyword-suggestions button');
    assert.equal(await p.inputValue('#keyword'), 'mySavedFilter');
    for (const value of [
      'com.example.app',
      '192.168.1.100',
      '0x7fa23bc0',
      'NullPointerException',
      'https://example.com/api/login',
    ]) {
      await text.evaluate((el, value) => {
        el.textContent = value;
      }, value);
      await text.dblclick({ position: { x: 20, y: 9 } });
      assert.equal(await p.evaluate(() => getSelection().toString()), value);
    }
    console.log('ux OK');
    return;
  }
  // 连续命中时，预览必须在相邻两行之间实际占位。
  if (process.argv[3] === 'inline') {
    const file = path.join(root, 'inline.log');
    fs.writeFileSync(
      file,
      Array.from(
        { length: 2401 },
        (_, i) =>
          '12-12 10:00:00.000  1357  2468 ' +
          (i % 10 === 0 ? 'E Network: timeout ' : 'D Network: request ') +
          i,
      ).join('\n'),
    );
    await open([file]);
    p.setDefaultTimeout(5000);
    await p.waitForFunction(() => views.all.data?.count === 2401 && !projectLoading);
    await p.fill('#keyword', 'timeout');
    await p.press('#keyword', 'Enter');
    await p.waitForSelector('#hit-body .gap-toggle');
    await p.waitForTimeout(500);
    const id = await p.evaluate(() => {
      const box = $('hit-body').getBoundingClientRect();
      return [...document.querySelectorAll('#hit-body .log-row')].find(
        (n) => n.getBoundingClientRect().top > box.top + box.height * 0.45,
      ).dataset.id;
    });
    await p.locator('#hit-body .log-row[data-id="' + id + '"] .gap-toggle').click();
    await p.waitForSelector('.around-target');
    await p.waitForTimeout(420);
    const body = p.locator('#hit-body');
    // 强制外层切片刷新，不派发滚动事件，首帧就应保留命中位置。
    await p.evaluate(() => {
      const scroll = document.querySelector('.around-scroll');
      const y = scroll.scrollTop;
      renderView('hit', views.hit.data, true);
      const target = document.querySelector('.around-target').getBoundingClientRect();
      const viewport = scroll.getBoundingClientRect();
      if (
        !y ||
        scroll.scrollTop !== y ||
        target.top < viewport.top ||
        target.bottom > viewport.bottom
      )
        throw Error('Preview lost its visible rows after refresh');
    });
    await p.hover('.around-bar button:last-child');
    assert.equal(
      await p.locator('.context-open').evaluate((n) => getComputedStyle(n).backgroundColor),
      'rgba(0, 0, 0, 0)',
    );
    await body.screenshot({ path: 'build/inline.png' });
    if (
      !(await p.evaluate(() => {
        const line = document.querySelector('.context-open'),
          box = line.querySelector('.around').getBoundingClientRect();
        return (
          line.previousElementSibling.getBoundingClientRect().bottom <= box.top + 1 &&
          line.nextElementSibling.getBoundingClientRect().top >= box.bottom - 1 &&
          box.height > 100
        );
      }))
    )
      throw Error('Overlapping preview');
    await p.click('.around-bar button:last-child');
    await p.waitForSelector('.around', { state: 'detached' });
    await p.locator('#hit-body .log-row[data-id="' + id + '"] .gap-toggle').click();
    await p.waitForSelector('.around-target');
    await p.click('#hit-switch-view');
    await p.waitForSelector('.around', { state: 'detached' });
    await p.click('#all-switch-view');
    await p.waitForSelector('#hit-body .gap-toggle');
    if (await p.locator('.around').count()) throw Error('Preview reopened after switch');
    await p.waitForFunction(() => !document.querySelector('.panel-swap-running'));
    await p.locator('#hit-body .log-row[data-id="' + id + '"] .gap-toggle').click();
    await p.waitForSelector('.around-target');
    await p.waitForTimeout(300);
    // 在非命中原文上右键，确认标注与菜单目标没有落到外层命中行。
    const near = p.locator('.around-line[data-id="' + (Number(id) + 1) + '"] .around-text');
    await near.click({ button: 'right' });
    await p.waitForSelector('.copy-menu #view-json');
    await p.evaluate(() =>
      [...document.querySelectorAll('.copy-menu button')]
        .find((b) => b.textContent === L('text0277'))
        .click(),
    );
    await p.fill('#annotation-text', 'preview-note');
    await p.click('#annotation-save');
    await p.evaluate(() => apply(true));
    await p.waitForSelector('.around', { state: 'detached' });
    await p.evaluate(() => $('note-sidebar-toggle').click());
    await p.click('.note-card-text');
    await p.waitForSelector('#all-body .located-row[data-id="' + (Number(id) + 1) + '"]');
    await p.waitForSelector('.annotation-floats[data-panel="all"] .annotation-float');
    await p.click('#all-switch-view');
    await p.waitForFunction(() => !document.querySelector('.panel-swap-running'));
    assert.equal(
      await p.locator('.annotation-floats[data-panel="all"] .annotation-float:visible').count(),
      0,
    );
    console.log('inline OK');
    return;
  }
  // 中间命中，前后各留出超过预览上限的原文，覆盖跨分段快速拖动。
  // 首尾命中行的展开区域都应避开上下栏，拖动滑块不应改变布局。
  if (process.argv[3] === 'preview-edges') {
    fs.writeFileSync(files[0], 'timeout sample\n'.repeat(180));
    await open([files[0]]);
    p.setDefaultTimeout(5000);
    await p.waitForFunction(() => views.all.data?.count === 180 && !projectLoading);
    await p.fill('#keyword', 'timeout');
    await p.press('#keyword', 'Enter');
    await p.waitForFunction(
      () => views.hit.data?.count === 180 && !document.querySelector('.panel-swap-running'),
    );
    const [x, y] = await p.evaluate(() => {
      const log = $('hit-body');
      log.scrollTop = 0;
      const r = log.getBoundingClientRect();
      return [r.right - 6, r.top + parseFloat(getComputedStyle(log).paddingTop) + 25];
    });
    await p.mouse.move(x, y);
    await p.mouse.down();
    await p.mouse.move(x, y + 270, { steps: 12 });
    await p.mouse.up();
    await sleep(350);
    assert.ok(
      await p.evaluate(
        () => $('hit-body').scrollTop > 500 && !document.body.classList.contains('immersive-away'),
      ),
    );
    for (const bottom of [false, true]) {
      await p.evaluate((end) => {
        const log = $('hit-body');
        log.scrollTop = end ? log.scrollHeight : 0;
      }, bottom);
      await sleep(120);
      const arrows = p.locator('#hit-body .gap-toggle');
      await (bottom ? arrows.last() : arrows.first()).evaluate((node) => node.click());
      await p.waitForSelector('.around');
      await sleep(300);
      const margins = await p.evaluate(() => {
        const preview = document.querySelector('.around').getBoundingClientRect();
        return [
          preview.top -
            document.querySelector('#hit-panel .panel-head').getBoundingClientRect().bottom,
          document.querySelector('.statusbar').getBoundingClientRect().top - preview.bottom,
        ];
      });
      console.log('Margins', margins);
      assert.ok(Math.min(...margins) >= -1);
      await p.keyboard.press('Escape');
      await p.waitForSelector('.around', { state: 'detached' });
    }
    return;
  }
  if (process.argv[3] === 'preview-scroll') {
    const sample = path.join(root, 'preview.log');
    fs.writeFileSync(
      sample,
      Array.from(
        { length: 2401 },
        (_, i) =>
          '12-12 10:00:00.000  1357  2468 ' +
          (i === 1200 ? 'E Network: timeout ' + 'example '.repeat(90) : 'D Network: request ' + i),
      ).join('\n'),
    );
    await open([sample]);
    p.setDefaultTimeout(4500);
    await p.waitForFunction(() => views.all.data?.count === 2401 && !projectLoading);
    await p.fill('#keyword', 'timeout');
    await p.press('#keyword', 'Enter');
    const arrow = p.locator('#hit-body .gap-toggle').first();
    // 检查悬停只影响当前行，分隔线开关可保存且不改变行高。
    await p.locator('#keyword').hover();
    const opacity = () => arrow.evaluate((el) => getComputedStyle(el, '::before').opacity);
    if ((await opacity()) !== '0') throw Error('Idle preview arrow visible');
    await p.evaluate(() => $('theme-toggle').click());
    const dividers = p.locator('#theme-rowDividers');
    const logRow = p.locator('#hit-body .log-row').first();
    const height = await logRow.evaluate((el) => el.offsetHeight);
    await dividers.uncheck();
    await p.waitForFunction(
      () =>
        getComputedStyle(document.querySelector('#hit-body .log-row')).borderBottomColor ===
        'rgba(0, 0, 0, 0)',
    );
    if (
      (await logRow.evaluate((el) => el.offsetHeight)) !== height ||
      !(await p.evaluate(async () => (await api.settings()).theme.rowDividers === false))
    )
      throw Error('Log divider preference');
    await dividers.check();
    await p.waitForFunction(
      () => !document.documentElement.classList.contains('hide-log-dividers'),
    );
    await p.click('#theme-close');
    await arrow.hover();
    await p.waitForTimeout(200);
    if ((await opacity()) !== '1') throw Error('Missing hovered preview arrow');
    const rect = await arrow.boundingBox();
    await p.screenshot({
      path: 'build/preview-divider.png',
      clip: { x: rect.x, y: rect.y, width: 320, height: rect.height },
    });
    await arrow.click();
    await p.waitForSelector('.around-target[data-id="1201"]');
    await p.keyboard.press('Escape');
    await p.waitForSelector('.around', { state: 'detached' });
    await p
      .locator('#hit-body .log-text')
      .first()
      .click({ modifiers: ['Alt'], position: { x: 140, y: 10 } });
    await p.waitForSelector('.around-target[data-id="1201"]');
    await p.waitForTimeout(350);
    await p.locator('.around').screenshot({ path: 'build/preview-scroll.png' });
    const box = p.locator('.around-scroll');
    for (const [id, d] of [
      [201, -1],
      [2201, 1],
    ]) {
      await box.evaluate((el, d) => (el.scrollTop = d < 0 ? 0 : el.scrollHeight), d);
      await p.waitForSelector('.around-line[data-id="' + id + '"]');
      await box.hover();
      await p.mouse.wheel(0, d * 100);
      await p
        .getByText(/已到预览边界/)
        .first()
        .waitFor({ state: 'visible' });
    }
    await p.locator('.around-bar button').first().click();
    await p.waitForSelector('.around-target[data-id="1201"]');
    await p.keyboard.press('Escape');
    await p.waitForSelector('.around', { state: 'detached' });
    await p.locator('#hit-body .context-link').first().click();
    await p.waitForSelector('#all-body .located-row[data-id="1201"]');
    console.log('preview scroll OK');
    return;
  }
  // 预览版只覆盖两个结果之间切换和上下文往返。
  if (process.argv[3] === 'tools-counts') {
    await open(files.slice(0, 3));
    p.setDefaultTimeout(5000);
    await p.waitForFunction(() => views.all.data?.count === 6 && !projectLoading);
    await p.click('#toolbar-more');
    await p.click('#preferences-open');
    await p.click('#pref-tab-tools');
    for (const id of ['adb', 'hdc', 'discover-tools'])
      await p.waitForSelector('#preferences-dialog #' + id);
    await p.locator('#preferences-dialog').screenshot({ path: 'build/tools-counts.png' });
    await p.keyboard.press('Escape');
    await p.fill('#keyword', 'needle');
    await p.press('#keyword', 'Enter');
    await p.waitForFunction(() => views.hit.data?.count === 3);
    assert.equal(await p.locator('.rule-count').count(), 0);
    await p.click('#keyword-counts');
    await p.waitForFunction(() => document.querySelector('.rule-count')?.textContent === '3');
    await p.waitForTimeout(250);
    await p.locator('.search-execute').screenshot({ path: 'build/counts-enabled.png' });
    await p.click('#keyword-counts');
    await p.waitForFunction(
      async () => !(await api.stats()).ruleCounts.length && views.hit.data?.count === 3,
    );
    assert.equal(await p.locator('.rule-count').count(), 0);
    console.log('tools-counts OK');
    return;
  }
  if (process.argv[3] === 'review') {
    await open(files.slice(0, 3));
    p.setDefaultTimeout(5000);
    await p.waitForFunction(() => views.all.data?.count === 6 && !projectLoading);
    await p.click('#keyword-counts');
    await p.fill('#keyword', 'needle');
    await p.press('#keyword', 'Enter');
    await p.waitForSelector('#result-history.has-records');
    await p.fill('#keyword', 'ActivityManager');
    await p.press('#keyword', 'Enter');
    await p.waitForFunction(() => views.hit.data?.rows[0]?.id === 1 && !queryPending);
    await p.waitForFunction(
      () =>
        [...document.querySelectorAll('#rules .rule-count')].map((n) => n.textContent).join(',') ===
        '3,3',
    );
    await p.click('#result-history');
    await p.waitForTimeout(300);
    assert.equal(await p.locator('.review-item').count(), 2);
    await p.locator('.result-menu').screenshot({ path: 'build/history.png' });
    await p.locator('.review-item').last().click();
    await p.waitForFunction(() => views.hit.data?.rows[0]?.id === 2);
    await p
      .locator('#hit-body .log-text')
      .first()
      .click({ modifiers: ['Alt'] });
    await p.waitForSelector('.around-line');
    await p.waitForTimeout(350);
    await p.screenshot({
      path: 'build/review.png',
      clip: { x: 0, y: 0, width: 1450, height: 320 },
    });
    await p.locator('.around-bar button').nth(1).click();
    await p.waitForSelector('.around', { state: 'detached' });
    await p.click('#all-panel .review-back');
    if (await p.locator('.around').count()) throw Error('Preview reopened on return');
    await p.click('#hit-panel .review-back');
    await p.waitForFunction(() => views.hit.data?.rows[0]?.id === 1);
    console.log('review OK');
    return;
  }
  // 只在测试窗口延迟宿主回复，验证慢操作、异常和快速完成三条路径。
  if (process.argv[3] === 'batch-loading') {
    await open(files.slice(0, 3));
    await p.waitForFunction(() => views.all.data?.count === 6 && !projectLoading);
    await p.evaluate(() => {
      const clear = api['project-cache-clear'];
      api['project-cache-clear'] = async (data) => {
        await new Promise((resolve) => (window.releaseBatch = resolve));
        return clear(data);
      };
      $('project-cache-manager').click();
    });
    await p.check('#project-select-all');
    await p.click('#project-cache-selected');
    await p.click('#project-cache-accept');
    await p.waitForSelector('dialog.task-wait[open]');
    await p.evaluate(() => window.releaseBatch());
    await p.waitForSelector('dialog.task-wait', { state: 'detached' });
    await p.waitForFunction(() => $('project-cache-state').textContent === L('text0087'));
    await p.click('#project-cache-close');
    await p.waitForFunction(() => views.all.data?.count === 0);
    console.log('PASS batch loading, cleanup and refresh');
    return;
  }
  if (process.argv[3] === 'loading') {
    await open([]);
    const wait = p.locator('dialog.task-wait[open]');
    await p.evaluate(async () => {
      window.waitCount = 0;
      new MutationObserver((records) => {
        for (const r of records)
          for (const n of r.addedNodes) if (n.matches?.('.task-wait')) window.waitCount++;
      }).observe(document.body, { childList: true });
      await ux.wait('fast', async () => true);
      const clear = api.clear;
      api.clear = async (data) => {
        await new Promise((resolve) => (window.releaseClear = resolve));
        return clear(data);
      };
      $('clear').click();
    });
    await p.click('#cache-confirm-accept');
    await wait.waitFor();
    assert.equal(await wait.innerText(), '正在清理项目缓存…');
    await p.keyboard.press('Escape');
    assert.ok(await wait.isVisible());
    await p.evaluate(() => window.releaseClear());
    await wait.waitFor({ state: 'detached' });
    assert.equal(await p.evaluate(() => window.waitCount), 1);
    await p.evaluate(() => {
      const list = api['project-caches'];
      api['project-caches'] = async () => {
        api['project-caches'] = list;
        await new Promise((resolve) => (window.releaseLoad = resolve));
        throw Error('test recovery');
      };
      $('project-cache-manager').click();
    });
    await wait.waitFor();
    await p.evaluate(() => window.releaseLoad());
    await wait.waitFor({ state: 'detached' });
    assert.match(await p.innerText('#project-cache-state'), /test recovery/);
    await p.click('#project-cache-refresh');
    await p.waitForFunction(() => !document.querySelector('.project-cache-overlay section').inert);
    await p.click('#project-cache-close');
    console.log('PASS slow clear, fast path, error and retry');
    return;
  }
  if (process.argv[3] === 'replace') {
    await checkMultiSources();
    await p.click('#import-summary');
    const checks = p.locator('.report-row input');
    assert.equal(await checks.count(), 3);
    assert.equal(await p.locator('.report-row input:checked').count(), 0);
    await checks.first().click();
    await p.click('#report-save');
    await p.waitForFunction(() => views.all.data?.count === 2 && !projectLoading);
    await p.locator('#all-body .file-source').first().click();
    await p.waitForFunction(() => sourceFilters.size === 1 && !queryPending);
    // 覆盖必须先走完整清理，再扫描新文件。旧筛选和未提交草稿都应丢弃。
    await p.fill('#keyword', 'needle');
    await p.press('#keyword', 'Enter');
    await p.waitForFunction(() => rules.length && !queryPending);
    await p.fill('#keyword', 'draft');
    await p.evaluate(() => {
      window.importSteps = [];
      api.onExternalFiles((x) => {
        if (x.cleared) importSteps.push('cleared');
      });
      api.onProjectLoad((x) => {
        if (x.clearingForImport) importSteps.push('clear');
        if (x.shellScan && !importSteps.includes('scan')) {
          importSteps.push('scan');
          if ($('all-body').querySelector('[data-loading-hint]')) importSteps.push('loading');
        }
      });
    });
    await appendBatch(files.slice(3, 5));
    const dialog = p.locator('[data-kind="importPolicy"]');
    await dialog.waitFor();
    assert.equal(await dialog.locator('input').count(), 0);
    await dialog.locator('[data-value="replace"]').click();
    await p.waitForFunction(
      () => views.all.data?.count === 4 && !projectLoading && !sourceFilters.size,
    );
    assert.equal(await p.evaluate(async () => (await api.preferences()).importPolicy), undefined);
    const listed = await p.evaluate(async () =>
      Object.keys((await api['import-details']()).counts),
    );
    assert.deepEqual(listed.sort(), files.slice(3, 5).sort());
    assert.deepEqual(await p.evaluate(() => importSteps), ['clear', 'cleared', 'scan', 'loading']);
    assert.deepEqual(
      await p.evaluate(() => [
        rules.length,
        appliedRules.length,
        $('keyword').value,
        displayOptions.layout,
      ]),
      [0, 0, '', 'all'],
    );
    console.log('PASS right-click unload, restore and replace');
    return;
  }
  // 校验首行定位、未加载文件禁用和重新勾选但尚未重载的情况。
  if (process.argv[3] === 'jump') {
    fs.writeFileSync(files[0], fs.readFileSync(files[0], 'utf8').repeat(300));
    await open(files.slice(0, 3));
    await p.waitForFunction(() => views.all.data?.count === 604 && !projectLoading);
    const row = p.locator('.report-row').filter({ hasText: '1样本.log' });
    await p.click('#import-summary');
    // 取消勾选但未重载时，窗口中仍有该文件的首行。
    await row.locator('input').click();
    assert.ok(!(await row.locator('input').isChecked()));
    await row.dblclick();
    await p.waitForSelector('#all-body .located-row[data-id="601"]', { timeout: 3000 });
    assert.ok(
      await p.evaluate(() => {
        const body = $('all-body').getBoundingClientRect(),
          r = document.querySelector('#all-body .located-row').getBoundingClientRect();
        return r.top >= body.top && r.bottom <= body.bottom;
      }),
    );
    await p.click('#import-summary');
    await row.locator('input').click();
    await p.click('#report-save');
    await p.waitForFunction(() => views.all.data?.count === 602 && !projectLoading);
    await p.click('#import-summary');
    await row.dblclick();
    assert.ok(await row.isVisible());
    assert.ok(!(await row.locator('input').isChecked()));
    await row.locator('input').click();
    await row.dblclick();
    assert.ok(await row.isVisible());
    console.log('PASS indexed file jump and inactive rows');
    return;
  }
  if (process.argv[3] === 'focus-fields') {
    await open(files.slice(0, 2));
    await p.waitForFunction(() => views.all.data?.count === 4 && !projectLoading);
    async function verify(field, wrapper) {
      await p.click(field);
      assert.ok(
        await p.evaluate(
          ([field, wrapper]) => {
            const input = document.querySelector(field),
              node = wrapper ? input.closest(wrapper) : input;
            const probe = document.createElement('span');
            probe.style.color = 'var(--ui-accent)';
            node.parentElement.append(probe);
            const accent = getComputedStyle(probe).color;
            probe.remove();
            const style = getComputedStyle(node);
            return (
              input === document.activeElement &&
              (wrapper
                ? style.borderTopColor === accent && getComputedStyle(input).outlineStyle === 'none'
                : style.outlineColor === accent && style.outlineStyle === 'solid')
            );
          },
          [field, wrapper],
        ),
        field,
      );
    }
    await verify('#keyword', '.search-capsule');
    await p.click('#all-body');
    await p.keyboard.press('Control+f');
    await verify('#all-find-query', '.find-field');
    await p.keyboard.press('Escape');
    await p.click('#favorites-toggle');
    await verify('#favorite-search');
    // 新增收藏改用弹框，在实际编辑区验证输入焦点和底层搜索框失焦。
    await p.click('#favorite-new');
    await verify('#favorite-editor .draft-list input[type=text]');
    await verify('#favorite-editor textarea');
    assert.equal(
      await p.locator('#favorite-search').evaluate((e) => getComputedStyle(e).outlineStyle),
      'none',
    );
    console.log('PASS focused fields');
    return;
  }
  if (process.argv[3] === 'favorite-stay') {
    await open(files.slice(0, 2));
    await p.waitForFunction(() => views.all.data?.count === 4 && !projectLoading);
    await p.evaluate(async () => {
      for (let i = 0; i < 12; i++)
        await api.favorites({
          type: 'save',
          name: 'group' + i,
          rules: [{ text: 'needle' + i, color: '#cd2244' }],
          mode: 'any',
        });
      $('favorites-toggle').click();
    });
    await p.waitForSelector('.favorite-use');
    await p.fill('#favorite-search', 'group');
    const list = p.locator('#favorite-list');
    await p.locator('#favorites-panel').evaluate(async (n) => {
      await Promise.allSettled(n.getAnimations().map((a) => a.finished));
    });
    await list.evaluate((n) => (n.scrollTop = n.scrollHeight));
    const offset = await list.evaluate((n) => n.scrollTop);
    for (const [selector, n] of [
      ['.favorite-use', 1],
      ['.favorite-append', 2],
      ['.favorite-use', 1],
    ]) {
      await p
        .locator(selector)
        .nth(n === 2 ? -2 : -1)
        .click();
      await p.waitForFunction((n) => rules.length === n && !queryPending, n);
      assert.ok(await p.isVisible('#favorites-panel'));
      assert.equal(await p.inputValue('#favorite-search'), 'group');
      assert.equal(await list.evaluate((n) => n.scrollTop), offset);
    }
    await p.keyboard.press('Escape');
    await p.waitForSelector('#favorites-panel', { state: 'hidden' });
    console.log('PASS favorites stay open, preserve search and scroll, Escape closes');
    return;
  }
  if (process.argv[3] === 'notices') {
    await open([]);
    for (const trigger of ['.empty-open', '#toolbar-open']) {
      await p.click(trigger);
      await p.click('[data-target="recent-projects"]');
      await p.waitForSelector('.project-cache-overlay:visible');
      await p.click('#project-cache-close');
    }
    await appendBatch(files.slice(0, 2));
    await p.waitForFunction(() => views.all.data?.count === 4 && !projectLoading);
    await p.fill('#keyword', 'needle');
    await p.press('#keyword', 'Enter');
    await p.click('#rules .rule-text', { button: 'right' });
    const label = await p.evaluate(() => L('text0421'));
    await p.locator('#rule-context-menu button').filter({ hasText: label }).first().click();
    await p.waitForSelector('.rule-editing');
    await p.keyboard.press('Control+a');
    assert.equal(await p.evaluate(() => getSelection().toString()), 'needle');
    await p.keyboard.press('Escape');
    await p.evaluate(() => window.showLogTip('test-notification'));
    await p.waitForSelector('#project-notices.unread');
    await close();
    await open([]);
    // 工作区变窄或状态信息很长时，图标不能折到状态栏下方。
    for (const width of [1440, 1050, 720, 510]) {
      await p.setViewportSize({ width, height: 720 });
      const fits = await p.evaluate(() => {
        const bar = document.querySelector('.statusbar').getBoundingClientRect();
        return ['reading-focus', 'project-notices'].every((id) => {
          const r = $(id).getBoundingClientRect();
          return (
            r.width >= 24 &&
            r.left >= 0 &&
            r.right <= innerWidth &&
            r.top >= bar.top &&
            r.bottom <= bar.bottom
          );
        });
      });
      assert.ok(fits, 'Status bar overflow at ' + width);
    }
    await p.click('#project-notices.unread');
    await p.waitForSelector('.notice-history article');
    assert.ok(await p.isVisible('.notice-history h3'));
    assert.equal(
      await p.innerText('.notice-count'),
      String(await p.locator('.notice-history article').count()),
    );
    assert.match(await p.innerText('.notice-history'), /test-notification/);
    assert.equal(await p.locator('#project-notices.unread').count(), 0);
    const clear = p.locator('.notice-center button').first();
    await clear.click();
    await clear.click();
    await p.waitForSelector('.notice-history p');
    console.log('PASS project notices, recent projects and rule selection');
    return;
  }
  // 即使已记住追加，采集期间及停止之后仍需明确选择是否覆盖。
  // 每次真实启停只产生一条项目通知，重复停止不应生成消息。
  // 连续采集保留上一段的结束行，重复停止不应产生额外标记。
  if (process.argv[3] === 'capture-markers') {
    await open([]);
    p.setDefaultTimeout(6000);
    for (let i = 1; i <= 2; i++) {
      await p.evaluate(() => $('demo').click());
      await p.waitForFunction(
        (n) => document.querySelectorAll('#all-body [data-capture=start]').length === n,
        i,
      );
      await p.click('#stop');
      await p.evaluate(() => api.stop());
      await p.waitForFunction(
        (n) => document.querySelectorAll('#all-body [data-capture=stop]').length === n,
        i,
      );
    }
    const marks = await p
      .locator('#all-body [data-capture]')
      .evaluateAll((rows) => rows.map((r) => r.dataset.capture));
    assert.deepEqual(marks, ['start', 'stop', 'start', 'stop']);
    console.log('PASS capture markers');
    return;
  }
  if (process.argv[3] === 'capture-notices') {
    await open([]);
    p.setDefaultTimeout(5000);
    await p.evaluate(() => $('demo').click());
    await p.waitForSelector('.import-tip:visible:has-text("开始采集")');
    assert.equal(await p.innerText('.import-tip'), '开始采集');
    await p.click('#stop');
    await p.waitForSelector('.import-tip:visible:has-text("已停止采集")');
    await p.evaluate(() => api.stop());
    await p.click('#project-notices');
    await p.waitForSelector('.notice-history article');
    const messages = await p.locator('.notice-history article').allTextContents();
    assert.ok(messages.some((m) => m.includes('已开始采集 · 演示日志')));
    for (const text of ['已开始采集', '已停止采集'])
      assert.equal(messages.filter((m) => m.includes(text)).length, 1);
    console.log('PASS capture notices');
    return;
  }
  if (process.argv[3] === 'live-switch') {
    await open([]);
    await p.evaluate(() => $('demo').click());
    await p.waitForFunction(() => views.all.data?.count > 0);
    await appendBatch(files.slice(0, 2));
    const box = p.locator('[data-kind="replace-live"]');
    await box.waitFor();
    assert.equal(await box.locator('[data-value="append"]').count(), 0);
    await box.locator('.question-actions button').first().click();
    assert.ok(await p.evaluate(async () => (await api.stats()).running));
    await p.click('#stop');
    await p.waitForFunction(async () => !(await api.stats()).running);
    await p.evaluate(() => {
      void api['drop-files']([...$('drop-test').files]).then(showOpenedLogs);
    });
    await box.locator('.question-actions button').first().click();
    await close();
    await open([]);
    await p.waitForFunction(() => views.all.data?.count > 0);
    await appendBatch(files.slice(0, 2));
    await p.locator('[data-kind="replace-live"] [data-value="current"]').click();
    await p.waitForFunction(() => views.all.data?.count === 4 && !projectLoading);
    assert.equal(await p.evaluate(async () => (await api.stats()).includeLive), false);
    await p.evaluate(() => window.showLogTip('位置测试'));
    await p.waitForSelector('.import-tip:visible');
    assert.ok(
      await p.evaluate(() => {
        const r = document.querySelector('.import-tip').getBoundingClientRect();
        return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && r.top >= 0;
      }),
    );
    console.log('PASS live switch and toast');
    return;
  }
  if (process.argv[3] === 'selection') {
    fs.mkdirSync(profile, { recursive: true });
    fs.writeFileSync(
      path.join(profile, 'settings.json'),
      JSON.stringify({ importPolicy: 'append' }),
    );
    await open(files.slice(0, 12));
    const waitRows = (n) =>
      p.waitForFunction((n) => views.all.data?.count === n && !projectLoading, n, {
        timeout: 6000,
      });
    await waitRows(24);
    assert.deepEqual(
      await p.evaluate(async () => {
        const rule = { text: 'alpha', color: '#ff0000', join: 'or' };
        const data = { type: 'save', name: 'same', rules: [rule] };
        await api.favorites(data);
        await api.favorites({ ...data, rules: [rule, { ...rule, text: 'beta' }] });
        return (await api.favorites({ type: 'list' })).map((x) => x.rules.length).sort();
      }),
      [1, 2],
    );
    await p.click('#import-summary');
    const checks = p.locator('.report-row input'),
      unchecked = p.locator('.report-row input:not(:checked)');
    await checks.first().click({ timeout: 3000 });
    await checks.nth(3).click({ modifiers: ['Shift'] });
    assert.equal(await unchecked.count(), 4);
    await p.click('#report-select-all');
    assert.equal(await unchecked.count(), 0);
    await p.locator('.report-list').evaluate((node) => (node.scrollTop = 0));
    const rect = await p.locator('.report-row').first().boundingBox();
    await p.mouse.move(rect.x + 40, rect.y + 15);
    await p.mouse.down();
    await p.mouse.move(rect.x + 40, rect.y + rect.height * 2 + 15, { steps: 8 });
    await p.mouse.up();
    const removed = await unchecked.count();
    assert.ok(removed >= 2);
    await p.click('#report-save');
    await waitRows(24 - removed * 2);
    await p.click('#import-summary');
    assert.equal(await checks.count(), 12);
    assert.equal(await unchecked.count(), removed);
    await p.click('#report-select-all');
    await p.click('#report-save');
    await waitRows(24);
    await p.click('#import-summary');
    await p.click('#report-select-all');
    await p.click('#report-save');
    await waitRows(0);
    await p.click('#import-summary');
    assert.equal(await unchecked.count(), 12);
    await checks.first().click();
    await p.click('#report-save');
    await waitRows(2);
    // Re-append the whole batch, including the files still in the project.
    await appendBatch(files.slice(0, 13));
    await chooseAppend();
    await waitRows(26);
    await p.evaluate(() => {
      void api['drop-files']([...$('drop-test').files]);
    });
    await chooseAppend();
    await p.waitForFunction(
      () => document.querySelector('.import-tip').textContent.includes('13 个重复文件'),
      null,
      { timeout: 4000 },
    );
    await waitRows(26);
    // A disabled entry must survive a restart, including when its original is gone.
    await p.click('#import-summary');
    const missingPath = await checks.first().getAttribute('aria-label');
    assert.ok(files.includes(missingPath));
    await checks.first().click();
    await p.click('#report-save');
    await waitRows(24);
    await close();
    fs.unlinkSync(missingPath);
    await open([]);
    await waitRows(24);
    await p.click('#import-summary');
    const disabled = p.locator('.report-row input:not(:checked)');
    assert.equal(await disabled.count(), 1);
    await disabled.click();
    await p.click('#report-save');
    const prompt = p.locator('[data-kind="missing-source"]');
    await prompt.waitFor();
    assert.ok((await prompt.innerText()).includes(missingPath));
    await prompt.locator('.question-actions button').first().click();
    await p.click('#report-save');
    await prompt.locator('[data-value="yes"]').click();
    await p.click('#import-summary');
    assert.equal(await p.locator('.report-row input').count(), 12);
    await waitRows(24);
    console.log('PASS selection, append, favorites, restart and missing file');
    return;
  }
  if (process.argv[3]?.startsWith('local-')) return checkLocalHiLog(process.argv[3]);
  if (process.argv[3] === 'recover') return checkArchiveRecovery();
  if (process.argv[3] === 'report') {
    await open([]);
    await p.evaluate(() => api.preferences({ nonLogPolicy: 'ask' }));
    await close();
    await checkFolderReport();
    console.log('PASS folder details');
    return;
  }
  // The fixture contains 106 numbered one-line logs and no other entries.
  if (process.argv[3] === 'rar-list') {
    await open([path.resolve(__dirname, 'fixtures/numbered.rar')]);
    await p.waitForFunction(() => views.all.data?.count === 106 && !projectLoading);
    const paths = await p.evaluate(() => views.all.data.rows.map(r => r.file));
    assert.equal(new Set(paths.map(file => path.basename(file))).size, 106);
    for (const file of paths)
      assert.equal(fs.readFileSync(file, 'utf8').trim(), 'log ' + path.basename(file, '.log'));
    await p.click('#import-summary');
    await p.click('.report-expand');
    await p.evaluate(() => document.querySelector('.report-list').scrollTop = 999999);
    await p.waitForSelector('.report-row[data-index="105"]');
    assert.ok(await p.locator('.report-row').count() <= 36);
    await p.fill('#import-report input[type=search]', '106.log');
    assert.match(await p.innerText('.report-head'), /1 \/ 106/);
    await p.click('#import-report .report-head button');
    console.log('PASS RAR contents, virtual list, match count');
    return;
  }
  if (process.argv[3] === 'archive') return checkArchive();
  if (process.argv[3] === 'log-actions') return checkLogActions();
  if (process.argv[3] === 'header-find') return checkHeaderFind();
  if (process.argv[3] === 'width') return checkToolbarWidth();
  if (process.argv[3] === 'midnight') {
    fs.mkdirSync(profile, { recursive: true });
    fs.writeFileSync(
      path.join(profile, 'settings.json'),
      JSON.stringify({ theme: { preset: 'midnight', background: '#0b1730' } }),
    );
    await open([]);
    await p.waitForSelector('body[data-theme="midnight"]', { timeout: 2000 });
    const colors = await p.evaluate(() =>
      ['.empty-capture', '#reading-focus', '.empty-open'].map(
        (sel) => getComputedStyle(document.querySelector(sel)).color,
      ),
    );
    assert.deepEqual(colors, Array(3).fill('rgb(129, 195, 255)'));
    assert.equal(await p.locator('#field-filter svg').count(), 1);
    assert.equal(await p.innerText('#field-filter'), '');
    assert.equal(
      await p.locator('#field-filter').evaluate((n) => getComputedStyle(n).borderTopWidth),
      '0px',
    );
    console.log('PASS midnight and clock');
    return;
  }
  if (process.argv[3] === 'rename') return checkTitleRename();
  if (process.argv[3] === 'empty-actions') return checkEmptyActions();
  if (process.argv[3] === 'fields') return checkDimensions();
  // 构建过原生测试时，使用其工具副本覆盖真实设备枚举、启动子进程和管道读取。
  const tool = path.resolve(__dirname, '../build/release/devices-test.exe');
  const useTool = fs.existsSync(tool);
  if (useTool) {
    fs.mkdirSync(profile, { recursive: true });
    const config = {};
    for (const kind of ['adb', 'hdc']) {
      config[kind] = path.join(root, kind + '.exe');
      fs.copyFileSync(tool, config[kind]);
    }
    fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify(config));
  }
  // 普通窗口和模拟 HDC 采集中均可收起设备区，不应中断管道或改变所选设备。
  if (process.argv[3] === 'phone-export') {
    await open([]);
    await p.evaluate(() => refresh(true));
    await p.evaluate(async (root) => {
      await api.preferences({
        exportDir: root,
        adbLogs: '/data/log/test-android',
        hdcLogs: '/data/log/test-next',
      });
      $('preferences-open').click();
    }, root);
    await p.waitForSelector('#preferences-dialog[open]');
    assert.equal(await p.inputValue('#pref-exportDir'), root);
    await p.click('#preferences-save');
    for (const kind of ['adb', 'hdc']) {
      await p.evaluate((kind) => {
        $('devices').value = String(devices.findIndex((d) => d.kind === kind));
        $('all-export-all').click();
      }, kind);
      await p.selectOption('#export-settings [name=origin]', 'phone');
      assert.equal(
        await p.inputValue('#export-settings [name=custom]'),
        kind === 'adb' ? '/data/log/test-android' : '/data/log/test-next',
      );
      const dirs = await p.innerText('#export-settings [name=remote]');
      assert.ok(dirs.includes(kind === 'adb' ? '/data/log/android_logs' : '/data/log/hilog'));
      assert.equal(dirs.includes('/data/misc/logd'), kind === 'adb');
      await p.selectOption('#export-settings [name=period]', 'range');
      assert.ok(await p.isVisible('#export-settings [name=start]'));
      await p.keyboard.press('Escape');
      await p.waitForSelector('#export-settings', { state: 'detached' });
    }
    await p.evaluate(() => $('hit-export-all').click());
    await p.waitForSelector('#export-settings[open]');
    assert.equal(await p.locator('#export-settings [name=origin]').count(), 0);
    console.log('PASS device export options');
    return;
  }
  if (process.argv[3] === 'device-toggle') {
    assert.ok(useTool);
    await open([]);
    const toggle = async (expanded) => {
      await p.click('#device-toggle');
      await p.waitForFunction(() => !deviceMotion);
      assert.equal(await p.isVisible('.connection'), expanded);
      assert.equal(await p.getAttribute('#device-toggle', 'aria-expanded'), String(expanded));
    };
    const width = async () => p.locator('#keyword').evaluate((n) => n.offsetWidth);
    const original = await width();
    await toggle(false);
    assert.ok((await width()) > original);
    await toggle(true);
    await p.evaluate(async () => {
      await refresh(true);
      $('devices').value = String(devices.findIndex((d) => d.kind === 'hdc' && d.id === '鸿蒙1'));
    });
    await p.click('#start');
    await p.waitForFunction(async () => (await api.stats()).running && views.all.data?.count > 0);
    await toggle(false);
    await p.evaluate(async () => {
      await tick();
      $('device-toggle').click();
      $('device-toggle').click();
    });
    await p.waitForFunction(() => !deviceMotion);
    assert.equal(await p.isVisible('.connection'), false);
    assert.ok(await p.evaluate(async () => (await api.stats()).running));
    await toggle(true);
    await p.click('#stop');
    await p.waitForFunction(async () => !(await api.stats()).running);
    // 模拟 HDC 只有一行，使用持续写入的演示日志验证滚动阈值。
    await p.evaluate(() => $('demo').click());
    await p.waitForFunction(() => $('all-body').scrollTop > 0, null, { timeout: 6000 });
    await p.hover('#all-body');
    await p.mouse.wheel(0, -55);
    assert.equal(await p.isChecked('#all-follow'), true);
    await p.mouse.wheel(0, -360);
    await p.waitForFunction(() => !$('all-follow').checked, null, { timeout: 3000 });
    // 长按从未跟随状态启用固定，不能让松手 click 把它重新关掉。
    await p.click('#all-last', { delay: 680 });
    assert.equal(await p.getAttribute('#all-last', 'aria-pressed'), 'true');
    assert.equal(await p.getAttribute('#hit-last', 'aria-pressed'), 'false');
    await p.hover('#all-body');
    await p.mouse.wheel(0, -560);
    await p.waitForFunction(() => visibleLogs('all').at(-1)?.id === views.all.data.count, null, {
      timeout: 4000,
    });
    assert.equal(await p.isChecked('#all-follow'), true);
    await p.click('#all-last');
    assert.equal(await p.getAttribute('#all-last', 'aria-pressed'), 'false');
    assert.equal(await p.isChecked('#all-follow'), true);
    await p.click('#all-follow', { delay: 680 });
    assert.equal(await p.getAttribute('#all-last', 'aria-pressed'), 'true');
    assert.equal(await p.isChecked('#all-follow'), true);
    await p.click('#all-follow');
    assert.equal(await p.isChecked('#all-follow'), false);
    assert.equal(await p.getAttribute('#all-last', 'aria-pressed'), 'false');
    await p.click('#all-last');
    assert.equal(await p.isChecked('#all-follow'), true);
    await p.click('#stop');
    await p.waitForFunction(async () => !(await api.stats()).running);
    console.log('PASS device toggle during capture');
    return;
  }
  await open(files);
  await p.waitForFunction(() => views.all.data?.count === 700);
  assert.equal((await p.evaluate(() => api.stats())).files.length, 350);
  // 连续反向展开时，旧退出动画不得隐藏新菜单或导致控件无法操作。
  if (await p.evaluate(() => !!window.openSelectPopup)) {
    const original = await p.inputValue('#mode');
    await p.click('#mode');
    await p.waitForSelector('#select-popup [aria-selected=true]');
    await p.keyboard.press('Escape');
    await p.click('#mode');
    await p.click('#select-popup [aria-selected=false]');
    assert.notEqual(await p.inputValue('#mode'), original);
    await p.click('#mode');
    await p.keyboard.press(original === 'any' ? 'Home' : 'End');
    await p.keyboard.press('Enter');
    assert.equal(await p.inputValue('#mode'), original);
  }
  await p.evaluate(() => {
    for (let i = 0; i < 3; i++) $('note-sidebar-toggle-all').click();
  });
  await p.waitForSelector('#annotation-sidebar');
  await p.click('#note-sidebar-toggle-all');
  await p.waitForSelector('#annotation-sidebar', { state: 'hidden' });
  await p.evaluate(() => {
    $('all-body').scrollTop = $('all-body').scrollHeight;
  });
  await p.waitForFunction(() => visibleLogs('all').at(-1)?.id === 700);
  await p.evaluate(() => {
    $('all-body').scrollTop = 0;
  });
  await p.waitForFunction(() => visibleLogs('all')[0]?.id === 1);
  assert.ok((await p.locator('#all-body .log-row').count()) <= 392);
  await p.locator('#all-body .log-row').first().click({ button: 'right' });
  await p.hover('.copy-menu .submenu-group [aria-haspopup=menu]');
  await p.click('.copy-menu [data-mode=hidden]');
  assert.equal(await p.locator('.file-source').first().isVisible(), false);
  await p.locator('#all-body .log-row').first().click({ button: 'right' });
  await p.hover('.copy-menu .submenu-group [aria-haspopup=menu]');
  await p.click('.copy-menu [data-mode=full]');
  assert.equal(await p.locator('.file-source').first().isVisible(), true);
  await p.evaluate(() => {
    for (let i = 0; i < 20; i++) {
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'q', altKey: true, bubbles: true, repeat: i > 0 }),
      );
      if (displayOptions.layout !== (i % 2 ? 'all' : 'hit')) throw Error('Dropped switch ' + i);
    }
    if (
      !matchMedia('(prefers-reduced-motion: reduce)').matches &&
      !$('all-panel').getAnimations().length
    )
      throw Error('Missing switch animation');
  });
  await p.waitForFunction(() => !document.querySelector('.panel-swap-running,.swap-out'));
  // 进度跨越千位时，固定文案和数字节点都不应替换或重新入场。
  await p.evaluate(() => {
    exporting = true;
    showExportProgress({ written: 1, total: 100000 });
    const bar = $('notice'),
      prefix = bar.firstChild,
      counter = bar.querySelector('.export-counter');
    const width = counter.offsetWidth;
    for (const written of [99, 1000, 99000, 100000]) {
      showExportProgress({ written, total: 100000 });
      if (
        bar.firstChild !== prefix ||
        counter.textContent !== written.toLocaleString() ||
        counter.offsetWidth !== width ||
        bar.getAnimations().length
      )
        throw Error('Unstable export progress');
    }
    exporting = false;
    exportCounter = null;
    notice('Done', false);
  });
  assert.match(await p.innerText('#import-summary'), /350/);
  // 使用真实选区，确保按钮获得焦点前已经取到日志文字。
  await p.evaluate(() => {
    const range = document.createRange();
    const node = $('all-body').querySelector('.log-text').lastChild;
    range.setStart(node, 0);
    range.setEnd(node, 5);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
  });
  await p.click('#all-find-toggle');
  assert.equal(await p.inputValue('#all-find-query'), '12-12');
  await p.click('#all-find-clear');
  assert.equal(await p.inputValue('#all-find-query'), '');
  assert.equal(await p.isVisible('#all-find-clear'), true);
  await p.locator('#all-find').screenshot({ path: 'build/find-empty.png' });
  assert.equal(await p.evaluate(() => document.activeElement.id), 'all-find-query');
  await p.evaluate(() => {
    const group = $('all-find').querySelector('.find-field');
    const hintSize = (node) => getComputedStyle(node, '::placeholder').fontSize;
    if (hintSize($('keyword')) !== hintSize($('all-find-query'))) throw Error('Search hint size');
    const controls = [...group.querySelectorAll('.icon-check input')];
    if (
      controls[0].id !== 'all-find-case' ||
      controls[1].id !== 'all-find-regex' ||
      controls[2].id !== 'all-find-word'
    )
      throw Error('Find option order');
    if (group.querySelectorAll('.icon-check').length !== 4 || $('all-find-search'))
      throw Error('Find controls');
    const gap =
      $('all-find-prev').getBoundingClientRect().left - group.getBoundingClientRect().right;
    if (Math.abs(gap - 5) > 1) throw Error('Find spacing ' + gap);
  });
  await p.evaluate(() => {
    const theme = document.querySelector('[data-target="theme-toggle"]');
    if (
      theme.nextElementSibling.id !== 'project-new' ||
      $('project-new').nextElementSibling.id !== 'project-cache-manager'
    )
      throw Error('Project menu order');
    // 检查实际绘制的 SVG，防止内部 span 的颜色覆盖选中态。
    for (const panel of ['all', 'hit']) {
      for (const input of $(panel + '-find').querySelectorAll('.icon-check input')) {
        const icon = input.closest('label').querySelector('svg');
        const before = getComputedStyle(icon).color;
        input.click();
        if (
          getComputedStyle(icon).color === before ||
          parseFloat(getComputedStyle(icon).strokeWidth) < 2
        )
          throw Error('Unchanged find icon ' + input.id);
        input.click();
      }
    }
    for (const button of $('all-find').querySelectorAll('.find-action')) {
      if (button.offsetWidth < 36 || button.offsetHeight < 32)
        throw Error('Small target ' + button.id);
    }
    const label = $('all-find-case').closest('label');
    const old = getComputedStyle(label).color;
    $('all-find-case').click();
    const s = getComputedStyle(label);
    if (s.color === old || s.boxShadow !== 'none' || s.outlineWidth !== '0px')
      throw Error('Find toggle ' + s.cssText + ' ' + old + ' ' + s.color);
    $('all-find-case').click();
  });
  await p.fill('#all-find-query', 'needle');
  await p.press('#all-find-query', 'Enter');
  await p.waitForSelector('#all-body .find-current');
  const rowId = () =>
    document.querySelector('#all-body .find-current')?.closest('.log-row').dataset.id;
  const firstId = await p.evaluate(rowId);
  await p.press('#all-find-query', 'Enter');
  await p.waitForFunction(
    (id) =>
      Number(document.querySelector('#all-body .find-current')?.closest('.log-row').dataset.id) >
      Number(id),
    firstId,
  );
  await p.press('#all-find-query', 'Shift+Enter');
  await p.waitForFunction(
    (id) =>
      document.querySelector('#all-body .find-current')?.closest('.log-row').dataset.id === id,
    firstId,
  );
  await p.fill('#all-find-query', 'needle349');
  // 人为延迟一次查找，确认等待和完成时的输入框宽度相同。
  const findWidth = () => p.locator('#all-find-query').evaluate((el) => el.offsetWidth);
  const initialWidth = await findWidth();
  await p.evaluate(() => {
    const find = api['find-global'];
    api['find-global'] = async (args) => {
      api['find-global'] = find;
      await new Promise((resolve) => setTimeout(resolve, 450));
      return find(args);
    };
  });
  await p.press('#all-find-query', 'Enter');
  await p.waitForSelector('#all-find-count.find-busy');
  assert.equal(await findWidth(), initialWidth);
  await p.waitForFunction(
    () =>
      $('all-find-count').textContent.includes('已定位') &&
      views.all.data.rows.some((r) => r.text.endsWith('needle349')),
  );
  assert.equal(await findWidth(), initialWidth);
  await p.click('#all-find-close');
  assert.equal(await p.inputValue('#all-find-query'), '');
  await p.evaluate(() => {
    $('all-export-all').click();
  });
  await p.selectOption('#export-settings select[name=period]', 'range');
  await p.selectOption('#export-settings select[name=mode]', 'many');
  assert.equal(await p.inputValue('#export-settings input[name=mb]'), '100');
  assert.equal(await p.isVisible('#export-settings input[name=start]'), true);
  await p.keyboard.press('Escape');
  await p.waitForSelector('#export-settings', { state: 'detached' });
  // 检查实际原生菜单命令，不读取或替换测试机器上的剪贴板。
  await p.click('#keyword', { button: 'right' });
  await p.waitForTimeout(200);
  assert.ok(fs.readFileSync(path.join(profile, 'startup.log'), 'utf8').includes('paste-menu'));
  await p.keyboard.press('Escape');
  await p.fill('#keyword', 'error');
  await p.press('#keyword', 'Enter');
  await p.waitForFunction(
    () => views.hit.data?.count === 117 && document.body.dataset.layout === 'hit',
  );
  assert.ok((await p.locator('#hit-body mark').count()) > 0);
  await p.evaluate(() => changeDisplay({ ...displayOptions, layout: 'split' }));
  await checkMultiFileQuery();
  for (const layout of ['stacked', 'split']) {
    await p.evaluate((layout) => {
      applyDisplay({ ...displayOptions, layout });
      $('all-switch-view').click();
      if (
        !matchMedia('(prefers-reduced-motion: reduce)').matches &&
        !$('hit-panel').getAnimations().length
      )
        throw Error('Missing split animation');
    }, layout);
    await p.waitForTimeout(80);
    await p.evaluate(() => $('hit-switch-view').click());
    await p.waitForFunction(() => !document.querySelector('.panel-swap-running,.panes-reversed'));
  }
  await p.waitForTimeout(400);
  await p.screenshot({ path: 'build/native.png' });
  for (const name of ['all', 'hit']) {
    const follow = p.locator('#' + name + '-follow');
    // 同时检查字号与实际尺寸，避免悬停规则覆盖静态样式，导致右侧工具栏来回移动。
    const measure = () =>
      follow.evaluate((input) => {
        const label = input.closest('label');
        const size = (el) => {
          const r = el.getBoundingClientRect();
          return [r.width, r.height];
        };
        return [getComputedStyle(label).fontSize, ...size(label), ...size(input)];
      });
    await p.mouse.move(0, 0);
    const normal = await measure();
    await follow.hover();
    assert.deepEqual(await measure(), normal);
    await follow.focus();
    await p.mouse.move(0, 0);
    assert.deepEqual(await measure(), normal);
  }
  await p.evaluate(() => {
    const size = (id) => $(id).querySelector('svg').getBoundingClientRect().width;
    if (!size('hit-last') || size('hit-last') !== size('hit-copy'))
      throw Error('Icon widths ' + size('hit-last') + ' / ' + size('hit-copy'));
  });
  await p.evaluate(() =>
    document.querySelectorAll('.panel-head').forEach((head) => {
      const center = (el) => {
        const r = el.getBoundingClientRect();
        return r.top + r.height / 2;
      };
      for (const el of head.querySelectorAll(
        '[id$="-last"],[id$="-copy"],[id$="-export-all"],[id$="-follow"],.note-sidebar-switch',
      ))
        if (el.offsetWidth && Math.abs(center(el) - center(head)) > 1)
          throw Error('Toolbar alignment ' + el.id);
    }),
  );
  const project = await p.evaluate(async () => {
    const row = views.hit.data.rows[0];
    await api.annotations({ key: row.noteKey, text: '追踪连接错误', row });
    const styles = await api['annotation-style']();
    for (const key of ['dotColor', 'lineColor', 'bubbleBorderColor', 'textColor'])
      if (styles[row.noteKey][key] !== '#ff0000')
        throw Error('Wrong default annotation style ' + key);
    await api['annotation-style']({
      key: row.noteKey,
      value: {
        ...styles[row.noteKey],
        dotColor: '#123456',
        textColor: '#be1234',
        lineColor: '#123abc',
        bubbleBorderColor: '#654321',
      },
    });
    const next = views.hit.data.rows[1];
    await api.annotations({ key: next.noteKey, text: '样式继承', row: next });
    const updated = await api['annotation-style']();
    for (const field of ['dotColor', 'lineColor', 'bubbleBorderColor', 'textColor'])
      if (updated[next.noteKey][field] !== updated[row.noteKey][field])
        throw Error('Style not inherited ' + field);
    await api.annotations({ key: next.noteKey, text: '' });
    if ((await api['annotation-jump']({ key: row.noteKey })).row.id !== row.id)
      throw Error('Jump failed');
    await api.favorites({ type: 'save', name: '组合', description: '网络', rules, mode: 'any' });
    return (await api['project-caches']()).find((r) => r.current);
  });
  console.log(
    '350-file load, cross-page find, query, split layout, annotations and favorites passed',
  );
  await p.evaluate(async (id) => {
    await api['project-rename']({ id, name: '回归测试' });
    $('query-regex').click();
    if (rules[0].regex) throw Error('modified previous condition');
    $('keyword').value = 'x'.repeat(400) + '|needle349';
    $('apply').click();
  }, project.id);
  await p.waitForFunction(() => views.hit.data?.count === 118);
  await p.locator('.chip').first().click({ button: 'right' });
  await p.hover('#rule-context-menu [aria-haspopup=menu]');
  await p.locator('#rule-context-menu [role=menuitemcheckbox]').first().click();
  await p.locator('#rule-context-menu [role=menuitemcheckbox]').nth(2).click();
  assert.equal(await p.locator('#rule-context-menu [aria-checked=true]').count(), 2);
  await p.keyboard.press('Enter');
  await p.waitForFunction(() => rules[0].wholeWord);
  await p.waitForFunction(() => rules[0].sensitive && rules[1].regex && !rules[1].sensitive);
  await p.locator('.chip').first().click({ button: 'right' });
  await p.hover('#rule-context-menu [aria-haspopup=menu]');
  await p.locator('#rule-context-menu [role=menuitemcheckbox]').first().click();
  await p.keyboard.press('Escape');
  assert.equal(await p.evaluate(() => rules[0].sensitive), true);
  await p.evaluate(async () => {
    rules = rules.slice(0, 1);
    $('query-regex').checked = false;
    renderRules();
    await apply(true);
  });
  await p.evaluate(() => {
    $('favorites-toggle').click();
  });
  await p.waitForSelector('.favorite-tags');
  await p.evaluate(() => {
    favoriteItems[0].rules[0].text = 'keyword'.repeat(120);
    renderFavorites();
  });
  await p.click('.favorite-more');
  assert.equal(await p.locator('.favorite-tags.expanded').count(), 1);
  await p.click('.favorite-more');
  await p.evaluate(() => $('favorites-toggle').click());
  await mockDevice();
  await p.click('#process-search');
  const processRow = (pid) => p.locator('#process-options [data-pid="' + pid + '"]');
  await processRow(1359).click();
  await processRow(1357).click();
  await p.click('#process-filter');
  await p.waitForFunction(
    async () => (await api.settings()).pids.length === 2 && views.hit.data?.count === 117,
  );
  await p.click('#process-filter');
  await p.click('#process-filter');
  const togglePid = '.process-chip[data-pid="1359"] button:first-child';
  await p.click(togglePid);
  await p.waitForFunction(async () => (await api.settings()).pids.join() === '1357');
  await p.click(togglePid);
  await p.waitForFunction(async () => (await api.settings()).pids.length === 2);
  await p.click('#process-filter');
  await p.waitForSelector('#process-options [data-pid="1352"]');
  assert.deepEqual(
    await p.evaluate(() =>
      [...$('process-options').children]
        .slice(0, 2)
        .map((row) => [row.dataset.pid, row.ariaSelected]),
    ),
    [
      ['1359', 'true'],
      ['1357', 'true'],
    ],
  );
  await processRow(1357).click();
  await p.click('#keyword');
  await p.waitForFunction(() => !queryPending && views.hit.data?.count === 0);
  await p.click('#process-filter');
  await processRow(1357).click();
  await p.click('#keyword');
  await p.waitForFunction(() => !queryPending && views.hit.data?.count === 117);
  await p.click('#process-filter');
  for (let pid = 1350; pid <= 1360; pid++)
    if (pid !== 1357 && pid !== 1359) await processRow(pid).click();
  assert.equal(await p.locator('#process-options [aria-selected=true]').count(), 10);
  const warning = p.locator('#process-options [role=alert]');
  assert.equal(await warning.isVisible(), true);
  assert.match(await warning.innerText(), /不能超过 10 个/);
  await processRow(1359).click();
  assert.equal(await warning.isVisible(), false);
  await p.keyboard.press('Escape');
  assert.deepEqual(await p.evaluate(() => selectedPids), ['1359', '1357']);
  // 同名重启后即使旧 PID 被其他进程复用，也只能跟随原进程名。
  await p.evaluate(async () => {
    api.processes = async () => [
      { name: 'Worker9', pid: '2359' },
      { name: 'Other', pid: '1359' },
      { name: 'Worker7', pid: '1357' },
    ];
    await window.refreshProcessIds();
  });
  assert.deepEqual(await p.evaluate(() => selectedPids), ['2359', '1357']);
  const alternate = path.join(root, 'alternate');
  assert.equal(await p.evaluate((path) => api['cache-location']({ path }), alternate), alternate);
  await p.evaluate(() => api['cache-location']({ path: '' }));
  await close();
  // 在测试项目中复现重启前已经耗尽一轮采集时间的情形，不触碰用户的实际项目。
  const metaPath = path.join(profile, 'projects', project.id, 'project.json');
  const saved = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  fs.writeFileSync(metaPath, JSON.stringify({ ...saved, captureElapsed: 7200000 }));
  await open([]);
  await p.waitForFunction(() => views.all.data?.count === 700 && views.hit.data?.count === 117);
  assert.deepEqual(await p.evaluate(() => selectedPids), ['2359', '1357']);
  assert.equal(await p.evaluate(() => processNames['2359']), 'Worker9');
  assert.equal(
    (await p.evaluate(() => api['project-caches']())).find((x) => x.current).id,
    project.id,
  );
  assert.equal(
    (await p.evaluate(() => api['project-caches']())).find((x) => x.current).name,
    '回归测试',
  );
  assert.deepEqual(await p.evaluate(async () => Object.values(await api.annotations())), [
    '追踪连接错误',
  ]);
  assert.equal((await p.evaluate(() => api.favorites({ type: 'list' })))[0].name, '组合');
  await p.evaluate(() => api['project-new']());
  let other;
  for (let i = 0; i < 100 && !other; i++) {
    await sleep(100);
    other = (await p.evaluate(() => api['project-caches']())).find(
      (x) => !x.current && x.active && x.window,
    );
  }
  assert.ok(other);
  assert.equal(other.files.length, 0);
  assert.equal(await p.evaluate(async () => (await api.stats()).total), 700);
  const closed = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-Command', '(Get-Process -Id ' + Number(other.pid) + ').CloseMainWindow()'],
    { windowsHide: true },
  );
  assert.match(closed.stdout.toString(), /True/i);
  for (let i = 0; i < 100; i++) {
    if ((await p.evaluate(() => api['project-caches']())).some((x) => !x.current && !x.active))
      break;
    await sleep(80);
    assert.ok(i < 99);
  }
  console.log('New project, independent window, saved name and existing cache passed');
  await p.evaluate(async () => {
    await api['search-history']({ text: '中文' });
    await api.shortcuts({ bindings: { demo: 'Ctrl+Shift+Q' } });
    await api.preferences({ manualSearch: true });
    await api.theme({ preset: 'light', background: '#f6f8fb' });
    await api.preferences({ language: 'en' });
  });
  await p.waitForFunction(
    () =>
      document.documentElement.lang === 'en' &&
      typeof views !== 'undefined' &&
      views.all.data?.count === 700,
  );
  assert.equal(await p.locator('#keyword').getAttribute('placeholder'), 'Keyword, Enter to search');
  assert.equal(
    await p.locator('#all-body').evaluate((n) => getComputedStyle(n).backgroundColor),
    'rgb(255, 255, 255)',
  );
  assert.equal(await p.locator('#all-page').isVisible(), false);
  assert.equal(await p.evaluate(() => views.all.data.count), 700);
  assert.equal(await p.evaluate(() => window.manualSearch), true);
  await p.screenshot({ path: 'build/native-en.png' });
  // 连点反向，最后一次点击决定设备栏的可见性。
  await p.evaluate(() => {
    const toggle = $('device-toggle');
    if (document.body.classList.contains('show-device')) toggle.click();
    toggle.click();
    toggle.click();
  });
  await p.waitForSelector('.connection', { state: 'hidden', timeout: 3000 });
  await p.click('#device-toggle');
  await p.waitForSelector('.connection', { state: 'visible', timeout: 3000 });
  await p.evaluate(() => api.preferences({ manualSearch: false }));
  if (useTool) {
    await p.evaluate(async () => {
      await refresh(true);
      const index = devices.findIndex((d) => d.kind === 'hdc' && d.id === '鸿蒙1');
      if (index < 0) throw Error('Test HDC device missing');
      $('devices').value = String(index);
      if (!document.body.classList.contains('show-device')) $('device-toggle').click();
    });
  } else await mockDevice();
  await p.evaluate(() => {
    window.updateDeviceIcons({ fileMode: true, indexing: true, running: false });
    if ($('start').disabled || $('start').hidden) throw Error('File indexing blocked capture');
    if (!paused) $('pause').click();
  });
  await p.click('#start');
  await p.click('.app-question [data-value="current"]');
  await p.waitForFunction(
    async () =>
      !paused &&
      (await api.stats()).running &&
      views.all.data?.count > 0 &&
      !document.body.classList.contains('file-mode'),
  );
  if (useTool) await p.waitForFunction(() => views.all.data?.rows[0]?.text === 'hello');
  await p.click('#stop');
  await p.waitForFunction(async () => !(await api.stats()).running);
  assert.equal((await p.evaluate(() => api.settings())).pids.length, 2);
  console.log(
    'Multiple PIDs, selection limit, restore, capture after elapsed limit and file mode passed',
  );
  for (let i = 0; i < 3; i++) {
    await p.evaluate(() => api.clear({ confirmed: true }));
    await p.waitForFunction(() => views.all.data?.count === 0);
    if (i === 0) {
      // 空窗口应显示已经本地化的技巧，且能按时切换下一条。
      const tip = p.locator('#all-body .empty small:not([data-loading-hint])');
      await tip.waitFor({ state: 'visible' });
      const first = await tip.innerText();
      assert.ok(first && !/^text\d+$/.test(first));
      await p.waitForFunction(
        (text) => {
          const next = document.querySelector('#all-body .empty small')?.textContent;
          return next && next !== text && !/^text\d+$/.test(next);
        },
        first,
        { timeout: 11000 },
      );
      console.log('Usage tip rotation passed');
    }
    await p.evaluate(() => $('demo').click());
    await p.waitForFunction(() => views.all.data?.count >= 300);
    if (i === 0) {
      await p.waitForFunction(() => views.all.data?.count >= 1300);
      assert.equal(
        await p.evaluate(() => visibleLogs('all').at(-1)?.id === views.all.data.count),
        true,
      );
      await p.evaluate(() => {
        $('pause').click();
        $('all-body').scrollTop = 0;
      });
      await p.waitForFunction(() => visibleLogs('all')[0]?.id === 1);
      assert.equal(await p.isChecked('#all-follow'), true);
      await p.evaluate(() => $('pause').click());
      await p.waitForFunction(() => visibleLogs('all').at(-1)?.id === views.all.data.count);
      await p.click('#all-follow');
      await p.waitForFunction(() => !$('all-follow').checked);
      await p.evaluate(async () => {
        await changeDisplay({ ...displayOptions, layout: 'split' });
        $('keyword').value = '.';
        $('query-regex').checked = true;
        $('apply').click();
      });
      await p.waitForFunction(
        () =>
          views.hit.data?.count > 1300 && visibleLogs('hit').at(-1)?.id === views.hit.data.count,
      );
      await p.evaluate(() => $('pause').click());
      await p.hover('#hit-body');
      await p.mouse.wheel(0, -460);
      await p.waitForFunction(() => visibleLogs('hit').at(-1)?.id < views.hit.data.count);
      assert.equal(await p.isChecked('#hit-follow'), false);
      await p.evaluate(() => {
        $('hit-body').scrollTop = 0;
      });
      await p.waitForFunction(() => visibleLogs('hit')[0]?.id === 1);
      assert.equal(await p.isChecked('#hit-follow'), false);
      await p.click('#hit-last');
      await p.evaluate(() => $('pause').click());
      await p.waitForFunction(() => visibleLogs('hit').at(-1)?.id === views.hit.data.count);
    }
    await p.evaluate(() => api.stop());
    assert.equal(await p.evaluate(async () => (await api.stats()).running), false);
  }
  // 工具栏滑动中反向操作，最终状态以最后一次点击为准。
  await p.evaluate(async () => {
    const toggle = $('reading-focus'),
      grid = document.querySelector('.top-controls');
    const top = grid.getBoundingClientRect().top;
    toggle.click();
    await new Promise((resolve) => setTimeout(resolve, 65));
    const mid = grid.getBoundingClientRect().top;
    if (
      !matchMedia('(prefers-reduced-motion: reduce)').matches &&
      !(mid < top && mid > -innerHeight)
    )
      throw Error('Toolbar did not slide ' + [top, mid]);
    toggle.click();
    toggle.click();
  });
  await p.waitForFunction(() => document.body.classList.contains('immersive-away'));
  await p.keyboard.press('Control+Shift+h');
  await p.waitForFunction(
    () =>
      !document.body.classList.contains('immersive-away') &&
      !document.querySelector('.top-controls').getAnimations().length,
  );
  await p.evaluate(() => $('fullscreen').click());
  await p.waitForFunction(() => document.body.classList.contains('focus-mode'));
  await p.waitForFunction(() => !document.querySelector('main').getAnimations().length);
  await p.click('#reading-focus');
  await p.waitForFunction(() => document.body.classList.contains('immersive-away'));
  await p.click('#reading-focus');
  await p.waitForFunction(
    () =>
      !document.querySelector('.top-controls').getAnimations().length &&
      !document.body.classList.contains('immersive-away'),
  );
  await p.keyboard.press('Escape');
  await p.waitForFunction(() => !document.body.classList.contains('focus-mode'));
  assert.equal(fs.readFileSync(files[0], 'utf8').includes('needle0'), true);
  // 只在临时项目模拟空间用尽及缓存损坏，拒绝打开新项目后原日志必须原样保留。
  const projectDir = path.dirname(metaPath);
  const padding = path.join(projectDir, 'test-padding.bin');
  fs.writeFileSync(padding, Buffer.alloc(11 * 1024 * 1024));
  await p.evaluate(() => api['capture-limits']({ hours: 2, gib: 0.01 }));
  async function checkRecovery(message) {
    await p.evaluate(() => $('demo').click());
    await p.waitForSelector('.app-question[open]');
    assert.match(await p.locator('.app-question p').innerText(), message);
    await p.click('.app-question button:first-child');
  }
  await checkRecovery(/storage limit/);
  assert.equal(await p.evaluate(async () => (await api.stats()).running), false);
  fs.unlinkSync(padding);
  await close();
  const logPath = path.join(projectDir, 'logs.bin');
  const damaged = Buffer.alloc(32, 255);
  fs.writeFileSync(logPath, damaged);
  await open([]);
  await checkRecovery(/project cache/);
  assert.deepEqual(fs.readFileSync(logPath), damaged);
  console.log('Storage limit and unreadable cache recovery passed');
  await close();
  // 通过实际的滚动容器快速连续跳到远处，验证最后一次位置不依赖后续滚轮事件。
  const large = path.join(root, 'wide.log');
  fs.writeFileSync(large, 'long ' + 'w'.repeat(3000) + '\n' + 'short line\n'.repeat(99999));
  await open([large]);
  await p.waitForFunction(() => views.all.data?.count === 100000);
  await p.evaluate(() => {
    applyDisplay({ ...displayOptions, wrap: false });
    const body = $('all-body');
    body.scrollTop = 0;
  });
  await p.waitForFunction(() => visibleLogs('all')[0]?.id === 1);
  // 仅拦截剪贴板写入，原生内容由引擎测试验证，避免覆盖用户剪贴板。
  await p.evaluate(() => {
    window.originalCopy = api['copy-range'];
    api['copy-range'] = async (value) => {
      window.copiedRange = value;
      return true;
    };
    $('all-body').focus();
  });
  await p.keyboard.press('Control+a');
  await p.keyboard.press('Control+c');
  await p.waitForFunction(() => window.copiedRange?.end === 100000);
  // 选择保持时跨越虚拟切片，再点按钮也应复制所有行。
  await p.evaluate(() => {
    window.copiedRange = null;
    $('all-body').scrollTop = 500000;
  });
  await p.waitForFunction(() => visibleLogs('all')[0]?.id > 10000);
  await p.evaluate(() => $('all-copy').click());
  await p.waitForFunction(() => window.copiedRange?.end === 100000);
  await p.evaluate(() => {
    $('all-body').scrollTop = 0;
  });
  await p.waitForFunction(() => visibleLogs('all')[0]?.id === 1);
  await p.keyboard.press('Escape');
  // 按住鼠标拖选时跨越多个预读区，检查正文和原始选区起点。
  const startBox = await p.locator('#all-body .log-row').nth(1).boundingBox();
  await p.mouse.move(startBox.x + 145, startBox.y + 9);
  await p.mouse.down();
  await p.mouse.move(startBox.x + 190, startBox.y + 115, { steps: 4 });
  // 每帧滚动同时按住鼠标，验证不会因连续丢弃响应而一直停留在占位区。
  await p.evaluate(async () => {
    const body = $('all-body');
    for (let i = 0; i < 90; i++) {
      body.scrollTop += 520;
      await new Promise(requestAnimationFrame);
    }
  });
  await p.waitForFunction(
    () => visibleLogs('all')[0]?.id > 1000 && !document.querySelector('.seek-preview'),
  );
  await p.mouse.move(startBox.x + 160, startBox.y + 166, { steps: 5 });
  await p.evaluate(() => {
    const body = $('all-body');
    body.scrollTop = body.scrollHeight * 0.48;
  });
  await p.waitForFunction(
    () => visibleLogs('all')[0]?.id > 40000 && !document.querySelector('.seek-preview'),
  );
  await p.mouse.move(startBox.x + 150, startBox.y + 145);
  await p.mouse.up();
  await p.keyboard.press('Control+c');
  await p.waitForFunction(() => window.copiedRange?.start === 1 && window.copiedRange?.end > 40000);
  await p.keyboard.press('Escape');
  await p.evaluate(() => {
    api['copy-range'] = window.originalCopy;
    $('all-body').scrollTop = 0;
  });
  await p.waitForFunction(
    () => visibleLogs('all')[0]?.id === 1 && !document.querySelector('.seek-preview'),
  );
  await p.evaluate(() => {
    const body = $('all-body');
    body.scrollLeft = body.scrollWidth;
    if (body.scrollLeft < 1000) throw Error('Horizontal range');
    const gutter = body.querySelectorAll('.line-no')[1];
    // 即使首屏只显示短行号，也应按末行 100000 的六位宽度居中显示。
    const style = getComputedStyle(gutter);
    if (style.textAlign !== 'center' || style.getPropertyValue('--line-number-width') !== '6ch')
      throw Error('Unexpected line number alignment or width');
    const sample = gutter.cloneNode(false);
    sample.textContent = '100000';
    sample.style.width = 'max-content';
    gutter.after(sample);
    const difference = gutter.offsetWidth - sample.offsetWidth;
    sample.remove();
    if (Math.abs(difference) > 1) throw Error('Line number width mismatch: ' + difference);
    if (Math.abs(gutter.getBoundingClientRect().left - body.getBoundingClientRect().left) > 12)
      throw Error('Gutter not pinned');
  });
  const pendingSeek = await p.evaluateHandle(() => {
    const body = $('all-body');
    // 模拟选中部分正文后直接拖动滚动条，不能依赖第二次滚轮事件恢复。
    const text = body.querySelector('.log-text').lastChild;
    getSelection().setBaseAndExtent(text, 0, text, 3);
    if (selectedLogBody() !== body) throw Error('Missing selection before seek');
    // 暂停第一次远距离取数，直到连续反向拖动结束，避免依赖机器速度或动画时长。
    const page = api.page;
    const gate = {};
    api.page = async (args) => {
      if (!args.filtered && views.all.fetching) {
        api.page = page;
        await new Promise((resolve) => (gate.release = resolve));
      }
      return page(args);
    };
    body.scrollTop = body.scrollHeight * 0.7;
    return gate;
  });
  try {
    await p.waitForFunction((gate) => !!gate.release, pendingSeek);
    const preview = p.locator('#all-panel .seek-preview');
    await preview.waitFor({ state: 'visible' });
    await p.evaluate(async () => {
      const body = $('all-body');
      for (const fraction of [0.08, 0.9, 0.5, 0.99, 0.15, 1]) {
        body.scrollTop = body.scrollHeight * fraction;
        await new Promise(requestAnimationFrame);
      }
    });
    assert.ok(await preview.isVisible(), 'Preview disappeared while the log request was pending');
  } finally {
    await pendingSeek.evaluate((gate) => gate.release?.());
    await pendingSeek.dispose();
  }
  await p.waitForFunction(
    () =>
      visibleLogs('all').at(-1)?.id === 100000 &&
      $('all-body').scrollLeft === 0 &&
      !document.querySelector('#all-panel .seek-preview'),
  );
  await p.evaluate(() => {
    applyDisplay({ ...displayOptions, wrap: true });
    $('all-body').scrollTop = 0;
  });
  await p.waitForFunction(() => visibleLogs('all')[0]?.id === 1);
  assert.equal(
    await p
      .locator('#all-body .line-no')
      .first()
      .evaluate((n) => getComputedStyle(n).whiteSpace),
    'nowrap',
  );
  await checkImportUi();
  await close();
  // 外部目录入口与安装版资源管理器回退命令相同，必须递归检测并等待用户同意。
  await checkFolderReport();
  await close();
  await checkMultiSources();
  await close();
  await checkSourceAndDrag();
  await close();
  await checkLogActions();
  console.log('100k row rapid seeking, horizontal clamping and sticky numbers passed');
  assert.deepEqual(errors, []);
  console.log(
    'Project restore, English UI, theme, preferences, 3 clear/start/stop cycles, fullscreen and source preservation passed',
  );
}
(async () => {
  try {
    await run();
  } catch (e) {
    console.error(e);
    if (p && !p.isClosed()) {
      console.error(
        await p.evaluate(() => [
          location.href,
          document.title,
          document.body?.innerText.slice(0, 800),
          typeof window.logcatch,
        ]),
      );
      await p.screenshot({ path: 'build/failed.png' }).catch(() => {});
    }
    process.exitCode = 1;
  } finally {
    await close();
    if (!process.exitCode) {
      for (let i = 0; i < 80; i++) {
        try {
          fs.rmSync(root, { recursive: true, force: true });
          break;
        } catch (e) {
          if (i === 79) throw e;
          await sleep(200);
        }
      }
    } else console.error(root);
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
