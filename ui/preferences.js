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
  panel.querySelector('form>div').before(manual);
  document.body.append(panel);
  button.onclick = async () => {
    $('toolbar-more').click();
    const limits = await api['capture-limits']();
    $('capture-hours').value = limits.hours;
    $('capture-gib').value = limits.gib;
    $('preferences-language').value = en ? 'en' : 'zh-CN';
    panel.showModal();
  };
  $('preferences-save').onclick = async () => {
    if (!panel.querySelector('form').reportValidity()) return;
    try {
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
