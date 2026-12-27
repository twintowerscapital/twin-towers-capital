// Shared language, digit, and content helpers for all public pages.
(function () {
  'use strict';

  const LANGS = ['ku', 'ar', 'en'];
  const DIGIT_MAP = {
    '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4',
    '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
    '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4',
    '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9',
  };
  const RE = /[٠-٩۰-۹]/g;

  const UI = {
    ku: {
      home: 'سەرەتا',
      viewSite: 'بینینی وێبسایت ↗',
      loadingGallery: 'گەلەری بار دەکرێت...',
      galleryEmpty: 'بەم زووانە وێنەکان زیاد دەکرێن.',
      galleryError: 'نەتوانرا وێنەکانی گەلەری بار بکرێت. تکایە دووبارە هەوڵ بدەرەوە.',
      openImage: 'کردنەوەی وێنە',
      closeImage: 'داخستن',
      phone: 'تەلەفۆن',
      whatsapp: 'واتسئاپ',
      mapsLink: 'کردنەوەی شوێن لە Google Maps',
      mapsUnconfigured: 'نەخشەی شوێن لەلایەن ئەدمینەوە دادەنرێت.',
      facebook: 'فەیسبووک',
      instagram: 'ئینستاگرام',
      tiktok: 'تیکتۆک',
      socialLinks: 'بەستەرەکانی تۆڕە کۆمەڵایەتییەکان',
      langToggle: 'زمان',
      nextLang: 'العربية',
    },
    ar: {
      home: 'الرئيسية',
      viewSite: 'عرض الموقع ↗',
      loadingGallery: 'جارٍ تحميل المعرض...',
      galleryEmpty: 'ستتم إضافة الصور قريباً.',
      galleryError: 'تعذّر تحميل صور المعرض. يرجى المحاولة مرة أخرى.',
      openImage: 'فتح الصورة',
      closeImage: 'إغلاق',
      phone: 'الهاتف',
      whatsapp: 'واتساب',
      mapsLink: 'فتح الموقع في Google Maps',
      mapsUnconfigured: 'يمكن إعداد خريطة الموقع من لوحة الإدارة.',
      facebook: 'فيسبوك',
      instagram: 'إنستغرام',
      tiktok: 'تيك توك',
      socialLinks: 'روابط التواصل الاجتماعي',
      langToggle: 'اللغة',
      nextLang: 'English',
    },
    en: {
      home: 'Home',
      viewSite: 'View website ↗',
      loadingGallery: 'Loading gallery...',
      galleryEmpty: 'No gallery images available.',
      galleryError: 'Unable to load gallery images. Please try again.',
      openImage: 'Open image',
      closeImage: 'Close',
      phone: 'Phone',
      whatsapp: 'WhatsApp',
      mapsLink: 'Open location in Google Maps',
      mapsUnconfigured: 'Location map can be configured by Admin.',
      facebook: 'Facebook',
      instagram: 'Instagram',
      tiktok: 'TikTok',
      socialLinks: 'Social media links',
      langToggle: 'Language',
      nextLang: 'کوردی',
    },
  };
  const PAGE_TITLES = {
    'gallery.html': { ku: 'گەلەری | توین تاوەرز کاپیتاڵ', ar: 'المعرض | توين تاورز كابيتال', en: 'Gallery | Twin Towers Capital' },
    'apartments.html': { ku: 'شوقەکان | توین تاوەرز کاپیتاڵ', ar: 'الشقق | توين تاورز كابيتال', en: 'Apartments | Twin Towers Capital' },
    'apartment.html': { ku: 'وردەکاری شوقە | توین تاوەرز کاپیتاڵ', ar: 'تفاصيل الشقة | توين تاورز كابيتال', en: 'Apartment details | Twin Towers Capital' },
  };

  const convert = (value) => String(value).replace(RE, (ch) => DIGIT_MAP[ch] || ch);

  function isSensitiveField(el) {
    if (!el || !el.tagName) return false;
    const tag = el.tagName.toLowerCase();
    if (tag !== 'input' && tag !== 'textarea') return false;
    if (tag === 'input' && String(el.type || '').toLowerCase() === 'password') return true;
    return /password|passwd|passcode|one-time-code|otp|secret|token|credit-card/i.test(
      `${el.getAttribute('name') || ''} ${el.id || ''} ${el.getAttribute('autocomplete') || ''}`,
    );
  }

  function normalizeDigits(root) {
    const target = root || document.body;
    if (!target) return;
    const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const parent = node.parentElement;
      if (parent && parent.closest('script,style,noscript,textarea,input,[contenteditable="true"]')) continue;
      const next = convert(node.nodeValue);
      if (next !== node.nodeValue) node.nodeValue = next;
    }
    target.querySelectorAll?.('[placeholder],[value],[title],[aria-label],[alt]').forEach((el) => {
      ['placeholder', 'value', 'title', 'aria-label', 'alt'].forEach((attr) => {
        if (attr === 'value' && ['input', 'textarea', 'select'].includes(String(el.tagName || '').toLowerCase())) return;
        if (isSensitiveField(el) && (attr === 'placeholder' || attr === 'value')) return;
        if (!el.hasAttribute(attr)) return;
        const v = el.getAttribute(attr);
        const n = convert(v);
        if (n !== v) el.setAttribute(attr, n);
      });
    });
  }

  let scheduled = false;
  function observerCallback() {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      normalizeDigits(document.body);
    });
  }

  function startDigitObserver() {
    if (window.__ttcDigitObserver) return;
    if (typeof MutationObserver === 'undefined') return;
    const obs = new MutationObserver(observerCallback);
    obs.observe(document.documentElement, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['placeholder', 'title', 'aria-label', 'alt'],
    });
    window.__ttcDigitObserver = obs;
  }

  function lang() {
    let l = String(localStorage.getItem('ttc_lang') || document.documentElement.lang || 'ku').toLowerCase();
    if (!LANGS.includes(l)) l = 'ku';
    return l;
  }

  function ui(key, l) {
    const code = l || lang();
    return (UI[code] && UI[code][key]) || (UI.ku[key] || '');
  }

  function applyUi(root) {
    const l = lang();
    (root || document).querySelectorAll('[data-ui]').forEach((el) => {
      const value = ui(el.getAttribute('data-ui'), l);
      if (value) el.textContent = value;
    });
    const toggle = document.getElementById('ttcLangToggle');
    if (toggle) {
      const next = LANGS[(LANGS.indexOf(l) + 1) % LANGS.length];
      toggle.textContent = UI[l].nextLang;
      toggle.setAttribute('aria-label', UI[l].langToggle + ': ' + next);
      toggle.setAttribute('title', UI[l].langToggle);
    }
    document.documentElement.lang = l;
    document.documentElement.dir = l === 'en' ? 'ltr' : 'rtl';
    const page = location.pathname.split('/').pop();
    if (PAGE_TITLES[page]) document.title = PAGE_TITLES[page][l];
    normalizeDigits(document.body);
  }

  function normalizeInput(event) {
    const el = event.target;
    if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return;
    if (isSensitiveField(el)) return;
    if (el instanceof HTMLInputElement && !['text', 'search', 'tel', 'url', 'number', 'email'].includes(el.type)) return;
    const next = convert(el.value);
    if (next === el.value) return;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    el.value = next;
    if (start !== null && end !== null) {
      try { el.setSelectionRange(start, end); } catch (e) { /* unsupported input type */ }
    }
  }

  function setLang(next) {
    if (!LANGS.includes(next)) return;
    localStorage.setItem('ttc_lang', next);
    applyUi();
    document.dispatchEvent(new CustomEvent('ttc:langchange', { detail: { lang: next } }));
  }

  const gallerySrc = (item) =>
    typeof item === 'string'
      ? item
      : (item && (item.public_url || item.src || item.url || item.data || item.image || item.imageUrl)) || '';

  const galleryCaption = (item, content, language) => {
    const l = language || lang();
    const src = gallerySrc(item);
    const saved = content?.galleryCaptions?.[src]?.[l];
    if (saved !== undefined && saved !== '') return String(saved);
    const caption = typeof item === 'string' ? '' : (item && (item.caption || item.alt || item.title)) || '';
    if (caption && typeof caption === 'object') return String(caption[l] ?? caption.en ?? caption.ku ?? '');
    return String(caption);
  };

  const escapeHtml = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));

  async function apiContent() {
    try {
      const r = await fetch('/api/content', { cache: 'no-store' });
      if (r.ok) return await r.json();
    } catch (e) { /* fall back to bundled data */ }
    try {
      const r = await fetch('/data/site.json', { cache: 'no-store' });
      if (r.ok) return await r.json();
    } catch (e) { /* ignore */ }
    return { texts: { ku: {}, ar: {}, en: {} }, gallery: [], settings: {}, sections: {}, apartments: [] };
  }

  window.ttcUi = UI;
  window.ttcLangs = LANGS;
  window.ttcLang = lang;
  window.ttcSetLang = setLang;
  window.ttcUiText = ui;
  window.ttcApplyUi = applyUi;
  window.ttcConvertDigits = convert;
  window.ttcNormalizeDigits = normalizeDigits;
  window.ttcGallerySrc = gallerySrc;
  window.ttcGalleryCaption = galleryCaption;
  window.ttcEscapeHtml = escapeHtml;
  window.ttcApiContent = apiContent;

  document.addEventListener('input', normalizeInput, true);
  document.addEventListener('change', normalizeInput, true);

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      startDigitObserver();
      applyUi();
    }, { once: true });
  } else {
    startDigitObserver();
    applyUi();
  }

  document.addEventListener('DOMContentLoaded', () => {
    const toggle = document.getElementById('ttcLangToggle');
    if (!toggle) return;
    toggle.addEventListener('click', () => {
      const order = LANGS;
      const next = order[(order.indexOf(lang()) + 1) % order.length];
      setLang(next);
    });
  });
})();
