/**
 * 按需加载工具 —— 设置页。
 *
 * 这是 client plugin bundle：壳通过 window.__ModuleLoader__.load({ id, factory })
 * 加载它，factory 拿到一个能解析平台基线（React）的 require，直接返回模块导出。
 *
 * 整份文件是一个立即执行函数。壳把 client 当 classic script 加载（每次 revision
 * 一个新的 <script src>），重建时会在同一个页面里再执行一遍——顶层的 let/const/class
 * 会撞 "already been declared"，插件直接死掉。函数作用域让重复执行安全。
 */
(function () {
  const PREFIX = '/.dsh-lazy-tools-shenji'

  const styles = `
.lt-page { display: flex; flex-direction: column; gap: 20px; max-width: 860px; }
.lt-head { display: flex; flex-direction: column; gap: 6px; }
.lt-title { font-size: 20px; font-weight: 600; margin: 0; }
.lt-sub { font-size: 13px; line-height: 1.6; opacity: 0.65; margin: 0; }
.lt-card { border: 1px solid rgba(127,127,127,0.22); border-radius: 12px; padding: 16px 18px; display: flex; flex-direction: column; gap: 12px; }
.lt-card-title { font-size: 14px; font-weight: 600; margin: 0; }
.lt-card-note { font-size: 12px; line-height: 1.6; opacity: 0.6; margin: 0; }
.lt-row { display: flex; align-items: center; justify-content: space-between; gap: 16px; min-height: 34px; }
.lt-row-main { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.lt-row-label { font-size: 13px; }
.lt-row-desc { font-size: 12px; opacity: 0.55; line-height: 1.5; }
.lt-switch { position: relative; width: 42px; height: 24px; border-radius: 999px; border: none; cursor: pointer; flex: none; background: rgba(127,127,127,0.35); transition: background 0.16s; }
.lt-switch[data-on="true"] { background: #2f7ef7; }
.lt-switch::after { content: ''; position: absolute; top: 3px; left: 3px; width: 18px; height: 18px; border-radius: 50%; background: #fff; transition: transform 0.16s; }
.lt-switch[data-on="true"]::after { transform: translateX(18px); }
.lt-switch:disabled { opacity: 0.5; cursor: default; }
.lt-select { font: inherit; font-size: 13px; padding: 6px 10px; border-radius: 8px; border: 1px solid rgba(127,127,127,0.3); background: transparent; color: inherit; cursor: pointer; min-width: 200px; }
.lt-select:disabled { opacity: 0.5; cursor: default; }
.lt-path { font-family: ui-monospace, Consolas, monospace; font-size: 12px; word-break: break-all; opacity: 0.75; background: rgba(127,127,127,0.09); border-radius: 6px; padding: 7px 9px; }
.lt-btn { font: inherit; font-size: 13px; padding: 7px 14px; border-radius: 8px; border: 1px solid rgba(127,127,127,0.3); background: transparent; color: inherit; cursor: pointer; flex: none; }
.lt-btn:hover { background: rgba(127,127,127,0.12); }
.lt-btn:disabled { opacity: 0.5; cursor: default; }
.lt-btn-primary { background: #2f7ef7; border-color: #2f7ef7; color: #fff; }
.lt-btn-primary:hover { background: #2a70dd; }
.lt-groups { display: flex; flex-direction: column; gap: 8px; }
.lt-group { display: flex; align-items: center; justify-content: space-between; gap: 14px; padding: 10px 12px; border-radius: 10px; border: 1px solid rgba(127,127,127,0.18); }
.lt-group-main { display: flex; flex-direction: column; gap: 3px; min-width: 0; flex: 1; }
.lt-group-top { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.lt-group-name { font-size: 13px; font-weight: 500; }
.lt-tag { font-size: 11px; padding: 1px 7px; border-radius: 999px; background: rgba(127,127,127,0.16); }
.lt-tag-on { background: rgba(47,126,247,0.16); color: #2f7ef7; }
.lt-tag-resident { background: rgba(52,168,83,0.16); color: #34a853; }
.lt-group-tools { font-family: ui-monospace, Consolas, monospace; font-size: 11px; opacity: 0.5; word-break: break-all; line-height: 1.5; }
.lt-error { font-size: 12px; color: #d93025; line-height: 1.6; }
.lt-loading { font-size: 13px; opacity: 0.6; padding: 20px 0; }
.lt-empty { font-size: 13px; opacity: 0.6; line-height: 1.7; }
`

  function installStyles() {
    const existing = document.getElementById('dsh-lazy-tools-style')
    if (existing !== null) return () => {}
    const style = document.createElement('style')
    style.id = 'dsh-lazy-tools-style'
    style.textContent = styles
    document.head.append(style)
    return () => { style.remove?.() }
  }

  const SCOPE_OPTIONS = [
    { value: 'cwd', label: '按工作目录（默认）', desc: '同一个项目目录里点亮的组，下次回来还在' },
    { value: 'session', label: '按会话', desc: '每个会话独立，新会话从常驻组重来' },
    { value: 'global', label: '全局', desc: '一次点亮，任何会话任何目录都可用' },
  ]

  window.__ModuleLoader__.load({
    id: 'dsh-lazy-tools-shenji',
    factory: (require) => {
      const React = require('react')
      const h = React.createElement

      function Switch(props) {
        return h('button', {
          type: 'button',
          className: 'lt-switch',
          'data-on': props.on ? 'true' : 'false',
          disabled: props.disabled,
          'aria-label': props.label,
          onClick: () => { if (!props.disabled) props.onChange(!props.on) },
        })
      }

      function Row(props) {
        return h('div', { className: 'lt-row' },
          h('div', { className: 'lt-row-main' },
            h('div', { className: 'lt-row-label' }, props.label),
            props.desc ? h('div', { className: 'lt-row-desc' }, props.desc) : null,
          ),
          props.control,
        )
      }

      function LazyToolsSettings() {
        const [data, setData] = React.useState(null)
        const [error, setError] = React.useState('')
        const [busy, setBusy] = React.useState(false)

        const load = React.useCallback(() => {
          fetch(PREFIX + '/state', { cache: 'no-store' })
            .then((res) => (res.ok ? res.json() : Promise.reject(new Error('HTTP ' + res.status))))
            .then((next) => { setData(next); setError('') })
            .catch((err) => setError(String(err?.message ?? err)))
        }, [])

        React.useEffect(() => { load() }, [load])

        const post = React.useCallback((path, body) => {
          setBusy(true)
          fetch(PREFIX + path, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body ?? {}),
          })
            .then((res) => (res.ok ? res.json() : Promise.reject(new Error('HTTP ' + res.status))))
            .then((next) => { setData(next); setError('') })
            .catch((err) => setError(String(err?.message ?? err)))
            .then(() => setBusy(false))
        }, [])

        if (data === null) {
          return h('div', { className: 'lt-page' },
            h('div', { className: 'lt-head' },
              h('h2', { className: 'lt-title' }, '按需加载工具'),
              h('p', { className: 'lt-sub' }, '核心几组常驻，其余按组点亮，点亮后永久可用。'),
            ),
            error !== '' ? h('div', { className: 'lt-error' }, error) : h('div', { className: 'lt-loading' }, '读取中…'),
          )
        }

        const groups = Array.isArray(data.groups) ? data.groups : []
        const activatedCount = groups.filter((g) => g.activated).length
        const scope = SCOPE_OPTIONS.find((o) => o.value === data.persistScope) ?? SCOPE_OPTIONS[0]

        return h('div', { className: 'lt-page' },
          h('div', { className: 'lt-head' },
            h('h2', { className: 'lt-title' }, '按需加载工具'),
            h('p', { className: 'lt-sub' }, '核心几组常驻，其余按组点亮，点亮后永久可用。改动写进配置文件，重启 DSH 后工具表才重新计算。'),
          ),

          error !== '' ? h('div', { className: 'lt-error' }, error) : null,

          // 开关区
          h('div', { className: 'lt-card' },
            h('h3', { className: 'lt-card-title' }, '行为'),
            h(Row, {
              label: '启用插件',
              desc: '关掉后不再隐藏任何工具，全部原样下发。',
              control: h(Switch, {
                on: data.enabled, disabled: busy, label: '启用插件',
                onChange: (v) => post('/config', { enabled: v }),
              }),
            }),
            h(Row, {
              label: '子代理也启用',
              desc: '关着时子代理拿全量工具——它们活短，藏了容易搜不到。',
              control: h(Switch, {
                on: data.enabledForSubagents, disabled: busy, label: '子代理也启用',
                onChange: (v) => post('/config', { enabledForSubagents: v }),
              }),
            }),
            h(Row, {
              label: '记住点亮状态',
              desc: '关掉后每次启动都从常驻组重新开始。',
              control: h(Switch, {
                on: data.persistActivation, disabled: busy, label: '记住点亮状态',
                onChange: (v) => post('/config', { persistActivation: v }),
              }),
            }),
            h('div', { className: 'lt-row' },
              h('div', { className: 'lt-row-main' },
                h('div', { className: 'lt-row-label' }, '点亮记录存哪一档'),
                h('div', { className: 'lt-row-desc' }, scope.desc),
              ),
              h('select', {
                className: 'lt-select',
                value: data.persistScope,
                disabled: busy || !data.persistActivation,
                onChange: (event) => post('/config', { persistScope: event.target.value }),
              }, SCOPE_OPTIONS.map((opt) =>
                h('option', { key: opt.value, value: opt.value }, opt.label))),
            ),
          ),

          // 配置文件
          h('div', { className: 'lt-card' },
            h('h3', { className: 'lt-card-title' }, '配置文件'),
            h('p', { className: 'lt-card-note' }, '分组、常驻组、中文别名都在这里，改完重启生效。'),
            h('div', { className: 'lt-path' }, data.configPath),
            h('div', { className: 'lt-row' },
              h('div', { className: 'lt-row-main' },
                h('div', { className: 'lt-row-desc' },
                  data.stateKeys.length > 0
                    ? '已有 ' + data.stateKeys.length + ' 份点亮记录：' + data.stateKeys.join('、')
                    : '还没有点亮记录。'),
              ),
              h('button', {
                type: 'button',
                className: 'lt-btn',
                disabled: busy,
                onClick: () => post('/open-config', {}),
              }, '打开配置文件'),
            ),
          ),

          // 分组
          h('div', { className: 'lt-card' },
            h('h3', { className: 'lt-card-title' }, '工具分组（' + activatedCount + '/' + groups.length + ' 已点亮）'),
            h('p', { className: 'lt-card-note' }, '常驻组不占点亮名额，永远可见。点「点亮」把整组放出来。'),
            groups.length === 0
              ? h('div', { className: 'lt-empty' }, data.live
                  ? '还没扫到工具，打开一个会话再来。'
                  : '当前没有运行中的 agent，先开一个会话，面板才能读到工具表。')
              : h('div', { className: 'lt-groups' }, groups.map((g) =>
                  h('div', { key: g.id, className: 'lt-group' },
                    h('div', { className: 'lt-group-main' },
                      h('div', { className: 'lt-group-top' },
                        h('span', { className: 'lt-group-name' }, g.label),
                        h('span', { className: 'lt-tag' }, g.size + ' 个'),
                        g.activated ? h('span', { className: 'lt-tag lt-tag-on' }, '已点亮') : null,
                        g.resident ? h('span', { className: 'lt-tag lt-tag-resident' }, '常驻') : null,
                      ),
                      h('div', { className: 'lt-group-tools' }, g.sample.join(' ')),
                    ),
                    h('button', {
                      type: 'button',
                      className: g.activated ? 'lt-btn' : 'lt-btn lt-btn-primary',
                      disabled: busy || g.resident,
                      onClick: () => post('/group', { id: g.id, activated: !g.activated }),
                    }, g.resident ? '常驻' : g.activated ? '取消点亮' : '点亮'),
                  ))),
          ),
        )
      }

      const name = 'dsh-lazy-tools-shenji'
      const inject = ['slots']

      function apply(ctx) {
        ctx.effect(() => {
          const removeStyles = installStyles()
          const disposeSection = ctx.slots.inject('settings.section', () => ctx.slots.register(
            {
              name: 'settings.section',
              id: 'lazy-tools',
              order: 42,
              label: () => '按需加载',
              inject: () => ({}),
            },
            LazyToolsSettings,
          ))
          return () => {
            if (typeof disposeSection === 'function') disposeSection()
            removeStyles()
          }
        })
      }

      return { name, inject, apply }
    },
  })
})()
