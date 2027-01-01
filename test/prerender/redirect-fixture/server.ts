const redirects: Record<string, { status: number; location: string }> = {
  "/redirect": { status: 302, location: "/target" },
  "/nested/deep/redirect": { status: 301, location: "../target/" },
  "/redirect/external": { status: 302, location: "https://example.com/target" },
  "/redirect/loop-a": { status: 302, location: "/redirect/loop-b" },
  "/redirect/loop-b": { status: 308, location: "/redirect/loop-a" },
};

export default {
  fetch(req: Request) {
    const { pathname } = new URL(req.url);
    const redirect = redirects[pathname];
    if (redirect) {
      return new Response(`<!DOCTYPE html><html><body>redirect ${pathname}</body></html>`, {
        status: redirect.status,
        headers: { "content-type": "text/html", location: redirect.location },
      });
    }
    return new Response(`<!DOCTYPE html><html><body>rendered ${pathname}</body></html>`, {
      headers: { "content-type": "text/html" },
    });
  },
};
