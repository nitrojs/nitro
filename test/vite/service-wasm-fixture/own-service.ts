import service from "./service.ts";

export default {
  async fetch(req: Request) {
    if (new URL(req.url).pathname === "/own-service") {
      const { own } = await import("./own.ts");
      return Response.json(await own());
    }
    return service.fetch();
  },
};
