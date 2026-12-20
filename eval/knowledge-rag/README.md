# 抖音视频知识库 RAG 评测

评测使用本仓库的知识库与浏览器向量 Worker。[修复与复测](AFTER.md) · [修复前诊断](REPORT.md)

从项目根目录运行，需要 Node.js 20+、已安装的 Chrome 和项目 npm 依赖。准备两类只读输入：

1. 从[作者固定版本的评测目录](https://github.com/Hooho/production-rag/tree/66dfa3ae729bb7ef9b32cfba9c00879d7d8fa59b/eval/seed)取 `dataset.jsonl`、`suites.json` 和 `corpus/投资的本质：段永平讲述投资的底层逻辑.md`。三者放在同一个目录，将最后一个文件命名为 `corpus.md`，保持原始字节。脚本核对三份 SHA-256。
2. 准备 dy 2 的 BGE FP32 模型目录：包含 `config.json`、`special_tokens_map.json`、`tokenizer.json`、`tokenizer_config.json` 和 `onnx/model.onnx`。可直接使用产品已下载的 `knowledge-model/<revision>/` 或其他同字节缓存；五个文件均按产品清单核验。本次复用已有文件，没有向用户的知识库安装模型。

```sh
node scripts/stage-knowledge-runtime.mjs
node eval/knowledge-rag/run.mjs "$SEED_DIR" "$MODEL_DIR" output/knowledge-rag/public.json
node eval/knowledge-rag/summarize.mjs output/knowledge-rag/public.json
```

默认运行检索评测，记录实际提示词保留的证据。需要检查完整回答时，设置 `RAG_GENERATE=1`，脚本会通过产品的 `KnowledgeBase.ask()` 调用本机 Codex。模型选择沿用产品读取到的本机 Codex 配置。回答及错误逐条写入输出文件旁的 `*-answers.jsonl`，最多同时运行两个请求。

首次回答判为部分可答时，产品会补搜相关文档并分批检查原文，随后使用可定位的摘录重新作答。因此补检覆盖率必须通过实际模型流程测量。`finalEvidence` 记录最终提示词包含的标注证据组数和原文字数，`reply.retrieval` 记录补读段数、摘录数和范围上限；出现补检错误时保留初次的部分回答。每题评测超时为 10 分钟。

把回答文件追加为汇总脚本参数，可同时查看初检与最终证据覆盖、模型状态、错误和耗时。同一题有复核结果时，后面的文件覆盖前面的记录。

```sh
node eval/knowledge-rag/summarize.mjs output/knowledge-rag/multi-after.json output/knowledge-rag/multi-after-answers.jsonl
node eval/knowledge-rag/summarize.mjs output/knowledge-rag/multi-final.json output/knowledge-rag/multi-after-answers.jsonl output/knowledge-rag/multi-final-answers.jsonl
```

使用其他已配置的接口时，可将产品格式的配置对象放在权限为 0600 的本地文件，通过 `RAG_CONFIG_FILE` 指定。配置文件可以包含 `runtime`、`model` 及接口所需的 `baseUrl`、`apiKey`，放在 Git 忽略目录中。脚本不将凭据写入评测结果。设置 `RAG_GENERATE_IDS=q01,u06` 可仅对指定题目调用模型。

要同时评测一个账号的真实视频，在输出文件名后追加其 `video-analysis` 目录和本地标注文件。本次机器上的公开输入已缓存于下列目录；将 `VIDEO_ROOT` 指向对应账号的 `video-analysis`：

```sh
node eval/knowledge-rag/run.mjs \
  '/Users/a0000/Desktop/阅读器/build/rag-eval/upstream' \
  '/Users/a0000/Desktop/阅读器/web/dist/vendor/embedding/models/bge-small-zh-v1.5' \
  output/knowledge-rag/results.json \
  "$VIDEO_ROOT" \
  output/knowledge-rag/video-cases.json
node eval/knowledge-rag/summarize.mjs output/knowledge-rag/results.json
```

只复用公开语料和模型文件；不加载阅读器的检索代码、向量或分数。每次在临时目录建立 dy 2 索引和向量缓存；真实视频解析目录只读。模型通过回环地址加载，文本在本地计算向量。视频题和含视频信息的逐题输出保存在 Git 已忽略的 `output/knowledge-rag/`。

逐题结果中，`gold` 是必须全部满足的证据组，每组内的区间为任选其一的等价标注，位置按产品索引正文的 UTF-16 半开区间计。允许同一文档内多个片段的连续并集覆盖标注。`first` 是完整覆盖的最小前缀长度（1–4），0 为缺证据，null 为无答案题。`covered` 与 `candidateCovered` 分别是提示词保留的片段和候选池覆盖的证据组数。`retrievalAvailable` 表示是否搜到材料，真实回答的充分性判定见回答文件里的 `reply.status`。旧基线文件中的 `admitted` 记录当时是否调用生成器替身。

`documents` 保存每份索引正文的摘要，用户重新解析视频后可用来识别语料变化。追问对照通过产品的 `previousQuestion` 参数进入，`query` 保存实际补全后的检索问题。界面用同一个函数生成向量输入。
