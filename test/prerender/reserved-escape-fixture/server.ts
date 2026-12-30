const links = [
  "/tags/c%23",
  "/files/a%2Fb",
  "/caf%C3%A9",
  "/a%20b",
  "/50%25",
  "/raw%2523x",
  "/rel%2523x/",
  "/100%25/",
];

export default {
  fetch(req: Request) {
    const { pathname, search } = new URL(req.url);
    const body =
      pathname === "/"
        ? links.map((link) => `<a href="${link}">link</a>`).join("")
        : `rendered ${pathname}${search}${pathname.endsWith("/") ? `<a href="child">link</a>` : ""}`;
    return new Response(`<!DOCTYPE html><html><body>${body}</body></html>`, {
      headers: { "content-type": "text/html" },
    });
  },
};
