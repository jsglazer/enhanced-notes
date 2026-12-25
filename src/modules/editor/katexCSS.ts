export { embedKatexFonts, scopeKatexCSS };

/**
 * KaTeX's stylesheet, limited to the formulas the math preview plugin renders.
 *
 * Zotero's note editor bundles KaTeX 0.16's rules, but KaTeX 0.18 renamed many
 * of its classes (`base` -> `katex-base`), so our newer markup needs its own.
 * Scoping them leaves any KaTeX that Zotero itself renders alone.
 *
 * The @font-face rules are dropped: the editor page may not load chrome: files,
 * and Zotero's stylesheet already declares the same fonts under the same names.
 */
function scopeKatexCSS(css: string): string {
  const rules = css.replace(/@font-face\s*\{[^}]*\}/g, "");
  return `.enhanced-notes-math-preview {\n${rules}\n}`;
}

/**
 * Replaces each @font-face's font files with its .woff2, embedded as a data: URI,
 * for pages that may not load the files themselves.
 */
async function embedKatexFonts(
  css: string,
  readFont: (path: string) => Promise<Uint8Array>,
): Promise<string> {
  const sources = [...css.matchAll(/src:url\(([^)]+\.woff2)\)[^}]*/g)];
  const fonts = await Promise.all(sources.map(([, path]) => readFont(path)));
  let index = 0;
  return css.replace(/src:url\([^)]+\.woff2\)[^}]*/g, () => {
    const binary = Array.from(fonts[index++], (byte) =>
      String.fromCharCode(byte),
    ).join("");
    return `src:url(data:font/woff2;base64,${btoa(binary)}) format("woff2")`;
  });
}
