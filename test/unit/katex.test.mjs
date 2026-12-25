/**
 * KaTeX is used in three places that must agree: the library, the bundled
 * stylesheet and fonts, and the code that looks for its class names.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL("../..", import.meta.url));
const katex = require("katex");
const { embedKatexFonts, scopeKatexCSS } = require(
  `${root}/test/.bundles/katexCSS.cjs`,
);
const { parseHTML } = require("linkedom");

const LIB = `${root}/node_modules/katex/dist`;
const BUNDLED = `${root}/addon/chrome/content/lib/css`;
const css = readFileSync(`${BUNDLED}/katex.min.css`, "utf8");

test("the bundled stylesheet and fonts belong to the installed KaTeX", () => {
  assert.equal(css, readFileSync(`${LIB}/katex.min.css`, "utf8"));
  const fonts = readdirSync(`${LIB}/fonts`);
  assert.ok(fonts.length > 0);
  for (const font of fonts) {
    assert.ok(
      readFileSync(`${LIB}/fonts/${font}`).equals(
        readFileSync(`${BUNDLED}/fonts/${font}`),
      ),
      font,
    );
  }
});

test("the note editor gets the rules, scoped and without fonts", () => {
  const scoped = scopeKatexCSS(css);
  assert.match(scoped, /^\.enhanced-notes-math-preview \{/);
  assert.match(scoped, /\.katex \.katex-base\{/);
  assert.doesNotMatch(scoped, /@font-face|url\(/);
  assert.equal(scoped.split("{").length, scoped.split("}").length);
});

test("exports find the parts of the KaTeX markup they rely on", () => {
  const html = katex.renderToString("\\frac{a}{b}", { displayMode: true });
  const { document } = parseHTML(`<body>${html}</body>`);
  // Word export drops the visual copy and converts the MathML one.
  assert.equal(document.querySelectorAll(".katex-html").length, 1);
  assert.equal(document.querySelector("math").getAttribute("display"), "block");
  document.querySelector(".katex-html").remove();
  assert.ok(document.querySelector("math mfrac"));
  // Pasted KaTeX is turned back into TeX.
  assert.equal(
    document.querySelector(
      'span.katex annotation[encoding="application/x-tex"]',
    ).textContent,
    "\\frac{a}{b}",
  );
});

test("the link preview gets every font embedded, and nothing to load", async () => {
  const embedded = await embedKatexFonts(css, async (path) =>
    readFileSync(`${BUNDLED}/${path}`),
  );
  const faces = css.match(/@font-face/g).length;
  const fonts = [
    ...embedded.matchAll(/url\(data:font\/woff2;base64,([^)]+)\)/g),
  ];
  assert.equal(fonts.length, faces);
  assert.doesNotMatch(embedded, /url\((?!data:)/);
  for (const [, data] of fonts) {
    assert.equal(Buffer.from(data, "base64").toString("latin1", 0, 4), "wOF2");
  }
  // Each family keeps its own file, and the other rules are untouched.
  const main = readFileSync(`${BUNDLED}/fonts/KaTeX_AMS-Regular.woff2`);
  assert.equal(fonts[0][1], main.toString("base64"));
  const rules = (text) => text.replace(/@font-face\{[^}]*\}/g, "");
  assert.equal(rules(embedded), rules(css));
});
