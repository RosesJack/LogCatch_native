// 分屏分隔条的鼠标和键盘拖动，校验并保存两块面板比例。
(() => {
  const panels = document.querySelector('.panels'),
    bar = document.querySelector('.bridge');
  let drag = null,
    frame = null;
  const active = () => ['split', 'stacked'].includes(displayOptions.layout);
  const vertical = () => displayOptions.layout === 'stacked';
  const key = () => (vertical() ? 'stackedRatio' : 'splitRatio');
  function bounds() {
    const stacked = vertical(),
      rect = panels.getBoundingClientRect();
    const available = Math.max(
      1,
      (stacked ? rect.height : rect.width) - (stacked ? bar.offsetHeight : bar.offsetWidth),
    );
    const chrome = stacked
      ? Math.max(
          ...['all', 'hit'].map(
            (name) => $(name + '-panel').offsetHeight - $(name + '-body').clientHeight + 50,
          ),
        )
      : 240;
    const min = Math.min(0.4, Math.max(0.15, chrome / available));
    return { available, min, max: 1 - min };
  }
  function draw() {
    frame = null;
    if (!active()) return;
    const limits = bounds(),
      ratio = Math.max(limits.min, Math.min(limits.max, displayOptions[key()] ?? 0.5));
    panels.style.setProperty('--pane-leading', ratio + 'fr');
    panels.style.setProperty('--pane-trailing', 1 - ratio + 'fr');
    bar.setAttribute('aria-orientation', vertical() ? 'horizontal' : 'vertical');
    bar.setAttribute('aria-valuemin', Math.round(limits.min * 100));
    bar.setAttribute('aria-valuemax', Math.round(limits.max * 100));
    bar.setAttribute('aria-valuenow', Math.round(ratio * 100));
    bar.setAttribute(
      'aria-valuetext',
      L('text0440') + Math.round(ratio * 100) + L('text0441') + Math.round((1 - ratio) * 100) + '%',
    );
  }
  const schedule = () => {
    if (frame === null) frame = requestAnimationFrame(draw);
  };
  function refreshLogs() {
    for (const name of ['all', 'hit']) {
      const body = $(name + '-body');
      if (!body.clientHeight) continue;
      if ($(name + '-follow').checked) body.scrollTop = body.scrollHeight;
      if (body.classList.contains('virtual-page') && views[name].data) {
        delete body.dataset.virtualWindow;
        renderView(name, views[name].data, true);
      }
    }
  }
  function save() {
    const options = { ...displayOptions };
    api.display(options).catch((error) => notice(L('text0442') + error.message));
  }
  function finish(cancel = false) {
    if (!drag) return;
    const previous = drag;
    drag = null;
    if (cancel) displayOptions = { ...displayOptions, [previous.key]: previous.original };
    document.body.classList.remove('split-dragging', 'split-dragging-stacked');
    if (bar.hasPointerCapture(previous.id)) bar.releasePointerCapture(previous.id);
    if (frame !== null) {
      cancelAnimationFrame(frame);
      frame = null;
    }
    draw();
    refreshLogs();
    if (!cancel) save();
  }
  bar.id = 'log-splitter';
  bar.tabIndex = 0;
  bar.setAttribute('role', 'separator');
  bar.setAttribute('aria-label', L('text0443'));
  bar.setAttribute('aria-controls', 'all-panel hit-panel');
  bar.title = L('text0444');
  for (const child of bar.children) child.setAttribute('aria-hidden', 'true');
  window.updateSplitLayout = () => {
    if (drag && drag.layout !== displayOptions.layout) finish(true);
    bar.tabIndex = active() ? 0 : -1;
    schedule();
  };
  bar.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || !active()) return;
    event.preventDefault();
    getSelection().removeAllRanges();
    selecting = false;
    bar.focus({ preventScroll: true });
    const limits = bounds(),
      original = displayOptions[key()] ?? 0.5;
    drag = {
      id: event.pointerId,
      layout: displayOptions.layout,
      key: key(),
      original,
      ratio: Math.max(limits.min, Math.min(limits.max, original)),
      start: vertical() ? event.clientY : event.clientX,
      limits,
    };
    bar.setPointerCapture(event.pointerId);
    document.body.classList.add('split-dragging');
    document.body.classList.toggle('split-dragging-stacked', vertical());
    cancelResultAnimations();
  });
  function move(event) {
    if (!drag || event.pointerId !== drag.id) return;
    const delta = (vertical() ? event.clientY : event.clientX) - drag.start;
    const ratio = Math.max(
      drag.limits.min,
      Math.min(drag.limits.max, drag.ratio + delta / drag.limits.available),
    );
    displayOptions = { ...displayOptions, [drag.key]: ratio };
    schedule();
  }
  bar.addEventListener('pointermove', move);
  bar.addEventListener('pointerup', (event) => {
    if (drag && event.pointerId === drag.id) {
      move(event);
      finish();
    }
  });
  bar.addEventListener('pointercancel', () => finish(true));
  bar.addEventListener('lostpointercapture', () => finish(true));
  window.addEventListener('blur', () => finish(true));
  bar.addEventListener('dblclick', () => {
    if (!active()) return;
    displayOptions = { ...displayOptions, [key()]: 0.5 };
    draw();
    refreshLogs();
    save();
  });
  bar.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && drag) {
      event.preventDefault();
      finish(true);
      return;
    }
    if (!active() || drag) return;
    const decrease = vertical() ? 'ArrowUp' : 'ArrowLeft',
      increase = vertical() ? 'ArrowDown' : 'ArrowRight';
    if (![decrease, increase, 'Home', 'End', 'Enter'].includes(event.key)) return;
    event.preventDefault();
    const limits = bounds();
    let ratio = displayOptions[key()] ?? 0.5;
    if (event.key === 'Home') ratio = limits.min;
    else if (event.key === 'End') ratio = limits.max;
    else if (event.key === 'Enter') ratio = 0.5;
    else ratio += (event.key === increase ? 1 : -1) * (event.shiftKey ? 0.1 : 0.02);
    displayOptions = {
      ...displayOptions,
      [key()]: Math.max(limits.min, Math.min(limits.max, ratio)),
    };
    draw();
    refreshLogs();
    save();
  });
  new ResizeObserver(() => {
    schedule();
  }).observe(panels);
  window.updateSplitLayout();
})();
