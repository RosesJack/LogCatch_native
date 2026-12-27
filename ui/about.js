// 关于窗口的版本、更新状态、下载取消和启动安装交互。
(() => {
  const button = document.createElement('button');
  button.id = 'about-toggle';
  button.textContent = L('text0001');
  headerActions.append(button);
  const panel = document.createElement('section');
  panel.id = 'about-panel';
  panel.className = 'about-panel';
  panel.hidden = true;
  panel.setAttribute('aria-label', L('text0002'));
  panel.innerHTML = L('text0003');
  const links = document.createElement('div');
  links.className = 'about-links';
  const guide = document.createElement('button');
  guide.textContent = L('projectGuide');
  guide.onclick = () =>
    api['project-guide'](document.documentElement.lang).catch(
      (error) => ($('update-status').textContent = error.message),
    );
  links.append(guide, panel.querySelector('#update-release'));
  panel.append(links);
  document.body.append(panel);
  const banner = document.createElement('section');
  banner.id = 'update-banner';
  banner.hidden = true;
  banner.className = 'update-banner';
  banner.setAttribute('role', 'status');
  banner.innerHTML = L('text0004');
  document.body.append(banner);
  let state = {},
    checking = false,
    startingDownload = false;
  function render(info) {
    state = info;
    const installed = info.channel === 'installer';
    const edition = installed ? L('text0005') : L('text0006');
    $('update-run').textContent = installed ? L('text0007') : L('text0008');
    $('update-download').textContent = installed ? L('text0009') : L('text0010');
    $('update-cancel').hidden = info.downloadStatus !== 'downloading';
    $('about-version').textContent = 'v' + info.currentVersion + ' · Windows x64 · ' + edition;
    const status =
      info.status === 'checking'
        ? L('text0012')
        : info.status === 'error'
          ? info.error
          : info.available
            ? L('text0013') + info.latestVersion
            : info.status === 'current'
              ? L('text0014')
              : L('text0015');
    $('update-status').textContent =
      info.downloadStatus === 'ready'
        ? L('text0016')
        : info.downloadStatus === 'cancelled'
          ? L('text0017')
          : info.downloadStatus === 'error'
            ? info.downloadError
            : status;
    // 同一时刻只展示下一步可执行的更新操作。
    const downloading = info.downloadStatus === 'downloading';
    const ready = info.downloadStatus === 'ready';
    const canDownload = info.available && info.downloadUrl && info.sha256;
    $('update-check').hidden = Boolean(downloading || ready || canDownload);
    $('update-check').disabled =
      checking || info.status === 'checking' || info.downloadStatus === 'downloading';
    $('update-check').setAttribute('aria-busy', String(info.status === 'checking'));
    $('update-download').hidden = !canDownload || ready || downloading;
    $('update-download').disabled = startingDownload || info.downloadStatus === 'downloading';
    $('update-run').hidden = info.downloadStatus !== 'ready';
    $('update-release').hidden = !info.releaseUrl;
    $('update-notes').parentElement.hidden = !info.available || !info.notes;
    $('update-notes').textContent = info.notes || '';
    if (info.cleanupMessage) $('update-status').textContent = info.cleanupMessage;
    $('update-last-check').textContent = info.checkedAt
      ? L('text0018') + new Date(info.checkedAt).toLocaleString()
      : '';
    $('update-progress').hidden = !downloading;
    $('update-progress-bar').value = info.downloadProgress || 0;
    $('update-progress-text').textContent =
      (info.downloadProgress || 0) +
      '% · ' +
      ((info.downloadedBytes || 0) / 1048576).toFixed(1) +
      ' MiB';
  }
  function open() {
    ux.open(panel);
    api['update-info']()
      .then(render)
      .catch((error) => ($('update-status').textContent = error.message));
  }
  button.onclick = () => (panel.hidden || panel.dataset.uxClosing ? open() : ux.close(panel));
  $('about-close').onclick = () => ux.close(panel);
  $('update-check').onclick = async () => {
    if (checking) return;
    checking = true;
    render(state);
    try {
      render(await api['update-check']());
    } finally {
      checking = false;
      render(state);
    }
  };
  $('update-download').onclick = async () => {
    if (startingDownload) return;
    startingDownload = true;
    render(state);
    let failure;
    try {
      if (await api['update-download']()) await api['update-run']();
    } catch (error) {
      failure = error.message;
    } finally {
      startingDownload = false;
      render(await api['update-info']());
      if (failure) $('update-status').textContent = failure;
    }
  };
  $('update-cancel').onclick = () => api['update-cancel']();
  $('update-run').onclick = () =>
    api['update-run']().catch((error) => ($('update-status').textContent = error.message));
  $('update-release').onclick = () =>
    api['update-release']().catch((error) => ($('update-status').textContent = error.message));
  $('update-banner-open').onclick = () => {
    ux.close(banner);
    open();
  };
  $('update-banner-dismiss').onclick = () => ux.close(banner);
  api.onUpdateState(render);
  api.onUpdateReminder((info) => {
    render(info);
    $('update-banner-title').textContent = L('text0019') + info.latestVersion + L('text0020');
    ux.open(banner);
  });
  api['update-info']()
    .then(render)
    .catch(() => {});
  document.addEventListener(
    'pointerdown',
    (event) => {
      if (
        !panel.hidden &&
        !panel.contains(event.target) &&
        !button.contains(event.target) &&
        !banner.contains(event.target)
      )
        ux.close(panel);
    },
    true,
  );
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      ux.close(panel);
      ux.close(banner);
    }
  });
})();
