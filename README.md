# WE Learn 书本学习 Agent

一个本地运行的 WE Learn 网页版书本学习助手：它在**已登录的 Edge / Chromium** 里打开真实课件，读取页面上的作答控件，完成客观练习、提交作文，并向平台查询进度。它不是刷接口的空包脚本——最终是否完成以 WE Learn 服务器刷新后的记录为准。

## 能做什么

| 课件类型 | 处理方式 |
| --- | --- |
| 填空 `filling`、长填空 `fillinglong`、选择 `choice`、`ChooseBox`（下拉选词） | `solve.mjs` 在真实课件里填写作答，点击原生 Submit / 确认，并核对平台返回的 `setscoinfo` 结果与正确数。 |
| 自测 Self-Test（混合填空、选词、选择） | 同上，逐个作答并提交。 |
| 纯阅读、音视频等无提交按钮的页面 | 打开页面后由课件原生保存完成状态；脚本返回 `no-submit` 不代表失败，刷新后的进度才是准绳。 |
| 写作 Essay Writing | `solve_writing.mjs` 将 `essays/<sco>.txt` 逐字输入真实编辑器并提交，等待平台 AI 评分返回。评分较慢时使用原生页面刷新续查，不重复提交。 |
| 录音 / 口语录制页面 | **不自动处理**。没有语音信号时页面不会给分，脚本不会伪造录音。 |

脚本不包含也不提取账号令牌、Cookie 或浏览器配置；登录态只保存在本机 `.state/browser-profile`（已被 `.gitignore` 排除）。

## 环境

- Node.js ≥ 22，Python ≥ 3.9（进度汇总脚本只用标准库）
- 可运行 Playwright Core 的 Windows / macOS / Linux
- Edge 或 Google Chrome

```bash
npm install
```

`playwright-core` 不下载浏览器；本项目直接驱动你本机已装的 Edge / Chrome。

## 快速上手

```bash
# 1. 启动独立浏览器窗口（CDP: 9222，资料保存在 .state/browser-profile）
node launch.mjs

# 2. 在打开的窗口里登录 WE Learn，进入你的课程确认能看到目录

# 3. 抓取服务器渲染的课程进度并输出每个 SCO 的状态
node refresh.mjs
python progress.py
```

`progress.py` 会打印各单元「已完成 n / 总数」及所有已解析 SCO 的完成标记，并写入 `.state/progress.json`。想查某几个 SCO：

```bash
python progress.py .state/course_info_now.html m-3-1-4 m-3-1-25
```

### 做客观题

```bash
node solve.mjs m-3-1-4 m-3-1-5
# 或每行/空格分隔一个 SCO，可带注释行
node solve.mjs --file todo.txt
```

每完成一页会在终端打印一行结果，同时在 `.state/solve_logs/` 写出该 SCO 的请求/响应摘要与 `<sco>.json` 详细日志。建议先选 1–2 页试跑，再用 `refresh.mjs` + `progress.py` 检查是否已写入学习进度。

### 提交写作

作文保存在 `essays/<sco>.txt`（UTF-8 纯文本）。先准备好自己的文章，再运行：

```bash
node solve_writing.mjs m-3-1-25
```

脚本会等待平台评分。第一次保存可能是 `incomplete`、分数 `-1`（排队批改）；脚本在约 35 秒后**刷新同一页面**让原生流程继续查询，而不是再交一篇。可通过 `WRITE_CYCLE_MS`、`WRITE_MAX_CYCLES` 调整等待周期与上限。终端 `ok=true stage=marked` 且保存的 `completion_status=completed` 才表示已出分。

> 写作评分是平台 AI 给的，不会保证满分。请用自己的语言完成需要表达个人经历或观点的作业；不要提交虚假的个人经历。

