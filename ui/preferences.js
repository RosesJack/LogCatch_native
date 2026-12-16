// 更多菜单中的语言和偏好设置；设置保存后语言重新载入界面，项目数据与后台任务保留。
(() => {
  $('mode').title = L('joinMode');
  const en = window.logcatch.initialTheme.language === 'en';
  const button = document.createElement('button');
  button.id = 'preferences-open';
  button.textContent = L('preferences1');
  document.querySelector('.compact-menu [data-target="about-toggle"]').before(button);
  const panel = document.createElement('dialog');
  panel.id = 'preferences-dialog';
  panel.innerHTML = `
    <form method="dialog">
      <strong>${L('preferences2')}</strong>
      <label>${L('preferences3')}
        <select id="preferences-language">
          <option value="zh-CN">${L('languageSimplified')}</option>
          <option value="en">English</option>
        </select>
      </label>
      <label>${L('preferences4')}
        <input id="capture-hours" type="number" min="0.01" max="168" step="0.01" required>
      </label>
      <label>${L('preferences5')}
        <input id="capture-gib" type="number" min="0.01" max="1024" step="0.01" required>
      </label>
      <small>${L('preferences6')}</small>
      <div>
        <button value="cancel">${L('preferences7')}</button>
        <button type="button" id="preferences-save">${L('preferences8')}</button>
      </div>
      <p id="preferences-status" role="status"></p>
    </form>
  `;
  const manual = document.createElement('label');
  manual.innerHTML =
    '<span>' +
    L('manualSearch') +
    '</span><select id="manual-search"><option value="auto">' +
    L('searchAutomatic') +
    '</option><option value="manual">' +
    L('searchManual') +
    '</option></select>';
  const cache = document.createElement('label');
  cache.innerHTML =
    '<span>' +
    (en ? 'Project cache folder' : '项目缓存路径') +
    '</span><input id="cache-location" type="text">';
  const browse = document.createElement('button');
  browse.type = 'button';
  browse.textContent = en ? 'Browse…' : '浏览…';
  cache.style.gridTemplateColumns = 'auto minmax(0,1fr) auto';
  cache.style.gap = '8px';
  cache.append(browse);
  browse.onclick = async () => {
    try {
      const folder = await api['choose-cache']();
      if (folder) $('cache-location').value = folder;
    } catch (error) {
      $('preferences-status').textContent = error.message;
    }
  };
  const hint = document.createElement('small');
  hint.textContent = en
    ? 'Applies to new windows. Old projects stay in their original folder. Clear to reset.'
    : '新窗口生效，旧项目保留在原路径，切回即可查看。留空恢复默认。';
  const searchHint = document.createElement('small');
  searchHint.id = 'search-mode-hint';
  searchHint.textContent = L('searchModeHint');
  manual.querySelector('select').setAttribute('aria-describedby', searchHint.id);
  panel.querySelector('form>div').before(manual, searchHint, cache, hint);
  document.body.append(panel);
  button.onclick = async () => {
    $('toolbar-more').click();
    const limits = await api['capture-limits']();
    $('capture-hours').value = limits.hours;
    $('capture-gib').value = limits.gib;
    $('preferences-language').value = en ? 'en' : 'zh-CN';
    $('cache-location').defaultValue = $('cache-location').value = await api['cache-location']();
    panel.showModal();
  };
  $('preferences-save').onclick = async () => {
    if (!panel.querySelector('form').reportValidity()) return;
    try {
      const path = $('cache-location');
      if (path.value !== path.defaultValue)
        await api['cache-location']({ path: path.value.trim() });
      await api['capture-limits']({
        hours: Number($('capture-hours').value),
        gib: Number($('capture-gib').value),
      });
      const language = $('preferences-language').value;
      window.manualSearch = $('manual-search').value === 'manual';
      await api.preferences({ language, manualSearch: window.manualSearch });
      panel.close();
    } catch (error) {
      $('preferences-status').textContent = error.message;
    }
  };
  api.preferences().then((value) => {
    window.manualSearch = !!value.manualSearch;
    $('manual-search').value = window.manualSearch ? 'manual' : 'auto';
    $('color').value = value.queryColor;
  });
  $('color').addEventListener('change', () => api.preferences({ queryColor: $('color').value }));
})();
