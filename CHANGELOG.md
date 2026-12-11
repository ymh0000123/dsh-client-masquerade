# Changelog

本文件记录本插件的版本变更。格式参照 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/)。

本文件从 1.8.0 起建立，更早的版本按 git 提交历史回溯整理。

## [1.8.0] — 2026-11-29

适配 DeepSeek Harness 0.2.x（在 `0.2.2-rc.5` + `@earendil-works/pi-ai` 1.7.0 上验证），同时保持对 0.1.x 的完整支持。**这不是一次版本号升级**：三处补丁锚点全部漂移、宿主设置 API 被删、客户端注入契约变化，因此宿主侧、补丁层、客户端三块都做了双形态改造。

### Added

- `patches/patch-lib.js`：新增 0.2.x 的 UA 补丁形态。0.2.x 把 `requestHeaders` 改为往 `Headers` 实例上写归属头，且**同一行源码出现在两处**（请求路径与模型发现），补丁用 `replaceAll` 一次覆盖两处，逻辑为"已配置 `user-agent` 优先、归属头兜底"。
- `patches/patch-lib.js`：新增 `BODY_PARAMS_ANCHOR_02` / `BODY_PARAMS_PATCHED_02`。pi-ai 1.7 的 `buildParams` 不再 `return params`，而是返回 `{ params, hasPreferredStrictTools, providerThinkingLevel }`，并在 `tool_choice` 之后追加 `fallbacks`；注入调用相应挪到新 `return` 之前。
- `patches/patch-lib.js`：新增 `VARIANT_NATIVE` / `variantRetryNative()`。`@anionex/dsh-vision-toolkit` 0.1.50+ 已原生实现 `providerRetryPolicy(_provider)` 转发，识别到即报原生支持并跳过补丁；`unpatch` 不再可能误删上游代码。
- `patches/patch-lib.js`：`UA_PATCHES` 变体表 + `isUserAgentPatched()`，`applyPatch` 遍历变体并返回命中的运行时与命中次数，`revertPatch` 同时识别 `NEW` / `NEW_LEGACY` / `NEW_UNIFIED` 三种历史形态。
- `index.js`：`readSection()` 兼容 `settings.get(ns)` 与 0.2.x 的 `settings.describe()`（按 `ns === 'llm-pi-ai'` 取该行的 `value`）。0.2.x 已删除 `get()`；`mutate(ns, ops)` 签名未变，写入路径不变。
- `index.js`：`findPackageFile()` 统一解析 peer 包内文件——先 `require.resolve(pkg + '/package.json')`，再带 roots 解析，最后从插件目录、`cwd`、`argv[1]`、`require.main`、`$DSH_HOME` 逐级上溯 `node_modules`。`resolvePiAiLib` / `resolvePiAiMessagesApi` / `resolveVisionToolkitVariants` 全部改走它，因为 pi-ai 与 dsh-llm-pi-ai 并不总是导出可解析的 `package.json` 路径。
- `index.js`：`loadDefineTool()` 在 `@deepseek-ai/dsh-tools` 无法导入时回退到本地 `fallbackDefineTool()`（紧凑参数 spec → JSON Schema，透传 `output.render` / `execute`），`mask_client` 不再因布局差异整个消失。
- `client.js`：`exports.inject = ['slots', 'locale']`，并按 `ctx.slots ?? ctx.get('slots')` 取服务。0.2.x 以上下文属性暴露服务、且要等 entry 声明的服务就绪后才会赋值。
- `README.md`：新增「版本兼容」「适配 DeepSeek Harness 0.2.x」两节，含 0.2.x 变更对照表与已验证/未验证清单。
- `CHANGELOG.md`：本文件。

### Changed

- `package.json`：版本 1.8.0；`@deepseek-ai/dsh-llm` / `dsh-settings` / `dsh-tools` 三个 peer 范围由 `^0.1.0-rc.6` 放宽为 `>=0.1.0-rc.6 <0.3.0`，并新增 `engines.dsh` 同范围。`dsh plugin add` 用 `semver.satisfies(..., { includePrerelease: true })` 做门禁，该范围对 `0.1.0-rc.6`、`0.1.5-rc.1`、`0.2.2-rc.5`、`0.2.3-alpha.3` 均成立。
- `package.json`：`dsh.client.inject` 精简为 `["@deepseek-ai/dsh-client-ui-slots", "@deepseek-ai/dsh-client-locale"]`，去掉 0.2.x 已不存在的 `dsh-client-runtime`。
- `index.js`：`variantPatchState()` / `checkVariantRetryPatch()` 先判原生实现，原生时状态报 `{ supported: true, patched: true, native: true }`，启动自检也不再对被上游修好的包报警。
- `index.js`：`applyPatches()` / `revertPatches()` 对原生变体返回 `{ skipped: true, native: true }`，设置页据此显示「已应用（原生）」。
- `README.md`：修正排队策略的过期数字（此前写 10 次 / 1s→30s，实际自 1.5.1 起为 15 次 / 1s→45s，累计约 7-8 分钟）；补充 `dsh plugin allow-version --accept-risk` 的适用边界；标明动态插件模式仅适用于 0.1.x。

### Fixed

- 修正 0.2.x 上 provider 列表为空的问题（`settings.get()` 不存在导致读到 `{}`，伪装、排队、测试全部无法工作）。
- 修正 0.2.x 上 `fetch models` 仍带 `deepseek-harness` UA 的问题（模型发现路径的归属循环与请求路径是同源两行，只改一处不够）。
- 修正在 0.2.x 上 `mask_client` 可能注册失败的问题（`dsh-tools` 在部分 pnpm 布局下不可导入）。

### Verified

