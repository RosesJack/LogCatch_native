// 搜索进度展示、取消任务及完成/错误时的加载状态复位。
(() => {
  let scanning = false,
    started = 0,
    wasRunning = false,
    wasScanning = false;
  const timing = document.createElement('span');
  timing.id = 'search-elapsed';
  document.querySelector('.statusbar').append(timing);
  const task = document.createElement('div');
  task.id = 'search-task';
  task.hidden = true;
  task.innerHTML = L('text0424');
  $('notice').before(task);
  window.updateSearchProgress = (stats) => {
    // 预扫描未创建引擎任务。避免空闲轮询覆盖进度，也不显示无法取消的索引按钮。
    $('search-task-cancel').hidden = !!shellScan;
    if (shellScan) {
      started = importStartedAt ?? performance.now();
      wasRunning=wasScanning=true;
      timing.textContent=L('loadElapsed')+' '+((performance.now()-started)/1000).toFixed(2)+' s';
      task.hidden = false;
      $('search-task-label').textContent = scanLabel();
      const progress = $('search-task-progress');
      if (shellScan.checking && shellScan.found)
        progress.value = Math.floor((shellScan.checked * 100) / shellScan.found);
      else progress.removeAttribute('value');
      return;
    }
    // IPC 尚未确认时，后台可能仍返回上一轮完成状态；保持不确定进度。
    if (querySubmitting) stats = { queryRunning: true, indexing: true };
    scanning = !!stats.scanning;
    $('search-task-cancel').title = scanning ? L('cancelLoading') : L('cancelSearch');
    const running = stats.scanning || (stats.queryRunning ?? stats.indexing);
    if (running && !wasRunning) started = performance.now();
    if (!running && wasRunning) {
      const elapsed =
        (performance.now() - (wasScanning ? started : window.searchStartedAt || started)) / 1000;
      timing.textContent =
        (wasScanning ? L('loadElapsed') : L('searchElapsed')) + ' ' + elapsed.toFixed(2) + ' s';
    }
    wasRunning = !!running;
    if (running) wasScanning = scanning || importStartedAt !== null;
    task.hidden = !running;
    if (!running) return;
    if(scanning){
      timing.textContent=L('loadElapsed')+' '+((performance.now()-started)/1000).toFixed(2)+' s';
      paintLoad(stats);
    }
    const total = stats.queryTotal || 0,
      done = stats.queryProcessed || 0;
    const progress = $('search-task-progress');
    if (total > 0) {
      const percent = Math.min(99, Math.floor((done / total) * 100));
      progress.value = percent;
      $('search-task-label').textContent =
        (stats.scanning ? L('text0425') : L('text0426')) + percent + '%';
    } else {
      progress.removeAttribute('value');
      $('search-task-label').textContent = stats.scanning ? L('text0427') : L('text0300');
    }
  };
  if (shellScan) window.updateSearchProgress({});
  $('search-task-cancel').onclick = () =>
    action(async () => {
      const canceledLoading = scanning,
        generation = ruleGeneration,
        sourceRevision = revision;
      if (canceledLoading) {
        await api.stop();
        // 停止加载和清空查询是两次请求。中途已换文件或提交新条件时保留新任务。
        if (generation !== ruleGeneration || revision !== sourceRevision) return;
      }
      const result = await api['cancel-query']();
      if (generation !== ruleGeneration || result.revision < revision) return;
      ruleGeneration++;
      querySubmitting = false;
      queryPending = false;
      revision = result.revision;
      queryCompletedRevision = revision;
      showQueryState(false);
      task.hidden = true;
      cancelResultAnimations();
      views.hit.data = null;
      views.hit.page = 1;
      lastFetchKey = '';
      renderView('hit', { rows: [], count: 0, pages: 1, page: 1, revision });
      feedback(canceledLoading ? L('loadingCanceled') : L('text0428'));
    });
})();
