/**
 * dsh-slow-mode — 漫长等待模式。
 *
 * 中转站响应慢时，DSH 会在流空闲超时或请求超时处断开请求。这个插件把
 * 每个 pi-ai 路由的 `streamIdleTimeoutMs` 与 `timeoutMs` 拉到 Node 定时器
 * 的上限，让慢请求有足够时间返回，而不是被提前掐断。
 *
 * 实现要点：
 * - 开关本身是一个 `.volatile()` 的 Config 字段，DSH 设置页据 schema 自动
 *   生成表单，因此本插件不需要浏览器半边（没有 client.js）。
 * - 真正的超时通过 `ctx.settings.mutate()` 写入 llm-pi-ai 条目。DSH 的
 *   settings 服务最终走 `configEditor.edit()`，也就是由官方配置编辑器去改
 *   profile 的 `cordis.patch.yml`：它保留文件里其余内容（注释、别的条目、
 *   `!!js` 表达式）并做 schema 校验，因此不会像手写 YAML 那样把文件写坏。
 * - pi-ai 的 provider 字典按 provider 与组合基底逐字段合并，所以只写这两个
 *   字段不会影响 baseURL / models / apiKeyEnv 等既有配置。
 * - 写入前先比对用户层现值，符合目标就跳过，避免「写入 → 触发配置更新 →
 *   再次写入」的自激循环。
 *
 * 诊断：每一步都追加到 `$DSH_HOME/slow-mode.log`。桌面端宿主不落盘插件
 * 的 logger 输出，没有这个文件就无法判断「开关读到了没有」「provider 找到
 * 了几个」「写入是否被拒」。
 */

import { appendFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import Schema from '@deepseek-ai/schemastery'

/** cordis 插件名，同时用作 roster 行 id。 */
export const name = 'slow-mode'

/** 需要 settings 服务才能读写配置层。 */
export const inject = ['settings']

/** Node.js 定时器上限；再大的值会被当作 1ms，约等于 24.8 天。 */
const MAX_TIMEOUT_MS = 2147483647

/** 每个 provider 上要被拉长的字段。 */
const TARGET_FIELDS = ['streamIdleTimeoutMs', 'timeoutMs']

/** 设置页里呈现的开关。`.volatile()` 让它无需重启本插件即可切换。 */
export const Config = Schema.object({
  enabled: Schema.boolean()
    .default(false)
    .description('把每个 LLM 路由的流空闲超时与请求超时拉到上限（约 24.8 天）。适合中转响应很慢、经常被中途掐断的情况。')
    .volatile(),
})

/** 诊断日志文件。写失败不能影响插件本身。 */
function diag(message) {
  try {
    const home = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
    appendFileSync(join(home, 'slow-mode.log'), `${new Date().toISOString()} ${message}\n`)
  } catch {
    /* 没有可写的 home 就不记 */
  }
}

/** 描述一个值用于日志，避免把整份 provider 配置写进去。 */
function shapeOf(value) {
  if (value === null) return 'null'
  if (Array.isArray(value)) return `array(${value.length})`
  if (typeof value === 'object') return `object{${Object.keys(value).join(',')}}`
  return typeof value
}

/**
 * 找出所有承载 pi-ai provider 字典的 settings 命名空间。
 * @param settings - settings 服务。
 * @returns 带有非空 `providers` 字典的描述符。
 */
function providerNamespaces(settings) {
  let all
  try {
    all = settings.describe()
  } catch (error) {
    diag(`describe 抛错: ${error instanceof Error ? error.message : String(error)}`)
    return []
  }
  if (!Array.isArray(all)) {
    diag(`describe 返回非数组: ${typeof all}`)
    return []
  }
  diag(`describe 返回 ${all.length} 个条目: ${all.map((d) => `${d.ns}[${shapeOf(d?.value?.providers)}]`).join(' ') || '(空)'}`)
  const hits = all.filter((descriptor) => {
    const providers = descriptor?.value?.providers
    return providers !== null
      && typeof providers === 'object'
      && !Array.isArray(providers)
      && Object.keys(providers).length > 0
  })
  diag(`匹配到 provider 容器: ${hits.map((d) => `${d.ns}(${Object.keys(d.value.providers).length})`).join(',') || '(无)'}`)
  return hits
}

/**
 * 计算把某个命名空间切到目标状态所需的路径操作。
 * @param descriptor - 该命名空间的描述符。
 * @param enabled - 是否为漫长等待模式。
 * @returns 需要写入的路径操作；已符合目标时为空数组。
 */
function planOps(descriptor, enabled) {
  const providers = descriptor.value.providers
  const userProviders = descriptor.user?.providers ?? {}
  const ops = []
  for (const provider of Object.keys(providers)) {
    const user = (userProviders !== null && typeof userProviders === 'object' ? userProviders[provider] : undefined) ?? {}
    for (const field of TARGET_FIELDS) {
      if (enabled) {
        if (user[field] === MAX_TIMEOUT_MS) continue
        ops.push({ op: 'set', path: ['providers', provider, field], value: MAX_TIMEOUT_MS })
      } else {
        if (user[field] === undefined) continue
        ops.push({ op: 'unset', path: ['providers', provider, field] })
      }
    }
  }
  return ops
}

/** @param ctx - cordis 上下文。 @param config - 本插件的 Config。 */
export function apply(ctx, config) {
  let running = false
  let again = false

  const run = async () => {
    if (running) {
      again = true
      return
    }
    running = true
    try {
      const enabled = config.enabled.get() === true
      diag(`run: enabled=${enabled}`)
      let written = 0
      for (const descriptor of providerNamespaces(ctx.settings)) {
        const ops = planOps(descriptor, enabled)
        diag(`  ${descriptor.ns}: 计划 ${ops.length} 项`)
        if (ops.length === 0) continue
        try {
          await ctx.settings.mutate(descriptor.ns, ops, descriptor.revision)
          written += ops.length
          diag(`  ${descriptor.ns}: 写入成功 ${ops.length} 项`)
        } catch (error) {
          diag(`  ${descriptor.ns}: 写入失败 — ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`)
        }
      }
      diag(`run 结束: 实际写入 ${written} 项`)
    } catch (error) {
      diag(`run 异常: ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`)
    } finally {
      running = false
      if (again) {
        again = false
        void run()
      }
    }
  }

  // apply 与 loader/volatile-update 都在 HMR 事务内部执行，此时直接调
  // settings.mutate 会被拒（HMR transactions cannot be nested）。dsh-hmr 用
  // AsyncLocalStorage 标记事务，而 ALS 会沿异步链传播，单纯的 setTimeout 逃不
  // 掉；必须走它自己的 executing.exit() 才能真正跳出事务上下文（HMR 内部
  // 处理配置事件时也是这么做的）。
  const hmr = ctx.get('hmr')
  const outside = (fn) => {
    const als = hmr?.executing
    if (als !== undefined && typeof als.exit === 'function') return als.exit(fn)
    return fn()
  }

  let timer
  const schedule = (reason) => {
    diag(`调度: ${reason}`)
    clearTimeout(timer)
    timer = setTimeout(() => { outside(() => { void run() }) }, 60)
  }

  ctx.on('loader/volatile-update', () => schedule('volatile-update'))
  ctx.effect(() => {
    schedule('apply')
    return () => { clearTimeout(timer) }
  })
}
