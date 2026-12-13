// 扩展工具入口：枚举设备进程、发起 PID 筛选及打开手动反馈页面。
(() => {
  const select = document.createElement('select');
  select.id = 'process-filter';
  select.title = L('text0127');
  select.setAttribute('aria-label', select.title);
  select.add(new Option(L('text0128'), ''));
  $('pause').after(select);
  api
    .settings()
    .then((settings) => {
      if (settings.pid) {
        select.add(new Option('PID ' + settings.pid, settings.pid));
        select.value = settings.pid;
      }
    })
    .catch(() => {});
  let loading = false;
  async function refresh() {
    const device = devices[$('devices').value];
    if (!device || loading) return;
    loading = true;
    try {
      const rows = await api.processes(device),
        previous = select.value;
      select.replaceChildren(new Option(L('text0128'), ''));
      for (const row of rows) select.add(new Option(row.name + ' · ' + row.pid, row.pid));
      if (rows.some((row) => row.pid === previous)) select.value = previous;
    } catch (error) {
      notice(L('text0129') + error.message);
    } finally {
      loading = false;
    }
  }
  select.onpointerdown = refresh;
  select.onfocus = refresh;
  select.onkeydown = (e) => {
    if (e.key === 'ArrowDown' && e.altKey) refresh();
  };
  select.onchange = () => action(apply);
  $('devices').addEventListener('change', () => {
    select.value = '';
    refresh();
  });
  const feedback = document.createElement('button');
  feedback.id = 'feedback';
  feedback.textContent = L('text0130');
  feedback.setAttribute('role', 'menuitem');
  document.querySelector('.compact-menu [data-target="about-toggle"]').before(feedback);
  feedback.onclick = () => {
    $('toolbar-more').click();
    api.feedback().catch((error) => notice(error.message));
  };
  const explain = document.createElement('small');
  explain.id = 'query-logic-help';
  explain.title = L('text0131');
  explain.textContent = 'ⓘ';
  $('mode').after(explain);
})();
