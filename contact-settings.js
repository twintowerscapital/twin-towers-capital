// Injects admin-configured phone, WhatsApp, and map links into the contact section.
(async () => {
  'use strict';
  const t = (key, l) => (window.ttcUiText ? window.ttcUiText(key, l) : key);
  const esc = (x) => String(x ?? '').replace(/[&<>"']/g, (m) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[m]));
  const digits = (x) => String(x || '').replace(/\D/g, '');
  const container = () => document.getElementById('contact')?.querySelector('.max-w-7xl');

  try {
    const d = await window.ttcApiContent();
    const s = d.settings || {};

    function render() {
      const host = container();
      if (!host) return;
      const l = window.ttcLang ? window.ttcLang() : 'ku';
      const phone = s.phone || '+9647702704848';
      const wa = digits(s.whatsapp || '+9647702704747');
      const map = s.mapsUrl || '';
      const embed = s.mapsEmbedUrl || '';

      host.querySelector('#ttcContactLinks')?.remove();
      host.querySelector('#ttcContactMap')?.remove();

      const box = document.createElement('div');
      box.id = 'ttcContactLinks';
      box.className = 'mt-6 flex flex-wrap gap-3 text-sm';
      box.innerHTML =
        `<a class="px-4 py-3 rounded-xl border border-gold/40 text-gold" href="tel:${esc(phone)}">☎ ${esc(t('phone', l))}: ${esc(phone)}</a>` +
        (wa ? `<a class="px-4 py-3 rounded-xl bg-green-600 text-white" href="https://wa.me/${esc(wa)}" target="_blank" rel="noopener noreferrer">${esc(t('whatsapp', l))} ${esc(wa)}</a>` : '');
      host.append(box);

      const loc = document.createElement('div');
      loc.id = 'ttcContactMap';
      loc.className = 'mt-6 rounded-2xl overflow-hidden border border-gold/20';
      loc.innerHTML = embed || map
        ? `${embed ? `<iframe src="${esc(embed)}" title="${esc(t('mapsLink', l))}" loading="lazy" style="width:100%;height:280px;border:0"></iframe>` : ''}${map ? `<a class="block p-3 text-gold" href="${esc(map)}" target="_blank" rel="noopener noreferrer">${esc(t('mapsLink', l))}</a>` : ''}`
        : `<div class="p-8 text-center text-gray-400">${esc(t('mapsUnconfigured', l))}</div>`;
      host.append(loc);

      window.ttcNormalizeDigits?.(host);
    }

    render();
    document.addEventListener('ttc:langchange', render);
  } catch (e) {
    console.warn('Contact settings unavailable', e);
  }

  const name = document.getElementById('fullName');
  if (name) {
    name.removeAttribute('readonly');
    name.removeAttribute('disabled');
  }
})();
