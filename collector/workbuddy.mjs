import { readdir, readFile, realpath, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const isFile = async (file) => {
  try { return (await stat(file)).isFile(); } catch { return false; }
};

const isDir = async (dir) => {
  try { return (await stat(dir)).isDirectory(); } catch { return false; }
};

const readJson = async (file) => {
  try { return JSON.parse(await readFile(file, "utf8")); } catch { return null; }
};

const readText = async (file) => {
  try { return await readFile(file, "utf8"); } catch { return null; }
};

const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:[.+-][\w.-]+)?$/u;
const validVersion = (value) => (typeof value === "string" && VERSION_PATTERN.test(value.trim()) ? value.trim() : "");

function parseSemver(text) {
  const match = String(text ?? "").match(/(\d+)\.(\d+)\.(\d+)/u);
  return match ? match.slice(1).map(Number) : null;
}

function compareSemverDesc(a, b) {
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return b[index] - a[index];
  }
  return 0;
}

/** 读取环境变量；Windows 下按大小写不敏感回退匹配（如 LocalAppData / PROGRAMFILES）。 */
export function envValue(env, name, platform = process.platform) {
  if (!env || typeof env !== "object") return undefined;
  if (Object.hasOwn(env, name)) return env[name];
  if (platform !== "win32") return undefined;
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() === target) return value;
  }
  return undefined;
}

function expandWinEnv(text, env) {
  return String(text ?? "").replace(/%([^%]+)%/gu, (match, key) => envValue(env, key, "win32") ?? match);
}

/** 返回 WorkBuddy 桌面端可能使用的配置目录列表；显式指定 WORKBUDDY_CONFIG_DIR 时仅使用该目录。 */
export function workbuddyConfigDirs({ platform = process.platform, env = process.env, home = os.homedir() } = {}) {
  const explicit = envValue(env, "WORKBUDDY_CONFIG_DIR", platform);
  if (typeof explicit === "string" && explicit.trim()) return [explicit.trim()];

  const dirs = [path.join(home, ".workbuddy")];
  if (platform === "win32") {
    const roaming = envValue(env, "APPDATA", "win32") || path.join(home, "AppData", "Roaming");
    const local = envValue(env, "LOCALAPPDATA", "win32") || path.join(home, "AppData", "Local");
    dirs.push(
      path.join(roaming, "WorkBuddy"),
      path.join(local, "WorkBuddy"),
      path.join(roaming, "Tencent", "WorkBuddy"),
      path.join(local, "Tencent", "WorkBuddy"),
    );
  } else if (platform === "darwin") {
    dirs.push(path.join(home, "Library", "Application Support", "WorkBuddy"));
  } else {
    const xdgConfig = envValue(env, "XDG_CONFIG_HOME", platform) || path.join(home, ".config");
    dirs.push(path.join(xdgConfig, "WorkBuddy"), path.join(xdgConfig, "workbuddy"));
  }
  return [...new Set(dirs.filter(Boolean))];
}

function extractWindowsUninstallKeys(stdout) {
  const keys = [];
  for (const rawLine of String(stdout ?? "").split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (/^HKEY_[A-Z_]+\\.+\\Uninstall\\.+$/iu.test(line)) keys.push(line);
  }
  return [...new Set(keys)].slice(0, 5);
}

