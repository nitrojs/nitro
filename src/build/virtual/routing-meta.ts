import { defu } from "defu";
import { addRoute, createRouter, findAllRoutes } from "rou3";
import type { Nitro, NormalizedRouteRules } from "nitro/types";

export default function routingMeta(nitro: Nitro) {
  return {
    id: "#nitro/virtual/routing-meta",
    template: () => {
      const handlers = [
        ...Object.values(nitro.routing.routes.routes).flatMap((h) => h.data),
        ...nitro.routing.webSocketRoutes.routes.map((h) => h.data),
      ];
      const routeHandlers = uniqueBy(handlers, "_importHash");

      // `openAPIEnabled` is a data-only route rule, resolved here for each route
      const routeRules = createRouter<NormalizedRouteRules>();
      for (const [route, rules] of Object.entries(nitro.options.routeRules)) {
        addRoute(routeRules, undefined, route, rules);
      }
      const isOpenAPIEnabled = (route: string): boolean | undefined =>
        (
          defu(
            {},
            ...findAllRoutes(routeRules, undefined, route)
              .map((r) => r.data)
              .reverse()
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
          isOpenAPIEnabled(h.route) === false ? " openAPIEnabled: false," : ""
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
