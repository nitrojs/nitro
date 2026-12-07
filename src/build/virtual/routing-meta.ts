import { defu } from "defu";
import type { Nitro, NitroEventHandler, NormalizedRouteRules } from "nitro/types";
import { parseRouteKey } from "../../presets/_utils/routes.ts";
import { Router } from "../../routing.ts";

export default function routingMeta(nitro: Nitro) {
  return {
    id: "#nitro/virtual/routing-meta",
    template: () => {
      const handlers = [
        ...Object.values(nitro.routing.routes.routes).flatMap((h) => h.data),
        ...nitro.routing.webSocketRoutes.routes.map((h) => h.data),
      ];
      const routeHandlers = uniqueBy(handlers, "_importHash");

      // `openAPIEnabled` is a data-only route rule, resolved here for each route.
      // Rules are matched with the route pattern and the method of the handler,
      // so a method-scoped rule (`GET /path`) only applies to that method.
      const routeRules = new Router<NormalizedRouteRules>("", { normalize: false });
      routeRules._update(
        Object.entries(nitro.options.routeRules).flatMap(([key, data]) => {
          const { path, methods } = parseRouteKey(key);
          return (methods || [""]).map((method) => ({ route: path, method, data }));
        })
      );
      const isOpenAPIEnabled = (h: NitroEventHandler): boolean | undefined =>
        (
          defu(
            {},
            // From more specific to less specific matches
            ...routeRules.matchAll(h.method?.toUpperCase() || "", h.route).reverse()
          ) as NormalizedRouteRules
        ).openAPIEnabled;

      return /* js */ `
  ${routeHandlers
    .map((h) =>
      // Virtual handlers have no source to read the meta from
      h.handler in nitro.options.virtual
        ? /* js */ `const ${h._importHash}Meta = undefined;`
        : /* js */ `import ${h._importHash}Meta from ${JSON.stringify(h.handler + "?meta")};`
    )
    .join("\n")}
export const handlersMeta = [
  ${handlers
    .map(
      (h) =>
        /* js */ `{ route: ${JSON.stringify(h.route)}, method: ${JSON.stringify(
          h.method?.toLowerCase()
        )},${h.ws ? " ws: true," : ""}${
          isOpenAPIEnabled(h) === false ? " openAPIEnabled: false," : ""
        } meta: ${h._importHash}Meta }`
    )
    .join(",\n")}
  ];
        `.trim();
    },
  };
}

function uniqueBy<T>(arr: T[], key: keyof T): T[] {
  return [...new Map(arr.map((item) => [item[key], item])).values()];
}