/** 从 Windows reg.exe 输出中提取 WorkBuddy 安装目录或可执行文件路径（支持 Classes/App Paths/Uninstall/MuiCache）。 */
export function extractWindowsRegistryPaths(stdout, env = {}) {
  const results = [];
  for (const rawLine of String(stdout ?? "").split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line) continue;

    // MuiCache 键名格式：C:\path\to\WorkBuddy.exe.FriendlyAppName    REG_SZ    WorkBuddy
    const muiMatch = line.match(/^\s*([A-Za-z]:\\.+?\.exe)(?:\.[^\\\s]+)?\s+REG_/iu);
    if (muiMatch && /workbuddy/iu.test(muiMatch[1])) results.push(muiMatch[1]);

    const regMatch = line.match(/REG_(?:EXPAND_)?SZ\s+(.+)/iu);
    if (!regMatch) continue;
    const expanded = expandWinEnv(regMatch[1].trim(), env);
    if (!expanded) continue;

    // 1) 带引号的 .exe（如 "D:\Apps\WorkBuddy\WorkBuddy.exe" "%1" 或 "D:\Apps\WorkBuddy\WorkBuddy.exe",0）
    const quotedExe = expanded.match(/"([^"]+?\.exe)"/iu)?.[1];
    if (quotedExe) {
      results.push(quotedExe);
      continue;
    }

    // 2) 不带引号的 .exe（如 D:\Apps\WorkBuddy\WorkBuddy.exe --arg 或 D:\Apps\WorkBuddy\Uninstall WorkBuddy.exe /S）
    const unquotedExe = expanded.match(/^([A-Za-z]:[\\/].+?\.exe|[^"\s].+?\.exe)(?=$|[\s,"'])/iu)?.[1];
    if (unquotedExe) {
      results.push(unquotedExe);
      continue;
    }

    // 3) InstallLocation 这类纯目录绝对路径
    const unquoted = expanded.replace(/^"+|"+$/gu, "").trim();
    if (/^[A-Za-z]:[\\/]/u.test(unquoted)) results.push(unquoted);
  }
  return [...new Set(results)];
}

async function normalizeRoot(candidate, platform) {
  let root;
  try {
    root = await realpath(candidate);
    if ((await stat(root)).isFile()) {
      if (platform === "darwin") {
        const marker = `.app${path.sep}`;
        const index = root.toLowerCase().lastIndexOf(marker);
        if (index >= 0) return root.slice(0, index + 4);
      }
      const base = path.basename(root);
      const parent = path.dirname(root);
      if (/^(?:codebuddy|workbuddy)(?:\.[cm]?js)?$/iu.test(base) && path.basename(parent).toLowerCase() === "bin") {
        let current = parent;
        for (let depth = 0; depth < 8; depth += 1) {
          const next = path.dirname(current);
          if (next === current) break;
          current = next;
          const resDir = platform === "darwin" ? path.join(current, "Contents", "Resources") : path.join(current, "resources");
          if (await isDir(resDir)) return current;
        }
        return parent;
      }
      return parent;
    }
    return root;
  } catch {
    return null;
  }
}

async function candidateDirs(root, platform) {
  const dirs = [root];
  if (platform !== "win32") return dirs;
  let entries = [];
  try { entries = await readdir(root, { withFileTypes: true }); } catch { return dirs; }
  const squirrel = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => ({ name: entry.name, semver: parseSemver(entry.name.match(/^app-(\d+\.\d+\.\d+)/iu)?.[1]) }))
    .filter((item) => item.semver !== null)
    .sort((a, b) => compareSemverDesc(a.semver, b.semver))
    .map((item) => path.join(root, item.name));
  return [...dirs, ...squirrel];
}

async function findExecutable(dir, platform) {
  const candidates = platform === "darwin"
    ? [path.join(dir, "Contents", "MacOS", "WorkBuddy"), path.join(dir, "Contents", "MacOS", "workbuddy")]
    : platform === "win32"
      ? [path.join(dir, "WorkBuddy.exe")]
      : [path.join(dir, "workbuddy"), path.join(dir, "WorkBuddy")];
  for (const file of candidates) {
    if (await isFile(file)) return file;
  }
  return null;
}

async function isRejectedProduct(resources) {
  for (const productFile of [
    path.join(resources, "app.asar.unpacked", "cli", "product.json"),
    path.join(resources, "cli", "product.json"),
    path.join(resources, "product.json"),
    path.join(resources, "app", "product.json"),
  ]) {
    const data = await readJson(productFile);
    if (typeof data?.productName === "string" && data.productName.trim() && data.productName !== "WorkBuddy") return true;
  }
  return false;
}

async function findBundledCli(resources) {
  for (const cliDir of [path.join(resources, "app.asar.unpacked", "cli"), path.join(resources, "cli")]) {
    let entry = null;
    for (const rel of [
      ["bin", "codebuddy"],
      ["bin", "codebuddy.mjs"],
      ["bin", "codebuddy.js"],
      ["bin", "codebuddy.cjs"],
      ["bin", "workbuddy"],
    ]) {
      const candidate = path.join(cliDir, ...rel);
      if (await isFile(candidate)) { entry = candidate; break; }
    }
    if (!entry) continue;

    const lite = await isFile(path.join(cliDir, "dist", "codebuddy-lite-wb.mjs"))
      || await isFile(path.join(cliDir, "dist", "codebuddy-lite-wb.js"));
    const hasOtherBundle = await isFile(path.join(cliDir, "dist", "codebuddy-headless.js"))
      || await isFile(path.join(cliDir, "dist", "codebuddy.js"));
    if (!lite && !hasOtherBundle) continue;

    const productPath = path.join(cliDir, "product.json");
    const product = await isFile(productPath) ? productPath : null;
    return { dir: cliDir, entry, product, lite };
  }
  return null;
}

