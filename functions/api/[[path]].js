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
  const secret =
    env.SESSION_SECRET ||
    env.TTC_ADMIN_PASSWORD ||
    env.ADMIN_PASSWORD ||
    "change-this-secret";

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

function normalizeGallery(items) {
  return (items || [])
    .map((x) => (typeof x === "string" ? x : x.public_url || x.src || ""))
    .filter(Boolean);
}

async function content(env) {
  if (supabaseConfigured(env)) {
    try {
      const rows = await supabase(env, "site_content?id=eq.1&select=content");
      const base = rows[0]?.content;
      let merged = base;

      if (!merged) {
        if (env.DB) {
          const row = await env.DB.prepare(
            "SELECT value FROM content WHERE id=1",
          ).first();
          merged = row ? JSON.parse(row.value) : null;
        }
      }

      if (!merged) {
        try {
          merged = await (await fetch(new URL("/data/site.json", env.ASSETS))).json();
        } catch {
          merged = DEFAULT_CONTENT;
        }
      }

      const gallery = await supabase(
        env,
        "gallery_images?select=public_url&public_url=not.is.null&order=sort_order.asc,created_at.asc",
      );

      return {
        ...merged,
        gallery: normalizeGallery(gallery),
      };
    } catch (e) {
      console.warn("Supabase content unavailable; using fallback.", e.message);
    }
  }

  const row = await env.DB?.prepare(
    "SELECT value FROM content WHERE id=1",
  ).first();

  if (row) return JSON.parse(row.value);

  try {
    return await (await fetch(new URL("/data/site.json", env.ASSETS))).json();
  } catch {
    return DEFAULT_CONTENT;
  }
}

async function ensureAdmin(env) {
  if (!env.DB) {
    throw Error("D1 database binding DB is not configured");
  }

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
    const admin = await ensureAdmin(env);

    if (!admin) {
      return json({ error: "Admin password is not configured" }, 500);
    }

    const submittedPassword = String(body.password || "");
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
    return json(await content(env));
  }

  if (path === "/api/content" && method === "POST") {
    if (!(await authenticated(request, env))) {
      return json({ error: "Unauthorized" }, 401);
    }

    const patch = await request.json().catch(() => null);

    if (!patch || Array.isArray(patch) || typeof patch !== "object") {
      return json({ error: "Invalid content" }, 400);
    }

    const old = await content(env);

    const merged = {
      ...old,
      ...patch,
      texts: {
        ...(old.texts || {}),
        ...(patch.texts || {}),
      },
    };

    if (supabaseConfigured(env)) {
      await supabase(env, "site_content?on_conflict=id", {
        method: "POST",
        headers: {
          Prefer: "resolution=merge-duplicates,return=minimal",
        },
        body: JSON.stringify({
          id: 1,
          content: merged,
          updated_at: new Date().toISOString(),
        }),
      });
    } else {
      await env.DB.prepare(
        "INSERT OR REPLACE INTO content(id,value) VALUES(1,?)",
      )
        .bind(JSON.stringify(merged))
        .run();
    }

    return json({ ok: true, ...merged });
  }

  if (path === "/api/password" && method === "POST") {
    if (!(await authenticated(request, env))) {
      return json({ error: "Unauthorized" }, 401);
    }

    const b = await request.json().catch(() => ({}));
    const admin = await ensureAdmin(env);

    if (!admin) {
      return json({ error: "Admin is not configured" }, 500);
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

  if (path === "/api/upload" && method === "POST") {
    if (!(await authenticated(request, env))) {
      return json({ error: "Unauthorized" }, 401);
    }

    if (!supabaseConfigured(env)) {
      return json({ error: "Supabase Storage is not configured" }, 503);
    }

    const b = await request.json().catch(() => ({}));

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
    const bytes = Uint8Array.from(atob(match[3]), (c) => c.charCodeAt(0));

    if (bytes.byteLength > 5 * 1024 * 1024) {
      return json({ error: "Image must be 5 MB or smaller" }, 413);
    }

    const ext = type.split("/")[1].replace("jpeg", "jpg");
    const name = `gallery/${crypto.randomUUID()}.${ext}`;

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
      storage_path: name,
      public_url,
      original_name: String(b.name || name.split("/").pop()),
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

  if (path === "/api/gallery" && method === "DELETE") {
    if (!(await authenticated(request, env))) {
      return json({ error: "Unauthorized" }, 401);
    }

    if (!supabaseConfigured(env)) {
      return json({ error: "Supabase Storage is not configured" }, 503);
    }

    const body = await request.json().catch(() => ({}));
    const publicUrl = String(body.public_url || "");
    const expectedPrefix = `${env.SUPABASE_URL}/storage/v1/object/public/gallery/`;

    if (!publicUrl.startsWith(expectedPrefix) || publicUrl.includes("?") || publicUrl.includes("#")) {
      return json({ error: "Invalid gallery image" }, 400);
    }

    const rows = await supabase(
      env,
      `gallery_images?public_url=eq.${encodeURIComponent(publicUrl)}&select=id,storage_path`,
    );
    const image = rows[0];
    const storagePath = String(image?.storage_path || "");

    if (!image?.id || !/^gallery\/[A-Za-z0-9._-]+$/.test(storagePath)) {
      return json({ error: "Gallery image was not found" }, 404);
    }

    let storageResponse;
    try {
      storageResponse = await fetch(
        `${env.SUPABASE_URL}/storage/v1/object/${storagePath}`,
        {
          method: "DELETE",
          headers: {
            apikey: env.SUPABASE_SERVICE_ROLE_KEY,
            Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
          },
        },
      );
    } catch (error) {
      console.error("Supabase Storage deletion failed", {
        stage: "storage-delete",
        path: storagePath,
        error: error?.message || String(error),
      });
      return json({ error: "Image deletion failed at the Storage stage" }, 502);
    }

    if (!storageResponse.ok) {
      const responseBody = (await storageResponse.text())
        .replace(/[\u0000-\u001f\u007f]/g, " ")
        .slice(0, 1000);
      console.error("Supabase Storage deletion failed", {
        stage: "storage-delete",
        status: storageResponse.status,
        path: storagePath,
        body: responseBody || "(empty response body)",
      });
      return json(
        { error: `Image deletion failed at the Storage stage (${storageResponse.status})` },
        502,
      );
    }

    try {
      await supabase(env, `gallery_images?id=eq.${encodeURIComponent(image.id)}`, {
        method: "DELETE",
      });
    } catch (error) {
      console.error("Supabase gallery metadata deletion failed", {
        stage: "gallery_images-delete",
        status: error?.status || "unknown",
        id: image.id,
        body: error?.responseBody || error?.message || String(error),
      });
      return json(
        { error: "Image file was removed, but its gallery metadata could not be deleted" },
        502,
      );
    }

    return json({ ok: true });
  }

  if (path.startsWith("/uploads/") && method === "GET" && env.UPLOADS) {
    const object = await env.UPLOADS.get(path.slice("/uploads/".length));

    if (!object) {
      return new Response("Not found", { status: 404 });
    }

    return new Response(object.body, {
      headers: {
        "content-type":
          object.httpMetadata?.contentType || "application/octet-stream",
        "cache-control": "public, max-age=31536000, immutable",
      },
    });
  }

  return null;
}

export async function onRequest(context) {
  const result = await route(context.request, context.env);

  return result || context.next();
}
