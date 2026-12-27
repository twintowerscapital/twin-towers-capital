(async () => {
  'use strict';
  const me = await fetch('/api/me').then(r => r.json()).catch(() => ({}));
  if (!me.authenticated) return;
  const AT = window.AT;
  const d = await window.ttcApiContent();
  d.settings = d.settings || {};
  const fields = {
    phone: ['contactPhone', '+9647702704848'],
    whatsapp: ['contactWhatsapp', '+9647702704747'],
    facebook: ['contactFacebook', ''],
    instagram: ['contactInstagram', ''],
    tiktok: ['contactTiktok', ''],
    mapsUrl: ['contactMaps', ''],
    mapsEmbedUrl: ['contactMapsEmbed', ''],
  };
  const esc = s => String(window.ttcConvertDigits ? window.ttcConvertDigits(s ?? '') : (s ?? '')).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  const s = document.createElement('section');
  s.className = 'panel rounded-2xl p-4 mt-5';
  s.innerHTML = `<h2 class="text-xl text-yellow-300 mb-3">${esc(AT('contactTitle'))}</h2><div id="contactFields" class="grid lg:grid-cols-2 gap-3"></div><button id="saveContactFields" class="btn mt-4">${esc(AT('saveContact'))}</button><p id="contactSettingsStatus" class="small"></p>`;
  document.body.append(s);
  const box = s.querySelector('#contactFields');
  Object.entries(fields).forEach(([k, [labelKey, def]]) => {
    const c = document.createElement('label');
    c.className = 'block';
    c.innerHTML = `<span>${esc(AT(labelKey))}</span><input class="field" data-setting="${k}" value="${esc(d.settings[k] ?? def)}">`;
    box.append(c);
  });
  function updateLabels() {
    s.querySelector('h2').textContent = AT('contactTitle');
    s.querySelector('#saveContactFields').textContent = AT('saveContact');
    box.querySelectorAll('[data-setting]').forEach((input) => {
      const span = input.closest('label')?.querySelector('span');
      const labelKey = fields[input.dataset.setting]?.[0];
      if (span && labelKey) span.textContent = AT(labelKey);
    });
  }
  document.addEventListener('ttc:admin-langchange', updateLabels);
  s.querySelector('#saveContactFields').onclick = async () => {
    box.querySelectorAll('[data-setting]').forEach(e => { d.settings[e.dataset.setting] = (window.ttcConvertDigits ? window.ttcConvertDigits(e.value) : e.value).trim(); });
    try {
      await window.ttcSaveContentPatch({ settings: d.settings });
      s.querySelector('#contactSettingsStatus').textContent = AT('savedOk');
    } catch (e) {
      s.querySelector('#contactSettingsStatus').textContent = AT('saveFailed') + e.message;
    }
    window.ttcNormalizeDigits?.(s);
  };
})();
