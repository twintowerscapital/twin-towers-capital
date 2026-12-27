const COOKIE = "ttc_session";

const DEFAULT_CONTENT = {
  texts: { ku: {}, ar: {}, en: {} },
  gallery: [],
  apartments: [],
  settings: {},
  sections: {},
};

const json = (body, status = 200, headers = {}) => {
  if (typeof status === "object") {
    headers = status.headers || {};
    status = status.status || 200;
  }

  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...headers,
    },
  });
};

const fail = (status, code, error, extra = {}) =>
  json({ error, code, ...extra }, status);

async function limitedJson(request, maxBytes, errorMessage) {
  const declaredLength = Number(request.headers.get("content-length") || 0);
  if (declaredLength > maxBytes) {
    const error = Error(errorMessage);
    error.status = 413;
    throw error;
  }

  if (!request.body) return {};
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      const error = Error(errorMessage);
      error.status = 413;
      throw error;
    }
    chunks.push(value);
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    const error = Error("Invalid JSON request body");
    error.status = 400;
    throw error;
  }
}

const readCookie = (request, name) =>
  (request.headers.get("cookie") || "")
    .split(";")
    .map((x) => x.trim())
    .find((x) => x.startsWith(name + "="))
    ?.slice(name.length + 1);

const b64 = (bytes) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

const unb64 = (value) =>
  Uint8Array.from(
    atob(
      value.replace(/-/g, "+").replace(/_/g, "/") +
        "===".slice((value.length + 3) % 4),
    ),
    (c) => c.charCodeAt(0),
  );

const configuredAdminPassword = (env) =>
  env.TTC_ADMIN_PASSWORD || env.ADMIN_PASSWORD || "";

async function key(env) {
  let secret = env.SESSION_SECRET || configuredAdminPassword(env);

  if (!secret && env.DB) {
    const row = await env.DB.prepare(
      "SELECT salt FROM admin WHERE id=1",
    ).first();
    if (row?.salt) secret = row.salt;
  }

  if (!secret) {
    throw Error("Session secret is not configured");
  }

  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

async function token(env) {
  const payload = b64(
    new TextEncoder().encode(JSON.stringify({ exp: Date.now() + 86400000 })),
  );

  const sig = b64(
    await crypto.subtle.sign(
      "HMAC",
      await key(env),
      new TextEncoder().encode(payload),
    ),
  );

  return payload + "." + sig;
}

async function authenticated(request, env) {
  const value = readCookie(request, COOKIE);
  if (!value) return false;

  const [payload, sig] = value.split(".");
  if (!payload || !sig) return false;

  try {
    return (
      JSON.parse(new TextDecoder().decode(unb64(payload))).exp > Date.now() &&
      (await crypto.subtle.verify(
        "HMAC",
        await key(env),
        unb64(sig),
        new TextEncoder().encode(payload),
      ))
    );
  } catch {
    return false;
  }
}

async function passwordHash(password, salt) {
  const material = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );

  return b64(
    await crypto.subtle.deriveBits(
      {
        name: "PBKDF2",
        salt: new TextEncoder().encode(salt),
        iterations: 100000,
        hash: "SHA-256",
      },
      material,
      256,
    ),
  );
}

const supabaseConfigured = (env) =>
  Boolean(env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY);

async function supabase(env, path, init = {}) {
  const headers = {
    apikey: env.SUPABASE_SERVICE_ROLE_KEY,
    Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
    "content-type": "application/json",
    ...(init.headers || {}),
  };

  const r = await fetch(`${env.SUPABASE_URL}/rest/v1/${path}`, {
    ...init,
    headers,
  });

  if (!r.ok) {
    const responseBody = (await r.text())
      .replace(/[\u0000-\u001f\u007f]/g, " ")
      .slice(0, 1000);
    console.error("Supabase REST request failed", {
      status: r.status,
      path,
      body: responseBody || "(empty response body)",
    });

    const error = Error(`Supabase request failed (${r.status})`);
    error.status = r.status;
    error.responseBody = responseBody;
    throw error;
  }

  const responseBody = await r.text();

  if (!responseBody.trim()) return null;

  return JSON.parse(responseBody);
}

const isEmpty = (v) => v === "" || v === null || v === undefined;

const DIGIT_MAP = {
  "٠": "0", "١": "1", "٢": "2", "٣": "3", "٤": "4",
  "٥": "5", "٦": "6", "٧": "7", "٨": "8", "٩": "9",
  "۰": "0", "۱": "1", "۲": "2", "۳": "3", "۴": "4",
  "۵": "5", "۶": "6", "۷": "7", "۸": "8", "۹": "9",
};

// Enforce Western digits (0-9) in all stored and served content.
function normalizeDigitsDeep(value) {
  if (typeof value === "string") {
    return value.replace(/[٠-٩۰-۹]/g, (ch) => DIGIT_MAP[ch] || ch);
  }
  if (Array.isArray(value)) return value.map(normalizeDigitsDeep);
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = normalizeDigitsDeep(v);
    return out;
  }
  return value;
}

function deepMerge(base, patch) {
  if (Array.isArray(patch)) return patch;
  if (patch && typeof patch === "object") {
    const out =
      base && typeof base === "object" && !Array.isArray(base)
        ? { ...base }
        : {};
    for (const [k, v] of Object.entries(patch)) out[k] = deepMerge(out[k], v);
    return out;
  }
  return patch;
}

// Merge saved values over bundled defaults while ignoring empty saved values.
// Valid custom content always wins; empty saved fields never hide the built-in copy.
function mergeNonEmpty(base, saved) {
  if (isEmpty(saved)) return base;
  if (Array.isArray(saved)) return saved.length ? saved : base;
  if (typeof saved === "object" && !Array.isArray(saved)) {
    const out =
      base && typeof base === "object" && !Array.isArray(base)
        ? { ...base }
        : {};
    for (const [k, v] of Object.entries(saved))
      out[k] = mergeNonEmpty(out[k], v);
    return out;
  }
  return saved;
}

function normalizeGallery(items) {
  return (items || [])
    .map((x) =>
      typeof x === "string"
        ? x
        : x?.public_url || x?.src || x?.url || x?.data || x?.image || "",
    )
    .filter((x) => typeof x === "string" && x.trim())
    .map((x) => x.trim());
}

function withBundledDefaults(saved, bundled) {
  const base = mergeNonEmpty(bundled || DEFAULT_CONTENT, saved || {});
  base.texts = { ku: {}, ar: {}, en: {}, ...(base.texts || {}) };
  for (const lang of ["ku", "ar", "en"]) {
    base.texts[lang] = mergeNonEmpty(
      bundled?.texts?.[lang] || {},
      saved?.texts?.[lang] || {},
    );
  }
  for (const key of [
    "settings",
    "sections",
    "whatsappTemplates",
    "visitRequestTemplates",
    "galleryCaptions",
  ]) {
    base[key] = mergeNonEmpty(bundled?.[key] || {}, saved?.[key] || {});
  }
  if (!Array.isArray(base.apartments) || !base.apartments.length) {
    base.apartments = Array.isArray(bundled?.apartments)
      ? bundled.apartments
      : [];
  }
  base.galleryHidden = Array.isArray(saved?.galleryHidden)
    ? saved.galleryHidden
    : Array.isArray(base.galleryHidden)
      ? base.galleryHidden
      : [];
  return base;
}

