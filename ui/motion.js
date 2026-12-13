// 统一动画开关、弹层开关与交互反馈，兼容减少动态效果偏好。
/* Short, bounded operation feedback. Never schedules animations for streaming log rows. */
(() => {
  const active = new Map(),
    visibility = new WeakMap(),
    closing = new Set(),
    reduce = matchMedia('(prefers-reduced-motion: reduce)');
  let enabled = true;
  function cancel(node) {
    const animation = active.get(node);
    if (animation) {
      active.delete(node);
      animation.cancel();
    }
  }
  function play(node, frames, options = {}) {
    cancel(node);
    if (!node || !enabled || reduce.matches || !node.isConnected || node.hidden) return null;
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
  function open(node) {
    const previous = visibility.get(node);
    if (previous) clearTimeout(previous.timer);
    visibility.set(node, { open: true });
    closing.delete(node);
    delete node.dataset.uxClosing;
    cancel(node);
    node.hidden = false;
    node.inert = false;
    node.setAttribute('aria-hidden', 'false');
    play(node, [
      { opacity: 0, transform: 'translateY(6px)' },
      { opacity: 1, transform: 'translateY(0)' },
    ]);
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
    const animation = play(
      node,
      [
        { opacity: 1, transform: 'translateY(0)' },
        { opacity: 0, transform: 'translateY(4px)' },
      ],
      { duration: 110 },
    );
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
  function setEnabled(value) {
    enabled = !!value;
    document.body.classList.toggle('motion-off', !enabled);
    localStorage.setItem('logcatch-ui-motion', enabled ? 'on' : 'off');
    if (!enabled) settle();
  }
  reduce.addEventListener('change', () => {
    if (reduce.matches) settle();
  });
  document.body.classList.toggle('motion-off', !enabled);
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
  window.ux = {
    play,
    open,
    close,
    setEnabled,
    get enabled() {
      return enabled;
    },
    get activeCount() {
      return active.size;
    },
  };
})();