async function inspectInstallDir(dir, { platform, env, home }) {
  const executable = await findExecutable(dir, platform);
  if (!executable) return { rejected: false, spec: null };

  const resources = platform === "darwin" ? path.join(dir, "Contents", "Resources") : path.join(dir, "resources");
  if (await isRejectedProduct(resources)) return { rejected: true, spec: null };

  const bundledCli = await findBundledCli(resources);
  const manifest = await readJson(path.join(resources, "install-manifest.json"));
  const hasAsar = await isFile(path.join(resources, "app.asar"));
  const appPkg = await readJson(path.join(resources, "app", "package.json"));
  const infoPlist = platform === "darwin" ? await readText(path.join(dir, "Contents", "Info.plist")) : null;

  const looksLikeWorkbuddy = Boolean(
    bundledCli
    || manifest
    || hasAsar
    || appPkg
    || (infoPlist && /workbuddy/iu.test(infoPlist)),
  );
  if (!looksLikeWorkbuddy) return { rejected: false, spec: null };

  const cliPkg = bundledCli ? await readJson(path.join(bundledCli.dir, "package.json")) : null;
  const plistVersion = infoPlist?.match(/<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/u)?.[1];
  const squirrelVersion = path.basename(dir).match(/^app-(\d+\.\d+\.\d+(?:[.+-][\w.-]+)?)$/iu)?.[1];
  const version = validVersion(manifest?.appVersion)
    || validVersion(manifest?.version)
    || validVersion(appPkg?.version)
    || validVersion(plistVersion)
    || validVersion(squirrelVersion)
    || validVersion(cliPkg?.version);

  const configDirs = workbuddyConfigDirs({ platform, env, home });
  const configDir = configDirs[0];
  const workbuddy = { configDir, configDirs, desktopPath: executable };

  if (bundledCli) {
    return {
      rejected: false,
      spec: {
        command: executable,
        prefix: [bundledCli.entry],
        path: bundledCli.entry,
        appVersion: version || null,
        workbuddy,
        env: {
          ELECTRON_RUN_AS_NODE: "1",
          CODEBUDDY_FORCE_HEADLESS_BUNDLE: "1",
          ...(bundledCli.lite ? { CODEBUDDY_FORCE_LITE_WB_BUNDLE: "1" } : {}),
          CODEBUDDY_CONFIG_DIR: configDir,
          WORKBUDDY_CONFIG_DIR: configDir,
          ...(bundledCli.product ? { ACC_PRODUCT_CONFIG_PATH: bundledCli.product } : {}),
          CODEBUDDY_HOST: "workbuddy-desktop",
          CLIENT_INFO_PLATFORM: "WorkBuddy",
          CLIENT_INFO_IDE_TYPE: "WorkBuddy",
          CLIENT_INFO_PRODUCT_NAME: "WorkBuddy",
          CLIENT_INFO_PLUGIN_NAME: "workbuddy-desktop",
          ...(version ? { CLIENT_INFO_PRODUCT_VERSION: version, CLIENT_INFO_PLUGIN_VERSION: version } : {}),
        },
      },
    };
  }

  return {
    rejected: false,
    spec: {
      command: null,
      prefix: [],
      path: executable,
      appVersion: version || null,
      workbuddy,
      env: {},
    },
  };
}

function extractLinuxDesktopExecs(content) {
  const execs = [];
  for (const match of String(content ?? "").matchAll(/^\s*Exec\s*=\s*(.+)$/gmu)) {
    const raw = match[1].trim().replace(/\s+%[fFuUdDnNickvm]/gu, "").trim();
    if (!raw) continue;
    const quoted = raw.match(/^"([^"]+)"/u)?.[1];
    if (quoted) { execs.push(quoted); continue; }
    const unquoted = raw.match(/^((?:\\ |[^\s])+)/u)?.[1]?.replace(/\\ /gu, " ");
    if (unquoted) execs.push(unquoted);
  }
  return execs;
}

