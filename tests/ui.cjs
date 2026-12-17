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
  : path.resolve(__dirname, '../dist/LogCatchNative-1.18.17-win-x64.exe');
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

async function run() {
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
  assert.match(await p.innerText('#metrics'), /350/);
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
        '[id$="-last"],[id$="-copy"],[id$="-export-menu"],[id$="-follow"],.note-sidebar-switch',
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
      assert.equal(await p.isChecked('#hit-follow'), true);
      await p.evaluate(() => {
        $('hit-body').scrollTop = 0;
      });
      await p.waitForFunction(() => visibleLogs('hit')[0]?.id === 1);
      assert.equal(await p.isChecked('#hit-follow'), true);
      await p.evaluate(() => $('pause').click());
      await p.waitForFunction(() => visibleLogs('hit').at(-1)?.id === views.hit.data.count);
    }
    await p.evaluate(() => api.stop());
    assert.equal(await p.evaluate(async () => (await api.stats()).running), false);
  }
  // 工具栏滑动中反向操作，最终状态以最后一次点击为准。
  await p.evaluate(async () => {
    const toggle = $('reading-focus'),
      grid = document.querySelector('.reading-grid');
    const top = grid.getBoundingClientRect().top;
    toggle.click();
    await new Promise((resolve) => setTimeout(resolve, 65));
    const mid = grid.getBoundingClientRect().top;
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches && !(mid < top && mid > 0))
      throw Error('Toolbar did not slide ' + [top, mid]);
    toggle.click();
    toggle.click();
  });
  await p.waitForFunction(() => document.body.classList.contains('reading-focus'));
  await p.keyboard.press('Control+Shift+h');
  await p.waitForFunction(
    () =>
      !document.body.classList.contains('reading-focus') &&
      !document.querySelector('.top-controls').getAnimations().length,
  );
  await p.evaluate(() => $('fullscreen').click());
  await p.waitForFunction(() => document.body.classList.contains('focus-mode'));
  await p.waitForFunction(() => !document.querySelector('main').getAnimations().length);
  await p.click('#reading-focus');
  await p.waitForFunction(() => document.body.classList.contains('reading-focus'));
  await p.click('#reading-focus');
  await p.waitForFunction(
    () =>
      !document.querySelector('.top-controls').getAnimations().length &&
      !document.body.classList.contains('reading-focus'),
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
    await p.evaluate(() => {
      window.confirm = (prompt) => {
        window.recoveryMessage = prompt;
        return false;
      };
      $('demo').click();
    });
    await p.waitForFunction(() => !!window.recoveryMessage);
    assert.match(await p.evaluate(() => window.recoveryMessage), message);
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
