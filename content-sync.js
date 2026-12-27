(function () {
  'use strict';
  function pageName() {
    return (location.pathname.split('/').pop() || 'index.html').replace(/\.html$/, '') || 'index';
  }
  function nodes() {
    let n = 0;
    const out = [];
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode(x) {
        if (!x.nodeValue.trim() || x.parentElement.closest('script,style,noscript,[data-i18n]')) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    while (w.nextNode()) out.push([`auto_${pageName()}_${n++}`, w.currentNode]);
    return out;
  }
  window.ttcApplyContent = async function () {
    try {
      const d = await window.ttcApiContent();
      const l = window.ttcLang();
      const t = d.texts || {};
      document.documentElement.lang = l;
      document.documentElement.dir = l === 'en' ? 'ltr' : 'rtl';
      document.querySelectorAll('[data-i18n]').forEach((e) => {
        const v = t[l] && t[l][e.dataset.i18n];
        if (v !== undefined && v !== '') e.textContent = v;
      });
      nodes().forEach(([k, x]) => {
        if (x.parentElement.closest('[data-ui]')) return;
        const v = t[l] && t[l][k];
        if (v !== undefined && v !== '') x.nodeValue = v;
      });
      window.ttcApplyUi?.();
    } catch (e) {
      console.warn('Content synchronization unavailable', e);
    }
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', window.ttcApplyContent, { once: true });
  } else {
    window.ttcApplyContent();
  }
  document.addEventListener('ttc:langchange', window.ttcApplyContent);
})();
