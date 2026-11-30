import { existsSync, readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export const name = 'dsh-lazy-tools-shenji'

// tools / systemPrompt 是硬依赖。webServer 是软依赖（headless 模式没有它），
// 硬列进去会让插件永远卡在未激活，所以走 ctx.inject(['webServer'], …) 可选挂载。
export const inject = ['tools', 'systemPrompt']

const SEARCH = 'tool_search'
const CONFIG_PATH = join(homedir(), '.dsh', 'lazy-tools.json')
const STATE_PATH = join(homedir(), '.dsh', 'lazy-tools.state.json')

/** 默认配置：首次运行写到 CONFIG_PATH，之后以文件为准。 */
const DEFAULT_CONFIG = {
  enabled: true,
  enabledForSubagents: false,
  persistActivation: true,
  persistScope: 'cwd',
  residentGroups: ['core', 'network', 'context', 'jobs'],
  groups: {
    core: {
      name: '核心',
      match: ['read', 'write', 'edit', 'grep', 'glob', 'bash', 'pwsh', 'ops_bash', 'gitbash_native', 'gitbash_to_native_path', 'working_directory', 'load_workspace_dependencies', 'ask_user_question', 'todo_write', 'skill', 'present', SEARCH],
    },
    network: { name: '网络', match: ['web_fetch', 'web_search'] },
    context: { name: '上下文', prefix: ['acp_'], match: ['compress', 'decompress', 'search_context'] },
    jobs: { name: '后台任务', prefix: ['job_'] },
    'subagent': { name: '代理团队', prefix: ['subagent', 'team_'], match: ['send_message', 'list_agents', 'wait_agent', 'list_subagent_models', 'spawn_teammate', 'interrupt_agent'] },
    mnemon: { name: '记忆', prefix: ['mnemon_'] },
    serene: { name: '情感', prefix: ['serene_'] },
    'session': { name: '会话', prefix: ['session_'] },
    'computer-use': { name: '桌面', prefix: ['computer'], match: ['windows', 'ui_elements', 'open_application', 'app_skill', 'clipboard', 'request_access', 'switch_display', 'list_granted_applications'] },
    'novel-forge': { name: '小说', prefix: ['novel_'] },
    'bili-eyes': { name: 'B站', prefix: ['bili_'] },
    schedule: { name: '定时', match: ['schedule_create', 'schedule_edit', 'schedule_list', 'schedule_view'] },
    wechat: { name: '微信', match: ['notify_wechat', 'send_to_wechat', 'model_control'] },
    purge: { name: '维护', prefix: ['purge_'] },
  },
  aliases: {
    '存文件': 'write', '写文件': 'write', '保存': 'write',
    '读文件': 'read', '看文件': 'read', '打开文件': 'read',
    '改文件': 'edit', '修改': 'edit',
    '搜内容': 'grep', '搜索内容': 'grep', '找内容': 'grep',
    '找文件': 'glob', '列文件': 'glob',
    '跑命令': 'bash', '执行命令': 'bash', '命令行': 'bash',
    '网页': 'web_fetch', '抓网页': 'web_fetch', '上网查': 'web_search',
    '正文': 'novel_write_chapter', '写章': 'novel_write_chapter', '写正文': 'novel_write_chapter',
    '账本': 'novel_ledger', '伏笔': 'novel_ledger',
    '简报': 'novel_briefing', '写前': 'novel_briefing',
    '细纲': 'novel_outline', '大纲': 'novel_outline',
    '人物卡': 'novel_character', '角色': 'novel_character',
    '截图': 'computer', '点一下': 'computer', '看屏幕': 'computer',
    '打开软件': 'open_application', '开应用': 'open_application',
    '记一下': 'mnemon_remember', '记住': 'mnemon_remember',
    '想不起': 'mnemon_recall', '回忆': 'mnemon_recall', '查记忆': 'mnemon_recall',
    '看视频': 'bili_look', '搜视频': 'bili_find',
    '发消息给子代理': 'send_message', '派任务': 'subagent',
  },
}

function readJson(path, fallback) {
  try {
    if (!existsSync(path)) return fallback
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return fallback
  }
}

function writeJson(path, value) {
  try {
    mkdirSync(dirname(path), { recursive: true })
    // 先写同目录临时文件再 rename：多 agent 并发写同一个 state.json 时不会读到半截内容
    const tmp = `${path}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8')
    renameSync(tmp, path)
    return true
  } catch {
    return false
  }
}

/** 描述太长会把 tool_search 的返回撑爆，统一截断。 */
function clip(text, max = 90) {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim()
  return value.length > max ? `${value.slice(0, max)}…` : value
}

export function apply(ctx) {
  // 首次运行写出配置模板
  if (!existsSync(CONFIG_PATH)) writeJson(CONFIG_PATH, DEFAULT_CONFIG)
  const cfg = { ...DEFAULT_CONFIG, ...readJson(CONFIG_PATH, {}) }
  if (cfg.enabled === false) return

  const groups = cfg.groups ?? DEFAULT_CONFIG.groups
  const aliases = cfg.aliases ?? {}
  const residentGroups = new Set(Array.isArray(cfg.residentGroups) ? cfg.residentGroups : DEFAULT_CONFIG.residentGroups)
  const states = new Map()

  const warn = (message) => {
    try { ctx.logger?.warn?.(`lazy-tools-shenji: ${message}`) } catch {}
  }

  /**
   * 工具归哪一组。判定与配置文件里的书写顺序无关：
   *   精确 match 最优先 > 前缀最长者赢 > 都没命中就 auto: 兜底。
   * 「最长前缀赢」是为了两个插件前缀互相包含时不被短的那个抢走
   * （`computer` 和 `computer_use_` 同时存在，后者赢）。
   */
  function groupIdOf(toolName) {
    let best
    let bestScore = -1
    for (const [id, group] of Object.entries(groups)) {
      let score = -1
      if (Array.isArray(group.match) && group.match.includes(toolName)) {
        score = 100000
      } else if (Array.isArray(group.prefix)) {
        for (const p of group.prefix) {
          if (typeof p === 'string' && p !== '' && toolName.startsWith(p) && p.length > score) score = p.length
        }
      }
      if (score > bestScore) { bestScore = score; best = id }
    }
    if (best !== undefined) return best
    // 未归类：按工具名第一段自动成组，新插件零配置也能归位
    const cut = toolName.indexOf('_')
    return `auto:${cut > 0 ? toolName.slice(0, cut) : toolName}`
  }

  /** 这个工具被哪些「用户配过的组」同时命中——用来报重叠。 */
  function matchingGroups(toolName) {
    const hits = []
    for (const [id, group] of Object.entries(groups)) {
      if (Array.isArray(group.match) && group.match.includes(toolName)) { hits.push(id); continue }
      if (Array.isArray(group.prefix) && group.prefix.some((p) => typeof p === 'string' && p !== '' && toolName.startsWith(p))) hits.push(id)
    }
    return hits
  }

  function groupLabelOf(id) {
    const named = groups[id]?.name
    if (typeof named === 'string' && named !== '') return named
    return id.startsWith('auto:') ? `自动:${id.slice(5)}` : id
  }

  /**
   * 点亮记录的键：persistScope 决定存在哪一档。
   *   session — 每个会话各算各的（session id）
   *   cwd     — 按工作目录，换目录换一份（默认）
   *   global  — 全机一份，任何会话任何目录共用
   */
  function persistKey(state) {
    const scope = String(cfg.persistScope ?? 'cwd')
    if (scope === 'global') return '(global)'
    if (scope === 'session') {
      const id = state.agent.session?.id
      return typeof id === 'string' && id !== '' ? `session:${id}` : '(default)'
    }
    const cwd = state.agent.session?.header?.cwd
    return typeof cwd === 'string' && cwd !== '' ? `cwd:${cwd}` : '(default)'
  }

  function loadPersistedGroups(state) {
    if (cfg.persistActivation === false) return []
    const all = readJson(STATE_PATH, {})
    const saved = all[persistKey(state)]
    return Array.isArray(saved) ? saved : []
  }

  function persistGroups(state) {
    if (cfg.persistActivation === false) return
    try {
      const all = readJson(STATE_PATH, {})
      all[persistKey(state)] = [...state.activatedGroups]
      writeJson(STATE_PATH, all)
    } catch {}
  }

  function isSubagent(agent) {
    const depth = agent.session?.header?.delegationDepth
    return typeof depth === 'number' && depth > 0
  }

  ctx.on('agent/created', ({ agent }) => {
    if (cfg.enabledForSubagents === false && isSubagent(agent)) return
    try { install(agent) } catch (error) { warn(`install failed: ${error?.message ?? error}`) }
  })
  ctx.on('agent/disposed', ({ agent }) => uninstall(agent))
  ctx.on('tools/change', () => {
    for (const state of states.values()) resync(state)
  })

  // ───────────────────────── 设置面板后端 ─────────────────────────
  // 面板只改持久层（lazy-tools.json 与 state.json），不热改运行中的 agent：
  // 工具表一变就要重算前缀缓存，让用户自己决定什么时候重启。

  const ROUTE_PREFIX = '/.dsh-lazy-tools-shenji'

  function sendJson(res, status, body) {
    const payload = JSON.stringify(body)
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'content-length': Buffer.byteLength(payload),
    })
    res.end(payload)
  }

  async function readBody(req) {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    if (chunks.length === 0) return {}
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { return {} }
  }

  /** 面板要看的全貌：配置 + 每组实际抓到几个工具 + 点亮状态。 */
  function panelState() {
    const live = [...states.values()][0]
    const persisted = readJson(STATE_PATH, {})
    const resident = new Set(Array.isArray(cfg.residentGroups) ? cfg.residentGroups : DEFAULT_CONFIG.residentGroups)

    const groups = []
    if (live !== undefined) {
      for (const [id, members] of live.groups) {
        groups.push({
          id,
          label: groupLabelOf(id),
          size: members.length,
          sample: members.slice(0, 8),
          activated: live.activatedGroups.has(id),
          resident: resident.has(id),
        })
      }
    }

    return {
      enabled: cfg.enabled !== false,
      enabledForSubagents: cfg.enabledForSubagents === true,
      persistActivation: cfg.persistActivation !== false,
      persistScope: String(cfg.persistScope ?? 'cwd'),
      residentGroups: [...resident],
      groups,
      aliases: Object.keys(aliases).length,
      configPath: CONFIG_PATH,
      stateKeys: Object.keys(persisted),
      live: live !== undefined,
    }
  }

  /** 只认白名单字段，枚举值不在集合里就原样退回，不写坏配置。 */
  function applyConfigPatch(patch) {
    const next = { ...cfg }
    if (typeof patch.enabled === 'boolean') next.enabled = patch.enabled
    if (typeof patch.enabledForSubagents === 'boolean') next.enabledForSubagents = patch.enabledForSubagents
    if (typeof patch.persistActivation === 'boolean') next.persistActivation = patch.persistActivation
    if (['session', 'cwd', 'global'].includes(patch.persistScope)) next.persistScope = patch.persistScope
    if (Array.isArray(patch.residentGroups)) {
      next.residentGroups = patch.residentGroups.filter((id) => typeof id === 'string' && groups[id] !== undefined)
    }
    writeJson(CONFIG_PATH, next)
    Object.assign(cfg, next)
    return next
  }

  /**
   * 面板上点亮/取消某组：改的是持久化记录，不改运行中的 agent。
   * 键跟着 persistScope 走，跟插件运行时用的是同一套规则。
   */
  function toggleGroupPersisted(groupId, activated) {
    const live = [...states.values()][0]
    const key = live !== undefined
      ? persistKey(live)
      : String(cfg.persistScope ?? 'cwd') === 'global' ? '(global)' : '(panel)'
    const all = readJson(STATE_PATH, {})
    const current = Array.isArray(all[key]) ? all[key] : []
    const set = new Set(current)
    if (activated) set.add(groupId)
    else set.delete(groupId)
    all[key] = [...set]
    writeJson(STATE_PATH, all)
    // 运行中的 agent 同步一下，让面板立刻反映真实状态（工具表下一轮才变）
    for (const state of states.values()) {
      if (activated) state.activatedGroups.add(groupId)
      else state.activatedGroups.delete(groupId)
    }
    return [...set]
  }

  function openConfigFile() {
    try {
      spawn('cmd', ['/c', 'start', '', CONFIG_PATH], { detached: true, stdio: 'ignore', windowsHide: true }).unref()
      return true
    } catch (error) {
      warn(`openConfigFile failed: ${error?.message ?? error}`)
      return false
    }
  }

  function registerPanelRoutes(hostCtx) {
    const server = hostCtx?.webServer
    if (server === undefined) {
      warn('没有 webServer 服务，设置面板的路由没挂上（headless 模式下正常）')
      return
    }
    try {
      server.register({
        kind: 'prefix',
        path: ROUTE_PREFIX,
        handler: async (req, res) => {
          const url = new URL(req.url ?? '/', 'http://localhost')
          const route = url.pathname
          try {
            if (route === `${ROUTE_PREFIX}/state` && req.method === 'GET') {
              return sendJson(res, 200, panelState())
            }
            if (route === `${ROUTE_PREFIX}/config` && req.method === 'POST') {
              applyConfigPatch(await readBody(req))
              return sendJson(res, 200, panelState())
            }
            if (route === `${ROUTE_PREFIX}/group` && req.method === 'POST') {
              const body = await readBody(req)
              const groupId = typeof body.id === 'string' ? body.id : ''
              if (groupId === '') return sendJson(res, 400, { error: 'missing id' })
              toggleGroupPersisted(groupId, body.activated === true)
              return sendJson(res, 200, panelState())
            }
            if (route === `${ROUTE_PREFIX}/open-config` && req.method === 'POST') {
              return sendJson(res, 200, { opened: openConfigFile() })
            }
            return sendJson(res, 404, { error: 'not found' })
          } catch (error) {
            return sendJson(res, 500, { error: error instanceof Error ? error.message : String(error) })
          }
        },
      })
    } catch (error) {
      warn(`panel routes failed: ${error?.message ?? error}`)
    }
  }

  // webServer 是可选服务：headless 模式没有它，硬 inject 会让整个插件卡在未激活
  ctx.inject(['webServer'], (childCtx) => {
    registerPanelRoutes(childCtx)
  })

  // 把可用分组写进 system prompt 一行摘要，让模型不用盲搜
  ctx.systemPrompt.section({
    name: 'lazy-tools-groups',
    order: 700,
    text: ({ scope }) => {
      const state = scope === undefined ? undefined : states.get(scope)
      if (state === undefined) return ''
      const dark = []
      let total = 0
      for (const [id, members] of state.groups) {
        total += 1
        if (state.activatedGroups.has(id)) continue
        dark.push(`${groupLabelOf(id)}(${members.length})`)
      }
      if (total === 0) return ''
      if (dark.length === 0) return ''
      return `还有 ${dark.length}/${total} 组工具没点亮：${dark.join(' ')}。需要时用 tool_search（query 描述它 / group 点名 / 不带参数看全表），点亮后永久可用。`
    },
  })

  function install(agent) {
    if (states.has(agent)) return
    const state = {
      agent,
      catalog: [],
      groups: new Map(),
      hidden: new Set(),
      activatedGroups: new Set(residentGroups),
      disposer: null,
      cleanup: [],
      syncing: false,
    }
    // 点亮记录按 persistScope 决定的粒度读回来（session / cwd / global）
    for (const groupId of loadPersistedGroups(state)) state.activatedGroups.add(groupId)
    states.set(agent, state)
    try {
      state.cleanup.push(agent.ctx.tools.register(buildSearchTool(state)))
      state.cleanup.push(agent.ctx.on('tools/pre-execute', (exec, next) => {
        const toolName = exec.name
        if (toolName === SEARCH) return next()
        if (!state.hidden.has(toolName)) return next()
        // 模型直接调了一个藏着的工具：顺手把整组点亮，下一轮就能用
        const groupId = groupIdOf(toolName)
        activateGroup(state, groupId, false)
        return Promise.resolve({
          kind: 'deny',
          reason: `工具「${toolName}」之前不可见，已自动点亮「${groupLabelOf(groupId)}」整组。下一轮直接调用即可。`,
        })
      }))
      resync(state)
    } catch (error) {
      uninstall(agent)
      throw error
    }
  }

  function uninstall(agent) {
    const state = states.get(agent)
    if (state === undefined) return
    states.delete(agent)
    try { state.disposer?.() } catch {}
    for (const off of state.cleanup) { try { off() } catch {} }
  }

  let validated = false

  /**
   * 配置体检，每个进程只跑一次。配错的东西不会报错、只会静默失效，
   * 所以这里把「写错了但你看不出来」的四类问题点名说出来。
   */
  function validateOnce(state) {
    if (validated) return
    validated = true

    const byLabel = new Map()
    for (const [id] of Object.entries(groups)) {
      const label = groupLabelOf(id)
      const prev = byLabel.get(label)
      if (prev !== undefined) {
        warn(`组「${id}」和「${prev}」的显示名都叫「${label}」，tool_search(group:"${label}") 只能命中先配的那个，建议改名`)
      } else {
        byLabel.set(label, id)
      }
    }

    for (const [id] of Object.entries(groups)) {
      const members = state.groups.get(id)
      if (members === undefined || members.length === 0) {
        warn(`组「${id}」一个工具都没匹配到，检查它的 match / prefix 是不是写错了`)
      }
    }

    const known = new Set(state.catalog.map((entry) => entry.name))
    const dangling = []
    for (const [term, target] of Object.entries(aliases)) {
      if (typeof target === 'string' && target !== '' && !known.has(target)) dangling.push(`${term}→${target}`)
    }
    if (dangling.length > 0) {
      // 一条说完：插件没装时几十条别名会一起失效，逐条刷日志没意义
      warn(`${dangling.length} 条别名指向的工具当前不存在（多为对应插件没装）：${dangling.slice(0, 5).join(' ')}${dangling.length > 5 ? ' …' : ''}`)
    }

    const clashes = []
    for (const entry of state.catalog) {
      const hits = matchingGroups(entry.name)
      if (hits.length > 1) clashes.push(`${entry.name}(${hits.join('/')})`)
    }
    if (clashes.length > 0) {
      warn(`这些工具被多组同时命中，按「最长前缀赢」归组：${clashes.slice(0, 8).join(' ')}${clashes.length > 8 ? ' …' : ''}`)
    }
  }

  /**
   * 重算一次：撤旧限制 → 拿全量视图 → 重建目录与分组 → 只藏「不在常驻组、也没被点亮」的。
   * 先撤后加是必须的：view() 返回的是受限后的集合，不撤会越裁越小。
   * activatedGroups 只增不减——点亮过的永不再藏。
   */
  function resync(state) {
    if (state.syncing) return
    state.syncing = true
    try {
      if (state.disposer !== null) {
        try { state.disposer() } catch {}
        state.disposer = null
      }
      const view = ctx.tools.view(state.agent)
      const catalog = []
      const bucket = new Map()
      for (const [toolName, definition] of view.visible) {
        if (toolName === SEARCH) continue
        const groupId = groupIdOf(toolName)
        catalog.push({ name: toolName, description: String(definition?.description ?? ''), group: groupId })
        if (!bucket.has(groupId)) bucket.set(groupId, [])
        bucket.get(groupId).push(toolName)
      }
      state.catalog = catalog
      state.groups = bucket

      const names = [...view.restrictableNames].filter((n) => n !== SEARCH)
      const hidden = names.filter((n) => !state.activatedGroups.has(groupIdOf(n)))
      state.hidden = new Set(hidden)

      if (hidden.length > 0) {
        state.disposer = state.agent.ctx.tools.restrict({ deny: hidden })
      }
      validateOnce(state)
    } catch (error) {
      warn(`resync failed: ${error?.message ?? error}`)
    } finally {
      state.syncing = false
    }
  }

  /** 点亮一整组，返回该组全部工具名。 */
  function activateGroup(state, groupId, persist = true) {
    state.activatedGroups.add(groupId)
    if (persist) persistGroups(state)
    resync(state)
    return state.groups.get(groupId) ?? []
  }

  function expandTerms(query) {
    const base = String(query ?? '').toLowerCase().split(/\s+/).filter(Boolean)
    const extra = []
    for (const term of base) {
      const mapped = aliases[term]
      if (typeof mapped === 'string' && mapped !== '') extra.push(mapped.toLowerCase())
    }
    return [...base, ...extra]
  }

  /** 手写 definition（不依赖 @deepseek-ai/dsh-tools，profile 里解析不到那个包）。 */
  function buildSearchTool(state) {
    return {
      name: SEARCH,
      description:
        '按关键词或精确名字找当前不可见的工具。命中一个就连带点亮它所在的整组（小说、B站、桌面、记忆…），' +
        '点亮之后永久可用、不会再被收回。工具很多、或者你记得「应该有这么个工具」但列表里没有时，先调它。' +
        '不带任何参数调用会列出所有分组。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          query: { type: 'string', description: '关键词，匹配工具名、描述和中文别名，多个词用空格分隔。' },
          names: { type: 'array', items: { type: 'string' }, description: '精确工具名列表，直接点亮各自所在的组。' },
          group: { type: 'string', description: '直接点名一个组（组 id 或中文名），整组点亮。' },
          limit: { type: 'integer', description: 'query 最多返回几条，默认 8。' },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            matched: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  name: { type: 'string' },
                  group: { type: 'string' },
                  status: { type: 'string' },
                  description: { type: 'string' },
                },
              },
            },
            groups: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  id: { type: 'string' },
                  name: { type: 'string' },
                  size: { type: 'integer' },
                  activated: { type: 'string' },
                  sample: { type: 'array', items: { type: 'string' } },
                },
              },
            },
          },
        },
        render: (_args, value) => {
          const matched = Array.isArray(value?.matched) ? value.matched : []
          const listed = Array.isArray(value?.groups) ? value.groups : []
          const lines = []
          if (listed.length > 0) {
            lines.push('分组：')
            for (const g of listed) {
              const sample = Array.isArray(g.sample) && g.sample.length > 0 ? `：${g.sample.join(' ')}` : ''
              const more = Array.isArray(g.sample) && g.size > g.sample.length ? ' …' : ''
              lines.push(`- ${g.id}「${g.name}」${g.size} 个${g.activated === '已点亮' ? ' [已点亮]' : ''}${sample}${more}`)
            }
          }
          if (matched.length > 0) {
            if (lines.length > 0) lines.push('')
            for (const m of matched) {
              lines.push(`- ${m.name}  [${m.group}] ${m.status}\n  ${clip(m.description)}`)
            }
          }
          if (lines.length === 0) return [{ type: 'text', text: '没有匹配。换个更短更通用的词，或不带参数先看分组列表。' }]
          return [{ type: 'text', text: lines.join('\n') }]
        },
      },
      execute(args) {
        const rawLimit = args?.limit
        const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.floor(rawLimit) : 8
        const results = []
        const known = new Map(state.catalog.map((entry) => [entry.name, entry]))

        for (const value of Array.isArray(args?.names) ? args.names : []) {
          const toolName = String(value).trim()
          if (toolName === '') continue
          const hit = known.get(toolName)
          if (hit === undefined) {
            results.push({ name: toolName, group: '?', status: '没有这个工具', description: '' })
            continue
          }
          activateGroup(state, hit.group)
          results.push({ name: toolName, group: hit.group, status: `已点亮整组「${groupLabelOf(hit.group)}」`, description: hit.description })
        }

        const wanted = String(args?.group ?? '').trim()
        if (wanted === '*') {
          // 逃生口：一次全开。平时用不到，但配置乱了或者赶时间时得能一把梭
          const opened = []
          for (const groupId of [...state.groups.keys()]) {
            if (state.activatedGroups.has(groupId)) continue
            opened.push(...activateGroup(state, groupId))
          }
          results.push({
            name: '*',
            group: '全部',
            status: opened.length > 0 ? `已点亮全部 ${opened.length} 个工具` : '本来就全点亮了',
            description: '',
          })
        } else if (wanted !== '') {
          const byId =
            groups[wanted] !== undefined
              ? wanted
              : [...state.groups.keys()].find((id) => groupLabelOf(id) === wanted || groups[id]?.name === wanted)
          const groupId = byId ?? wanted
          const members = activateGroup(state, groupId)
          if (members.length === 0) {
            results.push({ name: wanted, group: '?', status: '没有这个分组', description: '' })
          } else {
            for (const n of members.slice(0, Math.max(limit, 12))) {
              results.push({ name: n, group: groupId, status: '已点亮', description: clip(known.get(n)?.description) })
            }
          }
        }

        const query = String(args?.query ?? '').trim()
        if (query !== '') {
          const terms = expandTerms(query)
          const seen = new Set(results.map((r) => r.name))
          const scored = []
          for (const entry of state.catalog) {
            if (seen.has(entry.name)) continue
            const nameLower = entry.name.toLowerCase()
            const haystack = `${entry.name} ${entry.description} ${groupLabelOf(entry.group)}`.toLowerCase()
            let score = 0
            for (const term of terms) {
              if (nameLower.includes(term)) score += 3
              else if (haystack.includes(term)) score += 1
            }
            if (score > 0) scored.push({ entry, score })
          }
          scored.sort((a, b) => b.score - a.score || a.entry.name.localeCompare(b.entry.name))
          // 只点亮得分最高的那一个组：一次搜到多个组时全点亮，等于白藏
          const winner = scored.length > 0 ? scored[0].entry.group : undefined
          for (const { entry } of scored) {
            if (results.length >= limit) break
            results.push({
              name: entry.name,
              group: entry.group,
              status: entry.group === winner
                ? `命中，整组已点亮`
                : `命中，未点亮（用 group:"${groupLabelOf(entry.group)}" 点亮它）`,
              description: clip(entry.description),
            })
          }
          if (winner !== undefined && !state.activatedGroups.has(winner)) activateGroup(state, winner)
        }

        const listAll = args?.names === undefined && wanted === '' && query === ''
        const listed = listAll
          ? [...state.groups.entries()].map(([id, members]) => ({
              id,
              name: groupLabelOf(id),
              size: members.length,
              activated: state.activatedGroups.has(id) ? '已点亮' : '未点亮',
              sample: members.slice(0, 6),
            }))
          : []

        return Promise.resolve({ matched: results.slice(0, Math.max(limit, 12)), groups: listed })
      },
    }
  }
}
