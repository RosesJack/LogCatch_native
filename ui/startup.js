// 等待主题和布局初始化后显示最终界面，避免启动闪烁。
// Reveal only the fully assembled chrome. Log loading and device scans stay in the background.
(async () => {
  try {
    await window.initialLayoutReady;
  } catch (error) {
    document.getElementById('notice').textContent = L('text0445') + error.message;
  }
  // A hidden WebView may throttle animation frames. Reveal as soon as layout is ready.
  document.documentElement.removeAttribute('data-starting');
  performance.mark('logcatch-ui-ready');
  window.logcatch.uiReady();
})();
