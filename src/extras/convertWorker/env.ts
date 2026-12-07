import { parseHTML, DOMParser } from "linkedom";

globalThis.document = parseHTML("...").document;
// @ts-ignore worker DOM shim from convertWorker/env
globalThis.DOMParser = DOMParser;
// @ts-ignore worker DOM shim from convertWorker/env
globalThis._fakeDOM = true;
