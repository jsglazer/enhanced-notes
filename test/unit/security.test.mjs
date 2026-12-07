/**
 * Regression tests for the security findings of the 2026-11-11 audit: preview
 * sanitizing (H1), the local endpoints (M4), template limits (L1), export
 * filenames (L2) and path confinement (L3/M4).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DOMParser, parseHTML } from "linkedom";

const require = createRequire(import.meta.url);
const BUNDLES = fileURLToPath(new URL("../.bundles", import.meta.url));
const load = (name) => require(join(BUNDLES, `${name}.cjs`));

const prefs = {};
globalThis.DOMParser = DOMParser;
globalThis.ztoolkit = { log() {} };
globalThis.Zotero = {
  isWin: false,
  File: { normalizeToUnix: (p) => p },
  Prefs: { get: (k) => prefs[k.replace(/^.*EnhancedNotes\./, "")] },
  Libraries: { userLibraryID: 1 },
  Server: { Endpoints: {} },
};

const { sanitizePreviewHTML } = load("sanitizePreview");
const { isSafeLinkURL } = load("safeURL");
const { isInsideAny, isPlainFilename, parseFolderList } = load("paths");
const { renderTemplate, parseLiquidTemplate } = load("engine");
const { DEFAULT_TEMPLATES, SUPERSEDED_DEFAULTS } = load("templateData");

function sanitize(html) {
  const { document } = parseHTML("<!DOCTYPE html><html><body></body></html>");
  const div = document.createElement("div");
  div.appendChild(sanitizePreviewHTML(html, document));
  return div.innerHTML;
}

test("H1: active content is stripped from a preview", () => {
  const out = sanitize(
    `<p onclick="x()">Hi<img src="x" onerror="x()"><script>x()</script></p>` +
      `<iframe src="https://e.com"></iframe><object data="x"></object>` +
      `<svg onload="x()"><foreignObject><b>f</b></foreignObject></svg>` +
      `<a href="javascript:x()">j</a><custom-el onfoo="x()">kept text</custom-el>`,
  );
  assert.doesNotMatch(
    out,
    /on(click|error|load|foo)|script|iframe|object|custom-el|src=/i,
  );
  assert.match(out, /Hi/);
  assert.match(out, /kept text/);
});

test("H1: ordinary note content and math survive", () => {
  const out = sanitize(
    `<h2>T</h2><p><a href="zotero://note/u/ABCD/">n</a> ` +
      `<span style="background-color: #ff0; background: url(https://e.com/x)">c</span></p>` +
      `<img src="data:image/png;base64,AAAA" width="10">` +
      `<span class="katex"><math><mi>x</mi></math></span>`,
  );
  assert.match(out, /<h2>T<\/h2>/);
  assert.match(out, /href="zotero:\/\/note\/u\/ABCD\/"/);
  assert.match(out, /background-color: ?#ff0/);
  assert.doesNotMatch(out, /url\(/);
  assert.match(out, /src="data:image\/png;base64,AAAA"/);
  assert.match(out, /<math><mi>x<\/mi><\/math>/);
});

test("H1: link schemes are allow-listed, ignoring hidden whitespace", () => {
  for (const url of ["https://a.b", "zotero://note/u/A/", "#top", "mailto:a@b"])
    assert.equal(isSafeLinkURL(url), true, url);
  for (const url of [
    "javascript:x",
    " java\nscript:x",
    "JAVASCRIPT:x",
    "data:text/html,x",
    "file:///etc/passwd",
    "chrome://x",
  ])
    assert.equal(isSafeLinkURL(url), false, url);
});

test("L1: a runaway or file-loading template fails instead of hanging", async () => {
  await assert.rejects(
    renderTemplate("{% for i in (1..999999999) %}x{% endfor %}"),
  );
  await assert.rejects(renderTemplate(`{% include "/etc/passwd" %}`));
  await assert.rejects(renderTemplate(`{% render "x" %}`));
  await assert.rejects(renderTemplate(`{% layout "x" %}`));
});

test("L2: the default filename template sanitizes the cite key", async () => {
  const name = "[ExportMDFileNameV2]";
  const { text } = DEFAULT_TEMPLATES.find((t) => t.name === name);
  const render = (t, citekey) =>
    renderTemplate(parseLiquidTemplate(t).body, { note: { citekey } });
  assert.equal(
    isPlainFilename((await render(text, "../../evil")).trim()),
    true,
  );
  assert.equal((await render(text, "smith2020")).trim(), "smith2020.md");
  // The stored old default is recognised, so existing installs get the fix.
  assert.equal(SUPERSEDED_DEFAULTS[name].includes(text), false);
  assert.equal(
    (await render(SUPERSEDED_DEFAULTS[name][0], "a/b")).trim(),
    "a/b.md",
  );
});

test("L2: a name with a path in it is rejected; dots in a title are not", () => {
  for (const name of ["../x.md", "a/b.md", "a\\b.md", "..", ".", ""])
    assert.equal(isPlainFilename(name), false, name);
  for (const name of ["smith2020.md", "Wait...-what-ABCD.md"])
    assert.equal(isPlainFilename(name), true, name);
});

test("M4/L3: path confinement compares whole, resolved segments", () => {
  const roots = ["/Users/me/Vault/"];
  assert.equal(isInsideAny("/Users/me/Vault/a/b.md", roots), true);
  for (const path of [
    "/Users/me/Vault-private/b.md",
    "/Users/me/Vault/../secret.md",
    "/Users/me/Vault",
    "Vault/b.md",
    "/etc/x.md",
  ])
    assert.equal(isInsideAny(path, roots), false, path);
  assert.equal(isInsideAny("/x.md", ["", "/"]), false);
  assert.deepEqual(parseFolderList("/a; /b\n;"), ["/a", "/b"]);
});

// --- endpoints ---------------------------------------------------------------

const touched = [];
globalThis.IOUtils = {
  exists: async (p) => {
    touched.push(p);
    return false;
  },
};
globalThis.addon = {
  api: {
    sync: {
      getSyncNoteIds: async () => [5],
      getSyncStatus: () => ({ path: "/Vault/Notes", filename: "a.md" }),
    },
  },
};
load("linkServer").registerLinkEndpoint();
load("tagServer").registerTagEndpoint();
load("colorLabelsServer").registerColorLabelsEndpoint();
const endpoint = (name) =>
  new Zotero.Server.Endpoints[`/enhanced-notes/${name}`]();
const post = async (name, data, headers = {}) => {
  const [code, , body] = await endpoint(name).init({ data, headers });
  return { code, ...JSON.parse(body) };
};

test("M4: only the read-only endpoint accepts browser-like callers", () => {
  assert.equal(
    endpoint("color-labels").allowRequestsFromUnsafeWebContent,
    true,
  );
  assert.equal(endpoint("link").allowRequestsFromUnsafeWebContent, false);
  assert.equal(endpoint("tag").allowRequestsFromUnsafeWebContent, false);
});

test("endpoints declare one init parameter, or Zotero never answers", () => {
  for (const name of ["link", "tag", "color-labels"])
    assert.equal(endpoint(name).init.length, 1, name);
});

test("endpoints answer bad requests with 400", async () => {
  assert.equal((await post("tag", "{nope")).code, 400);
  assert.equal((await post("tag", [])).code, 400);
  assert.equal((await post("tag", {})).error, "Missing itemKey");
  assert.equal((await post("tag", { itemKey: "A" })).error, "Missing tags");
  assert.equal((await post("link", {})).error, "Missing citekey");
  assert.equal((await post("link", { citekey: "a" })).error, "Missing path");
});

test("M4: /link refuses other files without looking at the disk", async () => {
  const link = (path) => post("link", { citekey: "a", path });
  assert.equal((await link("/Vault/Notes/x.txt")).code, 400);
  assert.equal((await link("/etc/x.md")).code, 403);
  assert.equal((await link("/Vault/Notes/../../etc/x.md")).code, 403);
  assert.deepEqual(touched, []);
  // Inside a synced folder the request gets as far as the file check.
  assert.equal((await link("/Vault/Notes/sub/x.md")).code, 404);
  prefs["server.linkFolders"] = "/Other";
  assert.equal((await link("/Other/x.md")).code, 404);
});

test("M4: a configured token is required on the write endpoints", async () => {
  prefs["server.token"] = "s3cret";
  try {
    assert.equal((await post("tag", {})).code, 403);
    assert.equal((await post("link", {})).code, 403);
    const headers = { "x-enhanced-notes-token": "s3cret" };
    assert.equal((await post("tag", {}, headers)).code, 400);
  } finally {
    prefs["server.token"] = "";
  }
});

test("L4: note and item text is never assigned through innerHTML", () => {
  const source = (path) =>
    readFileSync(new URL(`../../src/${path}`, import.meta.url), "utf8");
  for (const path of [
    "modules/sync/infoWindow.ts",
    "modules/template/api.ts",
    "extras/editor/magicKey.ts",
  ])
    assert.doesNotMatch(source(path), /innerHTML/, path);
  // The toolbar may use it for its own icons only.
  for (const [, value] of source("modules/editor/toolbar.ts").matchAll(
    /innerHTML\s*[:=]\s*(\S+)/g,
  ))
    assert.match(value, /^ICONS\./);
});
