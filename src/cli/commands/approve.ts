import { defineCommand } from "citty";
import { consola } from "consola";
import { rm } from "node:fs/promises";
import { isIP } from "node:net";
import { join, resolve } from "pathe";
import { type ApproveCommand, sendApproveCommand } from "../../dev/access/_inbox.ts";
import { SERVER_FILE, type ServerStateFile } from "../../dev/access/_state.ts";
import { readStateFile, resolveStateDir } from "../../dev/access/_store.ts";

export default defineCommand({
  meta: {
    name: "approve",
    description: "Approve a device to access the running dev server of the project",
  },
  args: {
    code: {
      type: "positional",
      required: false,
      description: "code shown on the device that requested access",
    },
    ip: {
      type: "string",
      description:
        "also approve the IP address of the device (with a code), or approve an address (`--ip <address>`)",
    },
    token: {
      type: "boolean",
      description: "create a token for a client without a browser (`x-nitro-dev-token` header)",
    },
    reset: {
      type: "boolean",
      description: "revoke every approved device",
    },
    dir: {
      type: "string",
      description: "project root directory",
    },
  },
  async run({ rawArgs }) {
    const parsed = parseApproveArgs(rawArgs);
    if (!parsed.command) {
      consola.error(parsed.error);
      process.exit(2);
    }
    const stateDir = resolveStateDir(parsed.dir);
    const server = await readStateFile<ServerStateFile>(stateDir, SERVER_FILE);
    if (!server?.pid || !isRunning(server.pid)) {
      if (parsed.command.action === "reset") {
        await rm(join(stateDir, "grants.json"), { force: true });
        consola.success("Revoked every approved device.");
        return;
      }
      consola.error(`No dev server is running for \`${parsed.dir}\`.`);
      process.exit(1);
    }
    const result = await sendApproveCommand(stateDir, parsed.command);
    if (!result) {
      consola.error("The dev server did not answer. Is it still running?");
      process.exit(1);
    }
    if (!result.ok) {
      consola.error(result.message);
      process.exit(1);
    }
    consola.success(result.message);
    if (result.token) {
      consola.info("Send it in the `x-nitro-dev-token` header. It is not shown again:");
      process.stdout.write(`${result.token}\n`);
    }
  },
});

/** Read the arguments of `nitro approve`: `<code> [--ip]`, `--ip <address>`, `--token`, `--reset`. */
export function parseApproveArgs(rawArgs: string[]): {
  dir: string;
  command?: ApproveCommand;
  error?: string;
} {
  let dir = ".";
  let ipFlag = false;
  let ip: string | undefined;
  let token = false;
  let reset = false;
  const positionals: string[] = [];
  for (let i = 0; i < rawArgs.length; i++) {
    const arg = rawArgs[i]!;
    const [name, inline] = arg.startsWith("--") ? arg.slice(2).split(/=(.*)/s) : [];
    if (name === "dir") {
      dir = inline ?? rawArgs[++i] ?? ".";
    } else if (name === "ip") {
      ipFlag = true;
      const next = inline ?? rawArgs[i + 1];
      if (next && isIP(next.replace(/^\[(.*)\]$/, "$1"))) {
        ip = next.replace(/^\[(.*)\]$/, "$1");
        i += inline === undefined ? 1 : 0;
      }
    } else if (name === "token") {
      token = true;
    } else if (name === "reset") {
      reset = true;
    } else if (name !== undefined) {
      return { dir, error: `Unknown option \`${arg}\`.` };
    } else {
      positionals.push(arg);
    }
  }
  dir = resolve(dir);
  const code = positionals[0];
  const actions = [reset, token, !!ip && !code, !!code].filter(Boolean).length;
  if (actions !== 1 || positionals.length > 1 || (ip && code)) {
    return {
      dir,
      error:
        "Usage: `nitro approve <code> [--ip]`, `nitro approve --ip <address>`, `nitro approve --token` or `nitro approve --reset`.",
    };
  }
  const command: ApproveCommand = reset
    ? { action: "reset" }
    : token
      ? { action: "token" }
      : code
        ? { action: "code", code, ip: ipFlag }
        : { action: "ip", ip: ip! };
  return { dir, command };
}

function isRunning(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
