// 运行于本地只读资源。构建时在同一个闭包中附加原版的纯函数，宿主提供 boot。
const L = (key) => boot.messages[key] ?? key;
const themeWithColors = (theme) => {
  const normalized = normalizeTheme(theme || {});
  return { ...normalized, palette: palette(normalized) };
};
const api = { initialTheme: { ...boot, ...themeWithColors(boot.theme) } };
// 页面重载后计数从头开始。请求 ID 带上会话标识，避免上一页面的迟到响应误配到新请求。
const calls = new Map(),
  events = new Map(),
  session = crypto.randomUUID();
let counter = 0;
chrome.webview.addEventListener('message', ({ data }) => {
  if (data.event) {
    events.get(data.event)?.forEach((fn) => fn(data.value));
    return;
  }
  const promise = calls.get(data.id);
  if (!promise) return;
  calls.delete(data.id);
  if (data.error) promise.reject(Error(data.error));
  else promise.resolve(data.value);
});
function invoke(name, data = null, files = null) {
  return new Promise((resolve, reject) => {
    const id = session + '-' + ++counter;
    calls.set(id, { resolve, reject });
    try {
      // 传递 WebView2 提供的文件对象，宿主只信任系统提供的原始路径。
      if (files) chrome.webview.postMessageWithAdditionalObjects({ id, name, data }, files);
      else chrome.webview.postMessage({ id, name, data });
    } catch (e) {
      calls.delete(id);
      reject(e);
    }
  });
}
for (const name of [
  'answer',
  'feedback',
  'project-guide',
  'license-text',
  'agreement-text',
  'processes',
  'shortcuts',
  'rule-state',
  'search-history',
  'project-new',
  'project-rename',
  'project-window-state',
  'project-open',
  'cancel-query',
  'project-caches',
  'project-cache-clear',
  'mark-favorites',
  'mark-cancel',
  'inspect-line',
  'show-source-folder',
  'open-export-folder',
  'detach-source',
  'annotation-list',
  'annotation-delete',
  'annotation-jump',
  'annotations',
  'find-page',
  'find-global',
  'find-cancel',
  'cache-location',
  'choose-cache',
  'capture-limits',
  'preferences',
  'update-cancel',
  'update-info',
  'update-check',
  'update-download',
  'update-release',
  'update-run',
  'favorites-share',
  'clear-range',
  'page-limits',
  'project-notices',
  'result-history',
  'toast-area',
  'import-details',
  'export-all',
  'discover-tools',
  'locate',
  'page-size',
  'favorites',
  'copy-text',
  'copy-range',
  'tool-path',
  'devices',
  'start',
  'stop',
  'rules',
  'page',
  'stats',
  'clear',
  'fullscreen',
  'open-files',
])
  api[name] = (data) => invoke(name, data);
// page 只用于请求内部切片。开启连续模式后，原生端同时返回切片前后的缓冲行。
api.page = (data) => invoke('page', { ...data, continuous: true });
api['drop-files'] = (files) => invoke('drop-files', null, Array.from(files));
api.settings = async () => {
  const value = await invoke('settings');
  value.theme = themeWithColors(value.theme);
  value.display = normalizeDisplay(value.display);
  return value;
};
api['annotation-style'] = async (data) => {
  if (data && !data.reset) data = { ...data, value: normalizeStyle(data.value) };
  return invoke('annotation-style', data);
};
api.display = (data) => invoke('display', normalizeDisplay(data));
api.theme = async (data) => {
  const theme = themeWithColors(data);
  await invoke('theme', normalizeTheme(data));
  return theme;
};
api['theme-share'] = async (data) => {
  const result = await invoke('theme-share', data);
  return result && data.type === 'import' ? api.theme(result) : result;
};
api.uiReady = () => invoke('ui-ready');
for (const [method, event] of Object.entries({
  onEditProjectName: 'edit-project-name',
  onQueryState: 'query-state',
  onMarkProgress: 'mark-progress',
  onExportProgress: 'export-progress',
  onUpdateState: 'update-state',
  onUpdateReminder: 'update-reminder',
  onAnnotationsChanged: 'annotations-changed',
  onExternalFiles: 'external-files-opened',
  onChanged: 'changed',
  onCaptureStopped: 'capture-stopped',
  onFullscreen: 'fullscreen',
  onHits: 'hits',
  onProjectLoad: 'project-load',
  onQuestion: 'question',
  onNoticesCleared: 'notices-cleared',
  onImportNotice: 'import-notice',
  onImportFinished: 'import-finished',
  onImportFailures: 'import-failures',
}))
  api[method] = (fn) => {
    if (!events.has(event)) events.set(event, new Set());
    events.get(event).add(fn);
    return () => events.get(event).delete(fn);
  };
window.logcatch = api;

// 只上报内置脚本的数字位置，错误消息、Promise 内容和原始堆栈不离开页面。
(() => {
  let remaining = 16;
  function fault(source, line, column) {
    if (remaining-- <= 0) return;
    chrome.webview.postMessage({ name: 'script-fault', id: 'fault', source, line, column });
  }
  window.addEventListener('error', (event) => {
    const source = ['bridge.js', 'app.bundle.js', 'theme-bootstrap.js', 'theme-body.js'].indexOf(
      event.filename?.replace('https://logcatch.invalid/', ''),
    );
    fault(source + 1, event.lineno || 0, event.colno || 0);
  });
  window.addEventListener('unhandledrejection', () => fault(5, 0, 0));
})();