/** 找 WorkBuddy 桌面端安装与可选内置 CLI，避免把另行安装的 CodeBuddy 当成同一个账号。 */
export async function findWorkbuddyCli({ platform = process.platform, env = process.env, home = os.homedir(), run } = {}) {
  const local = envValue(env, "LOCALAPPDATA", platform) || path.join(home, "AppData", "Local");
  const roaming = envValue(env, "APPDATA", platform) || path.join(home, "AppData", "Roaming");
  const pathVar = envValue(env, "PATH", platform) ?? "";
  const listed = pathVar.split(platform === "win32" ? ";" : ":").filter(Boolean);

  const pathCandidates = listed.flatMap((dir) => (
    platform === "win32"
      ? [path.join(dir, "WorkBuddy.exe")]
      : [path.join(dir, "workbuddy"), path.join(dir, "WorkBuddy")]
  ));

  const programRoots = platform === "win32"
    ? [envValue(env, "ProgramFiles", "win32"), envValue(env, "ProgramFiles(x86)", "win32"), envValue(env, "ProgramW6432", "win32")].filter(Boolean)
    : [];

  const roots = [
    envValue(env, "DY2_WORKBUDDY_PATH", platform),
    ...pathCandidates,
    ...(platform === "darwin" ? [
      "/Applications/WorkBuddy.app",
      path.join(home, "Applications", "WorkBuddy.app"),
      "/Applications/Tencent/WorkBuddy.app",
      path.join(home, "Applications", "Tencent", "WorkBuddy.app"),
    ] : []),
    ...(platform === "win32" ? [
      path.join(local, "Programs", "WorkBuddy"),
      path.join(local, "Programs", "Tencent", "WorkBuddy"),
      path.join(local, "WorkBuddy"),
      path.join(local, "Tencent", "WorkBuddy"),
      path.join(roaming, "WorkBuddy"),
      path.join(roaming, "Tencent", "WorkBuddy"),
      ...programRoots.flatMap((dir) => [path.join(dir, "WorkBuddy"), path.join(dir, "Tencent", "WorkBuddy")]),
    ] : []),
    ...(platform !== "win32" && platform !== "darwin" ? [
      "/opt/WorkBuddy",
      "/opt/workbuddy",
      "/usr/lib/workbuddy",
      "/usr/share/workbuddy",
      "/usr/local/lib/workbuddy",
      path.join(home, ".local", "share", "WorkBuddy"),
      path.join(home, ".local", "opt", "WorkBuddy"),
      path.join(home, ".local", "opt", "workbuddy"),
    ] : []),
  ].filter(Boolean);

  const resolveCandidate = async (candidate) => {
    const root = await normalizeRoot(candidate, platform);
    if (!root) return null;
    for (const dir of await candidateDirs(root, platform)) {
      const outcome = await inspectInstallDir(dir, { platform, env, home });
      if (outcome.rejected) return null;
      if (outcome.spec) return outcome.spec;
    }
    return null;
  };

  for (const root of new Set(roots)) {
    const found = await resolveCandidate(root);
    if (found) return found;
  }

  // Windows 注册表兜底：只在静态路径未命中时查询，不扫描磁盘。
  if (platform === "win32" && run) {
    const regExe = path.win32.join(envValue(env, "SystemRoot", "win32") || "C:\\Windows", "System32", "reg.exe");
    const queryReg = async (args) => {
      try {
        const result = await run(regExe, args, { env, timeoutMs: 3_000 });
        if (result?.error?.code === "ENOENT") return await run("reg.exe", args, { env, timeoutMs: 3_000 });
        return result;
      } catch {
        return null;
      }
    };

    const exactKeys = [
      "HKCU\\Software\\Classes\\workbuddy\\shell\\open\\command",
      "HKLM\\Software\\Classes\\workbuddy\\shell\\open\\command",
      "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\WorkBuddy.exe",
      "HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\WorkBuddy.exe",
    ];
    const exactReplies = await Promise.all(exactKeys.map((key) => queryReg(["query", key, "/ve"])));
    const exactCandidates = new Set(
      exactReplies.flatMap((reply) => (reply?.code === 0 ? extractWindowsRegistryPaths(reply.stdout, env) : [])),
    );
    for (const candidate of exactCandidates) {
      const found = await resolveCandidate(candidate);
      if (found) return found;
    }

    const searchQueries = [
      ["query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall", "/s", "/f", "WorkBuddy"],
      ["query", "HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall", "/s", "/f", "WorkBuddy"],
      ["query", "HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall", "/s", "/f", "WorkBuddy"],
      ["query", "HKCU\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\Shell\\MuiCache", "/f", "WorkBuddy"],
    ];
    const searchReplies = await Promise.all(searchQueries.map((args) => queryReg(args)));
    const searchCandidates = new Set(
      searchReplies.flatMap((reply) => (reply?.code === 0 ? extractWindowsRegistryPaths(reply.stdout, env) : [])),
    );
    for (const candidate of searchCandidates) {
      const found = await resolveCandidate(candidate);
      if (found) return found;
    }

    const uninstallSubKeys = [...new Set(
      searchReplies.slice(0, 3).flatMap((reply) => (reply?.code === 0 ? extractWindowsUninstallKeys(reply.stdout) : [])),
    )].slice(0, 5);
    if (uninstallSubKeys.length) {
      const subReplies = await Promise.all(uninstallSubKeys.map((subKey) => queryReg(["query", subKey])));
      const subCandidates = new Set(
        subReplies.flatMap((reply) => (reply?.code === 0 ? extractWindowsRegistryPaths(reply.stdout, env) : [])),
      );
      for (const candidate of subCandidates) {
        const found = await resolveCandidate(candidate);
        if (found) return found;
      }
    }
  }

  // macOS Spotlight 兜底
  if (platform === "darwin" && run) {
    try {
      const reply = await run("/usr/bin/mdfind", ['kMDItemFSName == "WorkBuddy.app"'], { env, timeoutMs: 3_000 });
      if (reply?.code === 0 && typeof reply.stdout === "string") {
        for (const line of reply.stdout.split(/\r?\n/u).map((item) => item.trim()).filter(Boolean)) {
          const found = await resolveCandidate(line);
          if (found) return found;
        }
      }
    } catch { /* 忽略 mdfind 不可用 */ }
  }

  // Linux .desktop 入口兜底
  if (platform !== "win32" && platform !== "darwin") {
    for (const appDir of [path.join(home, ".local", "share", "applications"), "/usr/share/applications"]) {
      let names = [];
      try { names = await readdir(appDir); } catch { continue; }
      for (const name of names) {
        if (!/workbuddy/iu.test(name) || !name.endsWith(".desktop")) continue;
        const text = await readText(path.join(appDir, name));
        if (!text) continue;
        for (const candidate of extractLinuxDesktopExecs(text)) {
          const found = await resolveCandidate(candidate);
          if (found) return found;
        }
      }
    }
  }

  return null;
}

