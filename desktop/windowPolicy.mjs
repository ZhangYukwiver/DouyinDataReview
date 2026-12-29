import path from "node:path";

export function openExternalUrl(value, shell) {
  try {
    const url = new URL(value);
    if (url.username || url.password) return;
    const loopbackHttp = url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
    if (url.protocol === "https:" || loopbackHttp) void shell.openExternal(url.href);
  } catch {
    // Ignore malformed external URLs.
  }
}

export function isSameOriginUrl(value, appUrl) {
  try {
    const url = new URL(value);
    return !url.username && !url.password && url.origin === new URL(appUrl).origin;
  } catch {
    return false;
  }
}

export function isStoryUrl(value, appUrl) {
  if (!isSameOriginUrl(value, appUrl)) return false;
  try {
    const pathname = new URL(value).pathname;
    // Match the static server's decoded Windows paths, including encoded separators.
    const normalizedPath = path.posix.normalize(decodeURIComponent(pathname).replaceAll("\\", "/"));
    return pathname.startsWith("/story/") && normalizedPath.startsWith("/story/");
  } catch {
    return false;
  }
}
