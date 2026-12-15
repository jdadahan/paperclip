import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

const checker = fileURLToPath(new URL("./check-docker-deps-stage.mjs", import.meta.url));

function run(copy) {
  const cwd = mkdtempSync(join(tmpdir(), "docker-deps-test-"));
  try {
    for (const dir of ["server", "packages/foo", "patches"]) {
      mkdirSync(join(cwd, dir), { recursive: true });
    }
    for (const file of ["server/package.json", "packages/foo/package.json"]) {
      writeFileSync(join(cwd, file), "{}");
    }
    writeFileSync(join(cwd, "pnpm-workspace.yaml"), "packages:\n  - server\n  - packages/*\n");
    writeFileSync(join(cwd, "Dockerfile"), `FROM node AS deps\n${copy}\nFROM deps AS build\nCOPY . .\n`);
    return spawnSync(process.execPath, [checker], { cwd, encoding: "utf8" });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

test("accepts single-line COPY instructions with glob and patch coverage", () => {
  const result = run("COPY server/package.json server/package.json\nCOPY packages/*/package.json packages/\nCOPY patches/ patches/");
  assert.equal(result.status, 0, result.stderr);
});

test("accepts multiline COPY --parents with glob and patch coverage", () => {
  const result = run(["COPY --parents \\", "  server/package.json \\", "  packages/*/package.json \\", "  patches/ \\", "  ./"].join("\n"));
  assert.equal(result.status, 0, result.stderr);
});

test("rejects missing manifests and patches in a multiline COPY", () => {
  const result = run(["COPY --parents \\", "  server/package.json \\", "  ./"].join("\n"));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /missing package manifest coverage for: packages\/foo\/package.json/);
  assert.match(result.stderr, /missing: COPY patches\//);
});
