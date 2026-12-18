export default {
  fetch(req: Request) {
    const { pathname } = new URL(req.url);
    const body =
      pathname === "/"
        ? `<a href="/price/100%">price</a><a href="/about">about</a>`
        : `rendered ${pathname}`;
    return new Response(`<!DOCTYPE html><html><body>${body}</body></html>`, {
      headers: { "content-type": "text/html" },
    });
  },
};
