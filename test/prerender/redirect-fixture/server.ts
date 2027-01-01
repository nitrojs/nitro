const redirects: Record<string, { status: number; location: string }> = {
  "/redirect": { status: 302, location: "/target" },
  "/nested/deep/redirect": { status: 301, location: "../target/" },
  "/redirect/external": { status: 302, location: "https://example.com/target" },
  "/redirect/loop-a": { status: 302, location: "/redirect/loop-b" },
  "/redirect/loop-b": { status: 308, location: "/redirect/loop-a" },
  "/redirect/dot-ignore": { status: 302, location: "/a/../admin" },
  "/redirect/encoded-dot-ignore": { status: 302, location: "/x/%2E%2E/admin" },
  "/redirect/dot-rule": { status: 302, location: "/x/../blocked" },
  "/redirect/triple-slash": { status: 302, location: "///external.example/admin" },
};

const secretPages: Record<string, string> = {
  "/admin": "SECRET_ADMIN_SSR",
  "/blocked": "SECRET_BLOCKED_SSR",
  "/external.example/admin": "SECRET_EXTERNAL_SSR",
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
    const secret = secretPages[pathname];
    if (secret) {
      return new Response(`<!DOCTYPE html><html><body>${secret}</body></html>`, {
        headers: { "content-type": "text/html" },
      });
    }
    return new Response(`<!DOCTYPE html><html><body>rendered ${pathname}</body></html>`, {
      headers: { "content-type": "text/html" },
    });
  },
};
