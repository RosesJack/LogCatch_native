// 标注点与气泡连线寻路，减少遮挡并支持直线或折线路径。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AnnotationRoute = factory();
})(globalThis, () => {
  function crosses(a, b, r, pad = 3) {
    return (
      Math.min(a[0], b[0]) < r.x + r.width + pad &&
      Math.max(a[0], b[0]) > r.x - pad &&
      Math.min(a[1], b[1]) < r.y + r.height + pad &&
      Math.max(a[1], b[1]) > r.y - pad
    );
  }
  function route(box, boxes, width, height) {
    const ports = [
      [box.x + box.width / 2, box.y - 5, box.x + box.width / 2, box.y],
      [box.x + box.width / 2, box.y + box.height + 5, box.x + box.width / 2, box.y + box.height],
      [box.x - 5, box.y + box.height / 2, box.x, box.y + box.height / 2],
      [box.x + box.width + 5, box.y + box.height / 2, box.x + box.width, box.y + box.height / 2],
    ].filter((p) => p[0] >= 1 && p[0] <= width - 1 && p[1] >= 1 && p[1] <= height - 1);
    const axis = (values, max) =>
      [...new Set(values.filter((v) => v >= 1 && v <= max - 1))].sort((a, b) => a - b);
    const xs = axis(
        [
          1,
          width - 1,
          box.preferredX,
          ...boxes.flatMap((r) => [r.x - 5, r.x + r.width + 5]),
          ...ports.map((p) => p[0]),
        ],
        width,
      ),
      ys = axis(
        [
          1,
          height - 1,
          box.anchorY,
          ...boxes.flatMap((r) => [r.y - 5, r.y + r.height + 5]),
          ...ports.map((p) => p[1]),
        ],
        height,
      ),
      nx = xs.length,
      n = nx * ys.length;
    const blocked = new Int8Array(n),
      dist = new Float64Array(n).fill(Infinity),
      previous = new Int32Array(n).fill(-1),
      heap = [];
    const point = (id) => [xs[id % nx], ys[Math.floor(id / nx)]];
    function free(id) {
      if (blocked[id]) return blocked[id] === 1;
      const p = point(id);
      const ok = !boxes.some(
        (r) =>
          p[0] > r.x - 3 && p[0] < r.x + r.width + 3 && p[1] > r.y - 3 && p[1] < r.y + r.height + 3,
      );
      blocked[id] = ok ? 1 : -1;
      return ok;
    }
    function push(id, cost) {
      let i = heap.length;
      heap.push([id, cost]);
      while (i) {
        const p = (i - 1) >> 1;
        if (heap[p][1] <= cost) break;
        heap[i] = heap[p];
        i = p;
      }
      heap[i] = [id, cost];
    }
    function pop() {
      const first = heap[0],
        last = heap.pop();
      if (heap.length) {
        let i = 0;
        while (i * 2 + 1 < heap.length) {
          let j = i * 2 + 1;
          if (j + 1 < heap.length && heap[j + 1][1] < heap[j][1]) j++;
          if (heap[j][1] >= last[1]) break;
          heap[i] = heap[j];
          i = j;
        }
        heap[i] = last;
      }
      return first;
    }
    const startY = ys.indexOf(box.anchorY);
    if (startY < 0) return null;
    for (let x = 0; x < nx; x++) {
      const id = startY * nx + x;
      if (free(id)) {
        const cost = Number.isFinite(box.preferredX)
          ? Math.abs(xs[x] - box.preferredX) * 10000
          : Math.abs(xs[x] - (box.x + box.width + 20)) * 0.04;
        dist[id] = cost;
        push(id, cost);
      }
    }
    // 把气泡边缘的入口作为终点，按累计代价从小到大扩展网格节点。
    // 最后一段仍可能穿过其他气泡，接受终点前要单独检查。
    const goals = new Map(ports.map((p) => [ys.indexOf(p[1]) * nx + xs.indexOf(p[0]), p]));
    let end = -1;
    while (heap.length) {
      const [id, cost] = pop();
      if (cost !== dist[id]) continue;
      if (goals.has(id)) {
        const p = goals.get(id);
        if (!boxes.some((r) => r !== box && crosses([p[0], p[1]], [p[2], p[3]], r))) {
          end = id;
          break;
        }
      }
      const x = id % nx,
        y = Math.floor(id / nx),
        a = point(id);
      for (const next of [
        x > 0 ? id - 1 : -1,
        x < nx - 1 ? id + 1 : -1,
        y > 0 ? id - nx : -1,
        y < ys.length - 1 ? id + nx : -1,
      ]) {
        if (next < 0 || !free(next)) continue;
        const b = point(next);
        if (boxes.some((r) => crosses(a, b, r))) continue;
        const value = cost + Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]);
        if (value < dist[next]) {
          dist[next] = value;
          previous[next] = id;
          push(next, value);
        }
      }
    }
    if (end < 0) return null;
    const result = [];
    for (let id = end; id >= 0; id = previous[id]) result.push(point(id));
    result.reverse();
    const port = goals.get(end);
    result.push([port[2], port[3]]);
    // Collapse collinear grid steps while retaining obstacle clearance.
    for (let i = result.length - 2; i > 0; i--)
      if (
        (result[i - 1][0] === result[i][0] && result[i][0] === result[i + 1][0]) ||
        (result[i - 1][1] === result[i][1] && result[i][1] === result[i + 1][1])
      )
        result.splice(i, 1);
    return result;
  }
  return { route, crosses };
});
