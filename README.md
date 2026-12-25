# dsh-slow-mode

[中文](README.zh.md) | English

When a relay/gateway is slow, DSH cuts the request at the "stream idle timeout" or "request timeout".
This plugin adds a switch that raises every LLM route's timeouts to the Node timer maximum
(`2147483647` ms, ~24.8 days) so a slow request gets to finish its sentence.

## Where the switch is

**Settings → Plugins → Slow mode**.

The switch is rendered automatically from this plugin's `Config` schema — no browser half needed,
no restart either.

## What it changes

It writes the `llm-pi-ai` entry through DSH's official `configEditor` (`ctx.settings.mutate`), ending
up in the `llm-pi-ai` row's `config` inside the profile's `cordis.patch.yml`:

| Field | Default | When on |
|---|---|---|
| `streamIdleTimeoutMs` | 300000 (5 min) | 2147483647 |
| `timeoutMs` | unset (fetch default) | 2147483647 |

Only those two fields are written. The pi-ai provider dictionary merges **field by field** per
provider and composition base, so existing settings such as `baseURL`, `models`, `apiKeyEnv` and
`defaultInput` are completely untouched. The write goes through the official config editor, which
preserves comments, other entries and `!!js` expressions in the file.

## Turning it off

Flip the switch off: the plugin `unset`s those two fields from the settings layer and you are back
to DSH's defaults (5-minute idle timeout).

## Caveats

- Raising the timeout only fixes "DSH gave up too early". If the gateway itself returns `504` or just
  drops the stream, the plugin can't help.
- At the maximum timeout a stuck request also takes a very long time to fail; if things are only
  occasionally slow, turn it off when you're done.
- `2147483647` is the legal maximum for `setTimeout` — anything larger is treated as 1 ms, so don't
  raise it further.

## License

MIT
