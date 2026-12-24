import type { TagElementProps } from "zotero-plugin-toolkit";

export interface EditorMenuOptions {
  tag: "menuitem" | "menu";
  id: string;
  classList: string[];
  label: string;
  icon?: string;
  commandListener?: (ev: Event) => void;
  /** Items of the submenu; only used when `tag` is "menu". */
  children?: EditorMenuOptions[];
}

/**
 * Describe a XUL menu entry for `ztoolkit.UI`. Replaces the toolkit's
 * `MenuManager`, which zotero-plugin-toolkit 5.2 removed.
 * `Zotero.MenuManager` can't stand in: it has no target for the note editor's
 * own context menu.
 */
export function menuElementProps(
  options: EditorMenuOptions,
  isMac: boolean,
): TagElementProps {
  const classList = [...options.classList];
  const styles: Record<string, string> = {};
  if (options.icon) {
    // macOS menus are native and take the icon without the "iconic" class.
    if (!isMac) classList.push(`${options.tag}-iconic`);
    styles["list-style-image"] = `url(${options.icon})`;
  }
  return {
    tag: options.tag,
    id: options.id,
    namespace: "xul",
    attributes: { label: options.label },
    classList,
    styles,
    listeners: options.commandListener
      ? [{ type: "command", listener: options.commandListener }]
      : [],
    children:
      options.tag === "menu"
        ? [
            {
              tag: "menupopup",
              namespace: "xul",
              children: (options.children ?? []).map((child) =>
                menuElementProps(child, isMac),
              ),
            },
          ]
        : [],
  };
}
