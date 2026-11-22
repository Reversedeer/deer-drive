// Public copyright owner and optional website link.
// Text is rendered as text, not HTML. Only http(s) author links are accepted.
export const authorInfo = {
  name: 'Reversedeer',
  description: '',
  url: '',
};

function safeHttpUrl(value) {
  const candidate = String(value ?? '').trim();
  if (!candidate) return '';
  try {
    const url = new URL(candidate);
    return /^https?:$/.test(url.protocol) ? url.href : '';
  } catch {
    return '';
  }
}

export function authorMarkup(esc) {
  const name = esc(authorInfo.name || 'Reversedeer');
  const url = safeHttpUrl(authorInfo.url);
  const owner = url ? `<a href="${esc(url)}" rel="noopener noreferrer" target="_blank">${name}</a>` : name;
  return `<span class="copyright">© ${new Date().getFullYear()} ${owner}. All rights reserved.</span>`;
}

export function hidePageCaret() {
  document.addEventListener('selectionchange', event => {
    // Text inputs and textareas have their own selection events and keep their native caret.
    if (event.target !== document) return;
    const selection = document.getSelection();
    if (!selection?.rangeCount || !selection.isCollapsed) return;
    const anchor = selection.anchorNode;
    const element = anchor instanceof Element ? anchor : anchor?.parentElement;
    if (!element || element.isContentEditable || element.closest('input,textarea')) return;
    selection.removeAllRanges();
  });
}
