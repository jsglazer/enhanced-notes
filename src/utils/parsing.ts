import { config } from "../../package.json";
import type { handlers } from "../extras/parsingWorker";
import { createLazyServer } from "./lazyServer";
import { WorkerRpc } from "./workerRpc";

const parsingServer = createLazyServer(
  () =>
    new WorkerRpc<typeof handlers>(
      `chrome://${config.addonRef}/content/scripts/parsingWorker.js`,
      { name: "parsingWorker" },
    ),
);
const getParsingServer = parsingServer.get;
const closeParsingServer = parsingServer.close;

export { getParsingServer, closeParsingServer };
