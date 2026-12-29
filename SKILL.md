---
name: welearn-agent
description: 驱动已登录的真实 WE Learn 浏览器完成书本客观题、自测和写作提交，并按服务器课程页核对学习进度。
whenToUse: 用户提到 WE Learn、welearn.sflep.com、书本学习、网课进度、SCO、Unit 客观题/填空/选择/自测或 Essay Writing 的完成与核查时。
metadata:
  version: "0.1.0"
  requires: "Node.js >= 22, playwright-core, Python 3"
---

# WE Learn 书本学习 Agent

所有操作通过本 Skill 目录的脚本完成；它们通过 CDP 驱动**真实、已登录**的浏览器，在真实课件里作答并提交。不要直接拼 `setscoinfo` 空包，不要伪造答案或录音；只做用户授权账号的课程。

本 Skill 已适配当前账号的《全新版大学高阶英语：综合教程（第三版）3》结构（默认 cid=4450、classid=812831、SCO 形如 `m-3-<unit>-<n>`）。换书或换账号时先确认控件结构，不可盲跑。

## 状态检查

先检查依赖和浏览器调试端口（默认 `http://127.0.0.1:9222/json/version`）。

- 端口未开：在 Skill 目录运行 `node launch.mjs`，等窗口出现后先看是否需要登录；需要登录时让用户在打开的窗口完成，不要索取或保存密码。
- 端口已开：复用现有 CDP 窗口，不要无故重启。
- 公共目录变量：`WELEARN_STATE_DIR` 默认 `<skill>/.state`；`WELEARN_CID`、`WELEARN_CLASSID`、`WELEARN_CDP` 可覆盖。

查看真实进度：

```bash
node refresh.mjs
python progress.py
```

输出各单元「已完成 x/y」和每个 SCO 的 `done/icon/time`，同时保存 `.state/progress.json`。判断是否完成以这里为准（必要时再 `refresh.mjs` 一次），不要凭脚本退出码或页面瞬时提示。

## 客观题与自测

```bash
node solve.mjs m-3-1-4 m-3-1-5      # 指定 SCO
node solve.mjs --file todo.txt       # 每行/空格分隔的 SCO 列表，# 开头可作注释
```

脚本会等待 iframe 课件加载、定位当前 SCO 的 `li[data-scoid]`，按题型填/选后点原生 Submit 和确认层，并在 `.state/solve_logs/<sco>.json` 记录证据。先小批量（1–2 个有提交按钮的页面）试跑并刷新核对，再批量把未完成的客观题提交完。

结果解读：

- `ok=true stage=submitted`：已触发原生保存并得到平台响应；看 `values/results/saved` 确认正确数与 `ret:0, info:true`。
- `ok=false stage=no-submit`：常见于纯阅读/音频/视频等无提交控件页面。打开本身可能已触发原生完成，**必须**刷新进度确认；仍有未完成的再查日志。
- `ok=false stage=submitted` 且有 `correct != total` 或保存失败：不要重复盲交，检查 `.state/solve_logs/<sco>.json` 的 `notes/dialogs/posts/responses`。
- 脚本日志里的 `selected/choice` 等字段可用于校验选项数量；不要篡改班级或课程 id 试探其他课程。

## 写作 Essay Writing：每个账号必须用自己的稿

1. **强制账号隔离**：`solve_writing.mjs` 从当前登录会话的原生请求中读取平台 UID，散列成 12 位 `accountKey`，只读取 `essays/accounts/<accountKey>/<sco>.txt`。不要手动给别的账号复制稿件，也不要修改脚本/用环境变量绕开账号哈希层。当前主账号的 key 是 `949e14c6b8b9`；其他账号登录后以脚本输出 `account=<key>` 为准。
2. 用户要求写文章/改写时：先按当前账号确定 `accountKey`，为该账号写一篇独立原创纯文本到这个目录（目录不存在就创建）。**不同账号、不同 SCO 的任何两篇都不能相同或近似**：标题、切入角度、段落结构、例子、句式与语气要真正新写；同一次会话里先查 `essays/accounts/**`，避免重复已有主题构思或措辞。按用户指定的口吻、经历与观点写，不照抄 Model Paper，不把甲的作文改几个词给乙。不要编造会影响成绩的重大虚假经历来冒充用户本人；若只需泛化示例应自然标明或采用不依赖真实私事的合理观察（作业写作按用户要求完成）。
3. 先预检：`WELEARN_WRITE_DRY_RUN=1 node solve_writing.mjs <sco>`（PowerShell 用 `$env:WELEARN_WRITE_DRY_RUN='1'; node ...; Remove-Item Env:WELEARN_WRITE_DRY_RUN`）。`stage=ready-dry-run` 才可继续；`missing-essay` 表示该账号还没写这篇——新写后重跑，绝不能改用示例稿或其他账号稿；`duplicate-essay` 表示相同或高度近似（5-gram Jaccard≥0.55）——彻底重写。
4. 正式运行 `node solve_writing.mjs <sco>`。脚本向真实编辑器输入全文，发原生事件并点原生提交/确认；平台 AI 评分常需几十秒。首次保存 `incomplete/-1` 属正常；脚本会在 `WRITE_CYCLE_MS`（默认 35s）后刷新**同一页面**让原生查询继续，不重复提交。
5. 只有最终保存 `completion_status=completed` 且终端 `ok=true stage=marked` 才算完成。分数由平台决定；默认每篇最多 3 次原生提交机会，重写后重交也走同一脚本。证据在 `.state/write_logs/<accountKey>/<sco>.json`（`saves` 记录每次 cmi 与平台响应）。
6. 若评分超时且 `WRITE_MAX_CYCLES` 用尽，先重跑同一命令或手动打开该页，让平台原生续查；不要另起一个脚本同时提交同 SCO。根目录 `essays/*.txt` 仅作示例，永远不是任何账号的取稿来源。

## 录音与口语页

**不要自动处理录音页，也不要启用假麦克风/TTS 伪造录音。** 向用户如实说明这些页需要本人真实完成，最后汇报时把未完成项单独列出。

## 汇报

全部跑完后刷新一次进度，按单元报告「已完成/总数」，列出未完成 SCO；客观题附提交页数与正确数，写作附最终平台分数与是否 completed。若进度尚未稳定，稍后重查再定论。
