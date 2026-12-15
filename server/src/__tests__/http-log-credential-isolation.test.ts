import express from "express";
import pino from "pino";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createHttpLogger } from "../middleware/http-log-middleware.js";

describe("HTTP log credential isolation", () => {
  it.each([200, 401, 500])("does not emit submitted credentials at status %s", async (status) => {
    const marker = "SYNTHETIC_HTTP_SECRET_104";
    const lines: string[] = [];
    const logger = pino({ level: "debug" }, { write(line: string) { lines.push(line); } });
    const app = express();
    app.use(createHttpLogger(logger));
    app.use(express.json());
    app.post("/probe/:id", (req, res) => {
      if (status === 500) {
        Object.assign(res, { err: new Error(marker), __errorContext: {
          reqBody: req.body, reqParams: req.params, reqQuery: req.query,
          error: { message: marker, stack: marker },
        } });
      }
      res.setHeader("Set-Cookie", `session=${marker}`);
      res.status(status).json({ ok: status === 200 });
    });
    await request(app)
      .post(`/probe/${marker}?token=${marker}`)
      .set("Authorization", `Bearer ${marker}`)
      .set("Cookie", `session=${marker}`)
      .send({ password: marker })
      .expect(status);
    expect(lines).toHaveLength(1);
    expect(lines.join("")).not.toContain(marker);
    const entry = JSON.parse(lines[0]!);
    expect(entry.req.method).toBe("POST");
    expect(entry.res.statusCode).toBe(status);
    expect(entry.msg).toContain("/probe/:id");
    if (status === 500) expect(entry.err).toEqual({ type: "HttpRequestError" });
  });

  it("does not log a raw unmatched URL", async () => {
    const marker = "SYNTHETIC_UNKNOWN_PATH_104";
    const lines: string[] = [];
    const app = express();
    app.use(createHttpLogger(pino({}, { write(line: string) { lines.push(line); } })));
    await request(app).get(`/${marker}`).expect(404);
    expect(lines).toHaveLength(1);
    expect(lines.join("")).not.toContain(marker);
    expect(JSON.parse(lines[0]!).msg).toContain("[unmatched route]");
  });
});