- `dsh plugin --profile web add <本地路径>` 通过，profile 的 `dsh.profile.bundles` 正确追加插件行。
- `dsh web` 启动打印 `dsh-client-masquerade ready: llm-pi-ai spoof controller active`；UA 补丁前后警告按预期出现/消失。
- `POST /dsh-client-masquerade/api` 的 `action=list` 正常返回 providers、`registeredRoutes`、三个补丁状态与 `sentinelTools`。
- `action=on provider=anyrouter preset=claude-code` 成功，14 个伪装头真实写入 profile 配置。
- 补丁往返：UA 命中 2 处，请求体走 pi-ai 1.x 分支，变体 `native: true, skipped: true`；两文件 `apply → revert` 均字节级还原。
- 单测 51 通过 / 1 失败 / 4 跳过（失败项为既有的退避抖动断言，与本次改动无关）。

### Not verified

- 0.2.x 上未用真实 Key 跑 `mask_client action=test`，因此「0.2.x + 请求体伪装」能否过 anyrouter 的 Claude Code 校验，只做了离线补丁正确性验证。
- 设置页未做浏览器内的逐卡片视觉确认（仅验证 RPC 与 bundle 加载）。
- 动态插件模式（`host.body.js` / `client.body.js`）未按 0.2.x 重写。

## [1.7.0] — 2026-08-29

### Changed

- 设置页重做为卡片式面板：顶部四格状态摘要（身份伪装 / 请求体 / 排队 / 补丁），下分身份伪装、请求体伪装、排队适配、运行时补丁、当前请求头五块。
- 状态徽标、KV 表、提示条统一走 `dsw` 设计令牌，深色/浅色主题一致。

## [1.6.0] — 2026-08-27

### Added

- **请求体伪装**：为任何 router 系网关按需注入 Claude Code 的请求体指纹（JSON 格式 `metadata.user_id`、客户端身份 `system` 块、Glob/Grep/Read 哨兵工具），解决"仅靠请求头永远过不去"的那一关。开关是内部头 `x-dsh-body-masquerade`，由补丁在发送前剥离。
- `mask_client action=body state=on|off`，以及设置页的请求体伪装卡片。
- `test` 的分类器：按该路线自身的伪装状态区分 `auth` / `policy-gate` / `body-fingerprint` / `queued`，并给出 `disguiseImplicated`。

### Fixed

- `test` 改为测试 agent 实际走的那条路由（`vision-toolkit-*` 包装变体），此前测的是上游，验证不到真正用到的路由。
- 哨兵工具的描述被替换为"不可用，请勿调用"。按抓包原样注入描述会让模型把它们当真能力调用，而 DSH 没有实现，表现为"模型已回复完但界面一直显示工作中"；网关只校验工具名，改写描述不影响放行。

## [1.5.2] — 2026-08-26

### Changed

- 将 vision-toolkit 变体转发补丁并入「一键应用全部补丁」，不再需要单独执行脚本。

## [1.5.1] — 2026-08-26

### Changed

- 排队策略放宽到 15 次重试 / 1s→45s（累计约 7-8 分钟），长于实测的真实 Claude Code CLI 重试窗口（约 10 次 / 3 分 45 秒）。

### Fixed

- `.gitignore` 排除抓包产生的敏感产物。

## [1.5.0] — 2026-08-26

### Added

- vision-toolkit 变体路由的重试策略转发补丁：`vision-toolkit-<上游>` 包装适配器此前未实现 `providerRetryPolicy`，导致排队策略永远到不了 agent 实际使用的路由（表现为"还是只重试 5 次"）。
- `queue` 动作支持变体路由 id，自动映射到上游写入（返回带 `upstream`）。
- `list` 输出 `registeredRoutes`，列出所有已注册路由（含变体）及其实际生效策略。

## [1.4.0] — 2026-08-26

### Added

- `list` 暴露 `registrationRetryPolicy`——agent 循环实际执行的策略，让"排队到底有没有生效"从猜测变为可验证。

## [1.3.1] — 2026-08-26

### Fixed

- `revertPatch` 识别旧版（<1.2.0）写入的等价形态，不再报 "neither the stock nor the patched requestHeaders block found"。

## [1.3.0] — 2026-08-26

### Added

- **排队适配**：`mask_client action=queue` 与设置页开关，把 provider 的 `retryPolicy` 写成排队策略，由 `dsh-llm-retry` 在失败步骤上带退避执行，让请求等到渠道空闲而不是默认约 30 秒就失败。

## [1.2.0] — 2026-08-26

### Fixed

- 刷新 claude-code 指纹；网关大面积故障时不再归咎于伪装，`test` 的分类会明确区分"网关自己不行"。

## [1.0.2] — 2026-08-16

### Added

- 设置页一键应用 / 还原 pi-ai user-agent 补丁（此前只能跑 CLI）。
- 插件启动自检：UA 补丁缺失时打印醒目警告。

### Fixed

- 预设改为携带真实 `user-agent`，否则按 UA 识别的网关仍会拒绝。
- 补丁 CLI 从脚本自身安装位置定位 `dsh-llm-pi-ai`，不再依赖当前工作目录。
- 设置页按钮与下拉框改用 `dsw` 设计令牌，深浅色主题下不再错色。

## [1.0.1] — 2026-08-15

### Fixed

- 宿主插件 ESM 加载。
- 切换 claude-code / codex 预设时清除另一套的残留头。
- claude-code 预设对齐真实 Claude Code CLI 的请求头。

## [1.0.0] — 2026-08-15

### Added

- 首个版本：把 `llm-pi-ai` provider 的伪装头写入配置并随请求上线，支持 claude-code / codex / 自定义预设，带中英双语设置页与 `mask_client` 工具。
- 可直接 `dsh plugin add github:ymh0000123/dsh-client-masquerade` 安装的 cordis bundle。
