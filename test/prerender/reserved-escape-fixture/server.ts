const links = [
  "/tags/c%23",
  "/tags/c%2523",
  "/files/a%2Fb",
  "/caf%C3%A9",
  "/a%20b",
  "/50%25",
  "/rel%2523x/",
  "/100%25/",
];

export default {
  fetch(req: Request) {
    const { pathname, search } = new URL(req.url);
    const mode = req.headers.has("x-nitro-prerender") ? "prerendered" : "rendered";
    const body =
      pathname === "/"
        ? links.map((link) => `<a href="${link}">link</a>`).join("")
        : `${mode} ${pathname}${search}${pathname.endsWith("/") ? `<a href="child">link</a>` : ""}`;
    return new Response(`<!DOCTYPE html><html><body>${body}</body></html>`, {
      headers: {
        "content-type": "text/html",
        ...(pathname === "/" && { "x-nitro-prerender": "/header%23x, %2Fwrapped%2523x" }),
      },
    });
  },
};
