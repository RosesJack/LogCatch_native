// 统一动画开关、弹层开关与交互反馈，兼容减少动态效果偏好。
/* Short, bounded operation feedback. Never schedules animations for streaming log rows. */
(() => {
  const active = new Map(),
    visibility = new WeakMap(),
    closing = new Set(),
    reduce = matchMedia('(prefers-reduced-motion: reduce)');
  // 沿用已保存的开关；未设置时默认开启动画。
  const key = 'logcatch-ui-motion';
  let mode = localStorage.getItem(key) || 'on';
  let enabled;
  function cancel(node) {
    const animation = active.get(node);
    if (animation) {
      active.delete(node);
      animation.cancel();
    }
  }
  function play(node, frames, options = {}) {
    cancel(node);
    if (!node || !enabled || !node.isConnected || node.hidden) return null;
    const animation = node.animate(frames, {
      duration: 160,
      easing: 'cubic-bezier(.2,.7,.3,1)',
      ...options,
    });
    active.set(node, animation);
    const done = () => {
      if (active.get(node) === animation) active.delete(node);
    };
    animation.onfinish = done;
    animation.oncancel = done;
    return animation;
  }
  function finishClose(node, state) {
    if (visibility.get(node) !== state || state.open) return;
    clearTimeout(state.timer);
    closing.delete(node);
    delete node.dataset.uxClosing;
    node.hidden = true;
    node.inert = false;
    node.setAttribute('aria-hidden', 'true');
    cancel(node);
  }
  // 使用独立的位移和缩放属性，保留弹窗自身居中定位用的 transform。
  // 快速反向操作时从当前帧继续，避免动画先跳回起点。
  function surface(node, opening) {
    const bar = node.matches('.page-find,.clean-bar');
    const menu = node.matches('.copy-menu,.compact-menu,.process-popup');
    const resting = { opacity: 1, translate: '0px 0px', scale: '1' };
    const folded = {
      opacity: 0,
      translate: bar ? '0px -5px' : menu ? '0px -4px' : '0px 8px',
      scale: bar ? '1' : menu ? '0.985' : '0.98',
    };
    let start = opening ? folded : resting;
    if (active.has(node)) {
      const { opacity, translate, scale } = getComputedStyle(node);
      start = { opacity, translate, scale };
    }
    return play(node, [start, opening ? resting : folded], {
      duration: opening ? (menu ? 145 : bar ? 165 : 205) : 115,
      easing: opening ? 'cubic-bezier(.18,.78,.24,1)' : 'cubic-bezier(.4,0,.8,.45)',
      fill: opening ? 'none' : 'forwards',
    });
  }
  function open(node) {
    const previous = visibility.get(node);
    if (previous) clearTimeout(previous.timer);
    visibility.set(node, { open: true });
    closing.delete(node);
    delete node.dataset.uxClosing;
    node.hidden = false;
    node.inert = false;
    node.setAttribute('aria-hidden', 'false');
    surface(node, true);
  }
  function close(node) {
    if (node.hidden) {
      const state = visibility.get(node);
      if (state) clearTimeout(state.timer);
      closing.delete(node);
      delete node.dataset.uxClosing;
      cancel(node);
      return;
    }
    const previous = visibility.get(node);
    if (previous && !previous.open && closing.has(node)) return;
    const state = { open: false, timer: null };
    visibility.set(node, state);
    closing.add(node);
    node.dataset.uxClosing = 'true';
    node.inert = true;
    node.setAttribute('aria-hidden', 'true');
    const animation = surface(node, false);
    if (!animation) {
      finishClose(node, state);
      return;
    }
    // finished resolves before the finish event; visibility must not depend on active-map cleanup.
    state.timer = setTimeout(() => finishClose(node, state), 200);
    animation.finished.then(
      () => finishClose(node, state),
      () => finishClose(node, state),
    );
  }
  function settle() {
    for (const node of closing) finishClose(node, visibility.get(node));
    for (const node of active.keys()) cancel(node);
  }
  // CSS 与 Web Animations 共用同一判断，系统改变偏好时只影响跟随模式。
  function syncMotion() {
    enabled = mode === 'on' || (mode === 'system' && !reduce.matches);
    document.body.classList.toggle('motion-off', !enabled);
    if (!enabled) settle();
  }
  function setMode(value) {
    mode = ['system', 'off'].includes(value) ? value : 'on';
    localStorage.setItem(key, mode);
    syncMotion();
  }
  window.addEventListener('storage', (event) => {
    if (event.key !== key) return;
    mode = event.newValue || 'on';
    syncMotion();
  });
  reduce.addEventListener('change', syncMotion);
  syncMotion();
  document.addEventListener('pointerdown', (event) => {
    const button = event.target.closest('button');
    if (
      !button ||
      button.disabled ||
      button.closest('.log-body,.annotation-float,.search-capsule,.panel-head') ||
      ['refresh', 'apply'].includes(button.id)
    )
      return;
    play(button, [{ transform: 'scale(.97)' }, { transform: 'scale(1)' }], { duration: 110 });
  });
  // 短任务不创建弹窗。重叠任务共用一个等待层，各自完成后只撤销自己的提示。
  const waits = new Map();
  let waiting;
  function beginWait(label) {
    const key = Symbol();
    const timer = setTimeout(() => {
      waits.set(key, label);
      if (!waiting) {
        waiting = document.createElement('dialog');
        waiting.className = 'task-wait';
        waiting.setAttribute('role', 'status');
        waiting.setAttribute('aria-live', 'polite');
        waiting.oncancel = (event) => event.preventDefault();
        waiting.onkeydown = (event) => event.stopPropagation();
        document.body.append(waiting);
        waiting.showModal();
        play(
          waiting,
          [
            { opacity: 0, translate: '0 4px' },
            { opacity: 1, translate: '0 0' },
          ],
          { duration: 130 },
        );
      }
      waiting.textContent = label;
    }, 160);
    return () => {
      clearTimeout(timer);
      if (!waits.delete(key)) return;
      if (waits.size) {
        waiting.textContent = Array.from(waits.values()).at(-1);
        return;
      }
      cancel(waiting);
      waiting.close();
      waiting.remove();
      waiting = null;
    };
  }
  async function wait(label, task) {
    const finish = beginWait(label);
    try {
      return await task();
    } finally {
      finish();
    }
  }
  window.ux = {
    wait,
    beginWait,
    play,
    open,
    close,
    setMode,
    get mode() {
      return mode;
    },
    get enabled() {
      return enabled;
    },
    get activeCount() {
      return active.size;
    },
  };
})();
