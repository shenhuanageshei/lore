// plugin/dsh/lib/client.js —— lore 工作台看板（计划 §7.21 / t-55）的浏览器半边。
//
// 手写 CJS bundle（零构建）：照抄本机 dsh-guizang-design / dsh-thincoder-suite 的 wrapper 形态 ——
//   window.__ModuleLoader__.load({ id, factory: (require) => ({ inject, apply }) })。
// 只 require('react')（宿主 web 壳的静态模块表 seed），**不 import 任何平台包**。
//
// 形态（计划 §7.21 第 2 条）：
//   · 侧栏 sidebar.panellist 注册一项 { id: 'lore', order: 7, label: () => 'Lore' } + 内联 SVG 图标；
//   · 主区 main 注册 { key: 'lore' }：顶部「仓库：<select>」+「在浏览器打开」链接，
//     主体是**直连**该仓 lore 服务器的 iframe（src = http://127.0.0.1:<port>/site/，
//     referrerPolicy=no-referrer）。**没有同源代理**：壳是根绝对路径 SPA，代理会让 fetch('/api/*')
//     打到宿主自己 → 404 → 面板只剩空骨架（计划 §7.21 评审 #1 的方案修订）。
//   · 仓库列表来自宿主端点 GET /dsh-lore/repos（与 lib/panel-route.mjs 同一路径）；
//     默认选第一个 running 的仓；iframe 加载失败或 8 秒未 load → 覆盖提示 + 「重试」；
//     未运行的仓显示起服务命令（前置一句「在 lore 引擎目录执行」——lib/serve.js 在 lore 引擎仓），不白屏。
//
// 样式只用内联 style（不引入构建、不读主题 token）：颜色用 currentColor / 半透明灰，
// 深色与浅色主题都能看。
window.__ModuleLoader__.load({
  id: '@dsh-external/dsh-lore',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    var React = require('react')
    var h = React.createElement

    // 与 lib/panel-route.mjs 的 REPOS_ROUTE_PATH 必须相等（两个 bundle 无法共享模块）——改一边要同步另一边。
    var REPOS_ENDPOINT = '/dsh-lore/repos'
    var PANEL_ID = 'lore'
    // 计划 §7.21 评审 #5：iframe 8 秒没 load 就覆盖提示 + 重试；判定只在客户端（服务端不参与，避免假阳性）。
    var LOAD_TIMEOUT_MS = 8000

    var BLOCK = { display: 'flex', flexDirection: 'column', width: '100%', height: '100%', minHeight: 0, color: 'inherit', fontFamily: 'inherit' }
    var TOOLBAR = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', padding: '8px 12px', borderBottom: '1px solid rgba(127,127,127,.28)', fontSize: '13px' }
    var SELECT = { maxWidth: '320px', padding: '3px 6px', fontSize: '13px', color: 'inherit', background: 'transparent', border: '1px solid rgba(127,127,127,.45)', borderRadius: '4px' }
    var LINK = { marginLeft: 'auto', color: 'inherit', textDecoration: 'underline', textUnderlineOffset: '2px', fontSize: '13px' }
    var NOTE = { padding: '6px 12px 0', fontSize: '12px', opacity: 0.72 }
    var BODY = { position: 'relative', flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column' }
    var CENTER = { flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '10px', padding: '24px', textAlign: 'center', fontSize: '13px' }
    var CODE = { padding: '4px 8px', borderRadius: '4px', background: 'rgba(127,127,127,.16)', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: '12px', wordBreak: 'break-all', maxWidth: '90%' }
    var BUTTON = { padding: '6px 14px', fontSize: '13px', color: 'inherit', background: 'rgba(127,127,127,.16)', border: '1px solid rgba(127,127,127,.45)', borderRadius: '6px', cursor: 'pointer' }
    var OVERLAY = { position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '10px', padding: '24px', textAlign: 'center', fontSize: '13px', background: 'rgba(127,127,127,.08)' }
    var FRAME = { width: '100%', height: '100%', border: 0, display: 'block', background: 'transparent' }

    // 侧栏图标：一本翻开的图册（内联 SVG，不用 emoji）。
    function LoreIcon(props) {
      var size = (props && props.size) || 18
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.5,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
      },
      h('path', { d: 'M4 4.5c2.6-.8 5.3-.8 8 1 2.7-1.8 5.4-1.8 8-1v14c-2.6-.8-5.3-.8-8 1-2.7-1.8-5.4-1.8-8-1z' }),
      h('path', { d: 'M12 5.5v15' }),
      h('path', { d: 'M7.5 9.5c1.2-.25 2.4-.2 3.5.3' }),
      h('path', { d: 'M7.5 13c1.2-.25 2.4-.2 3.5.3' }))
    }

    function firstRunning(list) {
      for (var i = 0; i < list.length; i++) {
        var repo = list[i]
        if (repo && repo.running && repo.url) return repo
      }
      return null
    }

    // 起服务命令（计划 §7.21 验收 3）：**命令主体保持原文**（node lib/serve.js start --lore <loreDir>），
    // 渲染时在前面单独给一句 START_HINT——lib/serve.js 属于 lore 引擎仓，用户在自己项目目录里
    // 照抄会 MODULE_NOT_FOUND。
    var START_HINT = '在 lore 引擎目录执行：'

    function startCommand(repo) {
      return 'node lib/serve.js start --lore ' + repo.loreDir
    }

    function LorePanel() {
      var reposState = React.useState([])
      var repos = reposState[0]
      var setRepos = reposState[1]

      var selectedState = React.useState(null)
      var selected = selectedState[0]
      var setSelected = selectedState[1]

      var listPhaseState = React.useState('loading')
      var listPhase = listPhaseState[0]
      var setListPhase = listPhaseState[1]

      var listErrorState = React.useState('')
      var listError = listErrorState[0]
      var setListError = listErrorState[1]

      var noteState = React.useState('')
      var note = noteState[0]
      var setNote = noteState[1]

      // 两个序号：分别用来「重新读仓库列表」与「重挂 iframe」。
      var listSeqState = React.useState(0)
      var listSeq = listSeqState[0]
      var setListSeq = listSeqState[1]

      var framePhaseState = React.useState('loading')
      var framePhase = framePhaseState[0]
      var setFramePhase = framePhaseState[1]

      var frameSeqState = React.useState(0)
      var frameSeq = frameSeqState[0]
      var setFrameSeq = frameSeqState[1]

      var active = React.useMemo(function findActive() {
        for (var i = 0; i < repos.length; i++) {
          if (repos[i] && repos[i].loreDir === selected) return repos[i]
        }
        return null
      }, [repos, selected])

      // 拉仓库列表：默认选第一个 running 的仓（没有 running 就选第一个，好让「没在跑」提示可见）。
      React.useEffect(function loadRepos() {
        var cancelled = false
        setListPhase('loading')
        setListError('')
        fetch(REPOS_ENDPOINT, { headers: { accept: 'application/json' } })
          .then(function (response) {
            if (!response.ok) throw new Error('HTTP ' + response.status)
            return response.json()
          })
          .then(function (data) {
            if (cancelled) return
            var list = data && Array.isArray(data.repos)
              ? data.repos.filter(function (repo) { return repo && typeof repo.loreDir === 'string' })
              : []
            setRepos(list)
            setNote(data && typeof data.note === 'string' ? data.note : '')
            var running = firstRunning(list)
            setSelected(running ? running.loreDir : (list.length ? list[0].loreDir : null))
            setListPhase('ready')
          })
          .catch(function (error) {
            if (cancelled) return
            setListError(String((error && error.message) || error))
            setListPhase('error')
          })
        return function cleanup() { cancelled = true }
      }, [listSeq])

      // 切仓 / 重试 → iframe 回到 loading。
      React.useEffect(function resetFramePhase() {
        setFramePhase('loading')
      }, [selected, frameSeq])

      var activeUrl = active && active.running && active.url ? active.url : ''

      // 8 秒未 load → failed。onLoad 之后本计时器到点也是 no-op（phase 已不是 loading）。
      React.useEffect(function watchLoadTimeout() {
        if (!activeUrl) return undefined
        var timer = setTimeout(function () {
          setFramePhase(function markFailed(phase) {
            return phase === 'loading' ? 'failed' : phase
          })
        }, LOAD_TIMEOUT_MS)
        return function cleanup() { clearTimeout(timer) }
      }, [activeUrl, frameSeq])

      function retryFrame() {
        setFramePhase('loading')
        setFrameSeq(function next(n) { return n + 1 })
      }

      function reloadList() {
        setListSeq(function next(n) { return n + 1 })
      }

      var options = repos.map(function toOption(repo) {
        return h('option', { key: repo.loreDir, value: repo.loreDir },
          repo.name + (repo.running ? '' : '（未运行）'))
      })
      if (repos.length === 0) {
        options.push(h('option', { key: '__empty', value: '' }, listPhase === 'loading' ? '读取中…' : '没有已登记的仓'))
      }

      var toolbar = h('div', { style: TOOLBAR },
        h('span', { style: { fontWeight: 600 } }, '仓库：'),
        h('select', {
          value: selected == null ? '' : selected,
          onChange: function onSelect(event) { setSelected(event.target.value) },
          disabled: repos.length === 0,
          style: SELECT,
        }, options),
        active && active.url
          ? h('a', { href: active.url, target: '_blank', rel: 'noopener noreferrer', style: LINK }, '在浏览器打开')
          : null)

      var body = null
      if (listPhase === 'loading') {
        body = h('div', { style: CENTER }, h('div', null, '正在读取仓库列表…'))
      } else if (listPhase === 'error') {
        body = h('div', { style: CENTER },
          h('div', { style: { fontWeight: 600 } }, '读取 ' + REPOS_ENDPOINT + ' 失败'),
          h('div', { style: { opacity: 0.8, maxWidth: '560px', wordBreak: 'break-word' } }, listError),
          h('button', { type: 'button', onClick: reloadList, style: BUTTON }, '重试'))
      } else if (repos.length === 0) {
        body = h('div', { style: CENTER },
          h('div', { style: { fontWeight: 600 } }, '还没有登记任何 lore 仓'),
          h('div', { style: { opacity: 0.8, maxWidth: '560px' } }, '在项目里跑一次 init（如 /lore:init）会把它登记到 ~/.lore/repos.json；登记后点「刷新状态」。'),
          h('button', { type: 'button', onClick: reloadList, style: BUTTON }, '刷新状态'))
      } else if (!active) {
        body = h('div', { style: CENTER }, h('div', null, '请选择一个仓库'))
      } else if (!active.running || !active.url) {
        body = h('div', { style: CENTER },
          h('div', { style: { fontWeight: 600 } }, '这个仓的 wiki 没在跑：' + active.name),
          h('div', { style: { opacity: 0.8 } }, '起服务：'),
          h('div', { style: { opacity: 0.8 } }, START_HINT),
          h('code', { style: CODE }, startCommand(active)),
          h('div', { style: { opacity: 0.8, maxWidth: '560px' } }, '（lib/serve.js 在 lore 引擎仓库，不在被浏览的项目里）'),
          h('div', { style: { opacity: 0.8, maxWidth: '560px' } }, '起好之后点「刷新状态」；也可以先在浏览器里确认该地址能打开。'),
          h('button', { type: 'button', onClick: reloadList, style: BUTTON }, '刷新状态'))
      } else {
        body = h('div', { style: BODY },
          h('iframe', {
            key: active.url + '#' + frameSeq,
            src: active.url,
            title: 'Lore wiki · ' + active.name,
            referrerPolicy: 'no-referrer',
            onLoad: function onFrameLoad() { setFramePhase('loaded') },
            onError: function onFrameError() { setFramePhase('failed') },
            style: FRAME,
          }),
          framePhase === 'failed'
            ? h('div', { style: OVERLAY },
              h('div', { style: { fontWeight: 600 } }, '看板加载失败：' + active.name + ' 的 wiki 没有响应'),
              h('div', { style: { opacity: 0.8, maxWidth: '620px', wordBreak: 'break-word' } }, '地址：' + active.url + '（超过 8 秒没有加载完成，或连接被拒绝）'),
              h('button', { type: 'button', onClick: retryFrame, style: BUTTON }, '重试'))
            : null)
      }

      return h('div', { style: BLOCK },
        toolbar,
        note ? h('div', { style: NOTE }, note) : null,
        body)
    }

    function apply(ctx) {
      ctx.slots.inject('sidebar.panellist', function registerSidebar() {
        return ctx.slots.register({
          name: 'sidebar.panellist',
          id: PANEL_ID,
          order: 7,
          label: function label() { return 'Lore' },
        }, LoreIcon)
      })
      ctx.slots.inject('main', function registerMain() {
        return ctx.slots.register({ name: 'main', key: PANEL_ID }, LorePanel)
      })
    }

    exports.isPlugin = true
    exports.inject = ['slots', 'connection']
    exports.apply = apply
    return module.exports
  },
})
