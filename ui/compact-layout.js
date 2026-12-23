// 紧凑工具栏与设备按钮行为，以及统一当前项目清理的界面入口。
(() => {
  // Reuse existing controls and event handlers; theme colors are untouched.
  const header = document.querySelector('header'),
    brand = header.querySelector('.brand'),
    actions = header.querySelector('.header-actions');
  brand.append($('favorites-toggle'));
  const headerReading = document.createElement('div');
  headerReading.className = 'header-reading control-group';
  headerReading.setAttribute('aria-label', L('text0093'));
  headerReading.append($('reading-layout'), $('theme-toggle'), $('fullscreen'));
  actions.prepend(headerReading);
  const connection = document.querySelector('.connection'),
    filters = document.querySelector('.filters'),
    top = document.createElement('div');
  top.className = 'top-controls';
  connection.before(top);
  top.append(connection);
  const dataActions = document.querySelector('.data-actions');
  connection.append($('pause'), $('clear'));
  dataActions.hidden = true;
  top.append(filters);
  const status = connection.querySelector('.connection-status');
  top.append(status);
  const allHead = $('all-panel').querySelector('.panel-head'),
    hitHead = $('hit-panel').querySelector('.panel-head'),
    wrap = $('reading-wrap').closest('label');
  wrap.classList.add('panel-reading-wrap');
  allHead.querySelector('div').append(wrap);
  const hitWrap = wrap.cloneNode(true),
    hitInput = hitWrap.querySelector('input');
  hitInput.id = 'reading-wrap-hit';
  hitInput.setAttribute('aria-label', L('text0094'));
  hitHead.querySelector('div').append(hitWrap);
  hitInput.onchange = () => {
    $('reading-wrap').checked = hitInput.checked;
    $('reading-wrap').onchange();
  };
  $('reading-wrap').addEventListener('change', () => {
    hitInput.checked = $('reading-wrap').checked;
  });
  window.syncCompactLayout = () => {
    hitInput.checked = $('reading-wrap').checked;
  };
  const section = document.querySelector('.section-title');
  for (const node of [...section.childNodes]) if (node.nodeType === Node.TEXT_NODE) node.remove();
  allHead.querySelector('div').append(section);
  allHead.append(document.querySelector('.history-bar'));
  document.querySelector('.workspace-tools').hidden = true;

  let fileMode = false;
  const icons = {
    refresh: '<path d="M20 10a8 8 0 0 0-14-4L4 8m0-4v4h4M4 14a8 8 0 0 0 14 4l2-2m0 4v-4h-4"/>',
    start: capturePath,
    stop: '<rect x="6" y="6" width="12" height="12" rx="1"/>',
    pause: '<path d="M8 5v14M16 5v14"/>',
    clear: '<path d="M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7M14 10v7"/>',
  };
  window.updateDeviceIcons = (stats) => {
    if (stats) fileMode = !!stats.fileMode;
    for (const [id, normal] of [
      ['refresh', L('text0095')],
      ['start', L('text0096')],
      ['stop', L('text0097')],
      ['pause', paused ? L('text0098') : L('text0099')],
      ['clear', L('text0100')],
    ]) {
      const node = $(id),
        label = normal,
        icon = id === 'pause' && paused ? icons.start : icons[id];
      node.classList.add('device-icon');
      node.title = label;
      node.setAttribute('aria-label', label);
      if (id === 'pause') node.setAttribute('aria-pressed', String(paused));
      if (node.dataset.icon !== icon) {
        node.dataset.icon = icon;
        node.innerHTML =
          '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
          icon +
          '</svg>';
      }
    }
  };
  $('clear').onclick = () =>
    action(async () => {
      if (!(await window.confirmCacheClear())) return;
      await ux.wait(L('text0086'), async () => {
        await api.clear({ confirmed: true });
        await window.reloadAnnotations?.();
      });
      notice(L('text0101'));
      scheduleRefresh();
    });
  window.updateDeviceIcons();
})();
