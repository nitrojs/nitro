import { threadId } from "node:worker_threads";

export default {
  fetch(req: Request) {
    const { pathname } = new URL(req.url);
    return new Response(`<!DOCTYPE html><html><body>${pathname} ${threadId}</body></html>`, {
      headers: { "content-type": "text/html" },
    });
  },
};
