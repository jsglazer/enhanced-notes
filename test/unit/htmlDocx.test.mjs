import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { strFromU8, unzipSync } from "fflate";

const require = createRequire(import.meta.url);
const { htmlToDocx, htmlToDocxBytes } = require("../.bundles/htmlDocx.cjs");

const unpack = (html) =>
  Object.fromEntries(
    Object.entries(unzipSync(htmlToDocxBytes(html))).map(([name, data]) => [
      name,
      strFromU8(data),
    ]),
  );

test("the document holds the five parts Word needs, content types first", () => {
  assert.deepEqual(Object.keys(unpack("<p>x</p>")), [
    "[Content_Types].xml",
    "_rels/.rels",
    "word/document.xml",
    "word/afchunk.mht",
    "word/_rels/document.xml.rels",
  ]);
});

test("the page is embedded with = escaped and non-Latin text intact", () => {
  const mht = unpack('<p class="a">x = 1, $& 統計 😀</p>')["word/afchunk.mht"];
  assert.ok(mht.includes('<p class=3D"a">x =3D 1, $& 統計 😀</p>'));
});

test("inlined images become their own parts", () => {
  const mht = unpack(
    '<img src="data:image/png;base64,QUJD=="><img src="data:image/gif;base64,REVG">',
  )["word/afchunk.mht"];
  assert.ok(mht.includes('<img src=3D"file:///C:/fake/image0.png">'));
  assert.ok(mht.includes('<img src=3D"file:///C:/fake/image1.gif">'));
  assert.ok(
    mht.includes(
      "Content-Type: image/png\nContent-Transfer-Encoding: base64\nContent-Location: file:///C:/fake/image0.png\n\nQUJD==\n",
    ),
  );
});

test("the blob is typed as a Word document", () => {
  assert.equal(
    htmlToDocx("<p>x</p>").type,
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  );
});
