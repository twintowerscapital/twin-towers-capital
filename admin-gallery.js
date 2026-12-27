// Admin-only Storage reconciliation and gallery recovery interface.
// All actions are authenticated server endpoints; no object or record is ever deleted.
(function () {
  'use strict';

  async function init() {
    const me = await fetch('/api/me', { cache: 'no-store' })
      .then((r) => r.json())
      .catch(() => ({ authenticated: false }));
    if (!me.authenticated) return;

    const summary = document.getElementById('recoverySummary');
    const statusEl = document.getElementById('recoveryStatus');
    const brokenBox = document.getElementById('brokenList');
    const orphanBox = document.getElementById('orphanList');
    const refresh = document.getElementById('recoveryRefresh');
    if (!summary || !brokenBox || !orphanBox) return;

    const el = (tag, className, text) => {
      const n = document.createElement(tag);
      if (className) n.className = className;
      if (text !== undefined) n.textContent = text;
      return n;
    };
    const setStatus = (text, ok) => {
      statusEl.textContent = text;
      statusEl.style.color = ok === false ? '#f87171' : '#86efac';
    };
    const apiPost = async (path, payload) => {
      const r = await fetch(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw Error(body.error || window.AT('unknownError'));
      return body;
    };
    const objectSelect = (objects) => {
      const select = el('select', 'field');
      objects.forEach((o) => {
        const opt = el('option', '', `${o.name} (${o.size_bytes || 0} B)`);
        opt.value = o.name;
        select.append(opt);
      });
      return select;
    };

    async function load() {
      summary.textContent = window.AT('recoveryLoading');
      let s;
      try {
        const r = await fetch('/api/gallery/status', { cache: 'no-store' });
        s = await r.json();
        if (!r.ok) {
          if (r.status === 503 && /not configured/i.test(s.error || '')) {
            summary.textContent = window.AT('recoveryNotConfigured');
            brokenBox.replaceChildren();
            orphanBox.replaceChildren();
            return;
          }
          throw Error(s.error || window.AT('recoveryLoadFailed'));
        }
      } catch (err) {
        setStatus(window.AT('recoveryLoadFailed') + ' ' + (err.message || ''), false);
        summary.textContent = '';
        return;
      }
      if (!s.configured) {
        summary.textContent = window.AT('recoveryNotConfigured');
        brokenBox.replaceChildren();
        orphanBox.replaceChildren();
        return;
      }
      summary.textContent = window.ATText(
        'recoverySummary',
        (s.rows || []).length,
        (s.broken || []).length,
        (s.objects || []).length,
        (s.orphans || []).length,
        (s.mismatches || []).length,
        (s.savedBroken || []).length,
      );
      window.ttcNormalizeDigits?.(document.body);

      brokenBox.replaceChildren();
      orphanBox.replaceChildren();
      const objects = s.objects || [];

      // Broken gallery_images rows: relink to an existing Storage object.
      (s.broken || []).forEach((row) => {
        const card = el('div', 'fieldcard space-y-2');
        card.append(el('p', 'small', window.AT('brokenRow') + ': ' + (row.original_name || row.storage_path || row.public_url)));
        const pick = objectSelect(objects);
        const btn = el('button', 'btn2', window.AT('relinkRow'));
        btn.type = 'button';
        btn.onclick = async () => {
          btn.disabled = true;
          try {
            await apiPost('/api/gallery/restore', { id: row.id, storageName: pick.value });
            setStatus(window.AT('relinkOk'), true);
            await load();
          } catch (err) {
            btn.disabled = false;
            setStatus(window.AT('relinkFailed') + ' ' + err.message, false);
          }
        };
        card.append(pick, btn);
        brokenBox.append(card);
      });

      // Mismatched storage_path values: normalize to the real Storage object name.
      (s.mismatches || []).forEach((row) => {
        if (!row.object_name) return;
        const card = el('div', 'fieldcard space-y-2');
        card.append(el('p', 'small', window.AT('pathMismatch') + ': ' + row.storage_path + ' → ' + row.object_name));
        const btn = el('button', 'btn2', window.AT('fixPath'));
        btn.type = 'button';
        btn.onclick = async () => {
          btn.disabled = true;
          try {
            await apiPost('/api/gallery/restore', { id: row.id, storageName: row.object_name });
            setStatus(window.AT('pathFixed'), true);
            await load();
          } catch (err) {
            btn.disabled = false;
            setStatus(window.AT('pathFixFailed') + ' ' + err.message, false);
          }
        };
        card.append(btn);
        brokenBox.append(card);
      });

      // Broken URLs saved inside site_content.gallery.
      (s.savedBroken || []).forEach((entry) => {
        const card = el('div', 'fieldcard space-y-2');
        card.append(el('p', 'small', window.AT('brokenSavedUrl') + ': ' + entry.url));
        const pick = objectSelect(objects);
        const restore = el('button', 'btn2', window.AT('restoreReference'));
        restore.type = 'button';
        restore.onclick = async () => {
          restore.disabled = true;
          try {
            await apiPost('/api/gallery/restore', { url: entry.url, storageName: pick.value });
            setStatus(window.AT('referenceRestored'), true);
            await load();
          } catch (err) {
            restore.disabled = false;
            setStatus(window.AT('restoreFailed') + ' ' + err.message, false);
          }
        };
        const hide = el('button', 'btn2', window.AT('hideBrokenLink'));
        hide.type = 'button';
        hide.onclick = async () => {
          hide.disabled = true;
          try {
            const current = await window.ttcApiContent();
            const hidden = Array.isArray(current.galleryHidden) ? [...current.galleryHidden] : [];
            if (!hidden.includes(entry.url)) hidden.push(entry.url);
            await window.ttcSaveContentPatch({ galleryHidden: hidden });
            setStatus(window.AT('brokenLinkHidden'), true);
            await load();
          } catch (err) {
            hide.disabled = false;
            setStatus(window.AT('hideFailed') + ' ' + err.message, false);
          }
        };
        card.append(pick, restore, hide);
        brokenBox.append(card);
      });

      if (!brokenBox.children.length) {
        brokenBox.append(el('p', 'small', window.AT('noBrokenLinks')));
      }

      // Orphaned Storage objects: link them without deleting anything.
      (s.orphans || []).forEach((o) => {
        const card = el('div', 'fieldcard space-y-2');
        const img = el('img', 'w-full h-32 object-contain bg-black rounded');
        img.src = o.public_url;
        img.loading = 'lazy';
        img.alt = o.name;
        const name = el('p', 'small', o.name + ' (' + o.size_bytes + ' B)');
        const btn = el('button', 'btn2', window.AT('addOrphan'));
        btn.type = 'button';
        btn.onclick = async () => {
          btn.disabled = true;
          try {
            await apiPost('/api/gallery/link', { storageName: o.name });
            setStatus(window.AT('orphanLinked'), true);
            await load();
          } catch (err) {
            btn.disabled = false;
            setStatus(window.AT('orphanLinkFailed') + ' ' + err.message, false);
          }
        };
        card.append(img, name, btn);
        orphanBox.append(card);
      });
      if (!orphanBox.children.length) {
        orphanBox.append(el('p', 'small', window.AT('noOrphans')));
      }
      window.ttcNormalizeDigits?.(document.body);
    }

    refresh?.addEventListener('click', () => load());
    document.addEventListener('ttc:admin-langchange', () => load());
    await load();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
