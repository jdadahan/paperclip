import type { IncomingMessage, ServerResponse } from "node:http";
import type { Logger } from "pino";
import { pinoHttp } from "pino-http";
import { shouldSilenceHttpSuccessLog } from "./http-log-policy.js";

function routeTemplate(req: IncomingMessage): string {
  const route = (req as IncomingMessage & { route?: { path?: unknown } }).route?.path;
  return typeof route === "string" ? route : "[unmatched route]";
}

function requestMessage(req: IncomingMessage, res: ServerResponse): string {
  return `${req.method} ${routeTemplate(req)} ${res.statusCode}`;
}

// Allowlist HTTP fields before transport fan-out. The default pino-http serializers
// can otherwise include request query/params and automatic Error.message/stack.
export function createHttpLogger(logger: Logger) {
  return pinoHttp({
    logger,
    wrapSerializers: false,
    serializers: {
      req: (req: IncomingMessage) => ({ method: req.method }),
      res: (res: ServerResponse) => ({ statusCode: res.statusCode }),
      err: () => ({ type: "HttpRequestError" }),
    },
    customLogLevel(req, res, err) {
      if (shouldSilenceHttpSuccessLog(req.method, req.url, res.statusCode)) return "silent";
      if (err || res.statusCode >= 500) return "error";
      if (res.statusCode >= 400) return "warn";
      return "info";
    },
    customSuccessMessage: requestMessage,
    customErrorMessage: requestMessage,
    customProps(req, res) {
      return res.statusCode >= 400 ? { routePath: routeTemplate(req) } : {};
    },
  });
}
