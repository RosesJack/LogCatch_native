// 空日志页面的功能技巧目录及淡入淡出轮播；功能变更时需同步维护目录。
// Maintain this feature catalogue alongside README whenever workflows change.
(() => {
  const tips = [
    L('text0472'),
    L('text0473'),
    L('text0474'),
    L('text0475'),
    L('text0476'),
    L('text0477'),
    L('text0478'),
    L('text0479'),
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
  const seen = new WeakSet();
  function update() {
    for (const node of document.querySelectorAll(
      '.log-body .empty small:not([data-loading-hint])',
    )) {
      const text = tips[index % tips.length];
      if (node.textContent !== text) node.textContent = text;
      seen.add(node);
    }
  }
  new MutationObserver(update).observe(document.querySelector('.panels'), {
    childList: true,
    subtree: true,
  });
  setInterval(() => {
    const nodes = [...document.querySelectorAll('.log-body .empty small:not([data-loading-hint])')];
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
