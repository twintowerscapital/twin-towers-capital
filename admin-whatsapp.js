(async () => {
  'use strict';
  const me = await fetch('/api/me').then(r => r.json()).catch(() => ({}));
  if (!me.authenticated) return;
  const AT = window.AT;
  const d = await window.ttcApiContent();
  const defaults = {
    ku: 'سڵاو، من {name}م.\n\nحەزم بە زانیاری زیاترە دەربارەی ئەم ئاپارتمانە:\n\nتاوەر: {tower}\nنهۆم: {floor}\nژمارەی یەکە: {unit}\nڕووبەر: {area}\n\nتکایە زانیاری زیاتر و وردەکارییەکانم پێ بدەن. سوپاس.',
    ar: 'مرحباً، أنا {name}.\n\nأرغب بالحصول على معلومات أكثر عن هذه الشقة:\n\nالبرج: {tower}\nالطابق: {floor}\nرقم الوحدة: {unit}\nالمساحة: {area}\n\nيرجى تزويدي بمزيد من المعلومات والتفاصيل. شكراً.',
    en: 'Hello, my name is {name}.\n\nI would like more information about this apartment:\n\nTower: {tower}\nFloor: {floor}\nUnit: {unit}\nArea: {area}\n\nPlease provide more information and details. Thank you.',
  };
  d.whatsappTemplates = d.whatsappTemplates || {};
  ['ku', 'ar', 'en'].forEach(l => { if (!d.whatsappTemplates[l]) d.whatsappTemplates[l] = defaults[l]; });
  const esc = s => String(window.ttcConvertDigits ? window.ttcConvertDigits(s ?? '') : (s ?? '')).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  const s = document.createElement('section');
  s.className = 'panel rounded-2xl p-4 mt-5';
  s.innerHTML = `<h2 class="text-xl text-yellow-300 mb-3">${esc(AT('whatsappTitle'))}</h2><p class="small">${esc(AT('whatsappPlaceholders'))}</p><div id="waTemplateFields" class="grid lg:grid-cols-3 gap-3"></div><div id="waPreview" class="panel rounded-xl p-3 mt-3 whitespace-pre-wrap"></div><button id="saveWaTemplates" class="btn mt-4">${esc(AT('saveTemplates'))}</button> <button id="restoreWaTemplates" class="btn2 mt-4">${esc(AT('restoreTemplates'))}</button><p id="waTemplateStatus" class="small"></p>`;
  document.body.append(s);
  const box = s.querySelector('#waTemplateFields');
  ['ku', 'ar', 'en'].forEach(l => {
    const c = document.createElement('label');
    c.innerHTML = `<span>${esc(AT(l + 'Label'))}</span><textarea class="field" data-lang="${l}" dir="${l === 'en' ? 'ltr' : 'rtl'}" rows="10">${esc(d.whatsappTemplates[l])}</textarea>`;
    box.append(c);
  });
  const preview = () => {
    const l = window.localStorage.getItem('ttc_admin_lang') || window.ttcLang();
    const v = s.querySelector(`[data-lang="${l}"]`)?.value || '';
    const a = (d.apartments || [])[0] || {};
    const localized = (value) => value && typeof value === 'object'
      ? value[l] ?? value.en ?? value.ku ?? ''
      : value || '';
    const values = {
      name: AT('sampleVisitor'),
      tower: localized(a.tower) || AT('towerA'),
      floor: localized(a.floor),
      unit: localized(a.unit),
      area: localized(a.area),
    };
    const message = v.replace(/\{(name|tower|floor|unit|area)\}/g, (_, key) => values[key]);
    s.querySelector('#waPreview').textContent = window.ttcConvertDigits ? window.ttcConvertDigits(message) : message;
  };
  function updateLabels() {
    s.querySelector('h2').textContent = AT('whatsappTitle');
    s.querySelector('p.small').textContent = AT('whatsappPlaceholders');
    s.querySelector('#saveWaTemplates').textContent = AT('saveTemplates');
    s.querySelector('#restoreWaTemplates').textContent = AT('restoreTemplates');
    box.querySelectorAll('label').forEach((label) => {
      const field = label.querySelector('textarea');
      const span = label.querySelector('span');
      if (field && span) span.textContent = AT(field.dataset.lang + 'Label');
      if (field) field.dir = field.dataset.lang === 'en' ? 'ltr' : 'rtl';
    });
    preview();
  }
  document.addEventListener('ttc:admin-langchange', updateLabels);
  box.addEventListener('input', preview);
  document.addEventListener('ttc:langchange', preview);
  preview();
  s.querySelector('#saveWaTemplates').onclick = async () => {
    s.querySelectorAll('textarea').forEach(e => {
      e.value = window.ttcConvertDigits ? window.ttcConvertDigits(e.value) : e.value;
      d.whatsappTemplates[e.dataset.lang] = e.value;
    });
    try {
      await window.ttcSaveContentPatch({ whatsappTemplates: d.whatsappTemplates });
      s.querySelector('#waTemplateStatus').textContent = AT('savedOk');
    } catch (e) {
      s.querySelector('#waTemplateStatus').textContent = AT('saveFailed') + e.message;
    }
  };
  s.querySelector('#restoreWaTemplates').onclick = () => {
    if (confirm(AT('confirmRestoreTemplates'))) {
      s.querySelectorAll('textarea').forEach(e => { e.value = defaults[e.dataset.lang]; });
      preview();
    }
  };
})();
