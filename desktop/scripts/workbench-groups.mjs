import assert from "node:assert/strict";

// The two reopen checks consume the preceding WebView2 profile, in this order.
const groups = {
  editing: ["editor-off", "reopen-on", "reopen-off"],
  navigation: ["editor-on"],
  composer: ["preflight", "composer"],
};

export function workbenchChecks(group) {
  if (group === undefined)
    return ["preflight", ...groups.editing, ...groups.navigation, "composer"];
  assert.ok(Object.hasOwn(groups, group), "Unknown native workbench group");
  return [...groups[group]];
}
