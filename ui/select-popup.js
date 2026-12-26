// 旧版 WebView2 的原生下拉在独立窗口绘制，无法使用 ::picker 动画。
// 仅接管单选弹层，原 select 继续负责焦点、表单值、键盘输入和业务事件。
(() => {
  if (CSS.supports('appearance: base-select')) return;
  const menu = document.createElement('div');
  menu.className = 'compact-menu select-popup';
  menu.hidden = true;
  menu.id = 'select-popup';
  menu.setAttribute('role', 'listbox');
  let owner = null,
    current = null;
  function close() {
    if (!owner) return;
    owner.removeAttribute('aria-controls');
    owner.removeAttribute('aria-expanded');
    owner.removeAttribute('aria-activedescendant');
    owner = null;
    current = null;
    ux.close(menu);
  }
  function mark(row, scroll = false) {
    if (!row || row.disabled || !owner) return;
    current?.classList.remove('highlight');
    current = row;
    row.classList.add('highlight');
    owner.setAttribute('aria-activedescendant', row.id);
    if (scroll) row.scrollIntoView({ block: 'nearest' });
  }
  function open(select) {
    if (owner === select) {
      close();
      return;
    }
    close();
    select.focus({ preventScroll: true });
    owner = select;
    select.setAttribute('aria-expanded', 'true');
    select.setAttribute('aria-controls', menu.id);
    const host = select.closest('dialog') || document.body;
    if (menu.parentNode !== host) host.append(menu);
    const bounds = select.getBoundingClientRect();
    menu.classList.toggle('group-picker', !!select.closest('#favorites-panel,#favorite-editor'));
    menu.style.minWidth = Math.max(112, Math.min(innerWidth - 16, bounds.width)) + 'px';
    menu.style.maxHeight = '300px';
    menu.replaceChildren();
    for (const option of select.options) {
      if (option.hidden) continue;
      const row = document.createElement('button');
      row.type = 'button';
      row.tabIndex = -1;
      row.id = 'select-item-' + option.index;
      row.textContent = row.title = option.label;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(option.selected));
      row.disabled = option.matches(':disabled');
      row.onpointermove = () => mark(row);
      row.onclick = () => {
        // 设备列表可能在菜单展开期间被后台刷新，按稳定的设备标识重新定位。
        const index = option.parentElement
          ? option.index
          : [...select.options].find((o) => o.value === option.value && o.label === option.label)
              ?.index;
        close();
        if (index == null || index === select.selectedIndex) return;
        select.selectedIndex = index;
        for (const type of ['input', 'change'])
          select.dispatchEvent(new Event(type, { bubbles: true }));
      };
      menu.append(row);
      if (option.selected) mark(row);
    }
    menu.hidden = false;
    const below = innerHeight - bounds.bottom - 10,
      above = bounds.top - 10;
    const up = menu.offsetHeight > below && above > below;
    menu.style.maxHeight = Math.max(40, Math.min(300, up ? above : below)) + 'px';
    menu.style.left = Math.max(6, Math.min(bounds.left, innerWidth - menu.offsetWidth - 6)) + 'px';
    menu.style.top = (up ? bounds.top - menu.offsetHeight - 4 : bounds.bottom + 4) + 'px';
    menu.style.transformOrigin = up ? 'bottom center' : 'top center';
    ux.open(menu);
    menu.scrollTop = current ? Math.max(0, current.offsetTop - menu.clientHeight / 2) : 0;
  }
  menu.onmousedown = (e) => e.preventDefault();
  document.addEventListener(
    'pointerdown',
    (e) => {
      if (owner && !menu.contains(e.target) && e.target !== owner) close();
    },
    true,
  );
  document.addEventListener(
    'mousedown',
    (e) => {
      const target = e.target;
      if (
        e.button ||
        !(target instanceof HTMLSelectElement) ||
        target.multiple ||
        target.size > 1 ||
        target.disabled ||
        !target.options.length
      )
        return;
      e.preventDefault();
      open(target);
    },
    true,
  );
  document.addEventListener(
    'keydown',
    (e) => {
      if (!owner) return;
      if (e.key === 'Tab') {
        close();
        return;
      }
      if (!['ArrowUp', 'ArrowDown', 'Home', 'End', 'Enter', ' ', 'Escape'].includes(e.key)) {
        close();
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') return close();
      if (e.key === 'Enter' || e.key === ' ') return current ? current.click() : close();
      const rows = [...menu.querySelectorAll('button:enabled')];
      const i = rows.indexOf(current);
      mark(
        rows[
          e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? rows.length - 1
              : i + (e.key === 'ArrowDown' ? 1 : -1)
        ],
        true,
      );
    },
    true,
  );
  document.addEventListener('focusin', (e) => {
    if (owner && e.target !== owner && !menu.contains(e.target)) close();
  });
  document.addEventListener('close', close, true);
  window.addEventListener('blur', close);
  window.addEventListener('resize', close);
  window.openSelectPopup = open;
})();
