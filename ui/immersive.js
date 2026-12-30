// 沉浸式阅读仅改变视口与工具栏的叠放，横向轨道只同步宽度和位置，不复制日志节点。
(() => {
  const root = document.body;
  const grid = document.querySelector('.reading-grid');
  const toolbar = document.querySelector('.top-controls');
  const status = document.querySelector('.statusbar');
  const toggle = $('reading-focus');
  const slot = document.createComment('reading-focus');
  toggle.before(slot);
  const panels = [$('all-panel'), $('hit-panel')];
  const panes = panels.map((panel) => ({
    panel,
    head: panel.querySelector('.panel-head'),
    log: panel.querySelector('.log-body'),
  }));
  const bars = [toolbar, $('rules'), status, ...panes.map((p) => p.head)];
  let pinned = false,
    hidden = false,
    tracking = null,
    drag = null;
  // 切换时只改变两端留白。补偿实际滚动位置，使中间的日志行保持在原处。
  function setHidden(next) {
    tracking = null;
    if (pinned || next === hidden) return;
    const anchors = panes
      .filter(({ log }) => log.clientHeight)
      .map(({ log }) => ({
        log,
        top: log.scrollTop,
        inset: parseFloat(getComputedStyle(log).paddingTop),
        bottom: log.scrollTop > 0 && log.scrollHeight - log.clientHeight - log.scrollTop < 2,
      }));
    // 收起后把原按钮移出不可交互的状态栏，恢复时放回原位。
    const focused = document.activeElement === toggle;
    if (next) root.append(toggle);
    else slot.after(toggle);
    toggle.setAttribute('aria-expanded', String(!next));
    hidden = next;
    root.classList.toggle('immersive-away', next);
    for (const bar of bars) bar.inert = next;
    window.updateControlIcons?.();
    if (focused) toggle.focus({ preventScroll: true });
    for (const { log, top, inset, bottom } of anchors) {
      const shift = parseFloat(getComputedStyle(log).paddingTop) - inset;
      log.scrollTop = bottom ? log.scrollHeight : top === 0 ? 0 : top + shift;
    }
  }
  const reveal = () => setHidden(false);
  // 毛玻璃与自动收起独立，工具栏尺寸变化才重新测量。
  function measure() {
    const top = Math.max(0, grid.offsetTop - parseFloat(getComputedStyle(grid).marginTop));
    const bottom = status.offsetHeight;
    const stacked = root.dataset.layout === 'stacked';
    const reversed = grid.querySelector('.panels').classList.contains('panes-reversed');
    const sizes = panes.map((p) => p.head.offsetHeight);
    const set = (node, key, value) => {
      const px = value + 'px';
      if (node.style.getPropertyValue(key) !== px) node.style.setProperty(key, px);
    };
    set(root, '--glass-top', top);
    set(root, '--glass-travel', top + Math.max(...sizes) + 2);
    set(grid, '--glass-bottom', bottom);
    panes.forEach(({ panel }, i) => {
      const first = !stacked || i === Number(reversed);
      set(panel, '--glass-before', first ? top : 0);
      set(panel, '--glass-after', !stacked || !first ? bottom : 0);
      set(panel, '--glass-head', sizes[i]);
    });
  }
  // 横向轨道浮在状态栏上沿，保留日志层的原生滚动和触控板操作。
  // 只在不换行时观察切片替换，纵向滚动不测量内容宽度。
  for (const { panel, log } of panes) {
    const rail = document.createElement('div');
    rail.className = 'log-horizontal-rail';
    rail.hidden = true;
    rail.tabIndex = -1;
    const extent = document.createElement('div');
    rail.append(extent);
    panel.append(rail);
    let frame = 0;
    const sync = () => {
      frame = 0;
      const width = log.clientWidth;
      const full = log.scrollWidth;
      const visible = width > 0 && full > width && !root.classList.contains('wrap-logs');
      if (rail.hidden === visible) {
        rail.hidden = !visible;
        panel.style.setProperty('--rail-height', visible ? '12px' : '0px');
      }
      if (!visible) return;
      rail.style.width = width + 'px';
      extent.style.width = full + 'px';
      rail.scrollLeft = log.scrollLeft;
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(sync);
    };
    const rows = new MutationObserver(schedule);
    const resize = new ResizeObserver(schedule);
    let watching;
    const update = () => {
      const enabled = !root.classList.contains('wrap-logs');
      if (watching === enabled) return;
      watching = enabled;
      rows.disconnect();
      resize.disconnect();
      if (enabled) {
        rows.observe(log, { childList: true });
        resize.observe(log);
      }
      schedule();
    };
    // 沉浸时触控板仍可横移，恢复后以正文位置为准。
    let wasHidden = hidden;
    new MutationObserver(() => {
      update();
      if (wasHidden && !hidden && watching) schedule();
      wasHidden = hidden;
    }).observe(root, { attributes: true, attributeFilter: ['class'] });
    update();
    rail.addEventListener(
      'scroll',
      () => {
        if (!rail.hidden && !hidden && Math.abs(log.scrollLeft - rail.scrollLeft) > 0.5)
          log.scrollLeft = rail.scrollLeft;
      },
      { passive: true },
    );
    log.addEventListener(
      'scroll',
      () => {
        if (!rail.hidden && !hidden && Math.abs(log.scrollLeft - rail.scrollLeft) > 0.5)
          rail.scrollLeft = log.scrollLeft;
      },
      { passive: true },
    );
  }
  root.classList.add('immersive');
  measure();
  const sizing = new ResizeObserver(measure);
  for (const bar of [...bars, grid]) sizing.observe(bar);
  // 动画临时类不应重置手动收起状态或强制读取布局。
  const currentLayout = () =>
    root.dataset.layout + grid.querySelector('.panels').classList.contains('panes-reversed');
  let layoutKey = currentLayout();
  const layout = new MutationObserver(() => {
    const key = currentLayout();
    if (key === layoutKey) return;
    layoutKey = key;
    reveal();
    measure();
  });
  layout.observe(root, { attributes: true, attributeFilter: ['data-layout'] });
  layout.observe(grid.querySelector('.panels'), { attributes: true, attributeFilter: ['class'] });
  let active;
  window.setImmersiveReading = (enabled) => {
    if (enabled === !!active) return;
    if (!enabled) {
      active.abort();
      active = null;
      drag = null;
      reveal();
      return;
    }
    active = new AbortController();
    const { signal } = active;
    const listen = (node, type, fn) =>
      node.addEventListener(type, fn, { signal, passive: true, capture: true });
    // 仅按手动滚动的实际位移累计，排除采集跟随、搜索定位和其他面板的滚动。
    // WebView2 的合成线程可能在 wheel 派发前已经滚动，以上一次 scroll 的位置为起点。
    const positions = new Map(panes.map(({ log }) => [log, log.scrollTop]));
    function arm(log) {
      if (hidden || pinned) return;
      const now = performance.now();
      if (tracking?.log !== log || now > tracking.until)
        tracking = { log, top: positions.get(log), distance: 0 };
      tracking.until = now + 650;
    }
    for (const { log } of panes) {
      listen(log, 'wheel', (e) => {
        if (e.deltaY && !e.ctrlKey && !e.shiftKey && !e.target.closest('.around-scroll')) arm(log);
      });
      listen(log, 'pointerdown', (e) => {
        // 拖动滑块时保持轨道和工具栏不动，跟随状态仍由日志窗口处理。
        if (e.clientX >= log.getBoundingClientRect().left + log.clientWidth) {
          tracking = null;
          drag = null;
          return;
        }
        if (e.pointerType === 'touch' && !e.target.closest('.around-scroll')) {
          drag = log;
          arm(log);
        }
      });
      listen(log, 'scroll', (event) => {
        if (event.target !== log) return;
        positions.set(log, log.scrollTop);
        const t = tracking;
        if (pinned || hidden || t?.log !== log || (drag !== log && performance.now() > t.until))
          return;
        const delta = log.scrollTop - t.top;
        t.top = log.scrollTop;
        if (!delta) return;
        t.distance = delta * t.distance < 0 ? delta : t.distance + delta;
        if (Math.abs(t.distance) < log.clientHeight || document.querySelector('dialog[open]'))
          return;
        if (bars.some((bar) => bar.contains(document.activeElement))) document.activeElement.blur();
        setHidden(true);
        // 只在第一次滚动收起时提示，手动切换和更改偏好不消耗这次提示。
        if (!localStorage.getItem('immersive-intro-seen')) {
          localStorage.setItem('immersive-intro-seen', '1');
          window.askLog('immersive-intro');
        }
      });
    }
    listen(window, 'keydown', (e) => {
      if (['PageUp', 'PageDown', 'ArrowDown', 'ArrowUp'].includes(e.key)) {
        const log = e.target.closest?.('.log-body');
        if (log) arm(log);
      }
    });
    listen(window, 'pointerup', () => {
      drag = null;
    });
    listen(window, 'pointercancel', () => {
      drag = null;
    });
  };
  // 即使关闭滚动收起，按钮、快捷键和恢复入口也始终可用。
  // 锁定仅作用于当前窗口。沿用跟随最新的长按时长与图钉，不改变自动收起偏好。
  let timer,
    pointer = null,
    held = false;
  function cancelHold() {
    clearTimeout(timer);
    pointer = null;
    toggle.classList.remove('follow-holding');
  }
  toggle.setAttribute('aria-pressed', 'false');
  // 捕获指针后，按压期间图标更新或轻微移动不会吞掉松手点击。
  toggle.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || !event.isPrimary) return;
    cancelHold();
    held = false;
    pointer = event.pointerId;
    if (event.isTrusted) toggle.setPointerCapture(pointer);
    toggle.classList.add('follow-holding');
    timer = setTimeout(() => {
      held = true;
      cancelHold();
      tracking = null;
      pinned = !pinned;
      toggle.setAttribute('aria-pressed', String(pinned));
      window.updateControlIcons();
      ux.play(
        toggle.querySelector('svg'),
        [
          { opacity: 0.35, translate: '0 -3px' },
          { opacity: 1, translate: '0 0' },
        ],
        { duration: 160 },
      );
      window.showLogTip(
        L(pinned ? (hidden ? 'barsLockedHidden' : 'barsLockedVisible') : 'barsUnlocked'),
      );
    }, 550);
  });
  toggle.addEventListener('pointermove', (event) => {
    if (pointer !== event.pointerId) return;
    const r = toggle.getBoundingClientRect();
    if (
      event.clientX < r.left - 5 ||
      event.clientX > r.right + 5 ||
      event.clientY < r.top - 5 ||
      event.clientY > r.bottom + 5
    ) {
      cancelHold();
      held = true;
    }
  });
  for (const type of ['lostpointercapture', 'pointerup', 'pointercancel'])
    toggle.addEventListener(type, (event) => {
      if (pointer === event.pointerId) cancelHold();
    });
  window.addEventListener('blur', cancelHold);
  toggle.addEventListener('contextmenu', (event) => {
    if (held || pointer !== null) event.preventDefault();
  });
  // 松手生成的 click 不能在解锁后立即切换布局。
  toggle.addEventListener(
    'click',
    (event) => {
      if (!held || !event.detail) return;
      held = false;
      event.preventDefault();
      event.stopImmediatePropagation();
    },
    true,
  );
  window.toggleImmersiveBars = () => {
    if (pinned) window.showLogTip(L('barsUnlockHint'));
    else setHidden(!hidden);
  };
  window.addEventListener(
    'pointermove',
    (e) => {
      // 底边保留给横向阅读及恢复按钮，鼠标经过不展开工具栏。
      if (hidden && !e.buttons && e.clientY <= 18) reveal();
    },
    { passive: true },
  );
  window.addEventListener(
    'keydown',
    (e) => {
      // Let the shortcut toggle the current state before any automatic reveal.
      if (window.isToolbarShortcut(e)) return;
      if (['Control', 'Shift', 'Alt'].includes(e.key)) return;
      if (['Escape', 'Tab'].includes(e.key) || e.ctrlKey || e.altKey) reveal();
    },
    true,
  );
  window.addEventListener('resize', reveal);
  window.setLogGlass = (enabled) => root.classList.toggle('glass-off', !enabled);
  window.setLogGlass(localStorage.getItem('log-glass') !== 'off');
  // 多项目共享设置，其他窗口保存偏好后立即同步。
  window.addEventListener('storage', ({ key, newValue }) => {
    if (key === 'immersive-mode') window.setImmersiveReading(newValue !== 'off');
    if (key === 'log-glass') window.setLogGlass(newValue !== 'off');
  });
  window.setImmersiveReading(localStorage.getItem('immersive-mode') !== 'off');
})();
