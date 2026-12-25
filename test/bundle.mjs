/**
 * Bundle the pure (Zotero-free) modules under test into CJS in test/.bundles/,
 * so the node:test files in test/unit/ can `require()` them. Run by `npm test`
 * (and in CI) before `node --test`. Mirrors what the modules import at runtime
 * via esbuild; no typechecking here (that's `tsc --noEmit`).
 */
import { build } from "esbuild";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const outDir = fileURLToPath(new URL("./.bundles", import.meta.url));

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

const common = {
  bundle: true,
  format: "cjs",
  platform: "node",
  logLevel: "warning",
  define: { __env__: '"test"' },
};

// Single-module bundles: [source entry, output file].
const targets = [
  ["src/utils/annotationGroup.ts", "annotationGroup.cjs"],
  ["src/utils/seededRandom.ts", "seededRandom.cjs"],
  ["src/modules/sync/merge.ts", "merge.cjs"],
  ["src/modules/template/filters.ts", "filters.cjs"],
  ["src/modules/template/model.ts", "model.cjs"],
  ["src/modules/template/directives.ts", "directives.cjs"],
  ["src/modules/template/engine.ts", "engine.cjs"],
  ["src/modules/template/legacyConvert.ts", "legacyConvert.cjs"],
  ["src/modules/template/completions.ts", "completions.cjs"],
  ["src/extras/convert.ts", "convert.cjs"],
  ["src/extras/editor/codeHighlight.ts", "codeHighlight.cjs"],
  ["src/extras/editor/sanitizePreview.ts", "sanitizePreview.cjs"],
  ["src/extras/relationWorker.ts", "relationWorker.cjs"],
  ["src/utils/safeURL.ts", "safeURL.cjs"],
  ["src/utils/lazyServer.ts", "lazyServer.cjs"],
  ["src/utils/debounceByKey.ts", "debounceByKey.cjs"],
  ["src/utils/paths.ts", "paths.cjs"],
  ["src/utils/convert.ts", "utilsConvert.cjs"],
  ["src/modules/sync/queue.ts", "queue.cjs"],
  ["src/modules/sync/compare.ts", "compare.cjs"],
  ["src/modules/sync/hooks.ts", "syncHooks.cjs"],
  ["src/modules/sync/api.ts", "syncApi.cjs"],
  ["src/modules/export/markdown.ts", "exportMarkdown.cjs"],
  ["src/modules/import/markdown.ts", "importMarkdown.cjs"],
  ["src/modules/notify.ts", "notify.cjs"],
  ["src/modules/noteLink.ts", "noteLink.cjs"],
  ["src/modules/linkServer.ts", "linkServer.cjs"],
  ["src/modules/tagServer.ts", "tagServer.cjs"],
  ["src/modules/colorLabelsServer.ts", "colorLabelsServer.cjs"],
  ["src/modules/template/data.ts", "templateData.cjs"],
  ["src/modules/editor/menuElement.ts", "menuElement.cjs"],
  ["src/modules/editor/katexCSS.ts", "katexCSS.cjs"],
  ["src/modules/editor/activeEditor.ts", "activeEditor.cjs"],
  ["src/utils/htmlDocx.ts", "htmlDocx.cjs"],
];

// The toolkit needs a running Zotero at import time. The modules under test
// only reach it for UI hints, so tests get an inert stand-in.
const stubToolkit = {
  name: "stub-toolkit",
  setup(b) {
    b.onResolve({ filter: /^zotero-plugin-toolkit$/ }, () => ({
      path: "toolkit",
      namespace: "stub",
    }));
    b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
      contents: `const stub = new Proxy(function () {}, {
        get: (_t, key) => (key === Symbol.toPrimitive ? () => "" : stub),
        apply: () => stub,
        construct: () => stub,
      });
      // Named exports must exist as own properties to survive ESM interop.
      for (const name of ["ProgressWindowHelper", "LargePrefHelper", "wait"])
        exports[name] = stub;`,
    }));
  },
};

for (const [entry, out] of targets) {
  await build({
    ...common,
    plugins: [stubToolkit],
    // The relation worker test supplies its own in-memory Dexie.
    external: entry.endsWith("relationWorker.ts") ? ["dexie"] : [],
    entryPoints: [root + entry],
    outfile: `${outDir}/${out}`,
  });
}

// The worker RPC test exercises both halves (main + worker), which share the
// protocol module — bundle them together via a generated entry so they do.
const workerEntry = `${outDir}/_workerEntry.ts`;
writeFileSync(
  workerEntry,
  `export { WorkerRpc } from "${root}src/utils/workerRpc";\n` +
    `export { serveWorker } from "${root}src/extras/lib/serveWorker";\n`,
);
await build({
  ...common,
  entryPoints: [workerEntry],
  outfile: `${outDir}/worker.cjs`,
});
rmSync(workerEntry, { force: true });

console.log("bundled test modules → test/.bundles/");
