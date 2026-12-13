// 阅读布局参数校验，规范化分屏方向、比例和自动换行设置。
function normalizeDisplay(data = {}) {
  const ratio = (value) =>
    typeof value === 'number' && Number.isFinite(value)
      ? Math.max(0.15, Math.min(0.85, value))
      : 0.5;
  return {
    layout: ['split', 'stacked', 'all', 'hit'].includes(data?.layout) ? data.layout : 'split',
    wrap: data?.wrap !== false,
    splitRatio: ratio(data?.splitRatio),
    stackedRatio: ratio(data?.stackedRatio),
  };
}
