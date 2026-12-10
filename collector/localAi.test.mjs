import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import { openMcp } from "./assistant/mcp.mjs";
import { claudeArgs, claudeUserSettings, cliEnv, cliFailure, codexArgs, codexAuthStore, createLocalAi, findCli, loginShellEnv, parseLocalConfig, runFile, withoutHostVars } from "./localAi.mjs";
import { extractWindowsRegistryPaths } from "./workbuddy.mjs";

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures/local-ai/fake-cli.mjs");
const ECHO = [{ type: "function", function: { name: "echo", description: "回声", parameters: { type: "object", properties: { text: { type: "string" } } } } }];

const cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function temporaryDirectory(prefix) {
  const directory = await mkdtemp(path.join(tmpdir(), prefix));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

/** 用假 CLI 起一个 localAi：plan 是剧本，records() 读每次运行的记录。 */
async function fakeAi(plan) {
  const directory = await temporaryDirectory("local-ai-");
  const planFile = path.join(directory, "plan.json");
  const recordFile = path.join(directory, "record.jsonl");
  await writeFile(planFile, JSON.stringify(plan));
  const ai = createLocalAi({
    dataDirectory: directory,
    resolve: async (id) => (plan.missing?.includes(id) ? null : { command: process.execPath, prefix: [FAKE, id], env: {}, path: FAKE }),
    shellEnv: async () => ({ ...withoutHostVars(process.env), FAKE_PLAN: planFile, FAKE_RECORD: recordFile, CLAUDE_CODE_OAUTH_TOKEN: "user-token", ...plan.env }),
    proxy: async () => null,
  });
  cleanups.push(() => ai.close());
  const records = async () => (await readFile(recordFile, "utf8").catch(() => "")).trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
  return { ai, records, directory, setPlan: (next) => writeFile(planFile, JSON.stringify(next)) };
}

/** 不关心工具时跑一轮：开一个只有 echo 的 MCP。 */
async function talk(ai, id, options = {}) {
  const mcp = await openMcp({ tools: ECHO, call: async () => ({ ok: true }) });
  cleanups.push(() => mcp.close());
  const said = [];
  await ai.converse(id, { systemPrompt: "s", prompt: "p", mcp: { url: mcp.url, secret: mcp.secret }, onText: (text) => said.push(text), ...options });
  return said.join("\n\n");
}

const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};

