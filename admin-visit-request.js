(async () => {
  'use strict';
  const me = await fetch('/api/me').then(r => r.json()).catch(() => ({}));
  if (!me.authenticated) return;
  const AT = window.AT;
  const d = await window.ttcApiContent();
  const defaults = {
    ku: 'سڵاو Twin Towers Capital،\n\nدەخوازم سەردانێک بکەم بۆ بینینی ئەم شوقەیە.\n\nناوی سەردانکەر: {visitorName}\nیەکەی هەڵبژێردراو: {unitName}\n\nتکایە پەیوەندیم پێوە بکەن بۆ ڕێکخستنی کاتی گونجاوی سەردان.\n\nسوپاس.',
    ar: 'مرحباً Twin Towers Capital،\n\nأود طلب زيارة لمشاهدة الشقة التالية.\n\nاسم الزائر: {visitorName}\nالشقة المختارة: {unitName}\n\nيرجى التواصل معي لتحديد موعد مناسب للزيارة.\n\nشكراً.',
    en: 'Hello Twin Towers Capital,\n\nI would like to request a visit to view the following apartment.\n\nVisitor Name: {visitorName}\nSelected Apartment: {unitName}\n\nPlease contact me to arrange a suitable visit time.\n\nThank you.',
  };
  d.visitRequestTemplates = d.visitRequestTemplates || {};
  ['ku', 'ar', 'en'].forEach(l => { if (d.visitRequestTemplates[l] === undefined) d.visitRequestTemplates[l] = defaults[l]; });
  const esc = s => String(window.ttcConvertDigits ? window.ttcConvertDigits(s ?? '') : (s ?? '')).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  const s = document.createElement('section');
  s.className = 'panel rounded-2xl p-4 mt-5';
  s.innerHTML = `<h2 class="text-xl text-yellow-300 mb-3">${esc(AT('visitTitle'))}</h2><p class="small">${esc(AT('visitPlaceholders'))}</p><div id="visitFields" class="grid lg:grid-cols-3 gap-3"></div><button id="saveVisit" class="btn mt-4">${esc(AT('saveVisit'))}</button><p id="visitStatus" class="small"></p>`;
  document.body.append(s);
  const box = s.querySelector('#visitFields');
  ['ku', 'ar', 'en'].forEach(l => {
    const c = document.createElement('label');
    c.innerHTML = `<span>${esc(AT(l + 'Label'))}</span><textarea class="field" data-lang="${l}" dir="${l === 'en' ? 'ltr' : 'rtl'}" rows="10">${esc(d.visitRequestTemplates[l])}</textarea>`;
    box.append(c);
  });
  function updateLabels() {
    s.querySelector('h2').textContent = AT('visitTitle');
    s.querySelector('p.small').textContent = AT('visitPlaceholders');
    s.querySelector('#saveVisit').textContent = AT('saveVisit');
    box.querySelectorAll('label').forEach((label) => {
      const field = label.querySelector('textarea');
      const span = label.querySelector('span');
      if (field && span) span.textContent = AT(field.dataset.lang + 'Label');
      if (field) field.dir = field.dataset.lang === 'en' ? 'ltr' : 'rtl';
    });
  }
  document.addEventListener('ttc:admin-langchange', updateLabels);
  s.querySelector('#saveVisit').onclick = async () => {
    s.querySelectorAll('textarea').forEach(e => {
      e.value = window.ttcConvertDigits ? window.ttcConvertDigits(e.value) : e.value;
      d.visitRequestTemplates[e.dataset.lang] = e.value;
    });
    try {
      await window.ttcSaveContentPatch({ visitRequestTemplates: d.visitRequestTemplates });
      s.querySelector('#visitStatus').textContent = AT('savedOk');
    } catch (e) {
      s.querySelector('#visitStatus').textContent = AT('saveFailed') + e.message;
    }
  };
})();
