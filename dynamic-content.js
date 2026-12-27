(function () {
  'use strict';
  const defaults = {
    page_apartments_title: { ku: 'شوقەکان', ar: 'الشقق', en: 'Apartments' },
    page_apartments_home: { ku: 'سەرەتا', ar: 'الرئيسية', en: 'Home' },
    page_apartments_more: { ku: 'وردەکاری', ar: 'التفاصيل', en: 'View details' },
    page_apartments_sold: { ku: 'فرۆشراوە', ar: 'مباع', en: 'Sold' },
    page_apartments_available: { ku: 'بەردەست', ar: 'متاح', en: 'Available' },
    apartment_empty: { ku: 'هیچ زانیارییەکی شوقە بەردەست نییە.', ar: 'لا توجد معلومات عن الشقق.', en: 'No apartment information is available.' },
    page_apartment_back: { ku: 'گەڕانەوە', ar: 'العودة', en: 'Apartments' },
    page_apartment_name: { ku: 'ناوی سەردانیکەر', ar: 'اسم الزائر', en: 'Visitor name' },
    page_apartment_type: { ku: 'جۆری داواکاری', ar: 'نوع الاستفسار', en: 'Inquiry type' },
    page_apartment_info: { ku: 'زانیاری زیاتر', ar: 'معلومات أكثر', en: 'More information' },
    page_apartment_price: { ku: 'پرسیار لەسەر نرخ', ar: 'السؤال عن السعر', en: 'Ask about price' },
    page_apartment_view: { ku: 'داواکاری سەردان', ar: 'طلب مشاهدة', en: 'Request a viewing' },
    page_apartment_send: { ku: 'کردنەوەی WhatsApp', ar: 'فتح WhatsApp', en: 'Open WhatsApp' },
    page_gallery_home: { ku: 'سەرەتا', ar: 'الرئيسية', en: 'Home' },
    page_gallery_empty: { ku: 'هیچ وێنەیەک بەردەست نییە.', ar: 'لا توجد صور متاحة.', en: 'No gallery images available.' },
    page_gallery_open: { ku: 'کردنەوەی وێنە', ar: 'فتح الصورة', en: 'Open image' },
  };
  window.ttcDynamicDefaults = defaults;
  window.ttcDynamicText = (d, k, l) => ((d.texts || {})[l] || {})[k] || (defaults[k] && defaults[k][l]) || '';

  async function apply() {
    try {
      const d = await window.ttcApiContent();
      const l = window.ttcLang();
      const x = (k, fallback = '') => window.ttcDynamicText(d, k, l) || fallback;

      if (location.pathname.endsWith('apartments.html')) {
        const home = document.querySelector('[data-ui="home"]');
        if (home) home.textContent = x('page_apartments_home');
        const title = document.getElementById('title');
        if (title) title.textContent = x('page_apartments_title');
        document.querySelectorAll('.card button').forEach((e) => { e.textContent = x('page_apartments_more'); });
        document.querySelectorAll('.card .sold').forEach((e) => { e.textContent = x('page_apartments_sold'); });
        document.querySelectorAll('.card .available').forEach((e) => { e.textContent = x('page_apartments_available'); });
      }
      if (location.pathname.endsWith('apartment.html')) {
        const a = document.querySelector('a[href="apartments.html"]');
        if (a) a.textContent = x('page_apartment_back');
        const f = document.querySelector('form');
        if (f) {
          const labels = f.querySelectorAll('label');
          if (labels[0]?.firstChild) labels[0].firstChild.textContent = x('page_apartment_name');
          if (labels[1]?.firstChild) labels[1].firstChild.textContent = x('page_apartment_type');
          const o = f.querySelectorAll('option');
          if (o[0]) o[0].textContent = x('page_apartment_info');
          if (o[1]) o[1].textContent = x('page_apartment_price');
          if (o[2]) o[2].textContent = x('page_apartment_view');
          const b = f.querySelector('button');
          if (b) b.textContent = x('page_apartment_send');
        }
        document.querySelectorAll('#app .sold').forEach((e) => { e.textContent = x('page_apartments_sold'); });
        document.querySelectorAll('#app .available').forEach((e) => { e.textContent = x('page_apartments_available'); });
      }
      window.ttcNormalizeDigits?.(document.body);
    } catch (e) { /* ignore */ }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', apply, { once: true });
  } else {
    apply();
  }
  document.addEventListener('ttc:langchange', apply);
})();