describe("finding the CLI", () => {
  it.skipIf(process.platform === "win32")("swaps the npm wrapper of codex for its native program", async () => {
    const root = await temporaryDirectory("find-cli-");
    const pkg = path.join(root, "lib", "node_modules", "@openai", "codex");
    const native = path.join(pkg, "node_modules", "@openai", "codex-darwin-arm64", "vendor", "aarch64-apple-darwin", "bin", "codex");
    await mkdir(path.join(pkg, "bin"), { recursive: true });
    await mkdir(path.dirname(native), { recursive: true });
    await writeFile(path.join(pkg, "bin", "codex.js"), "#!/usr/bin/env node\n");
    await writeFile(native, "binary");
    await mkdir(path.join(root, "bin"));
    await symlink(path.join(pkg, "bin", "codex.js"), path.join(root, "bin", "codex"));
    const found = await findCli("codex", { platform: "darwin", arch: "arm64", env: { PATH: path.join(root, "bin") }, home: root });
    expect(found).toMatchObject({ command: await realpath(native), prefix: [] });
  });

  it("runs a script with the app's own Node when there is no native program, and never starts a .cmd on Windows", async () => {
    const root = await temporaryDirectory("find-cli-");
    const npm = path.join(root, "npm");
    const script = path.join(npm, "node_modules", "@openai", "codex", "bin", "codex.js");
    await mkdir(path.dirname(script), { recursive: true });
    await writeFile(script, "#!/usr/bin/env node\n");
    await writeFile(path.join(npm, "codex.cmd"), "@echo off\n");
    const found = await findCli("codex", { platform: "win32", arch: "x64", env: { Path: npm, LOCALAPPDATA: root, APPDATA: root }, home: root });
    expect(found.command).toBe(process.execPath);
    expect(found.prefix[0]).toMatch(/codex\.js$/u);
    expect(found.env).toEqual({ ELECTRON_RUN_AS_NODE: "1" });
    expect(await findCli("claude", { platform: "win32", arch: "x64", env: { Path: npm, LOCALAPPDATA: root, APPDATA: root }, home: root })).toBeNull();
  });

  async function installWorkbuddy(root, platform = "win32", productName = "WorkBuddy") {
    const resources = platform === "darwin" ? path.join(root, "Contents", "Resources") : path.join(root, "resources");
    const cli = path.join(resources, "app.asar.unpacked", "cli");
    await mkdir(path.join(cli, "bin"), { recursive: true });
    await mkdir(path.join(cli, "dist"));
    const entry = path.join(cli, "bin", "codebuddy");
    await writeFile(entry, "#!/usr/bin/env node\n");
    await writeFile(path.join(cli, "dist", "codebuddy-lite-wb.mjs"), "// bundled CLI");
    await writeFile(path.join(cli, "product.json"), JSON.stringify({ productName }));
    const command = platform === "darwin" ? path.join(root, "Contents", "MacOS", "WorkBuddy") : path.join(root, "WorkBuddy.exe");
    await mkdir(path.dirname(command), { recursive: true });
    await writeFile(command, "binary");
    // macOS 的临时目录可经 /var 指向 /private/var；发现器会解析真实安装路径。
    return { command: await realpath(command), entry: await realpath(entry), product: await realpath(path.join(cli, "product.json")) };
  }

  it("finds the bundled WorkBuddy CLI on Windows and runs it with WorkBuddy's own runtime", async () => {
    const home = await temporaryDirectory("find-workbuddy-");
    const local = path.join(home, "Local AppData");
    const { command, entry, product } = await installWorkbuddy(path.join(local, "Programs", "WorkBuddy"));
    const found = await findCli("workbuddy", { platform: "win32", env: { LOCALAPPDATA: local }, home });
    expect(found).toMatchObject({ command, path: entry, prefix: [entry], env: {
      ELECTRON_RUN_AS_NODE: "1", CODEBUDDY_FORCE_LITE_WB_BUNDLE: "1", ACC_PRODUCT_CONFIG_PATH: product,
      CODEBUDDY_CONFIG_DIR: path.join(home, ".workbuddy"), WORKBUDDY_CONFIG_DIR: path.join(home, ".workbuddy"),
    } });
  });

  it("finds a Mac WorkBuddy app from its CLI path, including installations with spaces", async () => {
    const home = await temporaryDirectory("find-workbuddy-");
    const { command, entry } = await installWorkbuddy(path.join(home, "My Apps", "WorkBuddy.app"), "darwin");
    const found = await findCli("workbuddy", { platform: "darwin", env: { DY2_WORKBUDDY_PATH: entry, WORKBUDDY_CONFIG_DIR: path.join(home, "my-config") }, home });
    expect(found).toMatchObject({ command, prefix: [entry], env: { WORKBUDDY_CONFIG_DIR: path.join(home, "my-config") } });
  });

  it("uses the Windows registered WorkBuddy path and rejects a separate CodeBuddy installation", async () => {
    const home = await temporaryDirectory("find-workbuddy-");
    const custom = path.join(home, "Custom Apps", "WorkBuddy");
    const { command, entry } = await installWorkbuddy(custom);
    const options = { platform: "win32", env: { DY2_WORKBUDDY_PATH: custom }, home, run: async () => ({ code: 1, stdout: "", stderr: "" }) };
    const registered = await findCli("workbuddy", { ...options, env: {}, run: async (_, args) => ({ code: 0, stdout: `default REG_SZ "${command}" "%1"`, stderr: "" }) });
    expect(registered?.path).toBe(entry);
    await writeFile(path.join(custom, "resources", "app.asar.unpacked", "cli", "product.json"), JSON.stringify({ productName: "CodeBuddy" }));
    expect(await findCli("workbuddy", options)).toBeNull();
  });

  it("finds modern WorkBuddy desktop installations without bundled CLI and still rejects CodeBuddy", async () => {
    const home = await temporaryDirectory("find-modern-wb-");
    const root = path.join(home, "Custom", "WorkBuddy");
    await mkdir(path.join(root, "resources"), { recursive: true });
    const exe = path.join(root, "WorkBuddy.exe");
    await writeFile(exe, "binary");
    await writeFile(path.join(root, "resources", "app.asar"), "asar");
    await writeFile(path.join(root, "resources", "install-manifest.json"), JSON.stringify({ appVersion: "5.12.3" }));
    const found = await findCli("workbuddy", { platform: "win32", env: { DY2_WORKBUDDY_PATH: root }, home, run: null });
    expect(found).toMatchObject({
      command: null,
      prefix: [],
      path: await realpath(exe),
      appVersion: "5.12.3",
      workbuddy: { configDir: path.join(home, ".workbuddy") },
      env: {},
    });
    await writeFile(path.join(root, "resources", "product.json"), JSON.stringify({ productName: "CodeBuddy" }));
    expect(await findCli("workbuddy", { platform: "win32", env: { DY2_WORKBUDDY_PATH: root }, home, run: null })).toBeNull();
  });

  it("handles Windows Squirrel layout, mixed-case env vars, and Tencent sub-folders", async () => {
    const home = await temporaryDirectory("find-squirrel-wb-");
    const local = path.join(home, "LocalApp");
    const squirrelRoot = path.join(local, "WorkBuddy");
    for (const version of ["5.10.0", "5.12.3"]) {
      const appDir = path.join(squirrelRoot, `app-${version}`);
      await mkdir(path.join(appDir, "resources"), { recursive: true });
      await writeFile(path.join(appDir, "WorkBuddy.exe"), "binary");
      await writeFile(path.join(appDir, "resources", "app.asar"), "asar");
    }
    const foundSquirrel = await findCli("workbuddy", { platform: "win32", env: { LocalAppData: local }, home, run: null });
    expect(foundSquirrel).toMatchObject({
      path: await realpath(path.join(squirrelRoot, "app-5.12.3", "WorkBuddy.exe")),
      appVersion: "5.12.3",
    });

    const progHome = await temporaryDirectory("find-tencent-wb-");
    const progFiles = path.join(progHome, "ProgramFiles");
    const tencentDir = path.join(progFiles, "Tencent", "WorkBuddy");
    await mkdir(path.join(tencentDir, "resources", "app"), { recursive: true });
    await writeFile(path.join(tencentDir, "WorkBuddy.exe"), "binary");
    await writeFile(path.join(tencentDir, "resources", "app.asar"), "asar");
    await writeFile(path.join(tencentDir, "resources", "app", "package.json"), JSON.stringify({ version: "5.12.4" }));
    const foundTencent = await findCli("workbuddy", { platform: "win32", env: { PROGRAMFILES: progFiles }, home: progHome, run: null });
    expect(foundTencent).toMatchObject({
      path: await realpath(path.join(tencentDir, "WorkBuddy.exe")),
      appVersion: "5.12.4",
    });
  });

  it("extracts Windows Uninstall and MuiCache registry entries with case-insensitive env expansion", async () => {
    const env = { LocalAppData: "C:\\Users\\Demo\\AppData\\Local" };
    const sample = [
      '    DisplayIcon    REG_SZ    "D:\\Apps\\WorkBuddy\\WorkBuddy.exe",0',
      "    InstallLocation    REG_EXPAND_SZ    %LOCALAPPDATA%\\Programs\\WorkBuddy",
      "    UninstallString    REG_SZ    D:\\Portable\\WorkBuddy\\Uninstall WorkBuddy.exe /S",
      "    D:\\Green\\WorkBuddy\\WorkBuddy.exe.FriendlyAppName    REG_SZ    WorkBuddy",
    ].join("\r\n");
    expect(extractWindowsRegistryPaths(sample, env)).toEqual([
      "D:\\Apps\\WorkBuddy\\WorkBuddy.exe",
      "C:\\Users\\Demo\\AppData\\Local\\Programs\\WorkBuddy",
      "D:\\Portable\\WorkBuddy\\Uninstall WorkBuddy.exe",
      "D:\\Green\\WorkBuddy\\WorkBuddy.exe",
    ]);

    const home = await temporaryDirectory("find-reg-wb-");
    const custom = path.join(home, "Portable", "WorkBuddy");
    await mkdir(path.join(custom, "resources"), { recursive: true });
    const exe = path.join(custom, "WorkBuddy.exe");
    await writeFile(exe, "binary");
    await writeFile(path.join(custom, "resources", "app.asar"), "asar");

    const seenCommands = [];
    const foundUninstall = await findCli("workbuddy", {
      platform: "win32",
      env: { SystemRoot: "C:\\Windows" },
      home,
      run: async (command, args) => {
        seenCommands.push(command);
        if (command.includes("\\System32\\reg.exe")) return { code: null, stdout: "", stderr: "", error: { code: "ENOENT" } };
        if (args.includes("HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall")) {
          return { code: 0, stdout: `    DisplayIcon    REG_SZ    "${exe}",0\r\n`, stderr: "" };
        }
        return { code: 1, stdout: "", stderr: "" };
      },
    });
    expect(seenCommands).toContain("C:\\Windows\\System32\\reg.exe");
    expect(seenCommands).toContain("reg.exe");
    expect(foundUninstall?.path).toBe(await realpath(exe));

    const seenQueries = [];
    const foundMui = await findCli("workbuddy", {
      platform: "win32",
      env: {},
      home,
      run: async (_, args) => {
        seenQueries.push(args);
        if (args.at(-2) === "/f" && args[1].endsWith("MuiCache")) {
          return { code: 0, stdout: `    ${exe}.FriendlyAppName    REG_SZ    WorkBuddy\r\n`, stderr: "" };
        }
        return { code: 1, stdout: "", stderr: "" };
      },
    });
    expect(seenQueries.some((args) => args[1]?.endsWith("MuiCache") && args.includes("WorkBuddy"))).toBe(true);
    if (process.platform === "win32") expect(foundMui?.path).toBe(await realpath(exe));

    const slotDir = path.join(home, "CustomSlot");
    await mkdir(path.join(slotDir, "resources"), { recursive: true });
    const slotExe = path.join(slotDir, "WorkBuddy.exe");
    await writeFile(slotExe, "binary");
    await writeFile(path.join(slotDir, "resources", "app.asar"), "asar");
    const subKey = "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{WorkBuddy-GUID}";
    const foundBySubKey = await findCli("workbuddy", {
      platform: "win32",
      env: {},
      home,
      run: async (_, args) => {
        if (args.includes("HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall") && args.includes("/f")) {
          return { code: 0, stdout: `${subKey}\r\n    DisplayName    REG_SZ    WorkBuddy\r\n`, stderr: "" };
        }
        if (args[0] === "query" && args[1] === subKey && args.length === 2) {
          return { code: 0, stdout: `${subKey}\r\n    DisplayIcon    REG_SZ    "${slotExe}",0\r\n`, stderr: "" };
        }
        return { code: 1, stdout: "", stderr: "" };
      },
    });
    expect(foundBySubKey?.path).toBe(await realpath(slotExe));
  });

  it("finds WorkBuddy without bundled CLI on macOS (Info.plist + app.asar) via mdfind, and on Linux via .desktop", async () => {
    const macHome = await temporaryDirectory("find-mac-modern-wb-");
    const appDir = path.join(macHome, "Somewhere", "WorkBuddy.app");
    await mkdir(path.join(appDir, "Contents", "MacOS"), { recursive: true });
    await mkdir(path.join(appDir, "Contents", "Resources"), { recursive: true });
    const macBin = path.join(appDir, "Contents", "MacOS", "WorkBuddy");
    await writeFile(macBin, "binary");
    await writeFile(path.join(appDir, "Contents", "Resources", "app.asar"), "asar");
    await writeFile(
      path.join(appDir, "Contents", "Info.plist"),
      "<plist><dict><key>CFBundleName</key><string>WorkBuddy</string><key>CFBundleShortVersionString</key><string>5.12.3</string></dict></plist>",
    );
    const macFound = await findCli("workbuddy", {
      platform: "darwin",
      env: {},
      home: macHome,
      run: async (command) => (command === "/usr/bin/mdfind" ? { code: 0, stdout: `${appDir}\n`, stderr: "" } : { code: 1, stdout: "", stderr: "" }),
    });
    expect(macFound).toMatchObject({ command: null, path: await realpath(macBin), appVersion: "5.12.3" });

    const linuxHome = await temporaryDirectory("find-linux-wb-");
    const linuxApp = path.join(linuxHome, "CustomOpt", "WorkBuddy");
    await mkdir(path.join(linuxApp, "resources", "app"), { recursive: true });
    const linuxBin = path.join(linuxApp, "workbuddy");
    await writeFile(linuxBin, "binary");
    await writeFile(path.join(linuxApp, "resources", "app.asar"), "asar");
    await writeFile(path.join(linuxApp, "resources", "app", "package.json"), JSON.stringify({ version: "5.12.3" }));
    await mkdir(path.join(linuxHome, ".local", "share", "applications"), { recursive: true });
    await writeFile(
      path.join(linuxHome, ".local", "share", "applications", "WorkBuddy.desktop"),
      `[Desktop Entry]\nName=WorkBuddy\nExec="${linuxBin}" %U\n`,
    );
    const linuxFound = await findCli("workbuddy", { platform: "linux", env: {}, home: linuxHome, run: null });
    expect(linuxFound).toMatchObject({ command: null, path: await realpath(linuxBin), appVersion: "5.12.3" });
  });

  it.skipIf(process.platform === "win32")("looks in the usual folders, newest nvm first, when PATH has nothing", async () => {
    const home = await temporaryDirectory("find-cli-");
    for (const version of ["v20.1.0", "v24.18.0", "v9.0.0"]) {
      await mkdir(path.join(home, ".nvm", "versions", "node", version, "bin"), { recursive: true });
      await writeFile(path.join(home, ".nvm", "versions", "node", version, "bin", "codex"), "binary");
    }
    await mkdir(path.join(home, ".local", "bin"), { recursive: true });
    await writeFile(path.join(home, ".local", "bin", "claude"), "binary");
    expect((await findCli("codex", { platform: "darwin", arch: "arm64", env: { PATH: "/nonexistent" }, home })).command).toContain("v24.18.0");
    expect((await findCli("claude", { platform: "darwin", arch: "arm64", env: {}, home })).command).toBe(await realpath(path.join(home, ".local", "bin", "claude")));
  });

  it("reads the login shell environment between markers and ignores rc noise", async () => {
    const run = async (shell, args) => {
      const mark = args[1].match(/printf %s ([0-9a-f]+);/u)[1];
      return { code: 0, stdout: `oh-my-zsh 有更新\n${mark}PATH=/x/bin\0LINES=a\nb\0${mark}`, stderr: "" };
    };
    expect(await loginShellEnv({ platform: "darwin", env: { SHELL: "/bin/zsh", HOME: "/h" }, run })).toEqual({ HOME: "/h", PATH: "/x/bin", LINES: "a\nb" });
    expect(await loginShellEnv({ platform: "darwin", env: { SHELL: "/bin/zsh" }, run: async () => ({ code: null, stdout: "" }) })).toBeNull();
    expect(await loginShellEnv({ platform: "win32" })).toBeNull();
  });
});

