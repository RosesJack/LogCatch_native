// 校验和规范化标注的颜色、线宽、虚实线及历史样式兼容。
function normalizeStyle(value) {
  if (
    !value ||
    !['straight', 'elbow'].includes(value.line) ||
    ![value.dx, value.dy].every(
      (n) => n === null || (typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= 100000),
    )
  )
    throw Error(L('text0058'));
  const result = { line: value.line, dx: value.dx, dy: value.dy };
  for (const key of [
    'bubbleColor',
    'bubbleBorderColor',
    'textColor',
    'lineColor',
    'dotColor',
    'dotBorderColor',
  ]) {
    if (value[key] != null && !/^#[0-9a-f]{6}$/i.test(value[key])) throw Error(L('text0059'));
    result[key] = value[key] ?? null;
  }
  for (const [key, min, max, def] of [
    ['bubbleWidth', 1, 8, 1],
    ['lineWidth', 1, 8, 1.5],
    ['dotSize', 6, 24, 10],
    ['dotWidth', 0, 6, 2],
    ['pointDx', -100000, 100000, 0],
  ]) {
    const n = value[key] ?? def;
    if (typeof n !== 'number' || !Number.isFinite(n) || n < min || n > max)
      throw Error(L('text0060'));
    result[key] = n;
  }
  for (const key of ['bubbleDash', 'lineDash', 'dotDash']) {
    const dash = value[key] ?? 'solid';
    if (!['solid', 'dashed', 'dotted'].includes(dash)) throw Error(L('text0061'));
    result[key] = dash;
  }
  return result;
}
