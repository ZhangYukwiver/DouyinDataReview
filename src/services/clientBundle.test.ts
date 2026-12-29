import { afterEach, expect, it, vi } from "vitest";
import { cloudWorkbenchUrl } from "./clientBundle";

afterEach(() => vi.unstubAllEnvs());

it("uses the public workbench when the build setting is absent or blank", () => {
  for (const value of [undefined, "", "   "]) {
    vi.stubEnv("EXPO_PUBLIC_CLOUD_WORKBENCH_URL", value);
    expect(cloudWorkbenchUrl()).toBe("https://ddddouyyyyyin.site/");
  }
});

it("uses a configured HTTPS workbench", () => {
  vi.stubEnv("EXPO_PUBLIC_CLOUD_WORKBENCH_URL", " https://workbench.example.test/custom ");
  expect(cloudWorkbenchUrl()).toBe("https://workbench.example.test/custom");
});

it("allows HTTP on the three loopback hosts, including a development port and path", () => {
  for (const host of ["127.0.0.1", "localhost", "[::1]"]) {
    const url = `http://${host}:8080/custom`;
    expect(cloudWorkbenchUrl(url)).toBe(url);
  }
});

it("rejects public HTTP, lookalike hosts, credentials, malformed URLs and other protocols", () => {
  for (const url of ["http://workbench.example.test/", "http://localhost.example.test/", "http://127.0.0.1.example.test/",
    "http://127.0.0.2/", "http://localhost./", "http://[::ffff:127.0.0.1]/", "http://localhost@workbench.example.test/",
    "http://user@localhost/", "https://user:synthetic@workbench.example.test/", "https://", "file:///tmp/example", "ftp://localhost/"]) {
    expect(cloudWorkbenchUrl(url), url).toBeNull();
  }
});
