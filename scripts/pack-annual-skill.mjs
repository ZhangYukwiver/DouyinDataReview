// node scripts/pack-annual-skill.mjs
// 只打包报告的运行入口、模板、插画与运行依赖，不复制工作区、账号目录或历史输出。
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { zipSync } from "fflate";
import { rolldown } from "rolldown";

const root = path.resolve(import.meta.dirname, "..");
const name = "douyin-annual-report";
const source = "skills/" + name;
const files = {};
function add(file, target = file) {
  files[target] = readFileSync(path.join(root, file));
}

const dependencies = ["playwright-core", "fflate", "ws"];
const build = await rolldown({
  cwd: root, input: source + "/scripts/main.mjs", platform: "node",
  // buildReportModel 与原生界面同文件。仅保留纯数据计算，不引入移动端组件或视频转码器。
  external: [...dependencies, "mediabunny", /^react(?:$|[-/])/, "lucide-react-native", /\.png$/],
  treeshake: { moduleSideEffects: false, propertyReadSideEffects: false, manualPureFunctions: ["StyleSheet.create"] },
});
try {
  const { output: [entry] } = await build.generate({
    format: "esm",
    banner: "// Portions Copyright (c) Evil0ctal. SM3 and native A-Bogus ported to JavaScript. See licenses/abogus-Apache-2.0.txt.",
  });
  // Rolldown 在删除样式初始化后保留了仅为副作用的裸导入。
  const code = entry.code.replace(/^import "react-native";$/mu, "");
  if (code.includes('from "react-native"')) throw new Error("年度报告仍依赖 React Native");
  files["scripts/run.mjs"] = Buffer.from(code);
} finally {
  await build.close();
}

add(source + "/SKILL.md", "SKILL.md");
add(source + "/agents/openai.yaml", "agents/openai.yaml");
add("LICENSE");
add("collector/licenses/abogus-Apache-2.0.txt", "licenses/abogus-Apache-2.0.txt");
for (const [style, file] of [["trace", "story-draft_副本.html"], ["poster", "story-poster.html"]]) {
  // Skill 总是写入真实数据，去掉网页示例和其中的外链。
  const html = readFileSync(path.join(root, "prototype", file), "utf8")
    .replace(/^  const DEMO = \{.+\};$/mu, "  const DEMO = null;")
    .replace("这份记录是从导出的档案里读的，聊天没有算进来。", "这份报告未收录聊天记录。");
  files["assets/story-" + style + ".html"] = Buffer.from(html);
}
for (const file of ["story-glide.js", "story-card.js", "story-export.js"]) {
  add("prototype/" + file, "assets/" + file);
}
for (const file of readdirSync(path.join(root, "jimeng/story-images"))) {
  if (/^(?:sky-s\d-\w+|entry-night|entry-mix)\.jpg$/u.test(file)) {
    add("jimeng/story-images/" + file, "assets/story-images/" + file);
  }
}
for (const dep of dependencies) {
  const dir = "node_modules/" + dep;
  for (const entry of readdirSync(path.join(root, dir), { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join("/");
    if (/\/(bin|types|vite|tools|umd)\/|\/\.|\.md$|\.d\.ts$/u.test(file)) continue;
    add(file);
  }
}
const zip = path.join(root, "output", name + ".zip");
mkdirSync(path.dirname(zip), { recursive: true });
writeFileSync(zip, zipSync({ [name]: files }));
console.log(zip);
