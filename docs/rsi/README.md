# CLI 子智能体迭代

[执行器](../../scripts/rsi.js)按轮调研、取任务、验证和推送。需要 Node.js 24、Git、已登录的 Codex CLI、`npm ci` 安装的依赖和可运行的浏览器。先用 `npm run verify` 确认本机能完成验收。CLI 调用会消耗模型额度，提示中包含选定模块的源码和说明。

## 从本地调研开始

```sh
npm run rsi -- status
npm run rsi -- research --area search --focus "检查标签与关键词筛选条件"
npm run rsi -- status
```

查看任务键、来源证据与验收条件。单独 `research` 只生成候选任务，不写 GitHub。每轮最多一个，按标题归一化去重。以下命令里的 TASK_KEY、NUMBER、OWNER/REPO 换成对应值。

[模块清单](../../scripts/lib/policy.js)包括 home、blog、toolbox、requirements、interactions、search、profile、auth、admin、moderation、ai-tools、ratings、insights。共 13 个模块。`interactions` 覆盖评论与提及，`ratings` 复用工具箱文档。`ai-tools` 可编辑集合、资费界面和字段校验，内置清单、提案审批只作参考。网络、脚本、数据库升级和跨模块修改由协调者另行复核。

```sh
npm run rsi -- publish --task TASK_KEY --github OWNER/REPO
npm run rsi -- run --area search --issue NUMBER --github OWNER/REPO --push
```

GitHub REST 使用当前进程的 GH_TOKEN 或 GITHUB_TOKEN，需目标仓库的 Issues 读写权限。无令牌环境变量时可显式追加 `--git-credential`，授权按 origin 从系统 Git 凭据助手读取并仅在内存中使用。Git 推送另由原有 Git 身份完成。推送 URL 和拉取 URL 必须一致且与显式指定的 GitHub 仓库匹配。

## 维护 AI 工具目录

与代码迭代共用锁和暂停标记。执行 `npm run rsi -- maintain-ai --data-dir .runtime/demo --source builtin`，在已初始化的 V3 演示库中预览缺失条目。可换用运维授权的本地清单或明确允许的 HTTPS 来源。只有显式传入 `--apply --operator OPERATOR` 且具备数据库写权限和启用的管理员身份时才保存，新增和资费变更需后台审核。

`--check-links` 会对命中允许清单的公开 AI 条目进行网络请求，包括预览模式。每次执行一轮后退出，不消耗模型额度、不创建 Issue。详见[输入格式、授权和检查状态](../ai-tools/README.md)。

## 连续迭代和暂停

```sh
git switch -c rsi/next-sprint
npm run rsi -- run --cycles 3 --github OWNER/REPO --git-credential --push
npm run rsi -- pause
npm run rsi -- resume
```

- `run` 默认 1 轮，最多 100 轮。优先领取未完成的队列任务，无任务时按模块顺序调研。限定 `--area` 时只处理该模块，没有新任务便退出。指定 `--task` 或 `--issue` 只处理一件。命令退出后不会自行重启。
- `run` 不带 GitHub 参数时只提交到本地独立分支。加 `--github` 允许创建、认领及评论 Issue。只有同时提供 `--push` 才会推送。使用 `feature/`、`fix/` 或 `rsi/` 开头的干净分支。脚本不强推，不合并 main，不关闭 Issue。
- 可从另一个终端执行 pause。执行器会在后续阶段检查暂停标志，当前调用可能先完成。resume 仅解除暂停，再执行同一条 run 续跑。blocked 需要核对对应日志，再加 `--retry` 重新生成候选。若工作区或基线发生变化，先人工核查。
- 每个工作区只运行一个协调器。异常退出后先核对 runner.lock 中的 PID 和工作树状态，确认没有活动写入者再单独移除残留锁。不要并发运行多个使用同一仓库账号的写入协调器。

## 每轮的交付条件

1. 调研、开发、复核各自启动独立的 `codex exec` 进程。使用临时会话、默认模型配置、只读沙箱、禁用 shell、多智能体递归和联网搜索。只处理传入上下文，返回受 JSON Schema 限制的结果。Git 和 GitHub 写入由协调器执行。
2. GitHub 模式只认领本账号生成的结构化 Issue，并核对开放状态、正文和负责人。跨工作区用编号与模块导入未认领的规范任务。普通用户提交的 Issue 需先复核并形成可信任务，评论不会自动执行。
3. 开发者返回精确替换。协调器仅接受模块允许的源码、功能说明和一个全新的回归用例。禁止覆盖原有测试、控制脚本、依赖或仓库配置。跨模块或高风险变更转人工处理。
4. 独立复核通过后，在临时 Git 工作树对原版本执行新增回归，必须观察到断言失败。应用修改后运行同名回归、全部 Node 用例（最多并行两个测试文件）、社区主流程、图片、需求、评论、评分、AI 目录、看板、贡献八组串行浏览器验收和本机负载验证。每一步单独记录日志，全部通过才能继续。跳过、取消、空结果和待办均不算通过。若定向验证失败，可将去除路径与隐私信息的失败类型和数值断言交给新的开发与复核进程，最多自动纠正一次。仅在全部通过后追加模块 CHANGELOG 和进度记录，核对暂存文件并创建提交。
5. 当前分支必须仍处于原基线，使用快进方式纳入已测试提交。推送后读取远端分支校验提交 ID，再把结果回填到原 Issue。发布到独立分支后保持 Issue 开放，主分支合并另行处理。

## 本地记录和边界

`.runtime/rsi/queue.json` 保存任务、分支、Issue 编号与提交，`events.jsonl` 记录阶段，`runs/` 保存结构化 CLI 输出，`checks/` 留存工作树和定向、全量及浏览器日志。用 `git worktree list` 核对。验证结果交接后可单独处理已完成的工作树，禁止批量清理。不要将这些目录、数据库、凭据或原始执行日志上传到 Issue。

候选代码会在本机执行。只在受信任、低权限且不含生产凭据的开发环境运行。工作树隔离文件改动，不能替代操作系统沙箱。自动纠正后仍失败、全量测试失败、审查拒绝、凭据失效、分支冲突或 CLI 超时均会停止。执行器在调研前绑定分支和提交，恢复与推送前重新检查 Issue 归属及正文。已推送的任务只核对提交并补回填，同阶段评论用标记去重。