function validStorageName(name) {
  if (typeof name !== "string") return null;
  const trimmed = name.trim().replace(/^\/+/, "");
  if (
    !trimmed ||
    trimmed.length > 300 ||
    trimmed.includes("..") ||
    !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(trimmed)
  ) {
    return null;
  }
  return trimmed;
}

function encodeObjectPath(name) {
  return String(name)
    .split("/")
    .map((s) => encodeURIComponent(s))
    .join("/");
}

function storageObjectNameFromUrl(url, env) {
  if (typeof url !== "string" || !env?.SUPABASE_URL) return null;
  const prefix = `${env.SUPABASE_URL.replace(/\/+$/, "")}/storage/v1/object/public/gallery/`;
  if (!url.startsWith(prefix)) return null;
  try {
    return validStorageName(decodeURIComponent(url.slice(prefix.length)));
  } catch {
    return null;
  }
}

function publicStorageUrl(env, objectName) {
  return `${env.SUPABASE_URL.replace(/\/+$/, "")}/storage/v1/object/public/gallery/${encodeObjectPath(objectName)}`;
}

async function storageObjects(env) {
  // Storage list API lives under /storage/v1/, not PostgREST /rest/v1/.
  const objects = [];
  const pageSize = 1000;
  for (let offset = 0; ; offset += pageSize) {
    const r = await fetch(
      `${env.SUPABASE_URL.replace(/\/+$/, "")}/storage/v1/object/list/gallery`,
      {
        method: "POST",
        headers: {
          apikey: env.SUPABASE_SERVICE_ROLE_KEY,
          Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          prefix: "",
          limit: pageSize,
          offset,
          sortBy: { column: "name", order: "asc" },
        }),
      },
    );
    if (!r.ok) {
      throw Error(`Supabase Storage list failed (${r.status})`);
    }
    const page = (await r.json()) || [];
    if (!Array.isArray(page)) {
      throw Error("Supabase Storage list returned an invalid response");
    }
    // The list API also returns folder placeholders; they are not objects.
    objects.push(...page.filter((o) => o?.name && o.id !== null));
    if (page.length < pageSize) break;
  }
  return objects;
}

function objectMeta(env, obj) {
  return {
    name: obj.name,
    id: obj.id || "",
    public_url: publicStorageUrl(env, obj.name),
    mime_type: obj.metadata?.mimetype || "",
    size_bytes: Number(obj.metadata?.size || 0),
    created_at: obj.created_at || "",
    updated_at: obj.updated_at || "",
  };
}

async function deleteStorageObject(env, name) {
  const safeName = validStorageName(name);
  if (!safeName || safeName !== name) {
    throw Error("Invalid Storage object path");
  }
  const base = env.SUPABASE_URL.replace(/\/+$/, "");
  const res = await fetch(`${base}/storage/v1/object/gallery`, {
    method: "DELETE",
    headers: {
      apikey: env.SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ prefixes: [name] }),
  });
  if (!res.ok) {
    const responseBody = (await res.text())
      .replace(/[\u0000-\u001f\u007f]/g, " ")
      .slice(0, 500);
    console.error("Supabase Storage delete failed", {
      status: res.status,
      path: name,
      body: responseBody || "(empty response body)",
    });
    throw Error(`Supabase Storage delete failed (${res.status})`);
  }
  const responseText = await res.text();
  let parsed = null;
  try {
    parsed = responseText ? JSON.parse(responseText) : null;
  } catch {
    parsed = null;
  }
  if (Array.isArray(parsed)) {
    const confirmed = parsed.some((entry) =>
      typeof entry === "string" ? entry === name : entry?.name === name,
    );
    if (!confirmed) {
      throw Error("Storage delete response did not confirm object removal");
    }
  }
  try {
    const remaining = await storageObjects(env);
    if (remaining.some((o) => o.name === name)) {
      throw Error("Storage object still exists after delete");
    }
  } catch (verifyError) {
    if (/still exists/i.test(verifyError.message || "")) throw verifyError;
    console.warn("Could not verify Storage object deletion", {
      path: name,
      error: verifyError?.message || String(verifyError),
    });
  }
  return true;
}

async function bundledContent(env, requestUrl) {
  if (!env.ASSETS) return null;
  try {
    // Pages ASSETS is a Fetcher: it requires an absolute URL and .fetch().
    const url = new URL("/data/site.json", requestUrl || "https://assets.local");
    const r =
      typeof env.ASSETS.fetch === "function"
        ? await env.ASSETS.fetch(url)
        : await fetch(url.href);
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  }
}

async function readSavedContent(env) {
  if (supabaseConfigured(env)) {
    const rows = await supabase(env, "site_content?id=eq.1&select=content");
    return rows?.[0]?.content || null;
  }
  if (env.DB) {
    const row = await env.DB.prepare(
      "SELECT value FROM content WHERE id=1",
    ).first();
    return row ? JSON.parse(row.value) : null;
  }
  return null;
}

async function writeSavedContent(env, saved) {
  if (supabaseConfigured(env)) {
    await supabase(env, "site_content?on_conflict=id", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify({
        id: 1,
        content: saved,
        updated_at: new Date().toISOString(),
      }),
    });
    return true;
  }
  if (env.DB) {
    await env.DB.prepare("INSERT OR REPLACE INTO content(id,value) VALUES(1,?)")
      .bind(JSON.stringify(saved))
      .run();
    return true;
  }
  return false;
}

