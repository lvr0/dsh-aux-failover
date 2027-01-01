# dsh-aux-failover

[English](#english) · 中文

为 DeepSeek Harness (DSH) 提供的辅助模型失败轮转插件：会话标题、翻译、时间线报告、自动审查等带 `purpose` 标记的辅助模型请求，在**尚未输出真实内容**前失败时，按配置的候选顺序自动换下一个供应商 / 模型重试。主会话模型（用户的对话模型）永远不会被改写。

> 这是一个社区插件，与 DeepSeek 官方无关。

## 人话版（这个插件帮你做什么）

DSH 会让一个「辅助模型」帮忙做小事：给会话起标题、翻译、写时间线报告…… 以前这个模型报错（模型没加载、额度用完、网络出错等），这些小事就失败了。装上这个插件以后，它会自动按你排好的顺序换下一个模型再试，直到成功；你不用自己去设置里换模型，也不用担心标题变回一句话。它**不会**换掉你正在聊天的主模型，也只在辅助任务还没开始输出内容时才会换。

想调整顺序，去 **插件 → 辅助模型失败轮转**：用鼠标拖动模型排序；一次勾选多个模型加入或删除；点「测试」看某个模型能不能正常起标题。

## 功能

- 只处理带 `purpose` 的辅助请求，无 `purpose` 的主会话请求完全不受影响。
- 失败判定：`finish` 为 `error`、流抛出异常、或流结束前没有产出内容时，换下一个候选。
- 只有真实输出增量（`text-delta`、`reasoning-delta`、`tool-call-delta`、`block-end`）才算“已输出”；失败前的 `usage`、`block-start` 等结构块会先缓冲，失败时丢弃。一旦真实内容已交给调用方，就不再切换，避免把两个模型的输出拼在一起。
- 调用方取消（`aborted`）不切换。
- 候选顺序：先尝试请求原本的路线，然后按候选列表中该路线之后的顺序继续，到末尾后回到列表开头。
- 若下一个候选不支持继承来的 `reasoningEffort`，会自动去掉该等级重试一次（使用适配器默认等级）。
- 插件页详情卡片（只注册在 插件页 的 `plugins.bundle.config` 插槽，不占用设置页）：
  - 候选列表：鼠标拖动左侧手柄排序（↑↓ 按钮作为键盘/无障碍备选）、复选框多选、全选、批量删除所选。
  - 从模型目录加入：按供应商分组列出所有模型，可跨供应商多选，支持搜索、按供应商全选，一次加入所选；已加入的模型会标注并禁用。
  - 逐条“测试”：使用 DSH 官方会话标题生成提示词与请求格式测试该路线能否正常生成标题；测试请求的 `purpose` 为 `aux-failover-test`，不会轮转，方便定位是模型问题还是轮转问题。

## 安装

前提：DSH 的引擎版本满足 `engines.dsh`（`>=0.4.0-rc.1 <0.5.0-0`）。

在 DSH 的 **插件页 → 添加插件** 里选择本仓库的本地目录或仓库地址（如 `git+https://github.com/lvr0/dsh-aux-failover.git`）即可。

安装后到 **插件 → 辅助模型失败轮转** 的详情页管理候选列表。官方辅助模型（设置 → 模型）里的共享默认模型与推理等级仍由 DSH 自身管理，本插件不修改它们。

## 配置

`cordis.patch.yml` 给出的默认配置：

```yaml
- insert:
    - id: aux-failover
      name: dsh-aux-failover
      config:
        enabled: true
        verbose: false
        candidates:
          - provider: deepseek-account
            model: deepseek-flash
          - provider: deepseek-official
            model: deepseek-flash
```

- `enabled`：是否启用轮转。
- `verbose`：为 `true` 时把诊断日志追加到插件目录的 `aux-failover.log`（本地调试用，已在 `.gitignore` 中排除）。
- `candidates`：候选路线（`provider` + `model`），顺序即回退顺序。可用详情页卡片编辑并保存。

即使 `enabled` 为 `false` 或候选为空，插件页的 HTTP 路由仍然可用，方便重新启用或补候选。

## 官方标题提示词

测试按钮使用的 system 提示词来自 DSH 安装包 `@deepseek-ai/dsh-session-title-first-prompt-llm`（`@deepseek-ai/dsh-base` 的默认配置：`targetWords: 5`、`targetCjkCharacters: 10`、`maxOutputTokens: 4096`、`timeoutMs: 60000`），原文：

```text
Create a concise title for an AI coding-assistant session from the supplied human messages.
Return only the title on one line, **in plain text of natural language**, with no quotes, prefix, explanation, Markdown, XML, or terminal control codes. No code is allowed.
Use the language of the messages.
Aim for about 5 words in non-CJK languages or 10 CJK characters.
If the messages give little to name, still return a short best-effort title, such as Greeting, instead of explaining.
```

用户消息也按官方格式用 JSON 数组包装：`Generate the session title from this JSON array of human messages:\n[{"seq":1,"text":"…"}]`。DSH 没有提供中文版官方提示词，标题语言由消息语言决定。

## 已知限制

- 仅在辅助请求失败且**尚未输出真实内容**时切换；已开始输出后报错不会切换。
- 初始路线由 DSH 官方辅助模型设置决定；本插件只负责失败后的回退。
- 插件界面目前为中文文案。
- 仅对带 `purpose` 的请求生效。

## 开发与测试

```bash
npm test
```

测试使用 Node 内置 `node:test` 与 mock 上下文，不需要安装依赖，也不会发起真实的模型调用。

## 许可证

[MIT](./LICENSE)

---

## English

`dsh-aux-failover` is a DeepSeek Harness (DSH) community plugin that rotates purpose-tagged auxiliary model requests (session titles, translation, timeline reports, auto review, …) to the next configured candidate when a call fails before producing real output. Main conversation requests are never touched.

### What it does, in plain words

DSH asks a separate "auxiliary" model to do small jobs such as naming a session, translating, or writing timeline reports. If that model fails (model not loaded, quota exhausted, network error, …), the job used to fail too. With this plugin, DSH automatically tries the next model in your list until one works — you don't have to change settings by hand. Your main chat model is never switched, and switching only happens when an auxiliary request fails before any real output has been produced.

On the Plugins page card you can drag models to reorder them, tick several to add or remove at once, and press Test to check whether a model can produce a session title.

- Only `usage` / `block-start` chunks may precede an error without blocking rotation; once real output chunks have been delivered, the plugin stops rotating.
- Cancellation is respected; candidate order starts at the requested route, then continues through the configured list and wraps around.
- If a candidate rejects the inherited reasoning effort, it is retried once without that effort.
- The plugin card lives only on the Plugins page: drag to reorder, multi-select to delete, and multi-select from a grouped live model catalog (with search and per-provider select-all) to add.
- The test button uses the official DSH first-prompt title prompt and JSON framing (`maxTokens` 4096, 60 s timeout) and never rotates.

Install through the DSH Plugins page (local directory or git URL). The official auxiliary model settings stay in Settings → Models. Tested against DSH in the `engines.dsh` range declared in `package.json`. UI strings are Chinese for now.

MIT licensed.
