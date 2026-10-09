const STEPS = [
  { title: '全部文件', text: '这里可以浏览所有用户共享的公开文件。', selectors: ['.client-nav [data-page="all"]'] },
  { title: '我的文件', text: '这里集中查看你上传的文件。设为私有后，其他普通用户将看不到它。', selectors: ['.client-nav [data-page="mine"]'] },
  { title: '上传文件', text: '从这里上传文件，并在上传时选择公开或私有。', selectors: ['.file-upload-action'] },
  { title: '目录与文件', text: '侧边栏用于浏览目录和文件，快速找到需要的内容。', selectors: ['#folderTreeNav', '.catalog-rail-head'] },
  { title: '文件详情', text: '打开文件详情可查看信息、创建分享链接。只有自己的文件可以改权限、删除；移动文件需先有查看权限。', selectors: ['#filesResult [data-action="file-info"]', '#filesResult'] },
  { title: '个人中心', text: '在这里修改密码，管理通行密钥和 2FA。', selectors: ['.admin-mobile-account [data-action="account"]', '.sidebar-bottom [data-action="account"]'] },
];

export function startOnboarding({ complete, onComplete }) {
  const previousFocus = document.activeElement;
  const app = document.querySelector('#app');
  const root = document.createElement('div');
  root.className = 'onboarding';
  root.innerHTML = `<svg class="onboarding-shade" aria-hidden="true" preserveAspectRatio="none"><defs><mask id="onboarding-cutout" maskUnits="userSpaceOnUse"><rect width="100%" height="100%" fill="white"/><rect class="onboarding-hole" fill="black" rx="10"/></mask></defs><rect width="100%" height="100%" fill="rgba(12,23,36,.7)" mask="url(#onboarding-cutout)"/></svg>
    <div class="onboarding-outline" aria-hidden="true"></div>
    <section class="onboarding-tip" role="dialog" aria-modal="true" aria-labelledby="onboarding-title" aria-describedby="onboarding-text" tabindex="-1">
      <span class="onboarding-progress"></span><h2 id="onboarding-title"></h2><p id="onboarding-text"></p>
      <p class="onboarding-error" role="alert" hidden></p>
      <div class="onboarding-actions"><button class="button button-quiet onboarding-prev" type="button">上一步</button><button class="button button-primary onboarding-next" type="button">下一步</button></div>
    </section>`;
  document.body.append(root);
  if (app) app.inert = true;
  const tip = root.querySelector('.onboarding-tip');
  const outline = root.querySelector('.onboarding-outline');
  const hole = root.querySelector('.onboarding-hole');
  const previous = root.querySelector('.onboarding-prev');
  const next = root.querySelector('.onboarding-next');
  const error = root.querySelector('.onboarding-error');
  let index = 0;
  let frame = 0;
  let busy = false;
  let closed = false;

  const visibleTarget = selectors => selectors.map(selector => document.querySelector(selector)).find(element => {
    if (!element) return false;
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && getComputedStyle(element).visibility !== 'hidden';
  });
  const target = () => visibleTarget(STEPS[index].selectors);
  const position = () => {
    frame = 0;
    if (closed) return;
    const element = target();
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    let bounds = null;
    if (element) {
      const rect = element.getBoundingClientRect();
      const gap = 5;
      bounds = {
        left: Math.max(8, rect.left - gap), top: Math.max(8, rect.top - gap),
        right: Math.min(viewport.width - 8, rect.right + gap),
        bottom: Math.min(viewport.height - 8, rect.bottom + gap),
      };
      if (bounds.right <= bounds.left || bounds.bottom <= bounds.top) bounds = null;
    }
    hole.setAttribute('x', bounds?.left ?? 0);
    hole.setAttribute('y', bounds?.top ?? 0);
    hole.setAttribute('width', bounds ? bounds.right - bounds.left : 0);
    hole.setAttribute('height', bounds ? bounds.bottom - bounds.top : 0);
    outline.hidden = !bounds;
    if (bounds) Object.assign(outline.style, {
      left: `${bounds.left}px`, top: `${bounds.top}px`,
      width: `${bounds.right - bounds.left}px`, height: `${bounds.bottom - bounds.top}px`,
    });
    const width = Math.min(360, viewport.width - 32);
    tip.style.width = `${width}px`;
    const height = tip.getBoundingClientRect().height;
    const left = bounds ? Math.max(16, Math.min(viewport.width - width - 16, bounds.left + (bounds.right - bounds.left - width) / 2)) : (viewport.width - width) / 2;
    let top = bounds && viewport.height - bounds.bottom >= height + 22 ? bounds.bottom + 12 : bounds && bounds.top >= height + 22 ? bounds.top - height - 12 : (viewport.height - height) / 2;
    top = Math.max(16, Math.min(viewport.height - height - 16, top));
    Object.assign(tip.style, { left: `${left}px`, top: `${top}px` });
  };
  const schedulePosition = () => { if (!frame) frame = requestAnimationFrame(position); };
  const show = () => {
    const step = STEPS[index];
    root.querySelector('.onboarding-progress').textContent = `${index + 1} / ${STEPS.length}`;
    root.querySelector('#onboarding-title').textContent = step.title;
    root.querySelector('#onboarding-text').textContent = step.text;
    previous.hidden = index === 0;
    next.textContent = index === STEPS.length - 1 ? '完成' : '下一步';
    error.hidden = true;
    const element = target();
    if (element) element.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    schedulePosition();
    next.focus();
  };
  const keydown = event => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); return; }
    if (event.key !== 'Tab') return;
    const focusable = [previous, next].filter(button => !button.hidden && !button.disabled);
    if (!focusable.length) { event.preventDefault(); return; }
    const current = focusable.indexOf(document.activeElement);
    const following = event.shiftKey ? (current <= 0 ? focusable.at(-1) : focusable[current - 1]) : focusable[(current + 1) % focusable.length];
    event.preventDefault(); following.focus();
  };
  const restoreFocus = event => { if (!root.contains(event.target)) next.focus(); };
  const destroy = () => {
    if (closed) return;
    closed = true;
    cancelAnimationFrame(frame);
    window.removeEventListener('resize', schedulePosition);
    window.removeEventListener('scroll', schedulePosition, true);
    document.removeEventListener('keydown', keydown, true);
    document.removeEventListener('focusin', restoreFocus, true);
    root.remove();
    if (app) app.inert = false;
    if (previousFocus?.isConnected) previousFocus.focus();
  };
  previous.addEventListener('click', () => { if (!busy && index > 0) { index--; show(); } });
  next.addEventListener('click', async () => {
    if (busy) return;
    if (index < STEPS.length - 1) { index++; show(); return; }
    busy = true; next.disabled = previous.disabled = true; error.hidden = true; tip.focus();
    try {
      await complete();
      onComplete?.();
      destroy();
    } catch (failure) {
      error.textContent = failure.message || '保存失败，请重试';
      error.hidden = false;
      schedulePosition();
    } finally { busy = false; next.disabled = previous.disabled = false; if (!closed) next.focus(); }
  });
  window.addEventListener('resize', schedulePosition);
  window.addEventListener('scroll', schedulePosition, true);
  document.addEventListener('keydown', keydown, true);
  document.addEventListener('focusin', restoreFocus, true);
  show();
  return destroy;
}
