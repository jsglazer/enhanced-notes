export { isSafeLinkURL };

/** Link schemes a note preview may carry and open. */
const SAFE_SCHEMES = ["http", "https", "mailto", "zotero", "obsidian"];

/**
 * Whether a link taken from note content may be opened. Control characters and
 * whitespace are ignored the way URL parsers ignore them, so `java\nscript:`
 * is still recognised as `javascript:`.
 */
function isSafeLinkURL(url: string): boolean {
  // eslint-disable-next-line no-control-regex
  const compact = url.replace(/[\s\u0000-\u001f\u007f-\u009f]/g, "");
  const scheme = compact.match(/^([a-z][a-z0-9+.-]*):/i)?.[1];
  return scheme
    ? SAFE_SCHEMES.includes(scheme.toLowerCase())
    : compact.startsWith("#");
}
