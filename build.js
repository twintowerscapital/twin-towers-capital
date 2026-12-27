const fs = require("node:fs");
const path = require("node:path");

const root = __dirname;
const dist = path.join(root, "dist");

const files = [
  "index.html",
  "gallery.html",
  "apartments.html",
  "apartment.html",
  "admin.html",

  "site-common.js",
  "content-sync.js",
  "dynamic-content.js",
  "contact-settings.js",
  "social-icons.js",
  "inquiry.js",

  "admin-i18n.js",
  "admin-dynamic.js",
  "admin-contact.js",
  "admin-whatsapp.js",
  "admin-visit-request.js",
  "admin-gallery.js",
];

const folders = ["images", "uploads", "data"];

if (fs.existsSync(dist)) {
  throw new Error(
    "dist already exists. Build stopped to protect existing files.",
  );
}

for (const file of [...files, ...folders]) {
  if (!fs.existsSync(path.join(root, file))) {
    throw new Error(`Required project item is missing: ${file}`);
  }
}

fs.mkdirSync(dist, { recursive: true });

for (const file of files) {
  fs.copyFileSync(path.join(root, file), path.join(dist, file));
}

for (const folder of folders) {
  fs.cpSync(path.join(root, folder), path.join(dist, folder), {
    recursive: true,
  });
}

console.log("Twin Towers Capital build completed.");
console.log("Output folder: dist");
console.log("Cloudflare Pages Functions remain in the project root.");
