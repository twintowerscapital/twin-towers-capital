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

// Read-only reconciliation snapshot. Never deletes or modifies any record/object.
async function galleryStatus(env, merged) {
  const empty = {
    configured: false,
    rows: [],
    objects: [],
    broken: [],
    orphans: [],
    mismatches: [],
    savedBroken: [],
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
    const rows = Array.isArray(rawRows) ? rawRows : [];
    const objects = (Array.isArray(rawObjects) ? rawObjects : []).map((o) =>
      objectMeta(env, o),
    );
    const byName = new Map(objects.map((o) => [o.name, o]));
    const linked = new Set();

    const enrichedRows = rows.map((row) => {
      const urlName = storageObjectNameFromUrl(row.public_url, env);
      const storedName = validStorageName(row.storage_path);
      const object = (urlName && byName.get(urlName)) ||
        (storedName && byName.get(storedName)) || null;
      if (object) linked.add(object.name);
      const canonicalName = object?.name || urlName || storedName || "";
      const canonicalUrl = object
        ? object.public_url
        : row.public_url;
      return {
        ...row,
        object_name: canonicalName,
        canonical_url: canonicalUrl,
        exists: Boolean(object),
        path_mismatch: Boolean(object && storedName !== object.name),
        url_mismatch: Boolean(object && row.public_url !== canonicalUrl),
      };
    });

    const savedEntries = normalizeGallery(merged?.gallery)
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

    return {
      configured: true,
      bucket: "gallery",
      rows: enrichedRows,
      objects,
      broken: enrichedRows.filter((r) => !r.exists),
      orphans: objects.filter((o) => !linked.has(o.name)),
      mismatches: enrichedRows.filter((r) => r.path_mismatch || r.url_mismatch),
      savedBroken: savedEntries.filter((e) => !e.exists),
      savedEntries,
      knownObjects: new Set(objects.map((o) => o.name)),
      error: null,
    };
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
  const hidden = new Set(normalizeGallery(merged.galleryHidden));
  const remote = (status?.rows || [])
    .filter((r) => r.exists && (r.canonical_url || r.public_url))
    .map((r) => r.canonical_url || r.public_url);

  // Never discard stored gallery items: show uploaded rows plus saved/bundled
  // items, deduplicated, minus hidden items and missing Storage objects.
  const candidates = [
    ...remote,
    ...normalizeGallery(merged.gallery),
    ...normalizeGallery(bundled?.gallery),
  ];

  const seen = new Set();
  return candidates.filter((src) => {
    if (
      hidden.has(src) ||
      seen.has(src) ||
      !usableGalleryUrl(src, env, status)
    ) {
      return false;
    }
    seen.add(src);
    return true;
  });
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
  const status = await galleryStatus(env, merged);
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
      return json({ error: "Unauthorized" }, 401);
    }
    if (!supabaseConfigured(env)) {
      return json({ error: "Supabase Storage is not configured" }, 503);
    }
    const { merged } = await contentSources(env, request.url);
    const status = await galleryStatus(env, merged);
    if (status.error) {
      return json(
        { error: `Supabase gallery status failed: ${status.error}` },
        502,
      );
    }
    const { knownObjects, ...publicStatus } = status;
    return json({ ok: true, ...publicStatus });
  }

  if (path === "/api/gallery/link" && method === "POST") {
    if (!(await authenticated(request, env))) {
      return json({ error: "Unauthorized" }, 401);
    }
    if (!supabaseConfigured(env)) {
      return json({ error: "Supabase Storage is not configured" }, 503);
    }
    const b = await request.json().catch(() => ({}));
    const name = validStorageName(b.storageName);
    if (!name) return json({ error: "Invalid storage object name" }, 400);

    let objects;
    try {
      objects = (await storageObjects(env)).map((o) => objectMeta(env, o));
    } catch (e) {
      return json({ error: `Could not inspect Storage (${e.message})` }, 502);
    }
    const object = objects.find((o) => o.name === name);
    if (!object) return json({ error: "Storage object does not exist" }, 404);

    const existing = await supabase(
      env,
      `gallery_images?select=*&storage_path=eq.${encodeURIComponent(name)}`,
    );
    if (existing?.length) {
      return json(
        { error: "This image is already linked", row: existing[0] },
        409,
      );
    }

    let sortOrder = Number(b.sortOrder);
    if (!Number.isFinite(sortOrder)) {
      const rows = await supabase(
        env,
        "gallery_images?select=sort_order&order=sort_order.desc&limit=1",
      );
      sortOrder = (Number(rows?.[0]?.sort_order) || 0) + 10;
    }

    const row = {
      id: crypto.randomUUID(),
      storage_path: name,
      public_url: object.public_url,
      original_name: String(
        b.originalName || name.split("/").pop() || "",
      ).slice(0, 200),
      mime_type: object.mime_type || "image/jpeg",
      size_bytes: object.size_bytes || 0,
      sort_order: Math.round(sortOrder),
    };
    await supabase(env, "gallery_images", {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify(row),
    });
    return json({ ok: true, row }, 201);
  }

  if (path === "/api/gallery/restore" && method === "POST") {
    if (!(await authenticated(request, env))) {
      return json({ error: "Unauthorized" }, 401);
    }
    if (!supabaseConfigured(env)) {
      return json({ error: "Supabase Storage is not configured" }, 503);
    }
    const b = await request.json().catch(() => ({}));
    const name = validStorageName(b.storageName);
    if (!name || (!b.id && !b.url)) {
      return json(
        {
          error:
            "Provide a valid storageName and either a row id or a broken URL",
        },
        400,
      );
    }

    let objects;
    try {
      objects = (await storageObjects(env)).map((o) => objectMeta(env, o));
    } catch (e) {
      return json({ error: `Could not inspect Storage (${e.message})` }, 502);
    }
    const object = objects.find((o) => o.name === name);
    if (!object) return json({ error: "Storage object does not exist" }, 404);

    if (b.id) {
      const id = String(b.id);
      if (!/^[0-9a-f-]{36}$/i.test(id)) {
        return json({ error: "Invalid gallery row id" }, 400);
      }
      const updated = await supabase(
        env,
        `gallery_images?id=eq.${encodeURIComponent(id)}`,
        {
          method: "PATCH",
          headers: { Prefer: "return=representation" },
          body: JSON.stringify({
            storage_path: name,
            public_url: object.public_url,
            mime_type: object.mime_type || "image/jpeg",
            size_bytes: object.size_bytes || 0,
          }),
        },
      );
      if (!updated?.length) {
        return json({ error: "Gallery row not found" }, 404);
      }
      return json({ ok: true, row: updated[0] });
    }

    // Restore a broken URL stored in site_content.gallery by relinking it to an
    // existing Storage object, without deleting the old reference or any image.
    const oldUrl = String(b.url);
    const saved = await readSavedContent(env);
    const gallery = normalizeGallery(saved?.gallery);
    if (!gallery.includes(oldUrl)) {
      return json({ error: "Broken saved gallery URL not found" }, 404);
    }
    const linked = await supabase(
      env,
      `gallery_images?select=*&storage_path=eq.${encodeURIComponent(name)}`,
    );
    if (!linked?.length) {
      const rows = await supabase(
        env,
        "gallery_images?select=sort_order&order=sort_order.desc&limit=1",
      );
      await supabase(env, "gallery_images", {
        method: "POST",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({
          id: crypto.randomUUID(),
          storage_path: name,
          public_url: object.public_url,
          original_name: name.split("/").pop() || "",
          mime_type: object.mime_type || "image/jpeg",
          size_bytes: object.size_bytes || 0,
          sort_order: (Number(rows?.[0]?.sort_order) || 0) + 10,
        }),
      });
    }
    const nextContent = {
      ...(saved || {}),
      gallery: gallery.map((u) => (u === oldUrl ? object.public_url : u)),
    };
    if (!(await writeSavedContent(env, nextContent))) {
      return json({ error: "Content storage is not configured" }, 503);
    }
    return json({ ok: true, public_url: object.public_url });
  }

  if (path === "/api/gallery/reorder" && method === "POST") {
    if (!(await authenticated(request, env))) {
      return json({ error: "Unauthorized" }, 401);
    }
    const b = await request.json().catch(() => ({}));
    const urls = normalizeGallery(b.urls);
    if (!urls.length)
      return json({ error: "Provide an ordered list of URLs" }, 400);

    if (supabaseConfigured(env)) {
      const rows = await supabase(env, "gallery_images?select=id,public_url");
      const byUrl = new Map((rows || []).map((r) => [r.public_url, r.id]));
      for (const [i, url] of urls.entries()) {
        const id = byUrl.get(url);
        if (!id) continue;
        await supabase(env, `gallery_images?id=eq.${encodeURIComponent(id)}`, {
          method: "PATCH",
          headers: { Prefer: "return=minimal" },
          body: JSON.stringify({ sort_order: (i + 1) * 10 }),
        });
      }
    }

    const saved = await readSavedContent(env);
    if (saved && Array.isArray(saved.gallery)) {
      const savedList = normalizeGallery(saved.gallery);
      const ordered = [...urls.filter((u) => savedList.includes(u))];
      savedList.forEach((u) => {
        if (!ordered.includes(u)) ordered.push(u);
      });
      await writeSavedContent(env, { ...saved, gallery: ordered });
    }
    return json({ ok: true, count: urls.length });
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
      upload = await fetch(`${env.SUPABASE_URL}/storage/v1/object/${name}`, {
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

    const public_url = `${env.SUPABASE_URL}/storage/v1/object/public/${name}`;

    const metadata = {
      id: crypto.randomUUID(),
      storage_path: objectName,
      public_url,
      original_name: String(b.name || objectName),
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
          storage_path: name,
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
