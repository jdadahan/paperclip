import { beforeEach, describe, expect, it, vi } from "vitest";
import { createSshCommandManagedRuntimeRunner } from "./ssh.js";

const { execFile, spawn } = vi.hoisted(() => ({
  execFile: vi.fn(),
  spawn: vi.fn(),
}));

// Never execute a process, including when the validation regression is present.
vi.mock("node:child_process", () => ({ execFile, spawn }));

const spec = {
  host: "ssh.example.test",
  port: 22,
  username: "ssh-user",
  remoteCwd: "/srv/workspace",
  remoteWorkspacePath: "/srv/workspace",
  privateKey: null,
  knownHosts: null,
  strictHostKeyChecking: true,
};

const commands = [
  { command: "printenv", args: ["PATH"], script: "exec 'printenv' 'PATH'", shell: false },
  { command: "sh", args: ["-c", "pwd"], script: "pwd", shell: true },
  { command: "bash", args: ["-lc", "pwd"], script: "pwd", shell: true },
];

// Decode only the quoting format to inspect data; never evaluate shell text.
function unquote(value: string): string {
  expect(value.startsWith("'") && value.endsWith("'")).toBe(true);
  return value.slice(1, -1).replaceAll("'\"'\"'", "'");
}

beforeEach(() => {
  execFile.mockReset();
  spawn.mockReset();
  execFile.mockImplementation((_file, _args, _options, callback) => {
    callback(null, "mock stdout", "");
  });
  spawn.mockImplementation(() => {
    throw new Error("Mock SSH spawn reached");
  });
});

describe.each(commands)("SSH managed runtime: $command", ({ command, args, script, shell }) => {
  describe.each([undefined, "stdin data"])("stdin %s", (stdin) => {
    it.each(["BAD;KEY", "BAD KEY", "BAD\nKEY", "", "1BAD"])(
      "rejects invalid key %j before attempting SSH",
      async (key) => {
        const runner = createSshCommandManagedRuntimeRunner({ spec });
        // Capture rejection so both process-boundary assertions also run in RED.
        const error = await runner.execute({
          command, args, stdin, env: { VALID_KEY: "valid", [key]: "value" },
        }).then(() => null, (failure: unknown) => failure);

        expect.soft(execFile).not.toHaveBeenCalled();
        expect.soft(spawn).not.toHaveBeenCalled();
        expect(error).toEqual(new Error(`Invalid SSH environment variable key: ${key}`));
      },
    );
  });

  it("accepts usual keys and preserves punctuation in quoted values as data", async () => {
    const runner = createSshCommandManagedRuntimeRunner({ spec });
    const result = await runner.execute({
      command,
      args,
      env: { PATH: "/usr/bin:/bin", _TOKEN_2: "a'b; c\nd", lowerCase9: "" },
    });

    expect(result).toMatchObject({ exitCode: 0, stdout: "mock stdout", stderr: "" });
    expect(execFile).toHaveBeenCalledTimes(1);
    expect(spawn).not.toHaveBeenCalled();
    const [file, sshArgs] = execFile.mock.calls[0];
    expect(file).toBe("ssh");
    const remoteScript = unquote(sshArgs.at(-1).slice("sh -c ".length));
    const marker = "exec sh -c ";
    const remoteCommand = unquote(remoteScript.slice(remoteScript.lastIndexOf(marker) + marker.length));
    const assignments = ["PATH='/usr/bin:/bin'", "_TOKEN_2='a'\"'\"'b; c\nd'", "lowerCase9=''"];
    const prefix = shell
      ? assignments.map((assignment) => `export ${assignment};`).join(" ") + " "
      : `env ${assignments.join(" ")} `;
    expect(remoteCommand).toBe(`cd '/srv/workspace' && ${prefix}${script}`);
  });
});
