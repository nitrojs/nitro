import { state } from "@fixture/require-external-dep";
import shim from "./vendor/shim.cjs";
import lazy from "./vendor/lazy.cjs";

export default {
  fetch(req: Request) {
    if (new URL(req.url).pathname === "/lazy") {
      return Response.json({ value: lazy.load().value });
    }
    return Response.json({
      sameInstance: shim.dep.state === state,
      lazyEvaluated: "__lazyRequireEvaluated" in globalThis,
    });
  },
};
