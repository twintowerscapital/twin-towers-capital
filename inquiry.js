(() => {
  'use strict';

  const FALLBACK_TEMPLATE = 'Hello Twin Towers Capital,\n\nI would like to request a visit to view the following apartment.\n\nVisitor Name: {visitorName}\nSelected Apartment: {unitName}\n\nPlease contact me to arrange a suitable visit time.\n\nThank you.';

  function currentLanguage() {
    const lang = (window.ttcLang ? window.ttcLang() : document.documentElement.lang || localStorage.getItem('ttc_lang') || 'ku').toLowerCase();
    return ['ku', 'ar', 'en'].includes(lang) ? lang : 'en';
  }

  function initVisitRequest() {
    const form = document.getElementById('bookingForm');
    const nameInput = document.getElementById('fullName');
    const unitSelect = document.getElementById('unitSelect');
    if (!form || !nameInput || !unitSelect) return;

    nameInput.disabled = false;
    nameInput.readOnly = false;
    nameInput.required = true;
    nameInput.autocomplete = 'name';
    nameInput.style.pointerEvents = 'auto';
    nameInput.style.position = 'relative';
    nameInput.style.zIndex = '1';
    unitSelect.disabled = false;

    // Start loading the saved message and WhatsApp number, but bind the form now.
    const contentPromise = fetch('/api/content', { cache: 'no-store' })
      .then(response => response.ok ? response.json() : {})
      .catch(error => {
        console.warn('Visit request settings could not be loaded:', error);
        return {};
      });

    if (form.dataset.visitRequestBound === 'true') return;
    form.dataset.visitRequestBound = 'true';

    form.addEventListener('submit', async (event) => {
      event.preventDefault();

      const visitorName = nameInput.value.trim();
      if (!visitorName) {
        nameInput.setCustomValidity(currentLanguage() === 'ku'
          ? 'تکایە ناوی تەواوت بنووسە.'
          : currentLanguage() === 'ar'
            ? 'يرجى إدخال الاسم الكامل.'
            : 'Please enter your full name.');
        nameInput.reportValidity();
        nameInput.focus();
        return;
      }
      nameInput.setCustomValidity('');

      const selectedOption = unitSelect.options[unitSelect.selectedIndex];
      const unitName = selectedOption ? selectedOption.textContent.trim() : unitSelect.value;
      const lang = currentLanguage();

      // Must happen before awaiting contentPromise, while still inside the click event.
      const whatsappTab = window.open('about:blank', '_blank');
      if (!whatsappTab) {
        alert(lang === 'ku'
          ? 'تکایە Popup ـەکان بۆ ئەم وێبسایتە ڕێگەپێبدە و دووبارە هەوڵ بدەرەوە.'
          : lang === 'ar'
            ? 'يرجى السماح بالنوافذ المنبثقة لهذا الموقع ثم المحاولة مرة أخرى.'
            : 'Please allow pop-ups for this website and try again.');
        return;
      }

      try {
        const content = await contentPromise;
        const whatsapp = String(content.settings?.whatsapp || '').replace(/\D/g, '');
        if (!whatsapp) {
          whatsappTab.close();
          alert(lang === 'ku'
            ? 'ژمارەی واتسئاپ لە ڕێکخستنەکاندا دانەنراوە.'
            : lang === 'ar'
              ? 'رقم WhatsApp غير مضبوط في الإعدادات.'
              : 'The WhatsApp number is not configured in settings.');
          return;
        }

        const templates = content.visitRequestTemplates || {};
        const template = templates[lang] || templates.en || FALLBACK_TEMPLATE;
        const message = window.ttcConvertDigits
          ? window.ttcConvertDigits(String(template)
              .replaceAll('{visitorName}', visitorName)
              .replaceAll('{unitName}', unitName))
          : String(template)
              .replaceAll('{visitorName}', visitorName)
              .replaceAll('{unitName}', unitName);
        const target = 'https://wa.me/' + whatsapp + '?text=' + encodeURIComponent(message);
        whatsappTab.opener = null;
        whatsappTab.location.replace(target);
      } catch (error) {
        console.error('Could not prepare the WhatsApp visit request:', error);
        whatsappTab.close();
        alert(lang === 'ku'
          ? 'کێشەیەک ڕوویدا. تکایە پەڕەکە نوێ بکەرەوە و دووبارە هەوڵ بدەرەوە.'
          : lang === 'ar'
            ? 'حدث خطأ. يرجى تحديث الصفحة والمحاولة مرة أخرى.'
            : 'Something went wrong. Please refresh the page and try again.');
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initVisitRequest, { once: true });
  } else {
    initVisitRequest();
  }
})();
