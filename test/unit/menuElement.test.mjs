import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { menuElementProps } = require("../.bundles/menuElement.cjs");

const item = {
  tag: "menuitem",
  id: "copy-line",
  classList: ["bn"],
  label: "Copy line",
};

test("a menu item carries its label, id, class and command listener", () => {
  const commandListener = () => {};
  const props = menuElementProps({ ...item, commandListener }, true);
  assert.equal(props.tag, "menuitem");
  assert.equal(props.id, "copy-line");
  assert.equal(props.namespace, "xul");
  assert.deepEqual(props.attributes, { label: "Copy line" });
  assert.deepEqual(props.classList, ["bn"]);
  assert.deepEqual(props.listeners, [
    { type: "command", listener: commandListener },
  ]);
  assert.deepEqual(props.children, []);
});

test("an icon adds the iconic class everywhere but macOS", () => {
  const options = { ...item, icon: "chrome://x/icon.png" };
  const mac = menuElementProps(options, true);
  const other = menuElementProps(options, false);
  assert.deepEqual(mac.classList, ["bn"]);
  assert.deepEqual(other.classList, ["bn", "menuitem-iconic"]);
  assert.equal(mac.styles["list-style-image"], "url(chrome://x/icon.png)");
  assert.deepEqual(options.classList, ["bn"], "the input is not modified");
});

test("a submenu nests its items in one XUL menupopup", () => {
  const props = menuElementProps(
    { ...item, tag: "menu", icon: "i.png", children: [item, item] },
    false,
  );
  assert.deepEqual(props.classList, ["bn", "menu-iconic"]);
  assert.equal(props.children.length, 1);
  const [popup] = props.children;
  assert.equal(popup.tag, "menupopup");
  assert.equal(popup.namespace, "xul");
  assert.deepEqual(
    popup.children.map((child) => [child.tag, child.namespace]),
    [
      ["menuitem", "xul"],
      ["menuitem", "xul"],
    ],
  );
});
