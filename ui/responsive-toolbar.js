// 按工具栏原顺序，将搜索按钮右侧的控件迁移到更多菜单；保留原节点和事件。
(() => {
  const top = document.querySelector('.top-controls');
  const menu = document.querySelector('.compact-menu [data-target="about-toggle"]').parentElement;
  // 搜索框、匹配开关、颜色、AND/OR、级别及搜索按钮均不参与折叠。
  const nodes = [
    $('add'),
    $('reset-rules'),
    $('toolbar-open'),
    $('favorites-toggle'),
    $('reading-layout').closest('.icon-select') || $('reading-layout'),
    $('fullscreen'),
    $('clear'),
  ].filter(Boolean);
  nodes.sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
  const anchor = menu.firstChild;
  const items = nodes.map((node) => {
    const home = document.createComment('toolbar-home');
    node.before(home);
    const holder = document.createElement('div');
    holder.className = 'responsive-menu-setting';
    holder.hidden = true;
    const label = document.createElement('span');
    label.textContent = node.getAttribute('aria-label') || node.title || L('text0117');
    holder.append(label);
    menu.insertBefore(holder, anchor);
    return { node, home, holder };
  });
  let previous = -1;
  function fit() {
    const width = top.clientWidth;
    if (width === previous) return;
    previous = width;
    for (const { node, home, holder } of items) {
      home.after(node);
      holder.hidden = true;
    }
    const count =
      width < 1100 ? items.length : width < 1200 ? Math.min(5, items.length) : width < 1320 ? 3 : 0;
    // 从最右侧开始收纳，但菜单内仍按外部从左到右的顺序排列。
    for (const { node, holder } of items.slice(items.length - count)) {
      holder.append(node);
      holder.hidden = false;
    }
  }
  new ResizeObserver(() => requestAnimationFrame(fit)).observe(top);
  fit();
})();