function normalizeGalleryUnique(items) {
  const seen = new Set();
  const out = [];
  for (const item of normalizeGallery(items)) {
    if (seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

// Deduplicate gallery entries that point at the same Storage object even when
// one entry uses an older/encoded public URL form.
function dedupeGalleryByIdentity(env, items) {
  const seen = new Set();
  const out = [];
  for (const item of normalizeGalleryUnique(items)) {
    const name = storageObjectNameFromUrl(item, env);
    const key = name ? `supabase:${name}` : `url:${item}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

const GALLERY_CONTENT_KEYS = new Set([
  "gallery",
  "galleryHidden",
  "galleryCaptions",
  "galleryOrder",
]);

function deepContainsReference(value, name, publicUrl) {
  if (typeof value === "string") {
    if (!value) return false;
    if (publicUrl && value.includes(publicUrl)) return true;
    if (name && value.includes(name)) return true;
    return false;
  }
  if (Array.isArray(value)) {
    return value.some((v) => deepContainsReference(v, name, publicUrl));
  }
  if (value && typeof value === "object") {
    return Object.values(value).some((v) =>
      deepContainsReference(v, name, publicUrl),
    );
  }
  return false;
}

function contentUsesImageOutsideGallery(saved, bundled, name, publicUrl) {
  if (!name) return false;
  if (saved && typeof saved === "object") {
    for (const [k, v] of Object.entries(saved)) {
      if (GALLERY_CONTENT_KEYS.has(k)) continue;
      if (deepContainsReference(v, name, publicUrl)) return true;
    }
  }
  // Bundled assets are immutable, so any reference there (even in gallery)
  // means this Storage object is still in use elsewhere.
  if (bundled && typeof bundled === "object") {
    if (deepContainsReference(bundled, name, publicUrl)) return true;
  }
  return false;
}

function rowStorageInfo(env, row) {
  const rawStored =
    typeof row?.storage_path === "string" ? row.storage_path : "";
  const storedName = validStorageName(rawStored);
  const storedExact = storedName === rawStored ? storedName : null;
  const urlName = storageObjectNameFromUrl(row?.public_url, env);
  const legacyStored =
    storedName &&
    storedName.startsWith("gallery/") &&
    (!urlName || urlName === storedName.slice("gallery/".length))
      ? validStorageName(storedName.slice("gallery/".length))
      : null;
  const referenceNames = new Set(
    [urlName, storedName, legacyStored].filter(Boolean),
  );
  return {
    rawStored,
    storedName,
    storedExact,
    legacyStored,
    urlName,
    referenceNames,
  };
}

function findRowObject(env, row, byName) {
  const info = rowStorageInfo(env, row);
  const candidates = [info.storedExact, info.legacyStored, info.urlName];
  for (const name of candidates) {
    if (name && byName.has(name)) return byName.get(name);
  }
  return null;
}

function rowReferencesStorageName(env, row, name) {
  if (!name) return false;
  return rowStorageInfo(env, row).referenceNames.has(name);
}

function rowPathCanonical(env, row) {
  const raw = typeof row?.storage_path === "string" ? row.storage_path : "";
  const stored = validStorageName(raw);
  if (!stored || stored !== raw) return false;
  if (storageObjectNameFromUrl(row?.public_url, env) !== stored) return false;
  if (row?.public_url !== publicStorageUrl(env, stored)) return false;
  return true;
}

function cleanGalleryContentReferences(env, saved, name, publicUrl) {
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) {
    return { changed: false, content: saved };
  }
  const match = (value) =>
    typeof value === "string" &&
    (value === publicUrl ||
      value === name ||
      value === `gallery/${name}` ||
      storageObjectNameFromUrl(value, env) === name);
  const next = { ...saved };
  let changed = false;

  if (Array.isArray(saved.gallery)) {
    const filtered = normalizeGalleryUnique(saved.gallery).filter(
      (u) => !match(u),
    );
    if (JSON.stringify(filtered) !== JSON.stringify(saved.gallery)) {
      next.gallery = filtered;
      changed = true;
    }
  }
  if (Array.isArray(saved.galleryHidden)) {
    const filtered = normalizeGalleryUnique(saved.galleryHidden).filter(
      (u) => !match(u),
    );
    if (JSON.stringify(filtered) !== JSON.stringify(saved.galleryHidden)) {
      next.galleryHidden = filtered;
      changed = true;
    }
  }
  if (Array.isArray(saved.galleryOrder)) {
    const filtered = normalizeGalleryUnique(saved.galleryOrder).filter(
      (u) => !match(u),
    );
    if (JSON.stringify(filtered) !== JSON.stringify(saved.galleryOrder)) {
      next.galleryOrder = filtered;
      changed = true;
    }
  }
  if (
    saved.galleryCaptions &&
    typeof saved.galleryCaptions === "object" &&
    !Array.isArray(saved.galleryCaptions)
  ) {
    const captions = { ...saved.galleryCaptions };
    let captionChanged = false;
    for (const key of Object.keys(captions)) {
      if (match(key)) {
        delete captions[key];
        captionChanged = true;
      }
    }
    if (captionChanged) {
      next.galleryCaptions = captions;
      changed = true;
    }
  }
  return { changed, content: next };
}

function enrichGalleryStatus(env, merged, bundled, rawRows, rawObjects) {
  const rows = Array.isArray(rawRows) ? rawRows : [];
  const baseObjects = (Array.isArray(rawObjects) ? rawObjects : []).map((o) =>
    objectMeta(env, o),
  );
  const byName = new Map(baseObjects.map((o) => [o.name, o]));
  const linked = new Set();
  const hiddenUrls = normalizeGalleryUnique(merged?.galleryHidden);
  const hiddenUrlSet = new Set(hiddenUrls);
  const hiddenNameSet = new Set(
    hiddenUrls
      .map((u) => storageObjectNameFromUrl(u, env))
      .filter(Boolean),
  );

  const referenceCounts = new Map();
  const preliminary = rows.map((row) => {
    const info = rowStorageInfo(env, row);
    const object = findRowObject(env, row, byName);
    if (object) linked.add(object.name);
    const canonicalName =
      object?.name ||
      info.urlName ||
      info.legacyStored ||
      info.storedName ||
      "";
    const canonicalUrl = object ? object.public_url : row.public_url;
    if (canonicalName) {
      referenceCounts.set(
        canonicalName,
        (referenceCounts.get(canonicalName) || 0) + 1,
      );
    }
    return { row, info, object, canonicalName, canonicalUrl };
  });

  const enrichedRows = preliminary.map(
    ({ row, info, object, canonicalName, canonicalUrl }) => {
      const exists = Boolean(object);
      const path_mismatch = Boolean(object && info.storedName !== object.name);
      const url_mismatch = Boolean(object && row.public_url !== canonicalUrl);
      const hidden =
        hiddenUrlSet.has(row.public_url) ||
        hiddenUrlSet.has(canonicalUrl) ||
        (Boolean(canonicalName) && hiddenNameSet.has(canonicalName));
      const shared_object = Boolean(
        canonicalName && (referenceCounts.get(canonicalName) || 0) > 1,
      );
      const path_canonical = rowPathCanonical(env, row);
      const used_elsewhere = contentUsesImageOutsideGallery(
        merged,
        bundled,
        canonicalName,
        canonicalUrl,
      );
      const status = !exists
        ? "broken"
        : path_mismatch || url_mismatch
          ? "mismatch"
          : hidden
            ? "hidden"
            : "visible";
      return {
        ...row,
        object_name: canonicalName,
        canonical_url: canonicalUrl,
        exists,
        path_mismatch,
        url_mismatch,
        hidden,
        visible: exists && !hidden,
        status,
        shared_object,
        path_canonical,
        used_elsewhere,
        can_delete: path_canonical && !shared_object && !used_elsewhere,
      };
    },
  );

  const savedRawGallery = normalizeGalleryUnique(merged?.gallery);
  const bundledGallery = normalizeGallery(bundled?.gallery);
  const referencedByGallery = new Set();
  const addReferenced = (list) => {
    for (const u of list) {
      const name = storageObjectNameFromUrl(u, env);
      if (name) referencedByGallery.add(name);
    }
  };
  addReferenced(savedRawGallery);
  addReferenced(bundledGallery);
  addReferenced(hiddenUrls);

  const objectsWithState = baseObjects.map((o) => {
    const referenced_in_content = referencedByGallery.has(o.name);
    return {
      ...o,
      linked: linked.has(o.name),
      referenced_in_content,
      orphan: !linked.has(o.name) && !referenced_in_content,
    };
  });
  const orphans = objectsWithState.filter((o) => o.orphan);

  const savedEntries = savedRawGallery
    .filter((u) => !u.startsWith("data:"))
    .map((url) => {
      const name = storageObjectNameFromUrl(url, env);
      const object = name ? byName.get(name) : null;
      return {
        url,
        exists: name ? Boolean(object) : true,
        object_name: name || "",
      };
    });
  const savedBroken = savedEntries.filter((e) => !e.exists);

  const hiddenByKey = new Map();
  for (const url of hiddenUrls) {
    const name = storageObjectNameFromUrl(url, env);
    const object = name ? byName.get(name) : null;
    const row = enrichedRows.find(
      (r) =>
        (name && r.object_name === name) ||
        r.public_url === url ||
        r.canonical_url === url,
    );
    const key = name ? `supabase:${name}` : `url:${url}`;
    const existing = hiddenByKey.get(key);
    if (existing) {
      if (!existing.urls.includes(url)) existing.urls.push(url);
      if (!existing.row_id && row?.id) existing.row_id = row.id;
      continue;
    }
    hiddenByKey.set(key, {
      url,
      urls: [url],
      object_name: name || row?.object_name || "",
      canonical_url:
        object?.public_url || row?.canonical_url || row?.public_url || url,
      exists: name ? Boolean(object) : true,
      row_id: row?.id || null,
      original_name: row?.original_name || name || url,
    });
  }
  const hidden = [...hiddenByKey.values()];

  return {
    configured: true,
    bucket: "gallery",
    rows: enrichedRows,
    objects: objectsWithState,
    broken: enrichedRows.filter((r) => !r.exists),
    orphans,
    mismatches: enrichedRows.filter((r) => r.path_mismatch || r.url_mismatch),
    savedBroken,
    savedEntries,
    hidden,
    knownObjects: new Set(baseObjects.map((o) => o.name)),
    error: null,
  };
}

// Read-only reconciliation snapshot. Never deletes or modifies any record/object.
async function galleryStatus(env, merged, bundled = null) {
  const empty = {
    configured: false,
    bucket: "gallery",
    rows: [],
    objects: [],
    broken: [],
    orphans: [],
    mismatches: [],
    savedBroken: [],
    savedEntries: [],
    hidden: [],
    error: null,
  };
  if (!supabaseConfigured(env)) return empty;

  try {
    const [rawRows, rawObjects] = await Promise.all([
      supabase(
        env,
        "gallery_images?select=*&order=sort_order.asc,created_at.asc",
      ),
      storageObjects(env),
    ]);
    return enrichGalleryStatus(env, merged, bundled, rawRows, rawObjects);
  } catch (e) {
    console.warn("Supabase gallery status unavailable", e.message);
    return { ...empty, configured: true, error: e.message };
  }
}

function usableGalleryUrl(src, env, status) {
  if (!status?.configured || status.error) return true;
  const name = storageObjectNameFromUrl(src, env);
  if (!name) return true; // bundled data URLs, /uploads/, or external images
  return status.knownObjects?.has(name) !== false;
}

async function resolveGallery(env, merged, bundled, status) {
  const hiddenUrls = normalizeGalleryUnique(merged?.galleryHidden);
  const hiddenSet = new Set(hiddenUrls);
  const hiddenNames = new Set(
    hiddenUrls
      .map((u) => storageObjectNameFromUrl(u, env))
      .filter(Boolean),
  );
  const remote = (status?.rows || [])
    .filter((r) => r.exists && (r.canonical_url || r.public_url))
    .map((r) => r.canonical_url || r.public_url);

  // Respect explicit Admin ordering first, then saved/bundled order and
  // unlinked remote records. Never discard a stored gallery item: output is
  // deduplicated by Storage object identity or exact URL, minus hidden items
  // and missing Storage objects.
  const candidates = [
    ...normalizeGallery(merged?.galleryOrder),
    ...normalizeGallery(merged?.gallery),
    ...remote,
    ...normalizeGallery(bundled?.gallery),
  ];

  const seen = new Set();
  const out = [];
  for (const original of candidates) {
    const name = storageObjectNameFromUrl(original, env);
    const known = Boolean(name && status?.knownObjects?.has(name));
    if (name && !known && status?.configured && !status.error) continue;
    const src = known ? publicStorageUrl(env, name) : original;
    if (hiddenSet.has(original) || hiddenSet.has(src)) continue;
    if (name && hiddenNames.has(name)) continue;
    if (!usableGalleryUrl(src, env, status)) continue;
    const dedupeKey = name ? `supabase:${name}` : `url:${src}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    out.push(src);
  }
  return out;
}

async function contentSources(env, requestUrl) {
  const bundled = await bundledContent(env, requestUrl);
  let saved = null;

  if (supabaseConfigured(env)) {
    try {
      saved = await readSavedContent(env);
    } catch (e) {
      console.warn("Supabase content unavailable; using fallback.", e.message);
    }
  }

  if (!saved && env.DB) {
    try {
      const row = await env.DB.prepare(
        "SELECT value FROM content WHERE id=1",
      ).first();
      saved = row ? JSON.parse(row.value) : null;
    } catch (e) {
      console.warn("D1 content unavailable; using bundled content.", e.message);
    }
  }

  const merged = withBundledDefaults(saved, bundled || DEFAULT_CONTENT);
  return { bundled, saved, merged };
}

async function content(env, requestUrl) {
  const { bundled, merged } = await contentSources(env, requestUrl);
  const status = await galleryStatus(env, merged, bundled);
  merged.gallery = await resolveGallery(env, merged, bundled, status);
  return normalizeDigitsDeep(merged);
}

async function ensureAdmin(env) {
  if (!env.DB) return null;

  const row = await env.DB.prepare(
    "SELECT salt, hash FROM admin WHERE id=1",
  ).first();

  if (row) return row;

  const password = configuredAdminPassword(env);
  if (!password) return null;

  const salt = b64(crypto.getRandomValues(new Uint8Array(16)));
  const hash = await passwordHash(password, salt);

  await env.DB.prepare(
    "INSERT OR REPLACE INTO admin(id,salt,hash) VALUES(1,?,?)",
  )
    .bind(salt, hash)
    .run();

  return { salt, hash };
}

async function gallerySnapshot(env, requestUrl) {
  const { saved, merged, bundled } = await contentSources(env, requestUrl);
  const status = await galleryStatus(env, merged, bundled);
  return { saved, merged, bundled, status };
}

async function route(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;

  if (path === "/api/me" && method === "GET") {
    return json({
      authenticated: await authenticated(request, env),
    });
  }

  if (path === "/api/login" && method === "POST") {
    const body = await request.json().catch(() => ({}));
    const submittedPassword = String(body.password || "");

    if (!env.DB) {
      // Without D1, authenticate directly against the configured password.
      const configuredPassword = configuredAdminPassword(env);
      if (!configuredPassword) {
        return json({ error: "Admin password is not configured" }, 500);
      }
      const hmac = await crypto.subtle.sign(
        "HMAC",
        await key(env),
        new TextEncoder().encode(submittedPassword),
      );
      const expected = await crypto.subtle.sign(
        "HMAC",
        await key(env),
        new TextEncoder().encode(configuredPassword),
      );
      const a = new Uint8Array(hmac),
        b = new Uint8Array(expected);
      if (a.length !== b.length || a.some((v, i) => v !== b[i])) {
        return json({ error: "Invalid password" }, 401);
      }
    } else {
      const admin = await ensureAdmin(env);

      if (!admin) {
        return json({ error: "Admin password is not configured" }, 500);
      }

      const hash = await passwordHash(submittedPassword, admin.salt);

      if (hash !== admin.hash) {
        const configuredPassword = configuredAdminPassword(env);

        if (!configuredPassword || submittedPassword !== configuredPassword) {
          return json({ error: "Invalid password" }, 401);
        }

        const salt = b64(crypto.getRandomValues(new Uint8Array(16)));
        const newHash = await passwordHash(configuredPassword, salt);

        await env.DB.prepare("UPDATE admin SET salt=?, hash=? WHERE id=1")
          .bind(salt, newHash)
          .run();
      }
    }

    return json(
      { ok: true },
      {
        headers: {
          "set-cookie": `${COOKIE}=${await token(env)}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=86400`,
        },
      },
    );
  }

  if (path === "/api/logout" && method === "POST") {
    return json(
      { ok: true },
      {
        headers: {
          "set-cookie": `${COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`,
        },
      },
    );
  }

  if (path === "/api/content" && method === "GET") {
    return json(await content(env, request.url));
  }

  if (path === "/api/content" && method === "POST") {
    if (!(await authenticated(request, env))) {
      return json({ error: "Unauthorized" }, 401);
    }

    let patch;
    try {
      patch = await limitedJson(
        request,
        10 * 1024 * 1024,
        "Content payload is too large",
      );
    } catch (error) {
      return json({ error: error.message }, error.status || 400);
    }

    if (!patch || Array.isArray(patch) || typeof patch !== "object") {
      return json({ error: "Invalid content" }, 400);
    }

    const old = await content(env, request.url);
    const merged = deepMerge(old, patch);
    const toSave = { ...merged };

    // Resolved gallery is derived from gallery_images / bundled data; avoid
    // writing that derived array back into site_content on every text save.
    // Preserve the raw saved gallery untouched instead of dropping it.
    if (patch.gallery === undefined) {
      const { saved } = await contentSources(env, request.url);
      if (saved && saved.gallery !== undefined) {
        toSave.gallery = saved.gallery;
      } else {
        delete toSave.gallery;
      }
    } else {
      toSave.gallery = dedupeGalleryByIdentity(env, toSave.gallery);
    }
    if (patch.galleryHidden !== undefined) {
      toSave.galleryHidden = normalizeGalleryUnique(toSave.galleryHidden);
    }
    if (patch.galleryOrder !== undefined) {
      toSave.galleryOrder = normalizeGalleryUnique(toSave.galleryOrder);
    }
    const normalizedToSave = normalizeDigitsDeep(toSave);

    if (supabaseConfigured(env)) {
      await supabase(env, "site_content?on_conflict=id", {
        method: "POST",
        headers: {
          Prefer: "resolution=merge-duplicates,return=minimal",
        },
        body: JSON.stringify({
          id: 1,
          content: normalizedToSave,
          updated_at: new Date().toISOString(),
        }),
      });
    } else if (env.DB) {
      await env.DB.prepare(
        "INSERT OR REPLACE INTO content(id,value) VALUES(1,?)",
      )
        .bind(JSON.stringify(normalizedToSave))
        .run();
    } else {
      return json({ error: "Content storage is not configured" }, 503);
    }

    return json({ ok: true, ...(await content(env, request.url)) });
  }

  if (path === "/api/password" && method === "POST") {
    if (!(await authenticated(request, env))) {
      return json({ error: "Unauthorized" }, 401);
    }

    const b = await request.json().catch(() => ({}));
    const admin = await ensureAdmin(env);

    if (!admin || !env.DB) {
      return json({ error: "Password change requires the D1 database" }, 503);
    }

    if ((await passwordHash(b.current || "", admin.salt)) !== admin.hash) {
      return json({ error: "Current password is incorrect" }, 401);
    }

    if (!b.password || b.password.length < 8) {
      return json({ error: "Password must be at least 8 characters" }, 400);
    }

    const salt = b64(crypto.getRandomValues(new Uint8Array(16)));

    const hash = await passwordHash(b.password, salt);

    await env.DB.prepare("UPDATE admin SET salt=?, hash=? WHERE id=1")
      .bind(salt, hash)
      .run();

    return json({ ok: true });
  }

  if (path === "/api/gallery/status" && method === "GET") {
    if (!(await authenticated(request, env))) {
      return fail(401, "unauthorized", "Unauthorized");
    }
    if (!supabaseConfigured(env)) {
      return fail(503, "not_configured", "Supabase Storage is not configured");
    }
    const { merged, bundled } = await contentSources(env, request.url);
    const status = await galleryStatus(env, merged, bundled);
    if (status.error) {
      return fail(
        502,
        "gallery_status_failed",
        `Supabase gallery status failed: ${status.error}`,
      );
    }
    const { knownObjects, ...publicStatus } = status;
    return json({ ok: true, ...publicStatus });
  }

  if (path === "/api/gallery/link" && method === "POST") {
    if (!(await authenticated(request, env))) {
      return fail(401, "unauthorized", "Unauthorized");
    }
    if (!supabaseConfigured(env)) {
      return fail(503, "not_configured", "Supabase Storage is not configured");
    }
    let b;
    try {
      b = await limitedJson(request, 64 * 1024, "Invalid request");
    } catch (error) {
      return fail(error.status || 400, "invalid_request", error.message);
    }
    const name = validStorageName(b.storageName);
    if (!name) {
      return fail(400, "invalid_storage_name", "Invalid storage object name");
    }

    const { merged, bundled, status } = await gallerySnapshot(
      env,
      request.url,
    );
    if (status.error) {
      return fail(
        502,
        "gallery_status_failed",
        `Could not inspect Supabase gallery (${status.error})`,
      );
    }
    const object = status.objects.find((o) => o.name === name);
    if (!object) {
      return fail(404, "object_missing", "Storage object does not exist");
    }
    const existingRow = status.rows.find(
      (r) =>
        r.object_name === name || rowReferencesStorageName(env, r, name),
    );
    if (existingRow) {
      return fail(
        409,
        "already_linked",
        "This image is already linked to a gallery record",
        { row: existingRow },
      );
    }
    const referencedInContent =
      normalizeGallery(merged?.gallery).some(
        (u) => storageObjectNameFromUrl(u, env) === name,
      ) ||
      normalizeGallery(merged?.galleryHidden).some(
        (u) => storageObjectNameFromUrl(u, env) === name,
      ) ||
      normalizeGallery(bundled?.gallery).some(
        (u) => storageObjectNameFromUrl(u, env) === name,
      );
    if (referencedInContent) {
      return fail(
        409,
        "already_referenced",
        "This image is already referenced in the gallery content",
      );
    }

    let sortOrder = Number(b.sortOrder);
    if (!Number.isFinite(sortOrder)) {
      const maxSort = status.rows.reduce(
        (m, r) => Math.max(m, Number(r.sort_order) || 0),
        0,
      );
      sortOrder = maxSort + 10;
    }

    const row = {
      id: crypto.randomUUID(),
      storage_path: name,
      public_url: object.public_url,
      original_name: String(
        b.originalName || name.split("/").pop() || "",
      )
        .trim()
        .slice(0, 200),
      mime_type: object.mime_type || "image/jpeg",
      size_bytes: object.size_bytes || 0,
      sort_order: Math.round(sortOrder),
    };
    let created;
    try {
      created = await supabase(env, "gallery_images", {
        method: "POST",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify(row),
      });
    } catch (error) {
      console.error("Supabase gallery link failed", {
        status: error?.status || "unknown",
        path: name,
        error: error?.message || String(error),
      });
      if (error?.status === 409) {
        return fail(
          409,
          "already_linked",
          "This image is already linked to a gallery record",
        );
      }
      return fail(
        502,
        "gallery_link_failed",
        "Could not save the gallery record",
      );
    }
    const savedRow = Array.isArray(created) && created.length ? created[0] : row;
    return json({ ok: true, row: savedRow }, 201);
  }

  if (path === "/api/gallery/restore" && method === "POST") {
    if (!(await authenticated(request, env))) {
      return fail(401, "unauthorized", "Unauthorized");
    }
    if (!supabaseConfigured(env)) {
      return fail(503, "not_configured", "Supabase Storage is not configured");
    }
    let b;
    try {
      b = await limitedJson(request, 128 * 1024, "Invalid request");
    } catch (error) {
      return fail(error.status || 400, "invalid_request", error.message);
    }
    const name = validStorageName(b.storageName);
    if (!name || (!b.id && !b.url)) {
      return fail(
        400,
        "invalid_request",
        "Provide a valid storageName and either a row id or a broken URL",
      );
    }

    const { saved, merged, bundled, status } = await gallerySnapshot(
      env,
      request.url,
    );
    if (status.error) {
      return fail(
        502,
        "gallery_status_failed",
        `Could not inspect Supabase gallery (${status.error})`,
      );
    }
    const object = status.objects.find((o) => o.name === name);
    if (!object) {
      return fail(404, "object_missing", "Storage object does not exist");
    }

    if (b.id) {
      const id = String(b.id);
      if (!/^[0-9a-f-]{36}$/i.test(id)) {
        return fail(400, "invalid_id", "Invalid gallery row id");
      }
      const row = status.rows.find((r) => r.id === id);
      if (!row) {
        return fail(404, "row_not_found", "Gallery row not found");
      }
      const conflict = status.rows.find(
        (r) =>
          r.id !== id &&
          (r.object_name === name || rowReferencesStorageName(env, r, name)),
      );
      if (conflict) {
        return fail(
          409,
          "object_in_use",
          "This image is already referenced by another gallery record",
          { row: conflict },
        );
      }
      let updated;
      try {
        updated = await supabase(
          env,
          `gallery_images?id=eq.${encodeURIComponent(id)}`,
          {
            method: "PATCH",
            headers: { Prefer: "return=representation" },
            body: JSON.stringify({
              storage_path: name,
              public_url: object.public_url,
              mime_type: object.mime_type || row.mime_type || "image/jpeg",
              size_bytes: object.size_bytes || 0,
            }),
          },
        );
      } catch (error) {
        console.error("Supabase gallery row restore failed", {
          status: error?.status || "unknown",
          id,
          path: name,
          error: error?.message || String(error),
        });
        if (error?.status === 409) {
          return fail(
            409,
            "object_in_use",
            "This image is already referenced by another gallery record",
          );
        }
        return fail(
          502,
          "restore_failed",
          "Could not update the gallery record",
        );
      }
      if (!Array.isArray(updated) || !updated.length) {
        return fail(404, "row_not_found", "Gallery row not found");
      }
      return json({ ok: true, row: updated[0] });
    }

    // Restore a broken URL stored in site_content.gallery by relinking it to an
    // existing Storage object, without deleting the old reference or any image.
    const oldUrl = String(b.url);
    const savedGallery = normalizeGallery(saved?.gallery);
    if (!savedGallery.includes(oldUrl)) {
      return fail(
        404,
        "saved_url_not_found",
        "Broken saved gallery URL not found",
      );
    }
    const linkedRow = status.rows.find(
      (r) => r.object_name === name || rowReferencesStorageName(env, r, name),
    );
    let createdRow = null;
    if (!linkedRow) {
      const maxSort = status.rows.reduce(
        (m, r) => Math.max(m, Number(r.sort_order) || 0),
        0,
      );
      const row = {
        id: crypto.randomUUID(),
        storage_path: name,
        public_url: object.public_url,
        original_name: name.split("/").pop() || "",
        mime_type: object.mime_type || "image/jpeg",
        size_bytes: object.size_bytes || 0,
        sort_order: maxSort + 10,
      };
      try {
        await supabase(env, "gallery_images", {
          method: "POST",
          headers: { Prefer: "return=minimal" },
          body: JSON.stringify(row),
        });
        createdRow = row;
      } catch (error) {
        console.error("Supabase gallery restore row creation failed", {
          status: error?.status || "unknown",
          path: name,
          error: error?.message || String(error),
        });
        if (error?.status === 409) {
          return fail(
            409,
            "already_linked",
            "This image is already linked to a gallery record",
          );
        }
        return fail(
          502,
          "restore_failed",
          "Could not create the gallery record",
        );
      }
    }
    const nextContent = {
      ...(saved || {}),
      gallery: dedupeGalleryByIdentity(
        env,
        savedGallery.map((u) => (u === oldUrl ? object.public_url : u)),
      ),
    };
    let written = false;
    try {
      written = await writeSavedContent(env, nextContent);
    } catch (error) {
      console.error("Supabase saved gallery URL restore failed", {
        path: name,
        error: error?.message || String(error),
      });
    }
    if (!written) {
      if (createdRow) {
        try {
          await supabase(
            env,
            `gallery_images?id=eq.${encodeURIComponent(createdRow.id)}`,
            { method: "DELETE", headers: { Prefer: "return=minimal" } },
          );
        } catch (rollbackError) {
          console.error("Gallery restore row rollback failed", {
            id: createdRow.id,
            error: rollbackError?.message || String(rollbackError),
          });
        }
      }
      return fail(
        503,
        "content_write_failed",
        "Could not save the restored gallery content",
      );
    }
    return json({
      ok: true,
      public_url: object.public_url,
      row: linkedRow || createdRow,
    });
  }

  if (path === "/api/gallery/reorder" && method === "POST") {
    if (!(await authenticated(request, env))) {
      return fail(401, "unauthorized", "Unauthorized");
    }
    let b;
    try {
      b = await limitedJson(request, 512 * 1024, "Invalid request");
    } catch (error) {
      return fail(error.status || 400, "invalid_request", error.message);
    }
    const urls = normalizeGalleryUnique(b.urls);
    if (!urls.length) {
      return fail(400, "no_urls", "Provide an ordered list of URLs");
    }

    const { saved, merged, bundled, status } = await gallerySnapshot(
      env,
      request.url,
    );
    if (status.error) {
      return fail(
        502,
        "gallery_status_failed",
        `Could not inspect Supabase gallery (${status.error})`,
      );
    }
    const visible = await resolveGallery(env, merged, bundled, status);
    const allowed = new Set(visible);
    const unknown = urls.filter((u) => !allowed.has(u));
    if (unknown.length) {
      return fail(
        400,
        "unknown_gallery_item",
        "One or more images are not in the current public gallery",
        { unknown: unknown.slice(0, 5) },
      );
    }
    const orderedVisible = [
      ...urls,
      ...visible.filter((url) => !urls.includes(url)),
    ];

    if (supabaseConfigured(env)) {
      const byCanonical = new Map();
      for (const row of status.rows) {
        if (row.canonical_url) byCanonical.set(row.canonical_url, row);
      }
      for (const [i, url] of orderedVisible.entries()) {
        const row = byCanonical.get(url);
        if (!row) continue;
        try {
          await supabase(
            env,
            `gallery_images?id=eq.${encodeURIComponent(row.id)}`,
            {
              method: "PATCH",
              headers: { Prefer: "return=minimal" },
              body: JSON.stringify({ sort_order: (i + 1) * 10 }),
            },
          );
        } catch (error) {
          console.error("Supabase gallery reorder failed", {
            id: row.id,
            status: error?.status || "unknown",
            error: error?.message || String(error),
          });
          return fail(
            502,
            "reorder_failed",
            "Could not save the gallery order",
          );
        }
      }
    }

    const savedRaw =
      saved && Array.isArray(saved.gallery)
        ? normalizeGalleryUnique(saved.gallery)
        : null;
    const nextSaved = { ...(saved || {}), galleryOrder: orderedVisible };
    if (savedRaw) {
      // Keep the existing saved gallery elements, reorder only managed items,
      // and avoid adding new or duplicate references to site_content.
      const identityOf = (u) => {
        const n = storageObjectNameFromUrl(u, env);
        return n ? `supabase:${n}` : `url:${u}`;
      };
      const savedIdentities = new Set(savedRaw.map(identityOf));
      const managed = [];
      const managedIdentities = new Set();
      for (const u of orderedVisible) {
        const key = identityOf(u);
        if (!savedIdentities.has(key) || managedIdentities.has(key)) continue;
        managedIdentities.add(key);
        managed.push(u);
      }
      const leftover = savedRaw.filter(
        (u) => !managedIdentities.has(identityOf(u)),
      );
      nextSaved.gallery = normalizeGalleryUnique([...managed, ...leftover]);
    }
    let written = false;
    try {
      written = await writeSavedContent(env, nextSaved);
    } catch (error) {
      console.error("Gallery reorder content save failed", {
        error: error?.message || String(error),
      });
      return fail(502, "reorder_failed", "Could not save the gallery order");
    }
    if (!written) {
      return fail(503, "not_configured", "Content storage is not configured");
    }
    return json({ ok: true, count: orderedVisible.length, order: orderedVisible });
  }

  if (path === "/api/gallery/delete" && method === "POST") {
    if (!(await authenticated(request, env))) {
      return fail(401, "unauthorized", "Unauthorized");
    }
    if (!supabaseConfigured(env)) {
      return fail(503, "not_configured", "Supabase Storage is not configured");
    }
    let b;
    try {
      b = await limitedJson(request, 64 * 1024, "Invalid delete request");
    } catch (error) {
      return fail(error.status || 400, "invalid_request", error.message);
    }
    if (
      !b ||
      Array.isArray(b) ||
      Array.isArray(b.ids) ||
      typeof b.id !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        b.id,
      )
    ) {
      return fail(
        400,
        "invalid_id",
        "Provide exactly one valid gallery record id to delete",
      );
    }
    if (b.confirm !== true) {
      return fail(
        400,
        "confirmation_required",
        "Permanent deletion requires explicit confirmation",
      );
    }

    const { saved, merged, bundled, status } = await gallerySnapshot(
      env,
      request.url,
    );
    if (status.error) {
      return fail(
        502,
        "gallery_status_failed",
        `Could not verify gallery data (${status.error})`,
      );
    }
    const row = status.rows.find((r) => r.id === b.id);
    if (!row) {
      return fail(404, "row_not_found", "Gallery record not found");
    }
    const name = row.storage_path;
    if (!rowPathCanonical(env, row) || !row.path_canonical) {
      return fail(
        409,
        "path_mismatch",
        "Fix the image path before permanent deletion",
        { row },
      );
    }
    const otherRows = status.rows.filter(
      (r) =>
        r.id !== row.id &&
        (r.object_name === name || rowReferencesStorageName(env, r, name)),
    );
    if (otherRows.length || row.shared_object) {
      return fail(
        409,
        "object_in_use",
        "This image is referenced by another gallery record and was not deleted",
        { rows: otherRows },
      );
    }
    if (
      contentUsesImageOutsideGallery(saved, bundled, name, row.public_url)
    ) {
      return fail(
        409,
        "image_in_use",
        "This image is used elsewhere in the site content and was not deleted",
      );
    }

    // Re-read the exact selected record immediately before deleting anything.
    let freshRows;
    try {
      freshRows = await supabase(
        env,
        `gallery_images?select=*&id=eq.${encodeURIComponent(row.id)}`,
      );
    } catch (error) {
      console.error("Gallery delete pre-check failed", {
        id: row.id,
        error: error?.message || String(error),
      });
      return fail(
        502,
        "delete_failed",
        "Could not verify the gallery record",
      );
    }
    const freshRow = Array.isArray(freshRows) ? freshRows[0] : null;
    if (!freshRow) {
      return fail(404, "row_not_found", "Gallery record not found");
    }
    if (
      freshRow.storage_path !== row.storage_path ||
      freshRow.public_url !== row.public_url
    ) {
      return fail(
        409,
        "gallery_changed",
        "The gallery record changed; refresh and try again",
      );
    }

    const object = status.objects.find((o) => o.name === name) || null;
    const cleanRow = {
      id: freshRow.id,
      storage_path: freshRow.storage_path,
      public_url: freshRow.public_url,
      original_name: freshRow.original_name ?? "",
      mime_type: freshRow.mime_type ?? "image/jpeg",
      size_bytes: Number(freshRow.size_bytes) || 0,
      sort_order: Number(freshRow.sort_order) || 0,
    };
    if (freshRow.created_at) cleanRow.created_at = freshRow.created_at;

    // Remove the selected metadata record first. If the Storage delete then
    // fails, restore this exact metadata row so the image remains intact.
    let deletedRows;
    try {
      deletedRows = await supabase(
        env,
        `gallery_images?id=eq.${encodeURIComponent(row.id)}`,
        {
          method: "DELETE",
          headers: { Prefer: "return=representation" },
        },
      );
    } catch (error) {
      console.error("Gallery metadata delete failed", {
        id: row.id,
        error: error?.message || String(error),
      });
      return fail(
        502,
        "delete_failed",
        "Could not delete the gallery record; nothing was deleted",
      );
    }
    if (!Array.isArray(deletedRows) || !deletedRows.length) {
      return fail(404, "row_not_found", "Gallery record not found");
    }

    let objectDeleted = false;
    if (object) {
      try {
        await deleteStorageObject(env, name);
        objectDeleted = true;
      } catch (error) {
        console.error("Permanent gallery delete Storage failure", {
          id: row.id,
          path: name,
          error: error?.message || String(error),
        });
        let restored = false;
        try {
          await supabase(env, "gallery_images", {
            method: "POST",
            headers: { Prefer: "return=minimal" },
            body: JSON.stringify(cleanRow),
          });
          restored = true;
        } catch (rollbackError) {
          console.error("Gallery metadata rollback failed", {
            id: row.id,
            path: name,
            error: rollbackError?.message || String(rollbackError),
          });
        }
        if (restored) {
          return fail(
            502,
            "storage_delete_failed",
            "Could not delete the Storage object; nothing was deleted and the gallery record was restored",
            { restored: true },
          );
        }
        return fail(
          500,
          "delete_rollback_failed",
          `The Storage object was preserved at ${name}, but the gallery record could not be restored. Refresh gallery status before retrying.`,
          { restored: false, object_deleted: false, storage_path: name },
        );
      }
    }

    let savedCleanup = "not_needed";
    const cleanup = cleanGalleryContentReferences(
      env,
      saved,
      name,
      row.public_url,
    );
    if (cleanup.changed) {
      try {
        const written = await writeSavedContent(env, cleanup.content);
        savedCleanup = written ? "cleaned" : "failed";
      } catch (error) {
        console.error("Gallery content cleanup after delete failed", {
          path: name,
          error: error?.message || String(error),
        });
        savedCleanup = "failed";
      }
    }
    const response = {
      ok: true,
      id: row.id,
      storage_path: name,
      object_deleted: objectDeleted,
      object_missing: !object,
      saved_cleanup: savedCleanup,
    };
    if (savedCleanup === "cleaned" || savedCleanup === "not_needed") {
      return json(response);
    }
    return json({
      ...response,
      code: "content_cleanup_failed",
      warning:
        "Image deleted, but saved gallery references could not be cleaned up. Refresh status and remove the leftover saved URL.",
    });
  }

  if (path === "/api/upload" && method === "POST") {
    if (!(await authenticated(request, env))) {
      return json({ error: "Unauthorized" }, 401);
    }

    if (!supabaseConfigured(env)) {
      return json({ error: "Supabase Storage is not configured" }, 503);
    }

    let b;
    try {
      b = await limitedJson(
        request,
        7 * 1024 * 1024,
        "Image must be 5 MB or smaller",
      );
    } catch (error) {
      return json({ error: error.message }, error.status || 400);
    }

    const match = String(b.data || "").match(
      /^data:(image\/(jpeg|png|webp));base64,(.+)$/,
    );

    if (!match) {
      return json(
        { error: "Only JPEG, PNG, and WebP uploads are allowed" },
        400,
      );
    }

    const type = match[1];
    if (match[3].length > 7_000_000) {
      return json({ error: "Image must be 5 MB or smaller" }, 413);
    }
    let bytes;
    try {
      bytes = Uint8Array.from(atob(match[3]), (c) => c.charCodeAt(0));
    } catch {
      return json({ error: "Image data is not valid base64" }, 400);
    }

    if (bytes.byteLength > 5 * 1024 * 1024) {
      return json({ error: "Image must be 5 MB or smaller" }, 413);
    }

    const ext = type.split("/")[1].replace("jpeg", "jpg");
    // Supabase Storage object name inside the "gallery" bucket is <uuid>.<ext>;
    // storage_path must match storage.objects.name exactly.
    const objectName = `${crypto.randomUUID()}.${ext}`;
    const name = `gallery/${objectName}`;

    let upload;

    try {
      upload = await fetch(
        `${env.SUPABASE_URL.replace(/\/+$/, "")}/storage/v1/object/${name}`,
        {
        method: "POST",
        headers: {
          apikey: env.SUPABASE_SERVICE_ROLE_KEY,
          Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
          "Content-Type": type,
          "x-upsert": "false",
        },
        body: bytes,
      });
    } catch (error) {
      console.error("Supabase Storage upload failed", {
        stage: "storage-upload",
        path: name,
        error: error?.message || String(error),
      });
      return json(
        {
          error: "Image upload failed at the Storage stage. Please try again.",
        },
        502,
      );
    }

    if (!upload.ok) {
      const responseBody = (await upload.text())
        .replace(/[\u0000-\u001f\u007f]/g, " ")
        .slice(0, 1000);
      console.error("Supabase Storage upload failed", {
        stage: "storage-upload",
        status: upload.status,
        path: name,
        body: responseBody || "(empty response body)",
      });
      return json(
        {
          error: `Image upload failed at the Storage stage (${upload.status}). Please try again.`,
        },
        502,
      );
    }

    const public_url = publicStorageUrl(env, objectName);

    const metadata = {
      id: crypto.randomUUID(),
      storage_path: objectName,
      public_url,
      original_name: String(b.name || objectName).trim().slice(0, 200) || objectName,
      mime_type: type,
      size_bytes: bytes.byteLength,
      sort_order: Date.now(),
    };

    try {
      await supabase(env, "gallery_images", {
        method: "POST",
        body: JSON.stringify(metadata),
      });
    } catch (error) {
      console.error("Supabase gallery metadata insertion failed", {
        stage: "gallery_images-insert",
        status: error?.status || "unknown",
        path: name,
        body: error?.responseBody || error?.message || String(error),
      });
      return json(
        {
          error: `Image uploaded, but gallery metadata insertion failed (${error?.status || "unknown"}). The uploaded object path is ${name}.`,
          code: "metadata_failed",
          storage_path: objectName,
          bucket_path: name,
        },
        502,
      );
    }

    return json(metadata, 201);
  }

  if (path.startsWith("/uploads/") && method === "GET") {
    const name = path.slice("/uploads/".length);

    if (env.UPLOADS && name && !name.includes("..") && !name.includes("/")) {
      const object = await env.UPLOADS.get(name);

      if (object) {
        return new Response(object.body, {
          headers: {
            "content-type":
              object.httpMetadata?.contentType || "application/octet-stream",
            "cache-control": "public, max-age=31536000, immutable",
          },
        });
      }
    }

    // Fall through to context.next() so static /uploads assets still work.
  }

  return null;
}

export async function onRequest(context) {
  const result = await route(context.request, context.env);

  return result || context.next();
}
