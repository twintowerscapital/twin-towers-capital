(async () => {
  'use strict';
  const me = await fetch('/api/me').then(r => r.json()).catch(() => ({}));
  if (!me.authenticated) return;
  const AT = window.AT;
  const d = await window.ttcApiContent();
  const defs = window.ttcDynamicDefaults || {};
  d.texts = d.texts || { ku: {}, ar: {}, en: {} };
  ['ku', 'ar', 'en'].forEach(l => {
    d.texts[l] = d.texts[l] || {};
    Object.entries(defs).forEach(([k, v]) => {
      if (d.texts[l][k] === undefined) d.texts[l][k] = v[l];
    });
  });
  const esc = s => String(window.ttcConvertDigits ? window.ttcConvertDigits(s ?? '') : (s ?? '')).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  const s = document.createElement('section');
  s.className = 'panel rounded-2xl p-4 mt-5';
  s.innerHTML = `<h2 class="text-xl text-yellow-300 mb-3">${esc(AT('dynamicTitle'))}</h2><div id="dynamicTextFields" class="grid lg:grid-cols-2 gap-3"></div><button id="saveDynamicText" class="btn mt-4">${esc(AT('saveDynamic'))}</button><p id="dynamicTextStatus" class="small"></p>`;
  document.body.append(s);
  const labels = Object.keys(defs);
  const box = s.querySelector('#dynamicTextFields');
  labels.forEach(k => {
    const c = document.createElement('div');
    c.className = 'fieldcard';
      c.innerHTML = '<strong>' + esc(window.ATFieldLabel(k)) + '</strong>' +
        ['ku', 'ar', 'en'].map(l => `<label class="block mt-2"><span>${esc(AT(l + 'Label'))}</span><textarea class="field" data-k="${k}" data-l="${l}" dir="${l === 'en' ? 'ltr' : 'rtl'}" rows="2">${esc(d.texts[l][k] || '')}</textarea></label>`).join('');
    box.append(c);
  });
  function updateLabels() {
    s.querySelector('h2').textContent = AT('dynamicTitle');
    s.querySelector('#saveDynamicText').textContent = AT('saveDynamic');
    box.querySelectorAll('.fieldcard').forEach((card, index) => {
      const key = labels[index];
      const heading = card.querySelector('strong');
      if (heading) heading.textContent = window.ATFieldLabel(key);
      card.querySelectorAll('label').forEach((label) => {
        const span = label.querySelector('span');
        const field = label.querySelector('textarea');
        if (span && field) span.textContent = AT(field.dataset.l + 'Label');
      });
    });
  }
  document.addEventListener('ttc:admin-langchange', updateLabels);
  s.querySelector('#saveDynamicText').onclick = async () => {
    try {
      const patch = { texts: { ku: {}, ar: {}, en: {} } };
      s.querySelectorAll('textarea').forEach(e => {
        const v = window.ttcConvertDigits ? window.ttcConvertDigits(e.value) : e.value;
        e.value = v;
        if (v !== (d.texts[e.dataset.l]?.[e.dataset.k] || '')) patch.texts[e.dataset.l][e.dataset.k] = v;
      });
      const saved = await window.ttcSaveContentPatch(patch);
      d.texts = saved.texts;
      s.querySelector('#dynamicTextStatus').textContent = AT('savedAllLangs');
    } catch (e) {
      s.querySelector('#dynamicTextStatus').textContent = AT('saveFailed') + e.message;
    }
  };
})();