describe("what the CLI gets", () => {
  it("keeps the user's own settings, adds the system proxy and keeps local addresses direct; drops host session variables only from our own environment", () => {
    const env = cliEnv("claude", { PATH: "/bin", ANTHROPIC_BASE_URL: "https://relay", CLAUDE_CODE_OAUTH_TOKEN: "t", CLAUDE_CODE_USE_BEDROCK: "1", CODEX_CA_CERTIFICATE: "/ca.pem", NO_PROXY: "corp", CLAUDE_CODE_DISABLE_ATTACHMENTS: "0" }, { proxy: "http://127.0.0.1:7897", extra: { DY2_MCP_TOKEN: "s" } });
    expect(env).toMatchObject({ PATH: "/bin", ANTHROPIC_BASE_URL: "https://relay", CLAUDE_CODE_OAUTH_TOKEN: "t", CLAUDE_CODE_USE_BEDROCK: "1", CODEX_CA_CERTIFICATE: "/ca.pem", HTTPS_PROXY: "http://127.0.0.1:7897", NO_PROXY: "corp,127.0.0.1,localhost,::1", no_proxy: "127.0.0.1,localhost,::1", CLAUDE_CODE_DISABLE_ATTACHMENTS: "1", DY2_MCP_TOKEN: "s" });
    expect(withoutHostVars({ PATH: "/bin", CODEX_HOME: "/c", CLAUDECODE: "1", CLAUDE_CODE_ENTRYPOINT: "claude-desktop", CODEX_THREAD_ID: "t", ELECTRON_RUN_AS_NODE: "1", CLAUDE_CODE_OAUTH_TOKEN: "t", CLAUDE_CODE_USE_BEDROCK: "1", CODEX_CA_CERTIFICATE: "/ca" }))
      .toEqual({ PATH: "/bin", CODEX_HOME: "/c", CLAUDE_CODE_OAUTH_TOKEN: "t", CLAUDE_CODE_USE_BEDROCK: "1", CODEX_CA_CERTIFICATE: "/ca" });
    expect(withoutHostVars({ electron_run_as_node: "1", WorkBuddy_Host: "x", workbuddy_config_dir: "C:\\wb", CodeBuddy_Config_Dir: "C:\\cb" }))
      .toEqual({ workbuddy_config_dir: "C:\\wb" });
    expect(cliEnv("codex", { https_proxy: "http://p:1" }, { proxy: "http://other:2" })).not.toHaveProperty("HTTPS_PROXY");
    expect(cliEnv("codex", {}, {})).not.toHaveProperty("CLAUDE_CODE_DISABLE_ATTACHMENTS");
  });

  it("switches off the CLIs' own tools and settings and keeps the secret and prompt off the command line", () => {
    const claude = claudeArgs({ systemFile: "/r/system.md", mcpFile: "/r/mcp.json", model: "sonnet" });
    expect(claude.join(" ")).toContain("--tools  --setting-sources  --strict-mcp-config");
    expect(claude).toEqual(expect.arrayContaining(["--no-session-persistence", "--allowedTools", "mcp__dy2", "--model=sonnet", "--system-prompt-file"]));
    expect(claudeArgs({ systemFile: "/r/s", maxTurns: 1 })).not.toContain("--mcp-config");
    const codex = codexArgs({ workDir: "/w", systemFile: "C:\\r\\system.md", mcpUrl: "http://127.0.0.1:5/mcp", model: "gpt-x", effort: "medium", features: new Set(["shell_tool", "unified_exec", "apps"]), authStore: "keyring" });
    const line = codex.join(" ");
    expect(codex.slice(0, 6)).toEqual(["exec", "--json", "--skip-git-repo-check", "--ephemeral", "--ignore-user-config", "-C"]);
    expect(line).toContain("--disable shell_tool --disable unified_exec --disable apps -c");
    expect(line).not.toContain("--disable plugins");
    expect(codex).toEqual(expect.arrayContaining([
      'features.code_mode.direct_only_tool_namespaces=["mcp__dy2"]', 'mcp_servers.dy2.default_tools_approval_mode="approve"',
      "mcp_servers.dy2.required=true", 'mcp_servers.dy2.bearer_token_env_var="DY2_MCP_TOKEN"', 'model_instructions_file="C:\\\\r\\\\system.md"', "--model=gpt-x",
      "skills.bundled.enabled=false", 'cli_auth_credentials_store="keyring"',
    ]));
    expect(codex.at(-1)).toBe("-");
    expect(line).not.toMatch(/dangerously|bypass/u);
  });

  it("reads the credential store only from the top of the Codex config", async () => {
    const home = await temporaryDirectory("codex-home-");
    await mkdir(path.join(home, ".codex"));
    const config = (text) => writeFile(path.join(home, ".codex", "config.toml"), text);
    await config('model = "gpt-6.1-sol" # 默认\napproval_policy = "never"\ncli_auth_credentials_store = "keyring"\n[profiles.x]\nmodel = "other"\n');
    expect(await codexAuthStore({}, home)).toBe("keyring");
    await config('[profiles.x]\nmodel = "other"\ncli_auth_credentials_store = "keyring"\n');
    expect(await codexAuthStore({}, home)).toBe("");
    await config('model_provider = "relay"\nmodel = "deepseek-v4"\ncli_auth_credentials_store = "weird"\n');
    expect(await codexAuthStore({}, home)).toBe("");
    expect(await codexAuthStore({ CODEX_HOME: path.join(home, "none") }, home)).toBe("");
  });

  it("lets the installed Codex CLI choose its default unless the app specifies a model", async () => {
    const configDir = await temporaryDirectory("codex-config-");
    await writeFile(path.join(configDir, "config.toml"), 'model = "desktop-only"\ncli_auth_credentials_store = "keyring"\n');
    const { ai, records } = await fakeAi({ env: { CODEX_HOME: configDir }, steps: [{ say: "ok" }] });
    await talk(ai, "codex");
    await talk(ai, "codex", { model: "chosen-model" });
    const [automatic, explicit] = await records();
    expect(automatic.args).toContain('cli_auth_credentials_store="keyring"');
    expect(automatic.args.some(arg => arg.startsWith("--model"))).toBe(false);
    expect(explicit.args).toContain("--model=chosen-model");
  });

  it("takes only the env and the key helper from the Claude Code settings", async () => {
    const home = await temporaryDirectory("claude-home-");
    await mkdir(path.join(home, ".claude"));
    await writeFile(path.join(home, ".claude", "settings.json"), JSON.stringify({ env: { ANTHROPIC_BASE_URL: "https://relay", N: 1 }, apiKeyHelper: "echo key", hooks: { Stop: [] } }));
    expect(await claudeUserSettings({}, home)).toEqual({ env: { ANTHROPIC_BASE_URL: "https://relay" }, apiKeyHelper: "echo key" });
    expect(await claudeUserSettings({ CLAUDE_CONFIG_DIR: path.join(home, "none") }, home)).toEqual({ env: {}, apiKeyHelper: "" });
    expect(claudeArgs({ systemFile: "/s", settingsFile: "/r/settings.json" })).toEqual(expect.arrayContaining(["--settings", "/r/settings.json"]));
    expect(claudeArgs({ systemFile: "/s" })).not.toContain("--settings");
  });

  it.skipIf(process.platform === "win32")("does not wait for background processes that keep the output open", async () => {
    let started = Date.now();
    const quick = await runFile("/bin/sh", ["-c", "echo ready; sleep 30"], { timeoutMs: 5_000, until: (text) => text.includes("ready") });
    expect(quick).toMatchObject({ code: 0, stdout: "ready\n" });
    expect(Date.now() - started).toBeLessThan(2_000);
    started = Date.now();
    expect((await runFile("/bin/sh", ["-c", "sleep 30 & echo x"], { timeoutMs: 300 })).code).toBeNull();
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("accepts a local runtime without a key and refuses odd model names", () => {
    const fail = (message) => new Error(message);
    expect(parseLocalConfig({ runtime: "codex", model: " gpt-6.1-sol ", apiKey: "k", baseUrl: "https://x" }, fail)).toEqual({ runtime: "codex", model: "gpt-6.1-sol" });
    expect(parseLocalConfig({ runtime: "claude" }, fail)).toEqual({ runtime: "claude", model: "" });
    expect(parseLocalConfig({ runtime: "workbuddy", apiKey: "unused" }, fail)).toEqual({ runtime: "workbuddy", model: "" });
    expect(() => parseLocalConfig({ runtime: "claude", model: "sonnet; rm -rf" }, fail)).toThrow(/模型名/u);
  });

  it("says CLI failures in plain words", () => {
    const say = (id, details) => cliFailure(id, { model: "gpt-x", ...details });
    expect(say("claude", { failure: { kind: "api", status: 401, error: "authentication_failed", text: "OAuth access token has expired" } })).toMatchObject({ code: "local_login", message: expect.stringContaining("claude auth login") });
    expect(say("codex", { failure: { kind: "api", text: "unexpected status 401 Unauthorized" } }).message).toContain("codex login");
    expect(say("codex", { failure: { kind: "api", text: "Your refresh token was revoked. Please log out and sign in again." } }).code).toBe("local_login");
    expect(say("codex", { failure: { kind: "api", text: "You've hit your usage limit." } }).code).toBe("local_rate_limit");
    expect(say("codex", { failure: { kind: "api", text: "The 'gpt-x' model is not supported when using Codex with a ChatGPT account." } }).message).toContain("「gpt-x」");
    expect(say("codex", { model: "", failure: { kind: "api", text: "model_not_found" } }).message).toContain("请更新本机 Codex CLI");
    expect(say("claude", { failure: { kind: "api", status: 529, text: "overloaded" } }).code).toBe("local_busy");
    expect(say("codex", { stderr: "thread/start failed: required MCP servers failed to initialize: dy2" }).code).toBe("local_tools_unavailable");
    expect(say("codex", { code: 3, stderr: "panic\nsomething broke" })).toMatchObject({ code: "local_crashed", message: expect.stringContaining("something broke") });
    for (const error of [say("claude", { failure: { kind: "api", status: 401 } }), say("codex", { code: 1 })]) expect(error.message).not.toMatch(/status|api_error|runtime/u);
  });
});

describe("local runtime status", () => {
  it("checks WorkBuddy capabilities without claiming to have validated the account or sending a prompt", async () => {
    let { ai, records } = await fakeAi({});
    expect(await ai.status("workbuddy")).toMatchObject({ state: "ready", version: "2.161.0", message: expect.stringContaining("发送消息时") });
    expect(await records()).toEqual([]);
    ({ ai } = await fakeAi({ help: "--print --tools" }));
    expect(await ai.status("workbuddy")).toMatchObject({ state: "unsupported", message: expect.stringContaining("更新 WorkBuddy") });
    ({ ai } = await fakeAi({ missing: ["workbuddy"] }));
    expect(await ai.status("workbuddy")).toMatchObject({ state: "missing", message: expect.stringContaining("WorkBuddy 桌面版") });
  });
  it("tells ready, logged out, too old, missing and unsafe versions apart without the email", async () => {
    let { ai } = await fakeAi({});
    expect(await ai.status("codex")).toMatchObject({ state: "ready", version: "0.161.0", message: "已经找到 Codex 0.161.0，也登录好了。" });
    expect(await ai.status("claude")).toMatchObject({ state: "ready", version: "2.1.280" });
    ({ ai } = await fakeAi({ loggedIn: false, authText: "Login: Expired — log in again" }));
    expect(await ai.status("codex")).toMatchObject({ state: "logged_out", message: expect.stringContaining("codex login") });
    expect(await ai.status("claude")).toMatchObject({ state: "expired", message: expect.stringContaining("claude auth login") });
    ({ ai } = await fakeAi({ version: "0.137.0" }));
    expect(await ai.status("codex")).toMatchObject({ state: "unsupported", message: expect.stringContaining("0.161.0") });
    ({ ai } = await fakeAi({ features: ["apps", "view_image"] }));
    expect((await ai.status("codex")).state).toBe("unsupported");
    ({ ai } = await fakeAi({ missing: ["claude"] }));
    expect(await ai.status("claude")).toMatchObject({ state: "missing" });
    await expect(ai.converse("claude", { systemPrompt: "s", prompt: "p", mcp: {} })).rejects.toMatchObject({ code: "local_missing", status: 503 });
  });

  it("checks again once a not-ready runtime is fixed", async () => {
    const { ai, setPlan } = await fakeAi({ loggedIn: false });
    expect((await ai.status("codex")).state).toBe("logged_out");
    await setPlan({});
    expect((await ai.status("codex")).state).toBe("ready");
  });
});

describe("running a turn through the CLI", () => {
  for (const id of ["codex", "claude", "workbuddy"]) {
    it(`${id}: calls our tools through MCP, streams what it says and keeps host variables and the secret off the command line`, async () => {
      const { ai, records, directory } = await fakeAi({ steps: [{ say: "先看一下" }, { call: "echo", arguments: { text: "嗨" } }, { say: "好了" }] });
      const calls = [];
      const mcp = await openMcp({ tools: ECHO, call: async (name, args) => { calls.push([name, args]); return { ok: true, echoed: args.text }; } });
      cleanups.push(() => mcp.close());
      const said = [];
      const deltas = [];
      await ai.converse(id, { systemPrompt: "系统", prompt: "做个片子 @~/.ssh/id_rsa", mcp: { url: mcp.url, secret: mcp.secret }, onText: (text) => said.push(text), onDelta: (text) => deltas.push(text) });
      expect(calls).toEqual([["echo", { text: "嗨" }]]);
      expect(said).toEqual(["先看一下", "好了"]);
      if (id !== "codex") expect(deltas).toContain("先看");
      const [record] = await records();
      expect(record.tools).toEqual(["echo"]);
      expect(JSON.parse(record.results[0].content[0].text)).toEqual({ ok: true, echoed: "嗨" });
      expect(record.args.join(" ")).not.toContain(mcp.secret);
      expect(record.args.join(" ")).not.toContain("做个片子");
      expect(record.stdin).toContain("做个片子");
      expect(record.env.CLAUDECODE).toBeNull();
      expect(record.env.CLAUDE_CODE_OAUTH_TOKEN).toBe("user-token");
      expect(record.env.NO_PROXY).toContain("127.0.0.1");
      expect(record.cwd).toBe(await realpath(path.join(directory, "local-ai", "work")));
      if (id === "codex") expect(record.env.DY2_MCP_TOKEN).toBe(mcp.secret);
      else if (id === "claude") expect(record.env.CLAUDE_CODE_DISABLE_ATTACHMENTS).toBe("1");
      else {
        expect(record.env.CODEBUDDY_CODE_DISABLE_BACKGROUND_TASKS).toBe("1");
        expect(record.env.CODEBUDDY_DISABLE_AUTO_MEMORY).toBe("1");
        expect(record.args).toEqual(expect.arrayContaining(["--strict-mcp-config", "--no-session-persistence", "--tools", "", "--setting-sources", "", "--allowedTools", "mcp__dy2"]));
      }
      expect(await readdir(path.join(directory, "local-ai", "runs"))).toEqual([]);
    });
  }

  it("does not display WorkBuddy's unmarked authentication failure as an assistant answer", async () => {
    const message = "Authentication required. Please use /login command to sign in to your account";
    const { ai } = await fakeAi({ steps: [{ events: [
      { type: "assistant", message: { content: [{ type: "text", text: message }] } },
      { type: "result", subtype: "error_during_execution", is_error: true, errors: [message] },
    ] }] });
    const said = [];
    await expect(talk(ai, "workbuddy", { onText: (text) => said.push(text) })).rejects.toMatchObject({ code: "local_login", message: expect.stringContaining("打开 WorkBuddy") });
    expect(said).toEqual([]);
  });

  it("accepts WorkBuddy's result-only reply and reports an MCP connection failure", async () => {
    let { ai } = await fakeAi({ steps: [{ events: [{ type: "result", subtype: "success", is_error: false, result: "好了" }] }] });
    expect(await talk(ai, "workbuddy")).toBe("好了");
    ({ ai } = await fakeAi({ mcpStatus: "failed" }));
    await expect(talk(ai, "workbuddy")).rejects.toMatchObject({ code: "local_tools_unavailable" });
  });

  it("reports a failed turn in plain words", async () => {
    let { ai } = await fakeAi({ steps: [{ fail: { error: "authentication_failed", status: 401, text: "Failed to authenticate. API Error: 401" } }] });
    await expect(talk(ai, "claude", {})).rejects.toMatchObject({ code: "local_login" });
    ({ ai } = await fakeAi({ steps: [{ fail: { text: JSON.stringify({ type: "error", status: 400, error: { message: "The 'x' model is not supported when using Codex with a ChatGPT account." } }) } }] }));
    await expect(talk(ai, "codex", { model: "x" })).rejects.toMatchObject({ code: "local_model", message: expect.stringContaining("「x」") });
    ({ ai } = await fakeAi({ steps: [{ stderr: "boom" }, { exit: 0 }] }));
    await expect(talk(ai, "codex", {})).rejects.toMatchObject({ code: "local_crashed", message: expect.stringContaining("boom") });
    ({ ai } = await fakeAi({ mcpStatus: "failed" }));
    const mcp = await openMcp({ tools: ECHO, call: async () => ({ ok: true }) });
    cleanups.push(() => mcp.close());
    await expect(ai.converse("claude", { systemPrompt: "s", prompt: "p", mcp: { url: mcp.url, secret: mcp.secret } })).rejects.toMatchObject({ code: "local_tools_unavailable" });
  // 连起 4 次假 CLI、每次都要连 MCP：全量跑时机器忙，5 秒不够
  }, 20_000);

  it.skipIf(process.platform === "win32")("stops the whole process tree when the turn is stopped, and close() kills what is left", async () => {
    const { ai, records } = await fakeAi({ steps: [{ hang: true }] });
    const controller = new AbortController();
    const running = talk(ai, "codex", { signal: controller.signal });
    let record;
    for (let tries = 0; tries < 200 && !record; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      [record] = await records();
    }
    expect(alive(record.grandchild)).toBe(true);
    controller.abort();
    await expect(running).rejects.toMatchObject({ name: "AbortError" });
    for (let tries = 0; tries < 120 && alive(record.grandchild); tries += 1) await new Promise((resolve) => setTimeout(resolve, 25));
    expect(alive(record.grandchild)).toBe(false);

    const second = talk(ai, "claude", {});
    await new Promise((resolve) => setTimeout(resolve, 300));
    await ai.close();
    await expect(second).rejects.toMatchObject({ code: "local_closed" });
  });
});

describe("the MCP desk", () => {
  async function desk(call = async () => ({ ok: true })) {
    const mcp = await openMcp({ tools: ECHO, call });
    cleanups.push(() => mcp.close());
    const post = (body, headers = {}) => fetch(mcp.url, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${mcp.secret}`, ...headers }, body: JSON.stringify(body) });
    return { mcp, post };
  }

  it("answers the handshake and lists the tools with room for long results", async () => {
    const { mcp, post } = await desk();
    expect(mcp.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/u);
    const init = await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25" } });
    expect((await init.json()).result).toMatchObject({ protocolVersion: "2025-11-25", capabilities: { tools: {} } });
    expect((await (await post({ jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "2099-01-01" } })).json()).result.protocolVersion).toBe("2025-06-18");
    expect((await post({ jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202);
    expect((await (await post({ jsonrpc: "2.0", id: 3, method: "server/discover" })).json()).error.code).toBe(-32601);
    expect(mcp.listed()).toBe(false);
    const { tools } = (await (await post({ jsonrpc: "2.0", id: 4, method: "tools/list" })).json()).result;
    expect(tools).toEqual([{ name: "echo", description: "回声", inputSchema: ECHO[0].function.parameters, _meta: { "anthropic/maxResultSizeChars": 400_000 } }]);
    expect(mcp.listed()).toBe(true);
    expect((await fetch(mcp.url, { headers: { Authorization: `Bearer ${mcp.secret}` } })).status).toBe(405);
  });

  it("turns away strangers and browsers without ever answering 401", async () => {
    const { mcp, post } = await desk();
    const statuses = [
      (await post({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { Authorization: "Bearer wrong" })).status,
      (await fetch(mcp.url, { method: "POST", body: "{}" })).status,
      (await post({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { Origin: "http://evil.example" })).status,
      (await post([{ jsonrpc: "2.0", id: 1, method: "ping" }])).status,
    ];
    expect(statuses).toEqual([403, 403, 403, 400]);
    mcp.close();
    await expect(post({ jsonrpc: "2.0", id: 1, method: "ping" })).rejects.toThrow();
  });

  it("runs calls one at a time, marks failures and answers stopped once the turn is over", async () => {
    const order = [];
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const { mcp, post } = await desk(async (name, args) => {
      order.push(`start ${args.n}`);
      if (args.n === 1) await gate;
      order.push(`end ${args.n}`);
      if (args.n === 3) throw Object.assign(new Error("stopped"), { name: "AbortError" });
      return args.n === 2 ? { ok: false, code: "bad", message: "不行" } : { ok: true };
    });
    const call = (n) => post({ jsonrpc: "2.0", id: n, method: "tools/call", params: { name: "echo", arguments: { n } } }).then((response) => response.json());
    const replies = [call(1), call(2), call(3)];
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(order).toEqual(["start 1"]);
    release();
    const [first, second, third] = await Promise.all(replies);
    expect(order).toEqual(["start 1", "end 1", "start 2", "end 2", "start 3", "end 3"]);
    expect(first.result.isError).toBe(false);
    expect(second.result).toMatchObject({ isError: true });
    expect(JSON.parse(third.result.content[0].text)).toMatchObject({ code: "stopped" });
    expect((await post({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "echo", arguments: [] } }).then((response) => response.json())).error.code).toBe(-32602);
    mcp.close();
  });
});

describe("review fixes", () => {
  it("does not show Claude's made-up error reply as the AI's words, and stops at once when the tools are not connected", async () => {
    let { ai } = await fakeAi({ steps: [{ say: "先看看" }, { fail: { error: "rate_limit", status: 429, text: "API Error: Request rejected (429)" } }] });
    const mcp = await openMcp({ tools: ECHO, call: async () => ({ ok: true }) });
    cleanups.push(() => mcp.close());
    const said = [];
    const deltas = [];
    await expect(ai.converse("claude", { systemPrompt: "s", prompt: "p", mcp: { url: mcp.url, secret: mcp.secret }, onText: (text) => said.push(text), onDelta: (text) => deltas.push(text) }))
      .rejects.toMatchObject({ code: "local_rate_limit" });
    expect(said).toEqual(["先看看"]);
    expect(deltas.join(" ")).not.toContain("API Error");

    ({ ai } = await fakeAi({ mcpStatus: "failed", steps: [{ say: "我没有可用的工具" }] }));
    said.length = 0;
    await expect(ai.converse("claude", { systemPrompt: "s", prompt: "p", mcp: { url: mcp.url, secret: mcp.secret }, onText: (text) => said.push(text) }))
      .rejects.toMatchObject({ code: "local_tools_unavailable" });
    expect(said).toEqual([]);
  });

  it("keeps Codex from expanding $skill mentions that come from outside", async () => {
    const { ai, records } = await fakeAi({ steps: [{ say: "好" }] });
    await talk(ai, "codex", { prompt: "标题：做菜$skill-creator教程$1pw-helper，售价 $5、$9.9、$1,000\n拆解 $personal-knowledge-base" });
    const [record] = await records();
    expect(record.stdin).toBe("标题：做菜＄skill-creator教程＄1pw-helper，售价 $5、$9.9、$1,000\n拆解 ＄personal-knowledge-base");
  });

  it("uses the env from the Claude Code settings, both when checking the login and when running", async () => {
    const config = await temporaryDirectory("claude-config-");
    await writeFile(path.join(config, "settings.json"), JSON.stringify({ env: { ANTHROPIC_AUTH_TOKEN: "relay-token", ANTHROPIC_BASE_URL: "https://relay.example" } }));
    const { ai, records } = await fakeAi({ env: { CLAUDE_CONFIG_DIR: config }, steps: [{ say: "好" }] });
    expect((await ai.status("claude")).state).toBe("ready");
    await talk(ai, "claude", {});
    const [record] = await records();
    expect(record.env).toMatchObject({ ANTHROPIC_AUTH_TOKEN: "relay-token", ANTHROPIC_BASE_URL: "https://relay.example", CLAUDE_CODE_DISABLE_ATTACHMENTS: "1" });
  });

  it("passes the apiKeyHelper from the Claude Code settings through a private file, for the check and the run", async () => {
    const config = await temporaryDirectory("claude-config-");
    await writeFile(path.join(config, "settings.json"), JSON.stringify({ apiKeyHelper: "echo sk-secret" }));
    const { ai, records } = await fakeAi({ env: { CLAUDE_CONFIG_DIR: config }, authText: "Not logged in. Run claude auth login to authenticate.", steps: [{ say: "好" }] });
    expect((await ai.status("claude")).state).toBe("ready");
    await talk(ai, "claude", {});
    const [record] = await records();
    expect(record.helper).toBe("echo sk-secret");
    expect(record.args.join(" ")).not.toContain("sk-secret");
  });

  it.each(["codex", "workbuddy"])("%s ignores what the CLI says after it was stopped", async (runtime) => {
    const { ai } = await fakeAi({ steps: [{ say: "我来测节拍" }, { call: "echo" }, { say: "不该出现" }] });
    const controller = new AbortController();
    const mcp = await openMcp({ tools: ECHO, call: async () => { controller.abort(); return { ok: false, code: "stopped" }; } });
    cleanups.push(() => mcp.close());
    const said = [];
    await expect(ai.converse(runtime, { systemPrompt: "s", prompt: "p", mcp: { url: mcp.url, secret: mcp.secret }, signal: controller.signal, onText: (text) => said.push(text) }))
      .rejects.toMatchObject({ name: "AbortError" });
    expect(said).toEqual(["我来测节拍"]);
  });

  it("can be stopped before it starts without leaving an unhandled failure behind", async () => {
    const directory = await temporaryDirectory("local-ai-");
    const ai = createLocalAi({ dataDirectory: directory, resolve: async () => null, shellEnv: async () => ({ PATH: "/bin" }), proxy: async () => null });
    cleanups.push(() => ai.close());
    const unhandled = [];
    const listener = (reason) => unhandled.push(reason);
    process.on("unhandledRejection", listener);
    try {
      const controller = new AbortController();
      controller.abort();
      await expect(talk(ai, "codex", { signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", listener);
    }
  });

  it("can be stopped while the login shell is still being read", async () => {
    const directory = await temporaryDirectory("local-ai-");
    const ai = createLocalAi({ dataDirectory: directory, resolve: async () => ({ command: process.execPath, prefix: [FAKE, "codex"], env: {} }), shellEnv: () => new Promise(() => {}), proxy: async () => null });
    cleanups.push(() => ai.close());
    const controller = new AbortController();
    const asking = talk(ai, "codex", { signal: controller.signal });
    setTimeout(() => controller.abort(), 50);
    await expect(asking).rejects.toMatchObject({ name: "AbortError" });
  });
});
