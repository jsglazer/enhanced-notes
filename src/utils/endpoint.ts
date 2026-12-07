export { createEndpoint, parseJSONBody, HTTPError };

type Response = [number, string, string];

export interface EndpointRequest {
  data?: unknown;
  headers?: Record<string, string | undefined>;
}

/** An error that carries the HTTP status the caller should see. */
class HTTPError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

const TOKEN_HEADER = "x-enhanced-notes-token";

/**
 * Build a JSON endpoint class for `Zotero.Server.Endpoints`.
 *
 * `init` must declare exactly ONE parameter. Zotero.Server picks the calling
 * convention from `init.length`: 1 means "pass a request object, await the
 * response", 2 means "(data, callback)", and anything else (0 included) means
 * "(url, data, callback)". A zero-parameter `init()` is therefore never
 * answered and the client hangs. Only the one-parameter form receives headers.
 *
 * `allowUnsafe`: Zotero 10 drops requests that look like they come from a
 * browser (a `Mozilla/` User-Agent or an Origin header) unless the endpoint
 * opts in or the caller sends a `Zotero-Allowed-Request` header. Opt in only
 * for read-only endpoints.
 *
 * `getToken`: when it returns a non-empty string, callers must send it in the
 * `X-Enhanced-Notes-Token` header.
 */
function createEndpoint(options: {
  method: "GET" | "POST";
  allowUnsafe?: boolean;
  getToken?: () => string;
  handle: (request: EndpointRequest) => unknown;
}) {
  return class {
    supportedMethods = [options.method];
    supportedDataTypes =
      options.method === "POST" ? ["application/json"] : undefined;
    allowRequestsFromUnsafeWebContent = !!options.allowUnsafe;

    async init(request: EndpointRequest): Promise<Response> {
      const respond = (code: number, payload: unknown): Response => [
        code,
        "application/json",
        JSON.stringify(payload),
      ];
      try {
        const token = options.getToken?.();
        if (token && request?.headers?.[TOKEN_HEADER] !== token) {
          throw new HTTPError(
            403,
            "Missing or wrong X-Enhanced-Notes-Token header",
          );
        }
        return respond(200, await options.handle(request));
      } catch (e) {
        return respond(e instanceof HTTPError ? e.code : 500, {
          error: (e as Error)?.message ?? String(e),
        });
      }
    }
  };
}

/** The request's JSON object, whether or not Zotero already parsed it. */
function parseJSONBody(request: EndpointRequest): Record<string, unknown> {
  let body = request?.data;
  if (typeof body === "string") {
    try {
      body = JSON.parse(body);
    } catch (e) {
      throw new HTTPError(400, `Malformed JSON body: ${e}`);
    }
  }
  if (body === undefined || body === null) {
    return {};
  }
  if (typeof body !== "object" || Array.isArray(body)) {
    throw new HTTPError(400, "The body must be a JSON object");
  }
  return body as Record<string, unknown>;
}