export const WORKBUDDY_REQUIRED_FLAGS = ["--input-format", "--output-format", "--include-partial-messages", "--tools",
  "--setting-sources", "--strict-mcp-config", "--permission-mode", "--system-prompt-file", "--no-session-persistence", "--max-turns"];

/** 和桌面端同一份登录存储；不读取、复制或解密其令牌。 */
export function workbuddyEnv() {
  return {
    DISABLE_AUTOUPDATER: "1", DISABLE_TELEMETRY: "1", CODEBUDDY_SKIP_GIT_BASH_CHECK: "1",
    CODEBUDDY_CODE_DISABLE_AUTO_MEMORY: "1", CODEBUDDY_DISABLE_AUTO_MEMORY: "1",
    CODEBUDDY_MEMORY_RELEVANCE_DISABLED: "1", CODEBUDDY_MEMORY_EXTRACTION_DISABLED: "1",
    CODEBUDDY_DISABLE_SYSTEM_REMINDER_MD: "1", CODEBUDDY_CODE_DISABLE_BACKGROUND_TASKS: "1",
    CODEBUDDY_DISABLE_PRODUCT_CACHE: "1", CODEBUDDY_DISABLE_CRON: "1", CODEBUDDY_DISABLE_PLUGIN_INSTALLS: "1",
    CODEBUDDY_GIT_REPO_SCAN_DISABLED: "1", CODEBUDDY_DISABLE_IDE: "1",
  };
}
