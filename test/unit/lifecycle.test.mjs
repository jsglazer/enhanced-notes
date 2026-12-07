/**
 * Regression tests for the concurrency and teardown findings of the 2026-11-11
 * audit: worker start-up (M1), annotation links (L6), the notifier (L7), the
 * sync queue (L8), relation debouncing (L11) and the protocol handler (L12).
 */
import test from "node:test";
import assert from "node:assert/strict";
import Module, { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const BUNDLES = fileURLToPath(new URL("../.bundles", import.meta.url));
const load = (name) => require(join(BUNDLES, `${name}.cjs`));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const { createLazyServer } = load("lazyServer");
const { createKeyedDebounce } = load("debounceByKey");
const { createSyncQueue } = load("queue");

function fakeServers() {
  const made = [];
  const create = () => {
    const server = { terminated: false };
    server.ready = () =>
      new Promise((resolve, reject) => {
        server.start = resolve;
        server.fail = reject;
      });
    server.terminate = () => {
      server.terminated = true;
      server.fail(new Error("terminated"));
    };
    made.push(server);
    return server;
  };
  return { made, create };
}

test("M1: concurrent first callers share one worker", async () => {
  const { made, create } = fakeServers();
  const lazy = createLazyServer(create);
  const calls = [lazy.get(), lazy.get()];
  made[0].start();
  const [a, b] = await Promise.all(calls);
  assert.equal(a, b);
  assert.equal(made.length, 1);
});

test("M1: a failed start is cleaned up and retried", async () => {
  const { made, create } = fakeServers();
  const lazy = createLazyServer(create);
  const first = lazy.get();
  made[0].fail(new Error("boom"));
  await assert.rejects(first, /boom/);
  assert.equal(made[0].terminated, true);
  const second = lazy.get();
  made[1].start();
  assert.equal(await second, made[1]);
});

test("M1: closing terminates a starting worker and blocks new ones", async () => {
  const { made, create } = fakeServers();
  const lazy = createLazyServer(create);
  const pending = lazy.get();
  lazy.close();
  assert.equal(made[0].terminated, true);
  await assert.rejects(pending);
  await assert.rejects(lazy.get(), /shutdown/);
  assert.equal(made.length, 1);
});

const options = (o = {}) => ({
  quiet: true,
  skipActive: true,
  background: false,
  reason: "t",
  ...o,
});

test("L8: requests during a pass are merged and rerun, never dropped", async () => {
  const runs = [];
  let finish;
  const queue = createSyncQueue(async (items) => {
    runs.push(items);
    if (runs.length === 1) await new Promise((r) => (finish = r));
  });
  const first = queue.request(["a"], options());
  await sleep(0);
  const later = [
    queue.request(["a"], options()),
    queue.request(["b", "a"], options()),
  ];
  assert.equal(queue.isBusy(), true);
  assert.deepEqual(runs, [["a"]]);
  finish();
  await Promise.all([first, ...later]);
  assert.deepEqual(runs, [["a"], ["a", "b"]]);
  assert.equal(queue.isBusy(), false);
});

test("L8: a background request is not merged into a foreground one", async () => {
  const runs = [];
  const queue = createSyncQueue(async (items, o) => {
    runs.push([items, o.background]);
  });
  await Promise.all([
    queue.request(["a"], options()),
    queue.request(undefined, options({ background: true })),
  ]);
  assert.deepEqual(runs, [
    [["a"], false],
    [undefined, true],
  ]);
});

test("L8/M3: exclusive work and passes never overlap, even after a failure", async () => {
  const log = [];
  const queue = createSyncQueue(async () => {
    log.push("pass start");
    await sleep(5);
    log.push("pass end");
  });
  const pass = queue.request(["a"], options());
  const rename = queue.exclusive(async () => {
    log.push("rename");
    throw new Error("x");
  });
  const next = queue.request(["b"], options({ quiet: false }));
  await pass;
  await assert.rejects(rename, /x/);
  await next;
  assert.deepEqual(log, [
    "pass start",
    "pass end",
    "rename",
    "pass start",
    "pass end",
  ]);
});

test("L11: updates are debounced per note and cancelled on shutdown", async () => {
  const runs = [];
  const debounce = createKeyedDebounce((id) => runs.push(id), 10);
  debounce.schedule(1);
  debounce.schedule(2);
  debounce.schedule(1);
  await sleep(40);
  assert.deepEqual(runs.sort(), [1, 2]);
  debounce.schedule(3);
  debounce.cancelAll();
  await sleep(30);
  assert.equal(runs.length, 2);
});

test("L7: the notifier is registered once and fully removed", () => {
  const observers = new Set();
  let n = 0;
  globalThis.Zotero = {
    Notifier: {
      registerObserver: () => {
        observers.add(`id${++n}`);
        return `id${n}`;
      },
      unregisterObserver: (id) => observers.delete(id),
    },
  };
  const { registerNotify, unregisterNotify } = load("notify");
  registerNotify(["item"]);
  registerNotify(["item"]);
  assert.equal(observers.size, 1);
  unregisterNotify();
  assert.equal(observers.size, 0);
});

test("L12: the previous zotero://note handler is restored", () => {
  const extensions = {};
  globalThis.Services = {
    io: {
      getProtocolHandler: () => ({
        wrappedJSObject: { _extensions: extensions },
      }),
    },
  };
  const noteLink = load("noteLink");
  noteLink.registerNoteLinkProxyHandler();
  assert.ok(extensions["zotero://note"]);
  noteLink.unregisterNoteLinkProxyHandler();
  assert.equal("zotero://note" in extensions, false);

  const previous = {};
  extensions["zotero://note"] = previous;
  noteLink.registerNoteLinkProxyHandler();
  assert.notEqual(extensions["zotero://note"], previous);
  noteLink.unregisterNoteLinkProxyHandler();
  assert.equal(extensions["zotero://note"], previous);
});

test("L6: overlapping annotation links leave one row", async () => {
  // A minimal Dexie: every operation yields, and transactions are serialized.
  const rows = [];
  let turn = Promise.resolve();
  class FakeDexie {
    static semVer = "fake";
    annotation = {
      where: (query) => ({
        delete: async () => {
          await sleep(1);
          for (let i = rows.length - 1; i >= 0; i--)
            if (Object.entries(query).every(([k, v]) => rows[i][k] === v))
              rows.splice(i, 1);
        },
      }),
      add: async (row) => {
        await sleep(1);
        rows.push(row);
      },
    };
    link = {};
    version() {
      return { stores() {} };
    }
    transaction(_mode, _table, task) {
      turn = turn.then(task);
      return turn;
    }
  }
  const realLoad = Module._load;
  Module._load = (request, ...rest) =>
    request === "dexie" ? FakeDexie : realLoad(request, ...rest);
  globalThis.self = { addEventListener() {}, postMessage() {} };
  let handlers;
  try {
    ({ handlers } = load("relationWorker"));
  } finally {
    Module._load = realLoad;
  }
  const link = (toKey) =>
    handlers.linkAnnotationToTarget({ fromLibID: 1, fromKey: "A", toKey });
  await Promise.all([link("X"), link("Y")]);
  assert.deepEqual(
    rows.map((r) => r.toKey),
    ["Y"],
  );
});
