import { defineCommand } from "citty";
import { consola } from "consola";
import { resolve } from "pathe";
import { GRANT_TTL } from "../../dev/access/_grants.ts";
import { normalizeIP, refuseIPGrant } from "../../dev/access/_ip.ts";
import { TOKEN_HEADER } from "../../dev/access/_request.ts";
import {
  accessDir,
  hashSecret,
  randomSecret,
  removeGrants,
  writeGrant,
} from "../../dev/access/_store.ts";

export type ApproveCommand = { action: "ip"; ip: string } | { action: "token" | "reset" };

export default defineCommand({
  meta: {
    name: "approve",
    description: "Approve clients of the dev server of the project",
  },
  args: {
    ip: {
      type: "string",
      description: "approve an IP address (`--ip <address>`)",
    },
    token: {
      type: "boolean",
      description: `create a token for a client without a browser (\`${TOKEN_HEADER}\` header)`,
    },
    reset: {
      type: "boolean",
      description: "revoke every approved client",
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
    const dir = accessDir(parsed.dir);
    const expires = Date.now() + GRANT_TTL;
    switch (parsed.command.action) {
      case "reset": {
        const count = await removeGrants(dir).catch((error) => {
          consola.error(
            `Cannot revoke approved clients in \`${dir}\` (${error?.code || error?.message}): run the command as a user who can write to the project.`
          );
          process.exit(1);
        });
        consola.success(`Revoked every approved client (${count}).`);
        return;
      }
      case "ip": {
        const ip = parsed.command.ip;
        const refused = await refuseIPGrant(ip);
        if (refused) {
          consola.error(`Cannot approve ${ip}: ${refused} Use \`nitro approve --token\` instead.`);
          process.exit(1);
        }
        await writeGrant(dir, { kind: "ip", hash: hashSecret(ip), expires, ip });
        consola.success(`Approved ${ip} for 24 hours.`);
        return;
      }
      case "token": {
        const token = randomSecret();
        await writeGrant(dir, { kind: "token", hash: hashSecret(token), expires });
        consola.success("Created a token, valid for 24 hours.");
        consola.info(`Send it in the \`${TOKEN_HEADER}\` header. It is not shown again:`);
        process.stdout.write(`${token}\n`);
      }
    }
  },
});

/** Read the arguments of `nitro approve`: `--ip <address>`, `--token` or `--reset`. */
export function parseApproveArgs(rawArgs: string[]): {
  dir: string;
  command?: ApproveCommand;
  error?: string;
} {
  let dir = ".";
  let ip: string | undefined;
  const actions: ApproveCommand[] = [];
  for (let i = 0; i < rawArgs.length; i++) {
    const arg = rawArgs[i]!;
    const [name, inline] = arg.startsWith("--") ? arg.slice(2).split(/=(.*)/s) : [arg];
    const value = () => (inline === undefined ? rawArgs[++i] : inline);
    if (name === "dir") {
      dir = value() ?? ".";
    } else if (name === "ip") {
      const raw = value();
      ip = normalizeIP(raw);
      if (!ip) {
        return { dir: resolve(dir), error: `\`${raw ?? ""}\` is not an IP address.` };
      }
      actions.push({ action: "ip", ip });
    } else if (name === "token" || name === "reset") {
      if (inline !== undefined) {
        return { dir: resolve(dir), error: `\`--${name}\` takes no value.` };
      }
      actions.push({ action: name });
    } else {
      return { dir: resolve(dir), error: `Unknown argument \`${arg}\`.` };
    }
  }
  if (actions.length !== 1) {
    return {
      dir: resolve(dir),
      error:
        "Usage: `nitro approve --ip <address>`, `nitro approve --token` or `nitro approve --reset`.",
    };
  }
  return { dir: resolve(dir), command: actions[0] };
}
