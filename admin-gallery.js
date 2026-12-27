// Admin-only Storage reconciliation and gallery management interface.
// All actions use authenticated server endpoints. Nothing is deleted
// automatically; permanent deletion only removes one explicitly confirmed
// record whose Storage object is verified to be exclusively owned by it.
(function () {
  'use strict';

  const ERROR_KEYS = {
    unauthorized: 'errUnauthorized',
    not_configured: 'errNotConfigured',
    invalid_storage_name: 'errInvalidStorageName',
    object_missing: 'errObjectMissing',
    already_linked: 'errAlreadyLinked',
    already_referenced: 'errAlreadyReferenced',
    invalid_request: 'errInvalidRequest',
    invalid_id: 'errInvalidId',
    row_not_found: 'errRowNotFound',
    object_in_use: 'errObjectInUse',
    image_in_use: 'errImageInUse',
    path_mismatch: 'errPathMismatch',
    confirmation_required: 'errConfirmationRequired',
    storage_delete_failed: 'errStorageDeleteFailed',
    delete_rollback_failed: 'errDeleteRollbackFailed',
    gallery_changed: 'errGalleryChanged',
    delete_failed: 'errDeleteFailed',
    gallery_link_failed: 'errGalleryLinkFailed',
    restore_failed: 'errRestoreFailed',
    reorder_failed: 'errReorderFailed',
    unknown_gallery_item: 'errUnknownGalleryItem',
    no_urls: 'errNoUrls',
    gallery_status_failed: 'errGalleryStatusFailed',
    content_cleanup_failed: 'errContentCleanupFailed',
    saved_url_not_found: 'errSavedUrlNotFound',
    content_write_failed: 'errContentWriteFailed',
    metadata_failed: 'errMetadataFailed',
  };

  const state = { status: null, loaded: false };

  const T = (key) => (window.AT ? window.AT(key) : key);
  const TT = (key, ...args) => (window.ATText ? window.ATText(key, ...args) : key);
  const el = (tag, className, text) => {
    const n = document.createElement(tag);
    if (className) n.className = className;
    if (text !== undefined) n.textContent = text;
    return n;
  };

  function describeError(source) {
    const code = source && source.code ? String(source.code) : '';
    const key = code && ERROR_KEYS[code];
    if (key) {
      const text = T(key);
      if (code === 'metadata_failed') {
        const detail = source.bucket_path || source.storage_path;
        return detail ? `${text} (${detail})` : text;
      }
      return text;
    }
    if (typeof source === 'string' && source) return source;
    return (source && source.error) || T('unknownError');
  }

  function errorText(err) {
    if (!err) return T('unknownError');
    const code = err.code ? String(err.code) : '';
    const key = code && ERROR_KEYS[code];
    if (key) return T(key);
    return err.message || T('unknownError');
  }

  async function parseResponse(response) {
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      const err = Error(body.error || `HTTP ${response.status}`);
      err.code = body.code || '';
      err.body = body;
      err.status = response.status;
      throw err;
    }
    return body;
  }

  async function apiGet(path) {
    const response = await fetch(path, { cache: 'no-store', credentials: 'same-origin' });
    return parseResponse(response);
  }

  async function apiPost(path, payload) {
    const response = await fetch(path, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return parseResponse(response);
  }

  function notify(text, ok) {
    const color = ok === false ? '#f87171' : '#86efac';
    const statusEl = document.getElementById('recoveryStatus');
    if (statusEl) {
      statusEl.textContent = text;
      statusEl.style.color = color;
    }
    const main = document.getElementById('status');
    if (main) {
      main.textContent = text;
      main.style.color = color;
    }
    window.ttcNormalizeDigits?.(document.body);
  }

  function localState() {
    try {
      return window.ttcGetGalleryAdminState?.() || {};
    } catch {
      return {};
    }
  }

  function findRowForSource(src) {
    const rows = Array.isArray(state.status?.rows) ? state.status.rows : [];
    if (!src || !rows.length) return null;
    return (
      rows.find(
        (row) =>
          row.canonical_url === src || row.public_url === src,
      ) || null
    );
  }

  function canDeleteSource(src) {
    const row = findRowForSource(src);
    return row && row.can_delete ? row : null;
  }

  function hiddenEntriesFromLocal() {
    const hidden = Array.isArray(localState().hidden) ? localState().hidden : [];
    const seen = new Set();
    const out = [];
    hidden.forEach((url) => {
      if (typeof url !== 'string' || !url || seen.has(url)) return;
      seen.add(url);
      out.push({
        url,
        urls: [url],
        object_name: '',
        canonical_url: url,
        exists: true,
        original_name: url,
      });
    });
    return out;
  }

  function renderHiddenList(entries) {
    const box = document.getElementById('hiddenList');
    const countEl = document.getElementById('hiddenSectionCount');
    if (countEl) countEl.textContent = TT('hiddenCount', entries.length);
    if (!box) return;
    box.replaceChildren();
    if (!entries.length) {
      box.append(el('p', 'small', T('hiddenEmpty')));
      return;
    }
    entries.forEach((entry, index) => {
      const card = el('div', 'fieldcard space-y-2 min-w-0');
      const img = el('img', 'w-full h-32 object-contain bg-black rounded');
      img.src = entry.canonical_url || entry.url;
      img.loading = 'lazy';
      img.alt = TT('imageAlt', index + 1);
      const badge = el('span', 'badge badgeHidden', T('statusHidden'));
      const name = el(
        'p',
        'small break-words',
        entry.original_name || entry.object_name || entry.url,
      );
      const restore = el('button', 'btn2', T('restoreOne'));
      restore.type = 'button';
      restore.onclick = async () => {
        if (restore.disabled) return;
        restore.disabled = true;
        const ok = await restoreHiddenEntry(entry);
        if (!ok) restore.disabled = false;
      };
      card.append(img, badge, name, restore);
      box.append(card);
    });
  }

  async function restoreHiddenEntry(entry) {
    const urls =
      Array.isArray(entry?.urls) && entry.urls.length
        ? entry.urls.filter(Boolean)
        : [entry?.url].filter(Boolean);
    if (!urls.length) return false;
    try {
      const latest = await window.ttcApiContent();
      const current = Array.isArray(latest.galleryHidden)
        ? latest.galleryHidden
        : [];
      const next = current.filter((url) => !urls.includes(url));
      await window.ttcSaveContentPatch({ galleryHidden: next });
      notify(T('restoreOneOk'), true);
      await refresh();
      return true;
    } catch (err) {
      notify(T('restoreOneFailed') + errorText(err), false);
      return false;
    }
  }

  async function restoreAllHidden() {
    try {
      await window.ttcSaveContentPatch({ galleryHidden: [] });
      notify(T('restoreOk'), true);
      await refresh();
      return true;
    } catch (err) {
      notify(T('saveFailed') + errorText(err), false);
      return false;
    }
  }

  async function deleteRow(row) {
    if (!row || !row.id) return false;
    const name = row.original_name || row.object_name || row.storage_path || row.id;
    if (!window.confirm(TT('deleteConfirm', name))) return false;
    try {
      const result = await apiPost('/api/gallery/delete', {
        id: row.id,
        confirm: true,
      });
      if (result.saved_cleanup === 'failed') {
        notify(T('deleteCleanupWarning'), false);
      } else if (result.object_missing) {
        notify(T('deleteMetaOnlyOk'), true);
      } else {
        notify(T('deleteOk'), true);
      }
      await refresh();
      return true;
    } catch (err) {
      notify(T('deleteFailed') + errorText(err), false);
      if (
        ['gallery_changed', 'delete_rollback_failed', 'row_not_found'].includes(
          err.code,
        )
      ) {
        await load();
      }
      return false;
    }
  }

  async function deleteBySource(src) {
    const row = findRowForSource(src);
    if (!row) {
      notify(T('deleteFailed') + T('errRowNotFound'), false);
      return false;
    }
    if (!row.can_delete) {
      if (row.path_mismatch || row.url_mismatch || !row.path_canonical) {
        notify(T('deleteFailed') + T('errPathMismatch'), false);
      } else if (row.shared_object) {
        notify(T('deleteFailed') + T('errObjectInUse'), false);
      } else {
        notify(T('deleteFailed') + T('errImageInUse'), false);
      }
      return false;
    }
    return deleteRow(row);
  }

  function statusBadge(row) {
    if (!row.exists) return el('span', 'badge badgeBroken', T('statusBroken'));
    if (row.path_mismatch || row.url_mismatch) {
      return el('span', 'badge badgeMismatch', T('statusMismatch'));
    }
    if (row.hidden) return el('span', 'badge badgeHidden', T('statusHidden'));
    return el('span', 'badge badgeVisible', T('statusVisible'));
  }

  function objectSelect(objects) {
    const select = el('select', 'field w-full min-w-0');
    objects.forEach((o) => {
      const opt = el('option', '', `${o.name} (${o.size_bytes || 0} B)`);
      opt.value = o.name;
      select.append(opt);
    });
    return select;
  }

  function renderRecords(recordBox, rows, hiddenEntries) {
    if (!recordBox) return;
    recordBox.replaceChildren();
    if (!rows.length) {
      recordBox.append(el('p', 'small', T('recordsEmpty')));
      return;
    }
    rows.forEach((row, index) => {
      const card = el('div', 'fieldcard space-y-2 min-w-0');
      const imageUrl = row.exists ? row.canonical_url || row.public_url : '';
      if (imageUrl) {
        const img = el('img', 'w-full h-32 object-contain bg-black rounded');
        img.src = imageUrl;
        img.loading = 'lazy';
        img.alt = TT('imageAlt', index + 1);
        card.append(img);
      }
      card.append(
        statusBadge(row),
        el(
          'p',
          'small break-words',
          row.original_name || row.object_name || row.storage_path || row.public_url,
        ),
      );
      if (!row.exists) card.append(el('p', 'small', T('objectMissingNote')));
      const actions = el('div', 'flex flex-wrap gap-2');
      if (
        (row.path_mismatch || row.url_mismatch) &&
        row.object_name &&
        !row.shared_object
      ) {
        const fix = el('button', 'btn2', T('fixPath'));
        fix.type = 'button';
        fix.onclick = async () => {
          if (fix.disabled) return;
          fix.disabled = true;
          try {
            await apiPost('/api/gallery/restore', {
              id: row.id,
              storageName: row.object_name,
            });
            notify(T('pathFixed'), true);
            await refresh();
          } catch (err) {
            fix.disabled = false;
            notify(T('pathFixFailed') + ' ' + errorText(err), false);
          }
        };
        actions.append(fix);
      }
      if (row.hidden) {
        const hiddenEntry =
          hiddenEntries.find(
            (entry) =>
              (row.object_name && entry.object_name === row.object_name) ||
              entry.url === row.public_url ||
              entry.canonical_url === row.canonical_url,
          ) || {
            url: row.public_url,
            urls: [...new Set([row.public_url, row.canonical_url].filter(Boolean))],
          };
        const restore = el('button', 'btn2', T('restoreOne'));
        restore.type = 'button';
        restore.onclick = async () => {
          if (restore.disabled) return;
          restore.disabled = true;
          const ok = await restoreHiddenEntry(hiddenEntry);
          if (!ok) restore.disabled = false;
        };
        actions.append(restore);
      }
      if (row.can_delete) {
        const del = el('button', 'btnDanger', T('permanentDelete'));
        del.type = 'button';
        del.onclick = async () => {
          if (del.disabled) return;
          del.disabled = true;
          const done = await deleteRow(row);
          if (!done) del.disabled = false;
        };
        actions.append(del);
      }
      if (actions.childNodes.length) card.append(actions);
      recordBox.append(card);
    });
  }

  function renderBrokenAndMismatch(brokenBox, status) {
    if (!brokenBox) return;
    brokenBox.replaceChildren();
    const objects = status.objects || [];

    // Broken gallery_images rows: relink to an existing Storage object.
    (status.broken || []).forEach((row) => {
      const card = el('div', 'fieldcard space-y-2 min-w-0');
      card.append(
        el(
          'p',
          'small break-words',
          T('brokenRow') + ': ' + (row.original_name || row.storage_path || row.public_url),
        ),
      );
      const pick = objectSelect(objects);
      const btn = el('button', 'btn2', T('relinkRow'));
      btn.type = 'button';
      btn.onclick = async () => {
        if (btn.disabled) return;
        btn.disabled = true;
        try {
          await apiPost('/api/gallery/restore', { id: row.id, storageName: pick.value });
          notify(T('relinkOk'), true);
          await refresh();
        } catch (err) {
          btn.disabled = false;
          notify(T('relinkFailed') + ' ' + errorText(err), false);
        }
      };
      card.append(pick, btn);
      brokenBox.append(card);
    });

    // Mismatched storage_path / public_url values: normalize to the real object.
    (status.mismatches || []).forEach((row) => {
      if (!row.object_name || row.shared_object) return;
      const card = el('div', 'fieldcard space-y-2 min-w-0');
      card.append(
        el(
          'p',
          'small break-words',
          T('pathMismatch') + ': ' + row.storage_path + ' → ' + row.object_name,
        ),
      );
      const btn = el('button', 'btn2', T('fixPath'));
      btn.type = 'button';
      btn.onclick = async () => {
        if (btn.disabled) return;
        btn.disabled = true;
        try {
          await apiPost('/api/gallery/restore', { id: row.id, storageName: row.object_name });
          notify(T('pathFixed'), true);
          await refresh();
        } catch (err) {
          btn.disabled = false;
          notify(T('pathFixFailed') + ' ' + errorText(err), false);
        }
      };
      card.append(btn);
      brokenBox.append(card);
    });

    // Broken URLs saved inside site_content.gallery.
    (status.savedBroken || []).forEach((entry) => {
      const card = el('div', 'fieldcard space-y-2 min-w-0');
      card.append(
        el('p', 'small break-words', T('brokenSavedUrl') + ': ' + entry.url),
      );
      const pick = objectSelect(objects);
      const restore = el('button', 'btn2', T('restoreReference'));
      restore.type = 'button';
      restore.onclick = async () => {
        if (restore.disabled) return;
        restore.disabled = true;
        try {
          await apiPost('/api/gallery/restore', { url: entry.url, storageName: pick.value });
          notify(T('referenceRestored'), true);
          await refresh();
        } catch (err) {
          restore.disabled = false;
          notify(T('restoreFailed') + ' ' + errorText(err), false);
        }
      };
      const hide = el('button', 'btn2', T('hideBrokenLink'));
      hide.type = 'button';
      hide.onclick = async () => {
        if (hide.disabled) return;
        hide.disabled = true;
        try {
          const current = await window.ttcApiContent();
          const hidden = Array.isArray(current.galleryHidden) ? [...current.galleryHidden] : [];
          if (!hidden.includes(entry.url)) hidden.push(entry.url);
          await window.ttcSaveContentPatch({ galleryHidden: hidden });
          notify(T('brokenLinkHidden'), true);
          await refresh();
        } catch (err) {
          hide.disabled = false;
          notify(T('hideFailed') + ' ' + errorText(err), false);
        }
      };
      const actions = el('div', 'flex flex-wrap gap-2');
      actions.append(restore, hide);
      card.append(pick, actions);
      brokenBox.append(card);
    });

    if (!brokenBox.children.length) {
      brokenBox.append(el('p', 'small', T('noBrokenLinks')));
    }
  }

  function renderOrphans(orphanBox, status) {
    if (!orphanBox) return;
    orphanBox.replaceChildren();
    // Orphaned Storage objects: show individually with preview, link on demand.
    (status.orphans || []).forEach((o) => {
      const card = el('div', 'fieldcard space-y-2 min-w-0');
      const img = el('img', 'w-full h-32 object-contain bg-black rounded');
      img.src = o.public_url;
      img.loading = 'lazy';
      img.alt = o.name;
      const name = el('p', 'small break-words', o.name + ' (' + o.size_bytes + ' B)');
      const btn = el('button', 'btn2', T('addOrphan'));
      btn.type = 'button';
      btn.onclick = async () => {
        if (btn.disabled) return;
        btn.disabled = true;
        try {
          await apiPost('/api/gallery/link', { storageName: o.name });
          notify(T('orphanLinked'), true);
          await refresh();
        } catch (err) {
          btn.disabled = false;
          notify(T('orphanLinkFailed') + ' ' + errorText(err), false);
        }
      };
      card.append(img, name, btn);
      orphanBox.append(card);
    });
    if (!orphanBox.children.length) {
      orphanBox.append(el('p', 'small', T('noOrphans')));
    }
  }

  function clearStatusBoxes() {
    ['brokenList', 'orphanList', 'recordList'].forEach((id) => {
      document.getElementById(id)?.replaceChildren();
    });
  }

  async function load() {
    const summary = document.getElementById('recoverySummary');
    const brokenBox = document.getElementById('brokenList');
    const orphanBox = document.getElementById('orphanList');
    const recordBox = document.getElementById('recordList');
    if (summary) summary.textContent = T('recoveryLoading');
    let s;
    try {
      s = await apiGet('/api/gallery/status');
    } catch (err) {
      state.status = null;
      state.loaded = true;
      if (err.code === 'not_configured' || err.status === 503) {
        if (summary) summary.textContent = T('recoveryNotConfigured');
        clearStatusBoxes();
        renderHiddenList(hiddenEntriesFromLocal());
        return null;
      }
      notify(T('recoveryLoadFailed') + ' ' + errorText(err), false);
      if (summary) summary.textContent = '';
      renderHiddenList(hiddenEntriesFromLocal());
      return null;
    }
    if (!s.configured) {
      state.status = null;
      state.loaded = true;
      if (summary) summary.textContent = T('recoveryNotConfigured');
      clearStatusBoxes();
      renderHiddenList(hiddenEntriesFromLocal());
      return null;
    }
    state.status = s;
    state.loaded = true;
    if (summary) {
      summary.textContent = TT(
        'recoverySummary',
        (s.rows || []).length,
        (s.broken || []).length,
        (s.objects || []).length,
        (s.orphans || []).length,
        (s.mismatches || []).length,
        (s.savedBroken || []).length,
      );
    }
    const hiddenEntries = Array.isArray(s.hidden) ? s.hidden : [];
    renderHiddenList(hiddenEntries);
    renderRecords(recordBox, s.rows || [], hiddenEntries);
    renderBrokenAndMismatch(brokenBox, s);
    renderOrphans(orphanBox, s);
    window.ttcNormalizeDigits?.(document.body);
    if (typeof window.ttcRenderGalleryManager === 'function') {
      window.ttcRenderGalleryManager();
    }
    return s;
  }

  async function refresh() {
    await load();
    if (typeof window.ttcRefreshGalleryFromServer === 'function') {
      try {
        await window.ttcRefreshGalleryFromServer();
      } catch (err) {
        console.warn('Could not refresh gallery content after status update.', err);
      }
    }
    if (typeof window.ttcRenderGalleryManager === 'function') {
      window.ttcRenderGalleryManager();
    }
  }

  // Shared helpers used by the inline gallery manager on admin.html.
  window.ttcGalleryAdmin = {
    refresh,
    reloadStatus: load,
    status: () => state.status,
    rowForSource: findRowForSource,
    canDeleteSource,
    deleteRow,
    deleteBySource,
    restoreHiddenEntry,
    restoreAllHidden,
    describeError,
    errorText,
  };

  async function init() {
    const me = await fetch('/api/me', { cache: 'no-store', credentials: 'same-origin' })
      .then((r) => r.json())
      .catch(() => ({ authenticated: false }));
    if (!me.authenticated) return;

    const summary = document.getElementById('recoverySummary');
    const brokenBox = document.getElementById('brokenList');
    const orphanBox = document.getElementById('orphanList');
    if (!summary || !brokenBox || !orphanBox) return;

    const refreshBtn = document.getElementById('recoveryRefresh');
    refreshBtn?.addEventListener('click', async () => {
      if (refreshBtn.disabled) return;
      refreshBtn.disabled = true;
      try {
        await refresh();
      } finally {
        refreshBtn.disabled = false;
      }
    });
    document.addEventListener('ttc:admin-langchange', () => load());
    await load();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
