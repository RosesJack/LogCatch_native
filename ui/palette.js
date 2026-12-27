// 主题参数规范化和明暗调色板生成，统一控件与日志配色。
const severityLevels = ['V', 'D', 'I', 'W', 'E', 'F'];
function normalizeLevelColors(value) {
  const result = {};
  for (const level of severityLevels)
    if (/^#[0-9a-f]{6}$/i.test(value?.[level])) result[level] = value[level].toLowerCase();
  return result;
}
const fonts = ['Consolas', 'Cascadia Mono', 'Microsoft YaHei', 'Segoe UI', 'monospace'];
function normalizeTheme(data = {}) {
  const size = Number(data.size),
    uiSize = Number(data.uiSize);
  return {
    uiSize: Number.isInteger(uiSize) && uiSize >= 10 && uiSize <= 22 ? uiSize : 13,
    uiFont: fonts.includes(data.uiFont) ? data.uiFont : 'Segoe UI',
    size: Number.isInteger(size) && size >= 10 && size <= 28 ? size : 12,
    font: fonts.includes(data.font) ? data.font : 'Consolas',
    preset: ['dark', 'light', 'midnight'].includes(data.preset) ? data.preset : 'dark',
    background:
      data.preset === 'light' && (!data.background || data.background.toLowerCase() === '#f6f8fb')
        ? '#ffffff'
        : /^#[0-9a-f]{6}$/i.test(data.background)
          ? data.background
          : '#0e151f',
    rowDividers: data.rowDividers !== false,
    levelColors: normalizeLevelColors(data.levelColors),
  };
}
function palette(data = {}) {
  const normalized = normalizeTheme(data),
    bg = normalized.background;
  const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const mix = (a, b, t) =>
    '#' +
    rgb(a)
      .map((v, i) =>
        Math.round(v * (1 - t) + rgb(b)[i] * t)
          .toString(16)
          .padStart(2, '0'),
      )
      .join('');
  const light = rgb(bg).reduce((n, v, i) => n + v * [0.299, 0.587, 0.114][i], 0) > 145;
  const ink = light ? '#243447' : '#d9e6f1';
  return {
    panelHeader: light ? mix(bg, ink, 0.045) : mix(bg, '#3b5369', 0.12),
    // 浅底压低荧光色，暗底提亮深色关键词，保留原色作为标记底纹。
    matchWeight: light ? '40%' : '64%',
    hmosFilter: light ? 'invert(1)' : 'none',
    levelV: normalized.levelColors.V || (light ? '#586675' : '#98a6b5'),
    levelD: normalized.levelColors.D || (light ? '#205fad' : '#78b4ff'),
    levelI: normalized.levelColors.I || (light ? '#167047' : '#78d6a3'),
    levelW: normalized.levelColors.W || (light ? '#966000' : '#f0c46c'),
    levelE: normalized.levelColors.E || (light ? '#c1353c' : '#ff8585'),
    levelF: normalized.levelColors.F || (light ? '#a62c78' : '#f29bdf'),
    scheme: light ? 'light' : 'dark',
    scrollTrack: mix(bg, light ? '#ffffff' : '#000000', 0.12),
    scrollThumb: mix(bg, ink, light ? 0.38 : 0.42),
    counter: mix(bg, ink, 0.14),
    counterInk: ink,
    hitCounter: mix(
      bg,
      light ? '#14785b' : data.preset === 'midnight' ? '#81c3ff' : '#82e5c6',
      0.16,
    ),
    hitCounterInk: light ? '#12674e' : data.preset === 'midnight' ? '#9fd6ff' : '#a4efda',
    surface: mix(bg, light ? '#ffffff' : '#29425a', light ? 0.45 : 0.3),
    raised: mix(bg, light ? '#ffffff' : '#3b5369', 0.18),
    input: mix(bg, light ? '#ffffff' : '#000000', light ? 0.65 : 0.18),
    border: mix(bg, ink, 0.28),
    ink,
    muted: mix(ink, bg, 0.35),
    accent: light ? '#14785b' : data.preset === 'midnight' ? '#81c3ff' : '#82e5c6',
  };
}
