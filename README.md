<div align="center">

# dsh-lazy-tools

**为 DeepSeek Harness 提供的 CodeBuddy 风格延迟工具加载插件。**

一个 `tool_search` + `defer_execute_tool` 覆盖层，让工具 schema 在真正需要之前
不会进入模型上下文。

*让工具随用随载，为对话、代码和证据留出更多上下文*

[![CI](https://github.com/Polaris-Leo/dsh-lazy-tools/actions/workflows/ci.yml/badge.svg)](https://github.com/Polaris-Leo/dsh-lazy-tools/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%5E22.19.0%20%7C%7C%20%3E%3D24.0.0-brightgreen)](package.json)

[English](README.en.md)

</div>

---

> 本项目是 [studyzy/dsh-lazy-tools](https://github.com/studyzy/dsh-lazy-tools) 的社区分支，
> 由 Polaris-Leo 维护，npm 包名为 **`@nakiripolaris/dsh-lazy-tools`**。
> 原始设计与版权归上游作者所有，详见 [LICENSE](LICENSE)。

## 它是做什么的

大多数编码 Agent 会把**每一个**可用工具的 JSON Schema 都塞进提示词——
包括模型最终根本不会用到的工具。`dsh-lazy-tools` 颠覆了这个模型：工具
默认被**延迟（deferred）**，只有当模型主动请求时才进入上下文。

**装上即用、零配置**：默认延迟长尾工具，同时保留一组常驻编码核心
（`read`/`write`/`edit`/`bash`/`glob`/`grep`/`web_search`/`web_fetch`/
`ask_user_question`/`skill`，详见[默认行为](#默认行为)）。这个核心只是**起点**：
开启自动调优后，插件会按项目统计真实使用情况，把每个项目里最常用的工具设为
常驻、其余全部延迟——所以每个项目最终拿到的是适合它自己的那份配置。

完整 schema 只随常驻和已激活的工具提供。每份运行时索引最多 300 个 UTF-16
码元（不是 token 数）。最多 4 个工具且全部放得下时，直接展示名称和最多 60 个
字符的用途摘要。其余情况展示分组和本轮可能用到的工具名，最多 3 个。分组超过 6 个时省略数量。
只有 1–3 个分组时保留简短关键词提示，最多推荐 1 个名称，首位同分时不推荐。索引只取当前 agent 有权使用的工具。

`tool_search({group:"/"})` 列出一级组，包含可见的常驻工具和延迟工具，排除内部守卫。传入 `group:"files"` 后，如果有超过 5 个
工具且存在多个主题，会先列出二级路径。继续传入 `group:"files/search"` 即可
看到候选工具、状态和必填参数名。单一主题和小组直接列候选。分组浏览每页
最多 5 项，全目录浏览每页最多 10 项。分组名只能用于浏览。已知需求可直接
用 `queries` 搜索并激活，已知名称可直接精确激活。每条关键词查询默认只激活排名
第一的工具，预览默认返回前 5 项。可以显式设置 `top_k`。

例如，用户要看后台任务的输出，模型可以先用
`tool_search({list:true, queries:["后台任务输出"]})` 查看用途和必填参数名，
或用 `tool_search({list:true, group:"jobs"})` 浏览任务组。确定名称后，用
`defer_execute_tool({toolName:"queue_log"})` 激活示例工具，下一步按实际声明
传参调用。名称明确时可跳过搜索。激活本身不会执行业务操作。

插件为每个 agent 添加 DSH 作用域限制。原生模式通过工具声明直接调用，PTC 模式
通过 `run_code` 的 `tools:sdk` 声明和调用。搜索目录读取当前 agent 的工具，
并保留宿主设置的其他限制。

这是一个**纯粹的暴露控制层**：

- 延迟工具的定义和执行由注册该工具的宿主或插件负责。
- 被延迟的工具是注册表里的普通工具（宿主 composition、agent preset、MCP 等
  第三方工具皆可）；本插件从当前 agent 的注册表中读取它们的
  `name` / `description` / `parameters` 用于发现。
- 它**不代理执行**——`tool_search` 负责发现，两个守卫工具都可以激活。激活后
  模型直接调用该工具本身。

因为完全实现在 agent 层，它**适用于任何模型与任何提供商**（DeepSeek、
OpenAI、Anthropic、Gemini……），不依赖提供商原生的延迟工具协议（如
Anthropic `tool_reference` 或 OpenAI 的 deferred-tool input items）。

受限代理中的两个发现入口遵守该代理的工具限制。若不能搜索，获准的工具在第一步即可直接调用。Mnemon 启动空闲复查前会检查父会话，因此默认和项目自动调优的 `Defer(*)` 保留已获准的 `mnemon_runtime_memory`、`mnemon_document_search`、`mnemon_document_create` 和用于权限检查的 `mnemon_subagent_result`。针对具体工具或 `mnemon_*` 的延迟规则仍生效，可能使空闲复查不可用。

## 特性

- 🔍 **按需发现** — `tool_search({ list: true })` 分页列出当前 agent 可用的工具，
  浏览期间无需激活。也可通过精确工具名（`tool_names`）或关键词
  （`queries`，中英文均可）查找工具，命中即激活。
- ⚡ **懒激活** — 命中的工具记入该 agent 的激活集合，下一轮模型请求即可
  直接调用。
- ⚡ **按名激活** — `defer_execute_tool` 按精确工具名直接激活一个已知工具。
- 🧭 **按作用域生效** — 延迟规则与 DSH 的其他 `restrict` 规则共同生效。
- 🎛️ **灵活配置** — CodeBuddy 风格 `Defer(...)` / `NoDefer(...)` 模式，支持 `*`
  通配符。
- 🛡️ **自保守卫** — `tool_search` 与 `defer_execute_tool` 注册在 agent 自身作用域，
  永不被延迟；保留传输 `run_code` 同样被钉住，`Defer(*)` 无法把系统锁死。
- 📊 **按项目自动调优** — 启动后第一个汇报工作目录的会话会扫描该项目最近
  30 天的会话历史，统计 `tool/call` 频率，把最常用的 20 个工具设为常驻、其余
  全部延迟。
- 🗂️ **全局 + 项目级两层配置** — 你手写的全局 `defer`/`noDefer` 对所有项目
  生效。开启自动调优时，已保存的项目排名优先于全局配置。排名单独存储，全局配置保持原样。

## 安装

当前源码支持 **DeepSeek Harness `>=0.4.0-rc.1 <0.5.0-0`**。已在 0.4.0-rc.1 上验证原生和 PTC 模式下的工具隐藏与激活。测试使用模拟用例覆盖
类似 Chat 的工具白名单，以及类似 MCP 的加载器和 Agent 作用域工具注册。

DSH 0.4 的时间线工具默认保持可见。显式延迟规则仍然生效，旧版的官方工具名称也继续保留。

从 [npm](https://www.npmjs.com/package/@nakiripolaris/dsh-lazy-tools) 安装。使用其他
profile 时，将命令中的 `web` 替换为对应名称。

```bash
dsh plugin --profile web add @nakiripolaris/dsh-lazy-tools@0.5.7
```

从本地仓库构建并链接安装：

```bash
pnpm install --frozen-lockfile
pnpm run build
dsh plugin --profile web add "link:$(pwd)"
```

安装后重启该 profile。在 PTC 模式下，从 `run_code` 调用
`tools.tool_search(...)` 或 `tools.defer_execute_tool(...)`。Chat 等禁用
发现工具的模式沿用宿主的工具列表。DSH 自带的 MCP 加载器及其已经加载到
当前 agent 的工具保持可调用。

## 配置

**零配置即可用**：不写任何 `config` 时插件使用内置预设，装完就是这样。

### 默认行为

| | 内容 |
|---|---|
| 延迟 | `Defer(*)` —— 除守卫外全部延迟，模型按需 `tool_search` |
| 常驻可用 | `read`、`write`、`edit`、`bash`、`glob`、`grep`、`web_search`、`web_fetch`、`ask_user_question`、`skill` |
| 守卫（永不被延迟） | `tool_search`、`defer_execute_tool`、`run_code` |

> 上表是**全局默认**，也就是每个项目在还没被自动调优前的起点。开启自动调优
> （默认开启）后，某个项目一旦积累够历史，就会用该项目自己的统计结果覆盖它
> ——详见"配置分层"与"按项目自动调优"。想让所有项目都固定用这套默认，设
> `autoTune: false`。该开关即时切换当前会话的规则，重新启用时会恢复已保存的项目调优结果。

默认常驻集还包括 rc.4 官方工具，例如 `workflow` 和 `cordis_inspect`。Office 等动态工具仍由宿主按会话开放。每次搜索和激活会重新读取当前 Agent 的可见范围。

显式配置 `noDefer` 会替换默认常驻集。仅配置 `defer` 时保留默认常驻集，明确点名的工具除外。
`defer: []` 仍然是"不延迟任何工具"，`defer: ['glob']` 就是只延迟 `glob`
（不会因为 `glob` 在默认核心里而被重新保护）。

需要改默认时才写配置，位置是 profile 的 `cordis.patch.yml`（用户 patch 层）
中该插件的 `config` 字段，使用 CodeBuddy 风格语法：

```yaml
- id: lazy-tools
  name: '@nakiripolaris/dsh-lazy-tools'
  config:
    defer: ['glob', 'web_search', 'Defer(fetch_*)']
    noDefer: ['bash']
```

| 键 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `defer` | `string[]` | 见"默认行为" | 要延迟的工具名或 `Defer(pattern)` 条目。裸名等价于 `Defer(name)`。`*` 是唯一通配符——`Defer(*)` 延迟除守卫工具外的所有工具。 |
| `noDefer` | `string[]` | 见"默认行为" | 必须保持可直接调用的工具名或 `NoDefer(pattern)` 条目。裸名等价于 `NoDefer(name)`。**始终优先于 `defer`。** |
| `autoClassify` | `boolean` | `false` | 后台使用当前模型为未知的延迟工具分组。额外消耗 token，保存后生效。 |
| `autoTune` | `boolean` | `true` | 是否按项目会话历史生成并应用 `defer`/`noDefer`，见"按项目自动调优"。 |
| `autoTuneWindowDays` | `number` | `30` | 统计窗口天数。 |
| `autoTuneTopN` | `number` | `20` | 自动调优保留多少个最常用工具常驻。 |
| `autoTuneMinSamples` | `number` | `200` | 窗口内调用总数达到该值才允许改写配置。 |
| `toolRoutes` | 路由数组 | `[]` | 手动分组，重启后生效。分组和主题参与关键词排序。 |
| `idleTurns` | 非负整数 | `1` | 激活后连续多少轮未使用就重新延迟。设为 `0` 关闭自动卸载。 |
| `trimToolHistory` | 布尔值 | `true` | 精简旧发现结果、重复长文本、过期目录和已闭合的工具增删通知。 |
| `skillCatalogLimit` | 非负整数 | `0` | 技能目录预览最多显示多少项。`0` 使用 DSH 原生目录。 |

修饰符大小写不敏感（`defer(bash)` ≡ `Defer(bash)`）。优先级（从高到低）：
`noDefer` > `defer`。

> **想彻底关掉延迟加载？** 写 `defer: []` 就行，不需要额外的开关——空列表本身
> 就表示"不延迟任何工具"，再挂一个布尔开关只会和它互相矛盾。

### 长对话里的工具与历史

这两个选项在 profile 启动时读取。默认情况下，第 1 轮激活或调用的工具在第 2 轮仍可用。如果第 2 轮没有再激活或尝试调用它，第 3 轮开始时就从原生声明和 PTC 绑定移除。一次任务里的多个模型步骤只算一轮。常驻工具、宿主权限与其他 Agent 不受影响。

工具仍在允许访问的目录中。相关候选会标注需要重新加载。模型可用 `tool_search({queries:["搜索文件"]})` 查找，或用 `defer_execute_tool({toolName:"glob"})` 重新激活，在下一步按最新定义调用。若宿主已撤权或移除工具，插件不会恢复访问权。

当工具定义明确标记弃用别名、当前名在同一可见范围且参数结构相同时，普通搜索优先使用当前名。明确指定旧名仍可按原权限调用。分组浏览保留两者。长消息的候选排序同时参考开头和结尾，原文完整保留。

启用延迟加载且宿主提供计量服务时，插件只在其他运行环境信息相同且格式可识别时折叠被新目录取代的快照，保留最新目录和环境变化。已卸载工具的单项添加和移除通知成对折叠，保留尚未配对、混合或本轮通知。

对工具结果，插件保留当前轮和上一轮，精简更早的冗长查询回执。对其他工具，只折叠同名工具完全相同且至少 512 个 UTF-16 码元的成功单段文本，保留最新完整副本。唯一的业务结果、失败、图片和多段结果原样保留。替换仅作用于模型可见历史，原事件仍在会话日志中。关闭精简会停止后续替换，已经写入的替换仍然有效。

### 如何比较工具占用

默认预设保留官方工具和部分常用集成。要观察最大延迟范围，在隔离配置使用
`defer: ['Defer(*)']`、`noDefer: []` 和 `autoTune: false`。这会增加首次调用常用工具的步骤。
`autoClassify` 只负责给未固定路径的工具分类，无需开启它也能延迟加载。需要比较不同候选时
先用 `list: true` 预览。显式增大 `top_k` 或并列多个查询会加载更多完整定义，并增加后续步骤的输入。

### 按需发现技能

技能较多时，在 `lazy-tools` 的 `config` 中设置 `skillCatalogLimit: 4` 并重启 profile。
插件按 DSH 目录的顺序展示前 4 项，每项描述最多 120 字符。模型可以通过
`skill_search` 搜索该会话中 DSH 允许模型调用的技能，最多返回 5 项，然后用原生
`skill` 读取全文。用户仍可输入 `/技能名` 直接加载。若当前作用域无法调用原生
`skill` 或 `skill_search`，或 DSH 报告技能发现不完整，则保留宿主的目录。

`tool_search` 和 `skill_search` 都支持 `文件搜索` 这样的连续中文查询，也支持中英混合查询。精确名称优先。

这个选项通过 `cordis.patch.yml` 配置。建议在新会话比较开关前后的输入，旧会话中已写入的目录仍属于历史。

### 在界面里配置

Web / 桌面版还有一块可视化配置页，不用手写 YAML：打开 **设置（Settings）→ 插件
（Plugins）**，然后从下面**任意一个**入口都能进：

- **官方插件** 分组里的 **懒加载工具（Lazy tools）** 卡片 —— 与 **子智能体（Subagent）**
  插件的配置入口一致；
- **已安装** 分组里的 **`@nakiripolaris/dsh-lazy-tools`** 包卡片（点进去后，配置表单就在
  「包含的组件」列表上方）。

两处渲染的是**同一个表单、同一份草稿**：在哪边改都一样，保存也是一次写入。

> 为什么有两个入口：本插件是 profile 的**依赖**（`link:` 声明），插件页因此把它当作
> 「已安装的包」列出一张包卡片，同时又作为「官方插件」列出一张配置卡片。**子智能体**
> 不存在这个问题，因为它是应用自带的（未安装），根本不会有包卡片。两个入口都注册，
> 是为了让用户点进哪一张都能配置。

页面提供七个可编辑字段。`defer` 和 `noDefer` 是**逗号分隔**的输入框（例如
`Defer(*), web_fetch, glob`；也接受换行分隔，两者可混用。留空＝清除该键、回退到
组合层提供的值，而不是写入空数组）；`autoTune` 和 `autoClassify` 是开关，另有三个数字输入。
改动**点保存才生效**，离开页面即丢弃草稿。

未配置时，`defer` / `noDefer` 两个框会直接显示**当前实际生效的内置预设**
（`Defer(*)` 与那一串常驻工具），而不是空框——它们不算"已覆盖"，因此不带覆盖标记。
这样你看到的就等于插件真正在执行的值。

> **想彻底关掉延迟加载？** 把 `defer` 框清空保存即可（等价于 `defer: []`）。

> 为什么用逗号而不是"一行一个"：DSH 共用的 `SettingsValueField` 渲染的是单行
> `<input type="text">`，浏览器会把渲染值里的换行去掉。若用换行分隔，`bash, read`
> 会显示成 `bashread`，保存时被当成**一个**工具名写回去，直接破坏列表。

保存写进的是该插件在 profile patch 里的 `config`，也就是**全局层**；项目级覆盖仍由
自动调优写入 `~/.dsh/lazy-tools/projects.json`，界面上不会被改写。保存后配置**当场
生效**，不需要重启：插件每次都从实时配置重新解析延迟规则，保存会触发一次重新排名，
下一次请求就用新规则。

> 页面由插件自带的浏览器端一半提供（`dsh.client` 声明 + `lib/client.js`），只在 Host
> 真正加载了本插件时才出现；纯 headless 组合里不会有这张卡片。

## 配置分层：全局 Defer + 项目级 Defer

配置分两层。开启自动调优时，**项目级 > 全局**。

| 层 | 写在哪 | 谁写 | 作用范围 |
|---|---|---|---|
| **全局** | profile 的 `cordis.patch.yml` 里 `config.defer` / `config.noDefer` | 你手写 | 所有项目 |
| **项目级** | `~/.dsh/lazy-tools/projects.json` | 自动扫描生成 | 仅该项目 |

自动生成的条目里还记录了 `tunedAt`（上次刷新时间）、`sampleCalls`（参与统计的
调用数）和 `sessions`（会话数），方便你判断这条配置的新鲜度和可信度。

开启自动调优且项目存在已保存条目时使用项目配置，其余情况使用全局配置。
**自动调优只写项目级存储，绝不改动你的全局配置**——所以你在多仓库间切换时，
手写的全局规则不会被某个项目的扫描结果覆盖。

`projects.json` 的样子（键是项目的绝对路径）：

```json
{
  "version": 1,
  "projects": {
    "/Users/me/Code/api": {
      "defer": ["Defer(*)"],
      "noDefer": ["bash", "edit", "read"],
      "tunedAt": 1790000000000,
      "sampleCalls": 412,
      "sessions": 6
    }
  }
}
```

项目级条目是**整体替换**而非合并 `defer`/`noDefer`：否则全局的 `Defer(git_*)`
会继续在该项目生效，导致工具被两条规则同时延迟、无法按项目重新启用。全局中
与模式无关的开关（`autoTune*`）仍然沿用。

> 想清掉某个项目的自动调优？删掉 `projects.json` 里对应条目（或整个文件）即可，
> 该项目立即回退到全局配置。

## 按项目自动调优

启用后（默认开启），插件会**按项目**统计真实使用情况并生成项目级配置：启动后
第一个汇报工作目录的会话，触发一次对该项目最近 30 天会话历史的扫描。

**统计口径**

- 数据来自 DSH 落盘的会话日志（`~/.dsh/sessions/<项目目录>/`）。每个
  `tool/call` 事件记录一次工具调用。
- **`defer_execute_tool` 的一次调用，计入它激活的那个工具**——模型反复主动
  激活某个被延迟的工具，正是"它不该被延迟"的信号，因此会自动升为常驻。
- 按窗口内调用次数降序排序（次数相同按名称升序），取前 `autoTuneTopN` 个
  写入 `noDefer`，并设置 `defer: ['Defer(*)']` 延迟其余全部。

**三条安全边界**

- **一天只刷新一次**：条目里记录 `tunedAt`（上次刷新时间）。同一**本地自然日**
  内再次启动，直接沿用已有条目并**完全跳过扫描**，不读历史、不写盘。跨过本地
  零点（而非「满 24 小时」）后才会重新扫描。
- **样本不足不改写**：窗口内调用总数低于 `autoTuneMinSamples`（默认 200）时
  只记日志、保持现状（该项目继续用全局配置），避免用噪音覆盖你的配置。
- **只写自己的文件**：只动 `~/.dsh/lazy-tools/projects.json`，不碰 profile 配置。

按自然日而不是「满 24 小时」判定，是因为统计窗口本身以天为单位：昨天 23:00 调
过一次、今天 08:00 又启动，虽然只隔 9 小时，但数据窗口已经前移了一天，重新扫
描是有意义的。判定用本地日期分量比较（而非时间戳相减），因此在夏令时切换当天
（本地一天可能是 23 或 25 小时）依然正确。

若某天扫描后发现排序没变，条目只更新 `tunedAt` 时间戳，`defer`/`noDefer` 保持
不变——这样当天剩余时间同样被节流。

存储在插件安装时**同步读入内存**，因此会话的第一个请求就已经生效；同进程内某
项目扫描完成并写入后，会立即重新计算该项目 agent 的工具可见性，无需重启。单个
项目只调优一次（按进程内存记忆，含并发去重）；写入是原子替换，且多个项目并发
调优不会互相丢失条目。任何失败都被限制在后台任务内，不影响会话启动。

```yaml
# 调整调优参数
config:
  autoTuneTopN: 12          # 只常驻最常用的 12 个
  autoTuneWindowDays: 60    # 用 60 天历史
  autoTuneMinSamples: 50    # 小项目也允许调优
```

```yaml
# 完全关闭自动调优，只用你写的全局配置
config:
  autoTune: false
```

```yaml
# 典型用法：全局给一套保守规则，让自动调优在各项目里细化
config:
  defer: ['Defer(*)']
  noDefer: ['bash', 'read', 'edit', 'write']
```

### 示例

```yaml
# 把默认核心换成只有 bash 常驻（其余仍然全部延迟）
config:
  noDefer: ['bash']
```

```yaml
# 只延迟这两个，其余保持可见
config:
  defer: ['glob', 'web_search']
```

```yaml
# 延迟所有 fetch_* / web_* 工具，始终保持 bash 可用
config:
  defer: ['Defer(fetch_*)', 'Defer(web_*)']
  noDefer: ['bash']
```

```yaml
# 延迟除守卫工具对（tool_search / defer_execute_tool）之外的一切
config:
  defer: ['Defer(*)']
```

```yaml
# 延迟一切，但保留一小组常驻核心工具（noDefer 优先于 Defer(*)）
config:
  defer: ['Defer(*)']
  noDefer: ['read', 'write', 'edit', 'bash']
```

```yaml
# 按前缀延迟 MCP 网关工具
config:
  defer: ['mcp*']
```

## 工作原理

| 组件 | 作用 |
|---|---|
| `tool_search` | `{ list: true }` 按名称浏览当前目录，每页最多 10 项，展示用途、必填参数名和状态。加上 `group`、`queries` 或 `tool_names` 可只读筛选，翻页时保留筛选条件。用返回的 `nextAfter` 作为下次调用的 `after` 获取下一页。省略浏览参数时，`queries` 按中英文关键词搜索待激活工具并激活命中项，`tool_names` 按精确名称激活。结果文本最多展示 10 项，浏览时描述最多 120 字符。激活后只报告名称、状态和必要提示，完整定义随下一步请求提供。 |
| `defer_execute_tool` | 按精确工具名激活一个延迟工具，使模型可直接调用。适合激活已知名字的工具。 |
| 隐藏 | DSH 的作用域限制从原生工具声明和 PTC 程序绑定中移除尚未激活的继承工具。 |
| 拦截 | DSH 在工具派发时拒绝调用该步骤未声明的工具。 |
| 激活 | 命中的工具记入该 agent 的激活集合，从下一轮模型请求开始出现在工具列表中，可直接调用。 |
| 解析生效配置 | 开启自动调优且该 agent 的 `cwd` 有已保存的项目结果时使用项目配置，其余情况使用全局配置。插件安装时同步读入，首个请求即可生效。 |
| 自动调优 | 会话创建时（每个项目每天最多一次）在后台扫描该项目历史，把排名前 N 的工具写入项目级存储，并立即重算该项目 agent 的可见性。 |

### 后台自动分类工具

在插件设置中打开**后台自动分类工具**并保存，或设置 `autoClassify: true`。默认关闭。
启用后，插件检查当前 Agent 可见的延迟工具，跳过内置路由和手动指定的 `toolRoutes`。
新工具立即有本地分组，可直接搜索。工具变化时合并约 100 毫秒内的新增项，每批最多 8 个。
当前 Agent 忙时等它空闲，每轮结束后再核对一次，包括中断的回合。没有可用 Agent 时不会单独创建聊天。

后台请求会向当前模型发送工具名、截短的描述和最多 12 个参数的名称、类型、必填标记与描述。
请先确认这些字段适合发送。请求不附带聊天历史、实参、默认值或执行结果，不授予工具权限。
分类结果影响浏览路径和关键词排序，不修改权限。适配器明确提供 `off` 时，仅在分类请求中关闭推理，限制输出为 512 token。
否则优先使用适配器提供的 `minimal` 或 `low` 推理档位，保留 4096 token 上限。
后台任务记录会区分请求失败、超时、输出截断、空回复、编号缺失和分类格式错误。
只采纳正常结束且能按编号匹配的有效分组，自动重试只发送未成功的定义，不回传模型原文。

### 在插件设置中查看和管理分类

打开 **插件 → 工具分类树** 直接搜索和筛选工具。条目数随筛选变化，工具总数按名称去重。点击「懒加载设置」进入包配置。原来的「插件 → 我的 → 懒加载工具」及包配置中的面板仍可使用。三个入口共享配置草稿和权限。进度、分类树和任务记录不会写入聊天、系统提示词或工具定义。

- **工具分类树**按分组和子类展开，支持搜索名称、用途或路径，按内置、手动、AI、本地来源筛选。工具总数按名称去重，同名工具在不同 Agent 中的分组或加载状态可能不同。没有 Agent 时显示已注册的工具，不创建会话。只有 DSH 识别的所有者可查看面板，执行操作还需要设置可写。
- **AI 分类进度**统计各活跃 Agent 可用且需要分类的定义，按定义和模型去重。内置、手动指定和常驻工具不计入分母。没有可用模型时等待。后台任务记录保留本次启动最近 30 个批次的时间、模型、耗时、处理数量和错误类别。
- **刷新工具**重新核对范围。保存配置后可**重试失败项**或**重新分类**。确认时请核对数量和模型，后台调用可能产生费用。重新分类期间保留有效的旧路由，失败也可继续使用。写入缓存失败时会标记仅在内存中生效的分类数量，下一批写入时会重试保存仍在范围内的分类。

匹配相同模型和定义摘要时复用缓存。`DSH_HOME/lazy-tools/tool-routes.json` 只保存指纹和路由，
最多 2,048 条。超出自动分类容量的定义使用本地分组。失败项约 2 秒后重试一次。若再次失败，自动分类可在 5 分钟后随刷新重试。手动操作在本次运行期间停止，需重新确认才会再次发起。已有分组仍可使用。
关闭开关会取消排队和在途请求，恢复本地分组，保留磁盘缓存。

### 离线分组

内置路由由无工具权限的 DSH Agent 根据 rc.4 标准工具名称和描述一次性分类，
经过核对后随插件发布。默认不为分类调用模型。新增工具
按名称和描述本地归类。自定义部署可让可信 Agent 对已审核的名称和简述按用途
分类，每个名称只出现一次。检查输出后，在 `lazy-tools` 的 `config` 下加入以下配置。

```yaml
toolRoutes:
  - route: files/archive
    names: [archive_find, archive_read]
```

一级组支持 `files`、`jobs`、`agents`、`planning`、`communication`、
`development`、`media`、`web`、`data`、`memory`、`office` 和 `other`。主题以小写英文字母
开头，最多 24 位，可包含小写字母、数字、下划线和连字符。忽略无效路径。
同名以最后一条有效规则为准。分组不修改激活策略或权限。

### 流程

```
Prompt: 守卫和常驻核心的 schema，加上按需工具的用途索引
   │
   ▼
model: tool_search({ tool_names: ["todo_write"] })
   │  └─ 返回匹配状态，并把它记入该 agent 的激活集合
   ▼
下一轮: model 直接调用 todo_write（完整 schema 已进入工具列表）
```

## 设计约束与已知限制

- **激活后下一个模型步骤生效。** 当前请求的工具声明和 PTC 绑定已经固定。
  等搜索或激活结果返回后，再在下一个模型步骤调用该工具。
- **目录始终可查。** 已激活项保留在索引中，避免每次激活都追加整份目录。可直接调用的工具以当前声明为准。
  `tool_search` 可分页查看当前注册表中的完整目录。宿主若使用完整自定义系统提示，
  模型仍可从 `tool_search` 的工具说明找到浏览方式。
- **作用域限制可以叠加。** 插件在当前 agent 的注册表中添加限制，和宿主、
  父级作用域的限制同时生效。其他限制已拒绝的工具不会出现在当前 Agent 的工具目录中，
  按精确名查询会返回 `not_found`（不复述其存在）。普通的延迟工具不会返回
  `not_found`：命中后状态是 `loaded`，本来就是常驻或已激活的是 `already_loaded`。
- **不区分工具的来源平面。** 宿主 composition、agent preset（Web/Desktop 的
  模型可见工具全部由 preset 挂载）、MCP 服务器，以及 agent 创建之后才注册的
  工具，走的是同一套延迟/搜索逻辑。
- **PTC 模式通过 `run_code` 调用。** 模型在程序中调用 `tools.tool_search(...)`，
  激活的工具从下一步开始出现在 SDK 绑定中。
- **状态不跨会话持久化。** 已加载的工具集仅在当前进程内生效；resume / fork
  后新 agent 会重新按配置延迟。这是为了避免外部插件写入未在
  `KNOWN_SESSION_EVENT_TYPES` 注册的自定义会话事件。
- **不接管 agent 自身作用域的工具。** 注册在该 agent 自己的 scope 里的工具
  （`tool_search` / `defer_execute_tool` 自身就是）始终可见；`Defer(*)` 对它们
  无效。
- **自动调优依据的是「已有历史」。** 触发时机是会话创建，此刻新会话还没有任何
  工具调用，所以统计的是该项目**此前**的记录。刚启用的项目要积累到
  `autoTuneMinSamples` 次调用才会被调优；在此之前一直用全局配置。
- **项目级配置按绝对路径索引。** 移动或重命名项目目录后，旧条目不再匹配该
  项目（它会回退到全局配置并重新开始统计）。需要时手工迁移
  `~/.dsh/lazy-tools/projects.json` 里的键，或删掉旧条目重来。
- **自动调优不影响其他插件。** 它只写插件自己的存储文件，不注册任何会话事件，
  也不修改 DSH 的配置文档，因此不会与其他插件或 DSH 版本校验冲突。

## 开发

```bash
pnpm install
pnpm run typecheck        # TypeScript 类型检查（src）
pnpm run typecheck:tests  # TypeScript 类型检查（tests）
pnpm test                 # vitest 单元 + 集成测试
pnpm run lint             # oxlint
pnpm run build            # tsc + tsdown 打包到 lib/
pnpm run verify:client    # 校验构建出的浏览器端 bundle 是否符合内核契约
pnpm run check            # 以上全部串起来跑一遍
```

`verify:client` 值得单独说明：界面能否出现，取决于 `lib/client.js` 是否满足
**浏览器内核**的三条约定——用包名注册 factory、只 require 内核已提供的模块、导出
`apply`/`inject`。这些约定只在浏览器里强制，构建阶段不报错，所以一个打包失误的
表现是"用户打开界面白屏"，而 `pnpm run check` 全绿。该脚本把真实构建产物放进一个
替身模块加载器里执行，把这类问题变成一次可复现的失败。

> 改完浏览器端后，**已在运行的 DSH 窗口不会自动出现新页面**：客户端插件图在启动时
> 合成，且包元数据会缓存"该包不是客户端插件"这一否定结论直到重启。重启 DSH 即可
> （见"在界面里配置"）。

贡献流程、目录结构、以及在真实 Harness 里试插件的步骤见
[CONTRIBUTING.md](CONTRIBUTING.md)；版本变更记录见 [CHANGELOG.md](CHANGELOG.md)；
安全问题请按 [SECURITY.md](SECURITY.md) 私下报告。CI 在 Node 22 / 24 上跑
lint、两次类型检查、测试与构建（见 [.github/workflows/ci.yml](.github/workflows/ci.yml)）。

## License

本项目以 MIT 许可证发布（见 [LICENSE](LICENSE)）。
