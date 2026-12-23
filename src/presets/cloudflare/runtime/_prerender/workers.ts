function unsupported(name: string): never {
  throw new Error(
    `[nitro] \`${name}\` from \`cloudflare:workers\` is not available during prerendering.`
  );
}

export class DurableObject {
  constructor() {
    unsupported("DurableObject");
  }
}

export class WorkerEntrypoint {
  constructor() {
    unsupported("WorkerEntrypoint");
  }
}

export class WorkflowEntrypoint {
  constructor() {
    unsupported("WorkflowEntrypoint");
  }
}

export class WorkflowStep {
  constructor() {
    unsupported("WorkflowStep");
  }
}

export class RpcTarget {
  constructor() {
    unsupported("RpcTarget");
  }
}

export class RpcStub {
  constructor() {
    unsupported("RpcStub");
  }
}

export function waitUntil(): never {
  unsupported("waitUntil");
}

export function withEnv(): never {
  unsupported("withEnv");
}

export function withExports(): never {
  unsupported("withExports");
}

export function withEnvAndExports(): never {
  unsupported("withEnvAndExports");
}

export const env: Record<string, unknown> = {};
export const exports: Record<string, unknown> = {};
export const cache: Record<string, unknown> = {};
export const tracing: Record<string, unknown> = {};
