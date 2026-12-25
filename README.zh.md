# dsh-slow-mode（漫长等待模式）

[English](README.md) | 中文

中转站响应慢的时候，DSH 会在「流空闲超时」或「请求超时」处把请求掐断。这个插件提供一个开关，
一键把所有 LLM 路由的超时拉到 Node 定时器的上限（`2147483647` ms，约 24.8 天），让慢请求把话说完。

## 开关在哪

**设置 → 插件 → 漫长等待模式**（Settings → Plugins → Slow mode）。

开关由本插件的 `Config` schema 自动渲染，不需要浏览器半边，也不需要重启。

## 它改了什么

写入的是 llm-pi-ai 条目，走 DSH 官方的 `configEditor`（`ctx.settings.mutate`），
最终落在 profile 的 `cordis.patch.yml` 里那一行 `llm-pi-ai` 的 `config`：

| 字段 | 默认 | 开启后 |
|---|---|---|
| `streamIdleTimeoutMs` | 300000（5 分钟） | 2147483647 |
| `timeoutMs` | 未设置（跟随 fetch 默认） | 2147483647 |

只写这两个字段。pi-ai 的 provider 字典按 provider 与组合基底**逐字段合并**，
所以 `baseURL`、`models`、`apiKeyEnv`、`defaultInput` 等既有配置完全不受影响。
写入由官方配置编辑器完成，会保留文件里的注释、其它条目和 `!!js` 表达式。

## 关闭

把开关关掉，插件会把这两个字段从设置层 `unset`，回到 DSH 的默认行为（5 分钟空闲超时）。

## 注意

- 拉长超时只解决「DSH 这边等不及」。如果中转站自己返回 `504` 或直接断流，插件无能为力。
- 超时拉到上限意味着请求卡住时也要等很久才失败；如果只是偶尔慢，建议用完就关。
- `2147483647` 是 `setTimeout` 的合法上限，超过会被当成 1ms，所以不要再往上调。
