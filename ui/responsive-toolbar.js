// 按工具栏原顺序，将搜索按钮右侧的控件迁移到更多菜单；保留原节点和事件。
(() => {
  const top = document.querySelector('.top-controls');
  const menu = document.querySelector('.compact-menu [data-target="about-toggle"]').parentElement;
  // 搜索框、匹配开关、颜色、AND/OR、级别及搜索按钮均不参与折叠。
  const nodes = [
    $('add'),
    $('field-filter'),
    $('keyword-counts'),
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
  const connection = top.querySelector('.connection');
  const capsule = top.querySelector('.search-capsule');
  const header = top.querySelector('.inline-app-actions');
  let visible = items.length;

  // 用布局尺寸而非悬停缩放后的矩形计算余量。设备展开时直接预留完整宽度，
  // 收起动画结束后再恢复菜单项，避免动画每一帧都移动按钮。
  function room() {
    const right = header.offsetLeft + header.offsetWidth - top.offsetLeft;
    const margin = connection.offsetWidth
      ? parseFloat(getComputedStyle(connection).marginRight)
      : 0;
    return (
      capsule.offsetWidth -
      parseFloat(getComputedStyle(capsule).minWidth) +
      top.clientWidth -
      right +
      margin
    );
  }
  function fit() {
    if (!top.clientWidth) return;
    let space = room();
    // 仅跨过按钮宽度阈值才迁移节点。记录每项连同间距的实际宽度供反向恢复。
    while (space < -0.5 && visible) {
      const item = items[--visible];
      item.holder.append(item.node);
      item.holder.hidden = false;
      const next = room();
      item.cost = Math.max(1, next - space);
      space = next;
    }
    while (visible < items.length && space >= items[visible].cost + 1) {
      const item = items[visible];
      item.home.after(item.node);
      item.holder.hidden = true;
      const next = room();
      if (next < -0.5) {
        item.cost = space - next;
        item.holder.append(item.node);
        item.holder.hidden = false;
        break;
      }
      visible++;
      space = next;
    }
  }
  const observer = new ResizeObserver(fit);
  for (const node of [top, connection, top.querySelector('.logic-capsule')]) observer.observe(node);
  fit();
})();
