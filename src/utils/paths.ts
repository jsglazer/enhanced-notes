export { isInsideAny, isPlainFilename, parseFolderList };

/** Split an absolute path; undefined when it is relative or has dot segments. */
function splitAbsolute(path: string): string[] | undefined {
  const unix = path.replace(/\\/g, "/");
  if (!/^(\/|[a-z]:\/)/i.test(unix)) {
    return undefined;
  }
  const segments = unix.split("/").filter(Boolean);
  return segments.some((s) => s === "." || s === "..") ? undefined : segments;
}

/**
 * Whether `path` lies inside one of `folders`. Compares whole segments, so
 * `/vault-private/x` is not inside `/vault`, and refuses any path that still
 * contains `.`/`..` rather than trying to resolve it.
 */
function isInsideAny(path: string, folders: string[]): boolean {
  const target = splitAbsolute(path);
  if (!target) {
    return false;
  }
  return folders.some((folder) => {
    const root = splitAbsolute(folder);
    return (
      !!root?.length &&
      target.length > root.length &&
      root.every((segment, i) => segment === target[i])
    );
  });
}

/**
 * Whether `name` stays in the folder it is joined to. Once there is no path
 * separator, dots can only climb out as the entire name, so a title such as
 * "Wait... what" remains a valid filename.
 */
function isPlainFilename(name: string): boolean {
  return !!name && !/[/\\\0]/.test(name) && name !== "." && name !== "..";
}

/** Parse a `;`- or newline-separated folder list preference. */
function parseFolderList(value: unknown): string[] {
  return String(value ?? "")
    .split(/[;\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
}
