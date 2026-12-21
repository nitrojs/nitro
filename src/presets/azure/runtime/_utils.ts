import type { Cookie } from "@azure/functions";
import { parse } from "cookie-es";

export function getAzureParsedCookiesFromHeaders(headers: Headers): Cookie[] {
  const setCookieHeader = headers.getSetCookie();
  if (setCookieHeader.length === 0) {
    return [];
  }
  const azureCookies: Cookie[] = [];
  for (const setCookieStr of setCookieHeader) {
    const setCookie = Object.entries(parse(setCookieStr));
    if (setCookie.length === 0) {
      continue;
    }
    const [[key, value], ..._setCookieOptions] = setCookie;
    const setCookieOptions = Object.fromEntries(
      _setCookieOptions.map(([k, v]) => [k.toLowerCase(), v])
    );
    // `parse` drops attributes without a value such as `Secure`, and attribute names
    // are case-insensitive (RFC 6265 5.2)
    const attributeNames = new Set(
      setCookieStr
        .split(";")
        .slice(1)
        .map((attribute) => attribute.split("=", 1)[0]!.trim().toLowerCase())
    );
    const cookieObject: Cookie = {
      name: key,
      value: value || "",
      domain: setCookieOptions.domain,
      path: setCookieOptions.path,
      expires: parseNumberOrDate(setCookieOptions.expires || ""),
      sameSite: setCookieOptions.samesite as "Lax" | "Strict" | "None",
      maxAge: parseNumber(setCookieOptions["max-age"] || ""),
      secure: attributeNames.has("secure") ? true : undefined,
      httpOnly: attributeNames.has("httponly") ? true : undefined,
    };
    azureCookies.push(cookieObject);
  }
  return azureCookies;
}

export function getRequestURL(path: string, headers: Headers): URL {
  const { pathname, search } = new URL(path, "http://localhost");
  // Assigned separately so a path starting with `//` cannot replace the host
  const url = new URL(resolveBaseUrl(headers));
  url.pathname = pathname;
  url.search = search;
  return url;
}

export function resolveBaseUrl(headers: Headers) {
  const forwardedProto = headers.get("x-forwarded-proto");
  const forwardedHost = headers.get("x-forwarded-host");
  const host = forwardedHost || headers.get("host");
  if (host) {
    const candidate = `${forwardedProto || "http"}://${host}`;
    try {
      return new URL(candidate).origin;
    } catch (error) {
      console.warn("[nitro] Invalid Azure SWA forwarded origin", {
        candidate,
        error,
      });
    }
  }
  const originalUrl = headers.get("x-ms-original-url");
  if (originalUrl) {
    try {
      return new URL(originalUrl).origin;
    } catch {
      // ignore invalid original URL
    }
  }
  return "http://localhost";
}

function parseNumberOrDate(expires: string) {
  const expiresAsNumber = parseNumber(expires);
  if (expiresAsNumber !== undefined) {
    return expiresAsNumber;
  }
  // Convert to Date if possible
  const expiresAsDate = new Date(expires);
  if (!Number.isNaN(expiresAsDate.getTime())) {
    return expiresAsDate;
  }
}

function parseNumber(maxAge: string) {
  if (!maxAge) {
    return undefined;
  }
  // Convert to number if possible
  const maxAgeAsNumber = Number(maxAge);
  if (!Number.isNaN(maxAgeAsNumber)) {
    return maxAgeAsNumber;
  }
}
