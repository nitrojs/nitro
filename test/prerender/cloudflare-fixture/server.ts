import { DurableObject } from "cloudflare:workers";

export class Room extends DurableObject {}

export default {
  fetch() {
    return new Response(`<!DOCTYPE html><html><body>prerendered</body></html>`, {
      headers: { "content-type": "text/html" },
    });
  },
};
