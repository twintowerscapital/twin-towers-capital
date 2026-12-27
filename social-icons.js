// Renders admin-configured social links with localized labels.
(async () => {
  'use strict';
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (m) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[m]));

  try {
    const d = await window.ttcApiContent();
    const s = d.settings || {};
    const items = [['facebook', 'facebook'], ['instagram', 'instagram'], ['tiktok', 'tiktok']]
      .filter(([k]) => s[k]);

    function render() {
      let box = document.getElementById('ttcSocialLinks');
      if (!items.length) {
        box?.remove();
        return;
      }
      const l = window.ttcLang ? window.ttcLang() : 'ku';
      const host = document.querySelector('footer') || document.getElementById('contact') || document.body;
      if (!box) {
        box = document.createElement('div');
        box.id = 'ttcSocialLinks';
        box.className = 'flex gap-5 items-center justify-center py-5 text-2xl text-gold';
        host.append(box);
      }
      box.setAttribute('aria-label', window.ttcUiText('socialLinks', l));
      box.innerHTML = items.map(([k, nameKey]) => {
        const label = window.ttcUiText(nameKey, l);
        return `<a href="${esc(s[k])}" target="_blank" rel="noopener noreferrer" aria-label="${esc(label)}"><i class="fa-brands fa-${k}"></i><span class="sr-only">${esc(label)}</span></a>`;
      }).join('');
    }

    render();
    document.addEventListener('ttc:langchange', render);
  } catch (e) {
    console.warn('Social links unavailable', e);
  }
})();
