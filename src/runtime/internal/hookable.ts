import { HookableCore as BaseHookableCore } from "hookable";
import type { NitroRuntimeHooks } from "nitro/types";

export class HookableCore extends BaseHookableCore<NitroRuntimeHooks> {
  async callHookSettled(name: keyof NitroRuntimeHooks & string): Promise<void> {
    const hooks = this._hooks[name]?.slice() || [];
    for (const hook of hooks) {
      try {
        await hook();
      } catch (error) {
        console.error("dev:reload hook failed", error);
      }
    }
  }
}
