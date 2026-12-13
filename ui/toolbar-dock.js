// 工具栏悬停放大效果，限制动画对象并保持布局尺寸稳定。
(() => {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  for (const bar of document.querySelectorAll('.top-controls,.panel-head')) {
    const selector = 'button,.icon-check,.query-color,summary,label:has(input[type=checkbox])';
    let frame = null,
      x = null;
    function controls() {
      return [...bar.querySelectorAll(selector)].filter(
        (node) =>
          !node.closest('[hidden],.search-capsule,.panel-head') &&
          !node.disabled &&
          node.getClientRects().length,
      );
    }
    function reset() {
      x = null;
      if (frame !== null) cancelAnimationFrame(frame);
      frame = null;
      for (const node of bar.querySelectorAll('.dock-control'))
        node.style.removeProperty('--dock-scale');
    }
    function draw() {
      frame = null;
      if (x === null || reduce.matches || document.body.classList.contains('motion-off'))
        return reset();
      for (const node of controls()) {
        node.classList.add('dock-control');
        const rect = node.getBoundingClientRect(),
          distance = Math.abs(x - (rect.left + rect.width / 2));
        const scale = 1 + 0.48 * Math.max(0, 1 - distance / 65) ** 2;
        node.style.setProperty('--dock-scale', scale.toFixed(3));
      }
    }
    bar.addEventListener(
      'pointermove',
      (event) => {
        if (event.pointerType === 'touch') return;
        x = event.clientX;
        if (frame === null) frame = requestAnimationFrame(draw);
      },
      { passive: true },
    );
    bar.addEventListener('pointerleave', reset);
    bar.addEventListener('pointercancel', reset);
    window.addEventListener('blur', reset);
    reduce.addEventListener('change', reset);
  }
})();
