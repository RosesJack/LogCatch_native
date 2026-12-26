// 绘制浮动标注气泡、锚点和连线，处理滚动隐藏及手动拖动。
(() => {
  let styles = {};
  const redraw = [];
  let styleVersion = 0;
  const menu = document.createElement('div');
  menu.className = 'annotation-tools';
  menu.hidden = true;
  menu.setAttribute('role', 'toolbar');
  document.body.append(menu);
  const hideMenu = () => {
    menu.hidden = true;
  };
  // 新增、编辑和重新打开项目都通过同一事件读取原生层保存的样式。
  window.addEventListener('annotations-updated', () => {
    hideMenu();
    const version = ++styleVersion;
    api['annotation-style']()
      .then((value) => {
        if (version !== styleVersion) return;
        styles = value;
        redraw.forEach((fn) => fn());
      })
      .catch((error) => notice(error.message));
  });
  document.addEventListener('pointerdown', (event) => {
    if (!menu.contains(event.target) && !event.target.closest('.annotation-float')) hideMenu();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') hideMenu();
  });
  function pointsFor(item, placed, w, h) {
    if (styles[item.dot.dataset.key]?.line === 'elbow')
      return AnnotationRoute.route(item, placed, w, h);
    const ax = item.preferredX,
      ay = item.anchorY;
    if (!item.manual)
      return [
        [ax, ay],
        [
          Math.max(item.x, Math.min(item.x + item.width, ax)),
          Math.max(item.y, Math.min(item.y + item.height, ay)),
        ],
      ];
    const cx = item.x + item.width / 2,
      cy = item.y + item.height / 2,
      dx = ax - cx,
      dy = ay - cy,
      scale = Math.min(
        dx ? Math.abs(item.width / 2 / dx) : Infinity,
        dy ? Math.abs(item.height / 2 / dy) : Infinity,
      );
    return [
      [ax, ay],
      [
        cx + dx * (Number.isFinite(scale) ? Math.min(1, scale) : 0),
        cy + dy * (Number.isFinite(scale) ? Math.min(1, scale) : 0),
      ],
    ];
  }
  function store(key, value) {
    ++styleVersion;
    const positionOnly = 'dx' in value || 'pointDx' in value;
    value = { line: 'straight', dx: null, dy: null, ...styles[key], ...value };
    styles = { ...styles, [key]: value };
    return api['annotation-style']({ key, value, positionOnly }).catch((error) =>
      notice(error.message),
    );
  }

  for (const name of ['all', 'hit']) {
    const body = document.getElementById(name + '-body'),
      layer = document.createElement('div');
    layer.className = 'annotation-floats';
    layer.dataset.panel = name;
    document.body.append(layer);
    let scrolling = false,
      timer = null,
      frame = null,
      dragging = false;
    // 拖动时保留正在捕获指针的节点。滚动时暂时隐藏气泡，等日志位置稳定后再计算连线。
    function draw() {
      frame = null;
      // 单窗切换后后台面板仍有布局尺寸，挂载在 body 的气泡必须独立收起。
      if (body.closest('[inert]')) {
        layer.hidden = true;
        layer.replaceChildren();
        return;
      }
      if (dragging) return;
      if (scrolling || document.querySelector('.panel-swap-running')) {
        layer.hidden = true;
        return;
      }
      const rect = body.getBoundingClientRect();
      layer.hidden = !rect.width || !rect.height;
      if (layer.hidden) return;
      Object.assign(layer.style, {
        left: rect.left + 'px',
        top: rect.top + 'px',
        width: body.clientWidth + 'px',
        height: body.clientHeight + 'px',
      });
      layer.replaceChildren();
      const items = [];
      for (const dot of body.querySelectorAll('.annotation-badge')) {
        const row = dot.closest('.log-row');
        if (row.classList.contains('context-open')) continue;
        const r = row.getBoundingClientRect();
        let y = r.top - rect.top + Math.min(logRowHeight(), r.height) / 2,
          preferredX = body.clientWidth - 12;
        // 高亮会把正文拆成多个文本节点。用最后一个字符的实际位置定位自动换行后的行尾。
        const text = row.querySelector('.log-text'),
          walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
        let last = null,
          node;
        while ((node = walker.nextNode()))
          if (node.length && !node.parentElement.closest('.file-source')) last = node;
        if (last) {
          const range = document.createRange();
          range.setStart(last, last.length - 1);
          range.setEnd(last, last.length);
          const tail = range.getBoundingClientRect();
          if (tail.height) {
            y = tail.top - rect.top + tail.height / 2;
            preferredX = Math.max(12, Math.min(body.clientWidth - 12, tail.right - rect.left + 10));
          }
        }
        preferredX = Math.max(
          12,
          Math.min(body.clientWidth - 12, preferredX + (styles[dot.dataset.key]?.pointDx || 0)),
        );
        dot.style.left =
          rect.left + preferredX - r.left - (styles[dot.dataset.key]?.dotSize || 10) / 2 + 'px';
        dot.style.top = rect.top + y - r.top - (styles[dot.dataset.key]?.dotSize || 10) / 2 + 'px';
        dot.style.right = 'auto';
        if (y < 0 || y > body.clientHeight || items.length >= 40) continue;
        const bubble = document.createElement('button');
        bubble.className = 'annotation-float';
        bubble.dataset.noteKey = dot.dataset.key;
        bubble.textContent = dot.dataset.note;
        bubble.title = dot.dataset.note;
        bubble.setAttribute('aria-label', L('text0021') + dot.dataset.note);
        bubble.onclick = () => {
          const value = views[name].data?.rows.find((item) => item.noteKey === dot.dataset.key);
          if (value) window.editAnnotation(value);
        };
        const initialStyle = styles[dot.dataset.key] || {};
        bubble.style.borderWidth = (initialStyle.bubbleWidth ?? 1) + 'px';
        bubble.style.borderStyle = initialStyle.bubbleDash || 'solid';
        bubble.style.width = 'max-content';
        bubble.style.maxWidth = Math.min(280, body.clientWidth - 24) + 'px';
        layer.append(bubble);
        const width = bubble.offsetWidth;
        const saved = styles[dot.dataset.key];
        items.push({
          bubble,
          dot,
          row,
          anchorY: y,
          preferredX,
          width,
          height: bubble.offsetHeight,
          manual:
            saved?.dx != null && saved?.dy != null
              ? { x: preferredX + saved.dx, y: y + saved.dy }
              : null,
        });
      }
      const placed = AnnotationLayout.layout(items, body.clientWidth, body.clientHeight);
      for (const item of placed) {
        const points = pointsFor(item, placed, body.clientWidth, body.clientHeight);
        item.points = points;
        if (points) {
          item.anchorX = points[0][0];
          item.anchorY = points[0][1];
        }
      }
      const routed = placed.filter((item) => item.points);
      const visible = new Set(routed.map((item) => item.bubble));
      for (const item of items) if (!visible.has(item.bubble)) item.bubble.remove();
      for (const item of routed) {
        const { bubble, dot, row, x, y: top, anchorX, anchorY, targetX, targetY } = item;
        Object.assign(bubble.style, { left: x + 'px', top: top + 'px' });
        dot.style.left =
          rect.left +
          anchorX -
          row.getBoundingClientRect().left -
          (styles[dot.dataset.key]?.dotSize || 10) / 2 +
          'px';
        dot.style.right = 'auto';
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.classList.add('annotation-leader');
        svg.dataset.key = dot.dataset.key;
        svg.setAttribute('width', body.clientWidth);
        svg.setAttribute('height', body.clientHeight);
        const line = document.createElementNS(svg.namespaceURI, 'polyline');
        line.setAttribute('points', item.points.map((point) => point.join(',')).join(' '));
        svg.append(line);
        layer.prepend(svg);
        const appearance = styles[dot.dataset.key] || styles.__default || {};
        for (const [property, key] of [
          ['backgroundColor', 'bubbleColor'],
          ['borderColor', 'bubbleBorderColor'],
          ['color', 'textColor'],
        ])
          if (appearance[key]) bubble.style[property] = appearance[key];
          else if (key !== 'bubbleColor') bubble.style[property] = '#ff0000';
        bubble.style.borderWidth = (appearance.bubbleWidth ?? 1) + 'px';
        bubble.style.borderStyle = appearance.bubbleDash || 'solid';
        dot.style.width = dot.style.height = (appearance.dotSize ?? 10) + 'px';
        dot.style.minWidth = dot.style.maxWidth = (appearance.dotSize ?? 10) + 'px';
        dot.style.borderWidth = (appearance.dotWidth ?? 2) + 'px';
        dot.style.borderStyle = appearance.dotDash || 'solid';
        dot.style.backgroundColor = appearance.dotColor || '#ff0000';
        dot.style.borderColor = appearance.dotBorderColor || 'var(--log-background)';
        line.style.stroke = appearance.lineColor || '#ff0000';
        line.style.strokeWidth = appearance.lineWidth ?? 1.5;
        line.style.strokeDasharray =
          appearance.lineDash === 'dashed'
            ? '8 5'
            : appearance.lineDash === 'dotted'
              ? '2 4'
              : 'none';

        const key = dot.dataset.key;
        const edit = bubble.onclick;
        const showTools = (event) => {
          event.preventDefault();
          menu.replaceChildren();
          for (const [label, mode] of [
            [L('text0022'), 'straight'],
            [L('text0023'), 'elbow'],
            [L('text0024'), 'reset'],
            [L('text0025'), 'appearance'],
            [L('text0026'), 'edit'],
          ]) {
            const button = document.createElement('button');
            button.textContent = label;
            button.onclick = () => {
              hideMenu();
              if (mode === 'edit') {
                edit();
                return;
              }
              if (mode === 'reset') {
                store(key, { dx: null, dy: null, pointDx: 0 });
              } else if (mode === 'appearance')
                store(key, {
                  bubbleColor: null,
                  bubbleBorderColor: '#ff0000',
                  textColor: '#ff0000',
                  lineColor: '#ff0000',
                  dotColor: '#ff0000',
                  dotBorderColor: null,
                  bubbleWidth: 1,
                  lineWidth: 1.5,
                  dotSize: 10,
                  dotWidth: 2,
                  bubbleDash: 'solid',
                  lineDash: 'solid',
                  dotDash: 'solid',
                });
              else store(key, { line: mode });
              schedule();
            };
            menu.append(button);
          }
          const controls = document.createElement('div');
          controls.className = 'annotation-style-grid';
          const colorHex = (value) => {
            if (value.startsWith('#')) return value;
            const nums = value.match(/\d+/g);
            return nums
              ? '#' +
                  nums
                    .slice(0, 3)
                    .map((n) => Number(n).toString(16).padStart(2, '0'))
                    .join('')
              : '#ffffff';
          };
          const update = (field, value) => {
            store(key, { [field]: value });
            schedule();
          };
          for (const [label, field, node, property] of [
            [L('text0027'), 'bubbleColor', bubble, 'backgroundColor'],
            [L('text0028'), 'bubbleBorderColor', bubble, 'borderColor'],
            [L('text0029'), 'textColor', bubble, 'color'],
            [L('text0030'), 'lineColor', line, 'stroke'],
            [L('text0031'), 'dotColor', dot, 'backgroundColor'],
            [L('text0032'), 'dotBorderColor', dot, 'borderColor'],
          ]) {
            const wrap = document.createElement('label');
            wrap.textContent = label;
            const input = document.createElement('input');
            input.type = 'color';
            input.setAttribute('aria-label', label);
            input.value = styles[key]?.[field] || colorHex(getComputedStyle(node)[property]);
            input.onchange = () => update(field, input.value);
            wrap.append(input);
            controls.append(wrap);
          }
          for (const [label, field, min, max, def] of [
            [L('text0033'), 'bubbleWidth', 1, 8, 1],
            [L('text0034'), 'lineWidth', 1, 8, 1.5],
            [L('text0035'), 'dotSize', 6, 24, 10],
            [L('text0036'), 'dotWidth', 0, 6, 2],
          ]) {
            const wrap = document.createElement('label');
            wrap.textContent = label;
            const input = document.createElement('input');
            input.type = 'number';
            input.min = min;
            input.max = max;
            input.step = '.5';
            input.value = styles[key]?.[field] ?? def;
            input.setAttribute('aria-label', label);
            input.onchange = () => {
              const n = Number(input.value);
              if (!Number.isFinite(n) || n < min || n > max) {
                input.value = styles[key]?.[field] ?? def;
                return;
              }
              update(field, n);
            };
            wrap.append(input);
            controls.append(wrap);
          }
          for (const [label, field] of [
            [L('text0037'), 'bubbleDash'],
            [L('text0038'), 'lineDash'],
            [L('text0039'), 'dotDash'],
          ]) {
            const wrap = document.createElement('label');
            wrap.textContent = label;
            const select = document.createElement('select');
            select.setAttribute('aria-label', label);
            for (const [value, text] of [
              ['solid', L('text0040')],
              ['dashed', L('text0041')],
              ['dotted', L('text0042')],
            ])
              select.add(new Option(text, value));
            select.value = styles[key]?.[field] || 'solid';
            select.onchange = () => update(field, select.value);
            wrap.append(select);
            controls.append(wrap);
          }
          menu.append(controls);
          menu.hidden = false;
          const bounds = bubble.getBoundingClientRect();
          menu.style.left =
            Math.max(4, Math.min(innerWidth - menu.offsetWidth - 4, bounds.left)) + 'px';
          menu.style.top =
            Math.max(4, Math.min(innerHeight - menu.offsetHeight - 4, bounds.bottom + 4)) + 'px';
        };
        bubble.onclick = (event) => {
          if (bubble.dataset.dragged) {
            delete bubble.dataset.dragged;
            return;
          }
          showTools(event);
        };
        bubble.oncontextmenu = showTools;
        bubble.ondblclick = () => {
          hideMenu();
          edit();
        };
        bubble.title = dot.dataset.note + L('text0043');
        let start = null,
          pending = null;
        const renderDrag = () => {
          pending = null;
          const points = pointsFor(item, placed, body.clientWidth, body.clientHeight);
          if (points) line.setAttribute('points', points.map((p) => p.join(',')).join(' '));
        };
        bubble.addEventListener('pointerdown', (event) => {
          if (event.button !== 0) return;
          hideMenu();
          event.preventDefault();
          start = {
            id: event.pointerId,
            x: event.clientX,
            y: event.clientY,
            left: item.x,
            top: item.y,
          };
          bubble.setPointerCapture(event.pointerId);
          dragging = true;
        });
        bubble.addEventListener('pointermove', (event) => {
          if (!start || start.id !== event.pointerId) return;
          const dx = event.clientX - start.x,
            dy = event.clientY - start.y;
          if (Math.abs(dx) + Math.abs(dy) < 4 && !bubble.dataset.dragged) return;
          bubble.dataset.dragged = 'true';
          item.x = Math.max(4, Math.min(body.clientWidth - item.width - 4, start.left + dx));
          item.y = Math.max(4, Math.min(body.clientHeight - item.height - 4, start.top + dy));
          bubble.style.left = item.x + 'px';
          bubble.style.top = item.y + 'px';
          if (pending === null) pending = requestAnimationFrame(renderDrag);
        });
        const finish = (cancel) => {
          if (!start) return;
          const previous = start;
          start = null;
          dragging = false;
          if (pending !== null) {
            cancelAnimationFrame(pending);
            pending = null;
          }
          if (cancel) {
            item.x = previous.left;
            item.y = previous.top;
          } else if (bubble.dataset.dragged)
            store(key, {
              line: styles[key]?.line || 'straight',
              dx: item.x - item.preferredX,
              dy: item.y - item.anchorY,
            });
          if (bubble.hasPointerCapture(previous.id)) bubble.releasePointerCapture(previous.id);
          schedule();
        };
        let pointStart = null;
        dot.onpointerdown = (event) => {
          if (event.button !== 0) return;
          event.stopPropagation();
          event.preventDefault();
          hideMenu();
          pointStart = {
            id: event.pointerId,
            x: event.clientX,
            anchor: item.preferredX,
            offset: styles[key]?.pointDx || 0,
          };
          dot.setPointerCapture(event.pointerId);
          dragging = true;
        };
        dot.onpointermove = (event) => {
          if (!pointStart) return;
          event.stopPropagation();
          const delta = event.clientX - pointStart.x;
          if (Math.abs(delta) < 3 && !dot.dataset.dragged) return;
          dot.dataset.dragged = 'true';
          item.preferredX = Math.max(
            12,
            Math.min(body.clientWidth - 12, pointStart.anchor + delta),
          );
          const d = styles[key]?.dotSize || 10;
          dot.style.left =
            rect.left + item.preferredX - row.getBoundingClientRect().left - d / 2 + 'px';
          if (pending === null) pending = requestAnimationFrame(renderDrag);
        };
        const finishPoint = (cancel) => {
          if (!pointStart) return;
          const previous = pointStart;
          pointStart = null;
          dragging = false;
          if (pending !== null) {
            cancelAnimationFrame(pending);
            pending = null;
          }
          if (!cancel && dot.dataset.dragged)
            store(key, {
              pointDx: previous.offset + item.preferredX - previous.anchor,
              dx: item.x - item.preferredX,
              dy: item.y - item.anchorY,
            });
          if (dot.hasPointerCapture(previous.id)) dot.releasePointerCapture(previous.id);
          schedule();
        };
        dot.onpointerup = (event) => {
          event.stopPropagation();
          finishPoint(false);
        };
        dot.onpointercancel = () => finishPoint(true);
        dot.onlostpointercapture = () => finishPoint(true);
        dot.onclick = (event) => {
          event.stopPropagation();
          if (dot.dataset.dragged) {
            delete dot.dataset.dragged;
            return;
          }
          showTools(event);
        };
        dot.oncontextmenu = (event) => {
          event.stopPropagation();
          showTools(event);
        };
        bubble.addEventListener('pointerup', () => finish(false));
        bubble.addEventListener('pointercancel', () => finish(true));
        bubble.addEventListener('lostpointercapture', () => finish(true));
      }
    }
    const schedule = () => {
      if (frame === null) frame = requestAnimationFrame(draw);
    };
    redraw.push(schedule);
    body.addEventListener(
      'scroll',
      () => {
        hideMenu();
        scrolling = true;
        layer.hidden = true;
        clearTimeout(timer);
        timer = setTimeout(() => {
          scrolling = false;
          schedule();
        }, 200);
      },
      { passive: true },
    );
    new MutationObserver(schedule).observe(body, { childList: true, subtree: true });
    new ResizeObserver(schedule).observe(body);
    new MutationObserver(schedule).observe($(name + '-panel'), {
      attributes: true,
      attributeFilter: ['inert'],
    });
    window.addEventListener('resize', schedule);
    window.addEventListener('panel-swap-start', () => {
      layer.hidden = true;
    });
    window.addEventListener('panel-swap-end', schedule);
    schedule();
  }
})();