## 配置

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `WELEARN_CDP` | `http://127.0.0.1:9222` | 各脚本连接的 CDP 地址 |
| `WELEARN_CID` | `4450` | 课程 id（`course_info.aspx?cid=` 与 `StudyCourse.aspx?cid=`） |
| `WELEARN_CLASSID` | `812831` | 教学班 id（`StudyCourse.aspx?classid=`） |
| `WELEARN_STATE_DIR` | `./.state` | 状态、日志、浏览器资料目录 |
| `WELEARN_CDP_PORT` | `9222` | `launch.mjs` 的调试端口 |
| `WELEARN_BROWSER` | 自动发现 | 自定义 Edge/Chrome 可执行文件 |
| `WELEARN_URL` | `https://welearn.sflep.com/` | `launch.mjs` 首开的页面 |
| `WELEARN_ESSAYS_DIR` | `./essays` | 作文目录 |
| `WRITE_CYCLE_MS` / `WRITE_MAX_CYCLES` | `35000` / `12` | 写作评分续查节奏 |

换课程或换账号：先改 `WELEARN_CID`、`WELEARN_CLASSID`，并在新窗口登录对应账号。不同教材的题型可能超出当前适配范围；先看 `.state/solve_logs/<sco>.json` 的 `notes` 与截图，不要只看退出码。

## 工作原理（简述）

1. `launch.mjs` 以独立 `--user-data-dir` 启动浏览器并打开 `--remote-debugging-port`；之后的脚本通过 `playwright-core.connectOverCDP` 接管这个已登录窗口。
2. 每个 SCO 是外层学习页中的一个 `li[data-scoid]` 单元，实际课件位于跨域 iframe（`centercourseware.sflep.com`）的 `mainN.html` 中。外层与平台通过 `ajax.aspx?action=…` 交互（`startsco…`、`getscoinfo_v7`、`keepsco…`、`setscoinfo` 等）。
3. `solve.mjs` 在真实 DOM 中定位输入/选择控件，写入或点选答案，触发原生事件并点击页面自带的提交控件。对 `ChooseBox` 会先点开原生选项面板再点选匹配词。提交结果通过页面自己的 `setscoinfo` 返回核对。
4. `refresh.mjs` 用同一个登录态请求课程信息页并保存 HTML；`progress.py` 解析服务端输出的完成图标与用时，因此能区分「页面短暂显示完成」与「服务器真的记录完成」。
5. `solve_writing.mjs` 只负责输入文本和点击原生提交，不调用平台私有评分 HTTP 签名；评分与完成由真实页面流程产生。

## 仓库结构

```text
.
├── launch.mjs           启动可接管的独立浏览器
├── refresh.mjs          拉取课程进度页
├── progress.py          解析进度为计数与 JSON
├── solve.mjs            客观题/自测批处理
├── solve_writing.mjs    写作提交与评分续查
├── essays/              各写作 SCO 的纯文本文章
├── SKILL.md             Agent Skill 说明（可安装到 DeepSeek Harness 等支持 skills 的宿主）
├── package.json
└── .gitignore
```

## 作为 Agent Skill 使用

本仓库自带 [SKILL.md](SKILL.md)。DSH 会扫描 `~/.dsh/skills/<name>/SKILL.md` 或扁平 `<name>.md`，详见 DSH 的 skill-filesystem 文档。把本目录放到该位置并执行 `npm install`，之后对 Agent 说「用 welearn-agent 看一下我的进度 / 把 U3 余下客观题做了 / 提交第 4 单元作文」即可。

## 已知限制

- 只支持本页面模型：目标填空、选择、下拉选词、自测可自动提交；纯阅读页靠原生保存；录音页不处理。
- 平台改版、SCO 编号变化、不同教材的控件结构差异都会导致脚本需要适配或人工确认；`no-submit` / `ok=false` 请结合刷新后的真实进度判断。
- 多账号不能同时共用同一个 Edge 调试资料目录；同一账号也不要同时开多个 `solve*.mjs` 跑同一 SCO。
- 本项目仅供个人学习辅助；使用者需自行遵守所在学校与平台的规定。
