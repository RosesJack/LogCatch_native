// 计算气泡布局与避让，尽量保留可见的锚点和指向关系。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AnnotationLayout = factory();
})(globalThis, () => {
  const overlap = (a, b, gap = 8) =>
    a.x < b.x + b.width + gap &&
    a.x + a.width + gap > b.x &&
    a.y < b.y + b.height + gap &&
    a.y + a.height + gap > b.y;
  function lanes(y, rects, width) {
    let spans = [[12, width - 12]];
    for (const r of rects) {
      if (y < r.y - 7 || y > r.y + r.height + 7) continue;
      spans = spans.flatMap(([a, b]) =>
        [
          [a, Math.min(b, r.x - 10)],
          [Math.max(a, r.x + r.width + 10), b],
        ].filter(([x, z]) => z - x >= 18),
      );
    }
    return spans;
  }
  function layout(items, width, height) {
    // 先放置用户手动移动的气泡，再给其余标注寻找空位，避免刷新时覆盖手动布局。
    const placed = [];
    for (const item of [...items].sort((a, b) => Number(!!b.manual) - Number(!!a.manual))) {
      if (item.manual) {
        placed.push({
          ...item,
          x: Math.max(8, Math.min(width - item.width - 8, item.manual.x)),
          y: Math.max(8, Math.min(height - item.height - 8, item.manual.y)),
        });
        continue;
      }
      let best = null,
        score = Infinity;
      const xs = [
        (item.preferredX ?? width) - item.width / 2,
        (item.preferredX ?? width) + 18,
        (item.preferredX ?? width) - item.width - 18,
        width - item.width - 14,
        Math.max(70, (width - item.width) / 2),
        76,
      ];
      const ys = [
        item.anchorY - item.height - 18,
        item.anchorY + 18,
        8,
        height - item.height - 8,
        ...placed.flatMap((r) => [r.y - item.height - 8, r.y + r.height + 8]),
      ];
      for (const rawX of xs)
        for (const rawY of ys) {
          const r = {
            ...item,
            x: Math.max(8, Math.min(width - item.width - 8, rawX)),
            y: Math.max(8, Math.min(height - item.height - 8, rawY)),
          };
          if (
            r.width > width - 16 ||
            r.height > height - 16 ||
            placed.some((other) => overlap(r, other))
          )
            continue;
          if (
            items.some(
              (anchor) =>
                !lanes(anchor.anchorY, [...placed, r], width).length ||
                (Number.isFinite(anchor.preferredX) &&
                  anchor.preferredX > r.x - 10 &&
                  anchor.preferredX < r.x + r.width + 10 &&
                  anchor.anchorY > r.y - 10 &&
                  anchor.anchorY < r.y + r.height + 10),
            )
          )
            continue;
          const distance =
            Math.abs(r.y + r.height / 2 - item.anchorY) +
            Math.abs(r.x + r.width / 2 - (item.preferredX ?? width)) * 0.8;
          const ax = item.preferredX ?? width,
            ay = item.anchorY,
            tx = Math.max(r.x, Math.min(r.x + r.width, ax)),
            ty = Math.max(r.y, Math.min(r.y + r.height, ay));
          const diagonal = distance + Math.abs(Math.abs(tx - ax) - Math.abs(ty - ay)) * 8;
          if (diagonal < score) {
            score = diagonal;
            best = r;
          }
        }
      if (best) placed.push(best);
    }
    for (const r of placed) {
      const spans = lanes(r.anchorY, placed, width);
      const preferred = r.x + r.width + 22;
      let best = null,
        score = Infinity;
      for (const [a, b] of spans)
        for (const x of [a, b, Math.max(a, Math.min(b, preferred))])
          for (const tx of [r.x + 12, r.x + r.width - 12]) {
            const ty = r.anchorY < r.y ? r.y : r.y + r.height,
              ey = ty + (r.anchorY < r.y ? -10 : 10),
              points = [
                [x, r.anchorY],
                [x, ey],
                [tx, ey],
                [tx, ty],
              ];
            let hits = 0;
            for (let i = 1; i < points.length; i++) {
              const [p, q] = [points[i - 1], points[i]];
              for (const other of placed)
                if (
                  other !== r &&
                  Math.min(p[0], q[0]) < other.x + other.width + 3 &&
                  Math.max(p[0], q[0]) > other.x - 3 &&
                  Math.min(p[1], q[1]) < other.y + other.height + 3 &&
                  Math.max(p[1], q[1]) > other.y - 3
                )
                  hits++;
            }
            const cost =
              hits * 100000 +
              Math.abs(x - tx) +
              Math.abs(r.anchorY - ey) +
              Math.abs(x - preferred) * 0.1;
            if (cost < score) {
              score = cost;
              best = { x, tx, ty, points };
            }
          }
      r.anchorX = best.x;
      r.targetX = best.tx;
      r.targetY = best.ty;
      r.points = best.points;
    }
    return placed;
  }
  return { layout, overlap, lanes };
});
