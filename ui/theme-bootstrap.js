// 启动前同步应用主题变量，避免首屏使用错误背景。
// Runs in the head, before CSS and before the first rendered frame.
(() => {
  const data = window.logcatch.initialTheme,
    root = document.documentElement;
  root.style.colorScheme = data.palette.scheme;
  root.style.backgroundColor = data.palette.surface;
  for (const [key, value] of Object.entries(data.palette))
    root.style.setProperty('--ui-' + key, value);
  root.style.setProperty('--ui-font-size', data.uiSize + 'px');
  root.style.setProperty(
    '--ui-font',
    JSON.stringify(data.uiFont) + ', "Microsoft YaHei", sans-serif',
  );
  root.style.setProperty('--log-font-size', data.size + 'px');
  root.style.setProperty('--log-font', JSON.stringify(data.font) + ', monospace');
  root.style.setProperty('--log-row-height', Math.ceil(data.size * 1.6) + 5 + 'px');
  root.style.setProperty('--log-line-height', Math.ceil(data.size * 1.6) + 4 + 'px');
  root.style.setProperty('--log-background', data.background);
  root.classList.toggle('hide-log-dividers', data.rowDividers === false);
  root.style.setProperty(
    '--log-foreground',
    data.palette.scheme === 'light' ? '#263445' : '#a8bed4',
  );
})();
