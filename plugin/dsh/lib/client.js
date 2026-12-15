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
//   · 仓库列表来自宿主端点 GET /dsh-lore/repos（与 lib/panel-route.mjs 同一路径），**自带 10 秒超时**
//     （挂住就落进「读取失败 + 重试」分支，不永久停在读取中）；
//     默认选第一个 running 的仓（已有选择时保持不动——「刷新状态」不该把人踢到别的仓）；
//   · **自动启动**（计划 §7.25 / t-63）：选中的仓 running:false → 自动 POST /dsh-lore/start，
//     期间显示「正在启动 wiki…」且按钮 disabled；成功后重读列表（拿到服务端登记的 port/url）并重设
//     iframe src；失败显示服务端 error 文本 + 「重试」。**不会自己 kill 任何进程**（服务端也没有 kill 面）。
//   · **启动请求自带超时**（t-63 确认评审 ①）：默认 45 秒，略大于服务端 30 秒的有界等待（t-89 抬高）。宿主迟迟
//     不回应（路由卡住 / 连接半开）也按失败态收场——人话原因 + 可点的「重试」，绝不永久停在启动中。
//   · iframe 加载失败 / 8 秒未 load → 覆盖提示（「启动可能失败」）+ 「重试」。
//   · **默认进主页**（计划 §7.26-3）：iframe src = <该仓 url>#home——壳支持 hash 路由，
//     不带 hash 时落到哪由壳内部状态决定，面板不该每次从上次滚动位置/旧视图开始。
//   · **记住所选仓**（计划 §7.26-3）：选择存 DSH 侧的 localStorage（顶层同源，**不受** iframe
//     第三方存储分区影响——分区键含宿主端口，宿主每次重启都变）。键名 STORAGE_KEY；
//     下次打开优先选中它；仓不在列表里（被移除）→ 回落第一个 running 的仓。
//   · **加仓单独一档超时**（计划 §7.33 #2）：服务端 add 会跑 init（上限 60 秒），面板不能复用 sync 的
//     15 秒；超时文案明说「init 可能仍在后台继续，稍后点『刷新状态』查看」。
//   · **写手结束自动刷新 stale 清单**（计划 §7.33 #9）：轮询到 running:false 后重拉一次 plan，
//     否则面板还显示跑之前的清单，用户得手动点「刷新 stale」。
//   · **加仓用宿主原生目录选择器**（计划 §7.34 / t-74）：「浏览…」调 `ctx.get("uiWorkspace")?.pickDirectory()`
//     弹**系统**目录框——面板不自己造浏览器、也不在宿主侧起子进程弹窗（真机教训：插件自己起的对话框
//     会跑到浏览器窗口后面）。只把选中的路径**填进输入框**，不自动加仓；老宿主没有这个服务 →
//     按钮置灰 + 一行「请手动粘贴路径」的说明，手动输入框照旧可用。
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

    // 与 lib/panel-route.mjs 的 REPOS_ROUTE_PATH / START_ROUTE_PATH 必须相等（两个 bundle 无法共享模块）
    // ——改一边要同步另一边。
    var REPOS_ENDPOINT = '/dsh-lore/repos'
    var START_ENDPOINT = '/dsh-lore/start'
    // t-72：仓库管理（S2）与写页控制（S3）的端点；与 lib/panel-route.mjs 的字面量必须相等
    // （两个 bundle 无法共享模块）——改一边要同步另一边。
    var REPOS_ADD_ENDPOINT = '/dsh-lore/repos/add'
    var REPOS_REMOVE_ENDPOINT = '/dsh-lore/repos/remove'
    var SYNC_PLAN_ENDPOINT = '/dsh-lore/sync/plan'
    var SYNC_REWRITE_ENDPOINT = '/dsh-lore/sync/rewrite'
    var SYNC_RUN_ENDPOINT = '/dsh-lore/sync/run'
    var SYNC_RUN_STATUS_ENDPOINT = '/dsh-lore/sync/run/status'
    var PANEL_ID = 'lore'
    // 计划 §7.21 评审 #5：iframe 8 秒没 load 就覆盖提示 + 重试；判定只在客户端（服务端不参与，避免假阳性）。
    var LOAD_TIMEOUT_MS = 8000
    // 默认进主页：壳的 hash 路由（site/index.html 的 currentHash 默认 home，但 iframe 不带 hash 时
    // 落到哪由壳内部状态决定）。
    var HOME_HASH = '#home'
    // 「上次选的仓」的存储键。存 DSH 侧（顶层同源）而不是 iframe 里：iframe 的 localStorage 是
    // 第三方分区（键含宿主端口），宿主一重启就读不到，等于没记。
    var STORAGE_KEY = 'dsh-lore-panel-repo'

    // 服务端启动等待的缺省（t-89 从 10s 抬到 30s）= lib/panel-route.mjs 的 START_TIMEOUT_MS。
    // 两个 bundle 无法共享模块 → 这里保留同值常量，测试锁两边相等（contract 用例）。
    var SERVER_START_TIMEOUT_MS = 30000
    // 启动请求**自身**的超时（t-63 确认评审 ①）。服务端的有界等待 30s，客户端比它多留 15s 余量（45s）：
    // 宿主路由若迟迟不回应（路由卡住 / 连接半开 / 宿主正在重启），没有自身超时的话面板会**永久**停在
    // 「正在启动 wiki…」且按钮 disabled——没有任何逃生口。到点按失败态显示人话并放开「重试」。
    var START_REQUEST_TIMEOUT_MS = SERVER_START_TIMEOUT_MS + 15000
    // 仓库列表请求的超时（同一类问题：GET /dsh-lore/repos 挂住时，面板会永久停在「正在读取仓库列表…」，
    // 而 loading 态把「刷新状态」也禁用了——没有逃生口）。10 秒足够本地回环，超时后落进既有的 error 分支
    // （带可点的「重试」）。
    var LIST_REQUEST_TIMEOUT_MS = 10000
    // t-72：sync 端点（plan / rewrite / run）自身的请求超时与轮询间隔。服务端 plan 的 spawn 上限是 15s，
    // 客户端给同样的余量；写手轮询默认 2s（本地回环，够快也不打满宿主）。
    var SYNC_REQUEST_TIMEOUT_MS = 15000
    var SYNC_POLL_MS = 2000
    // **加仓**单独一档超时（计划 §7.33 #2）：服务端 add 会跑 node lib/init.js，它自己的上限是 60 秒，
    // 而面板原来复用 sync 的 15 秒 → 面板先报「超时」，init 其实还在后台跑（用户以为失败、再点一次）。
    // 这里给 60 秒服务端上限 + 15 秒余量（余量盖住「init 跑完 → 重读注册表 → 回包」这一段）。
    var ADD_REQUEST_TIMEOUT_MS = 75000
    // 计划 §7.34 / t-74：宿主原生目录选择器的服务键——与设计档取证逐字相同（`ctx.get("uiWorkspace")`）。
    // 它是**可选依赖，绝不写进 exports.inject**：声明必选服务时，老宿主上整个客户端半边会永久 pending
    // （本机 dsh-thincoder-suite 客户端记过同一条教训），这里只在需要时 `ctx.get` 并全程兜底。
    var WORKSPACE_SERVICE = 'uiWorkspace'
    var PICKER_UNSUPPORTED_HINT = '此版本宿主不支持目录选择，请手动粘贴路径'
    // apply 时记下的客户端上下文：组件（factory 层）默认拿不到 apply 的 ctx，与 dsh-thincoder-suite
    // 用模块级变量把服务带回组件的做法同一形态。只读，渲染期不改动它。
    var panelContext = null
    // 可注入（apply 的第二个参数）：单测传小值，不真等 45 秒 / 10 秒；生产永远走缺省。
    var panelConfig = {
      startRequestTimeoutMs: START_REQUEST_TIMEOUT_MS,
      listRequestTimeoutMs: LIST_REQUEST_TIMEOUT_MS,
      syncRequestTimeoutMs: SYNC_REQUEST_TIMEOUT_MS,
      syncPollMs: SYNC_POLL_MS,
      addRequestTimeoutMs: ADD_REQUEST_TIMEOUT_MS,
    }

    var BLOCK = { display: 'flex', flexDirection: 'column', width: '100%', height: '100%', minHeight: 0, color: 'inherit', fontFamily: 'inherit' }
    var TOOLBAR = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', padding: '8px 12px', borderBottom: '1px solid rgba(127,127,127,.28)', fontSize: '13px' }
    var SELECT = { maxWidth: '320px', padding: '3px 6px', fontSize: '13px', color: 'inherit', background: 'transparent', border: '1px solid rgba(127,127,127,.45)', borderRadius: '4px' }
    var LINK = { marginLeft: '10px', color: 'inherit', textDecoration: 'underline', textUnderlineOffset: '2px', fontSize: '13px' }
    var NOTE = { padding: '6px 12px 0', fontSize: '12px', opacity: 0.72 }
    var BODY = { position: 'relative', flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column' }
    var CENTER = { flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '10px', padding: '24px', textAlign: 'center', fontSize: '13px' }
    var CODE = { padding: '4px 8px', borderRadius: '4px', background: 'rgba(127,127,127,.16)', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: '12px', wordBreak: 'break-all', maxWidth: '90%' }
    var BUTTON = { padding: '6px 14px', fontSize: '13px', color: 'inherit', background: 'rgba(127,127,127,.16)', border: '1px solid rgba(127,127,127,.45)', borderRadius: '6px', cursor: 'pointer' }
    // 「刷新状态」放工具行右侧（右边再跟「在浏览器打开」）。
    var BUTTON_RIGHT = { marginLeft: 'auto', padding: '6px 14px', fontSize: '13px', color: 'inherit', background: 'rgba(127,127,127,.16)', border: '1px solid rgba(127,127,127,.45)', borderRadius: '6px', cursor: 'pointer' }
    // 启动中 / 刷新中的按钮禁用态（计划 §7.25：启动中禁止重复点击）。
    var BUTTON_DISABLED = { padding: '6px 14px', fontSize: '13px', color: 'inherit', background: 'rgba(127,127,127,.10)', border: '1px solid rgba(127,127,127,.28)', borderRadius: '6px', cursor: 'default', opacity: 0.5 }
    var ROW = { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', justifyContent: 'center' }
    var OVERLAY = { position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '10px', padding: '24px', textAlign: 'center', fontSize: '13px', background: 'rgba(127,127,127,.08)' }
    var FRAME = { width: '100%', height: '100%', border: 0, display: 'block', background: 'transparent' }
    // t-72 面板控件（仓库管理 + 写页控制）——全部内联样式，深色/浅色都靠 currentColor 与半透明灰。
    var CONTROLS = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', padding: '6px 12px', borderBottom: '1px solid rgba(127,127,127,.18)', fontSize: '13px' }
    var INPUT = { flex: '1 1 260px', minWidth: '200px', padding: '4px 8px', fontSize: '13px', color: 'inherit', background: 'transparent', border: '1px solid rgba(127,127,127,.45)', borderRadius: '4px' }
    var ERROR_LINE = { padding: '4px 12px', fontSize: '12px', color: '#c0392b', wordBreak: 'break-word' }
    // t-74 降级说明：flexBasis 100% 让它在加仓那一行里**独占一行**（不被挤在按钮中间）。
    var PICKER_HINT = { flexBasis: '100%', fontSize: '12px', opacity: 0.72 }
    var WRITE_PANEL = { flex: '0 0 auto', maxHeight: '46%', overflow: 'auto', padding: '6px 12px', borderBottom: '1px solid rgba(127,127,127,.28)', fontSize: '12px' }
    var WRITE_BODY = { display: 'flex', flexDirection: 'column', gap: '4px', paddingTop: '4px' }
    var PLAN_ROW = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px', padding: '3px 0' }
    var PLAN_PAGE = { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', minWidth: '150px' }
    var PLAN_REASON = { opacity: 0.72, minWidth: '120px' }
    var PLAN_NOTE = { opacity: 0.8 }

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

    // DSH 侧 localStorage：Node 单测里 window 是注入的假对象（没有 localStorage）→ 一律安全降级。
    // 读写都包 try/catch：隐私模式 / 配额满只该让「记住仓」失效，不该让整个面板崩掉。
    function readRememberedRepo() {
      try {
        if (typeof window === 'undefined' || !window.localStorage) return null
        var value = window.localStorage.getItem(STORAGE_KEY)
        return typeof value === 'string' && value ? value : null
      } catch (e) { return null }
    }

    function rememberRepo(loreDir) {
      try {
        if (typeof window === 'undefined' || !window.localStorage) return
        if (typeof loreDir === 'string' && loreDir) window.localStorage.setItem(STORAGE_KEY, loreDir)
      } catch (e) { /* 记住仓失败：下次回落到第一个 running 的仓 */ }
    }

    function findRepo(list, loreDir) {
      for (var i = 0; i < list.length; i++) {
        if (list[i] && list[i].loreDir === loreDir) return list[i]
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

    // 毫秒 → 人话（15000 → 「15 秒」，800 → 「800 毫秒」）。
    function waitText(ms) {
      return ms >= 1000 ? (ms / 1000) + ' 秒' : ms + ' 毫秒'
    }

    // 注入值 / 缺省值的统一判定（apply 与各请求共用一份，别再各写一遍）。
    function validTimeoutMs(value) {
      return typeof value === 'number' && isFinite(value) && value > 0
    }

    // t-74：现取宿主目录服务。**不缓存取到的结果**（尤其不缓存 null）：服务可能晚于本插件装配才
    // provide，缓存一次落空就会让按钮永久置灰——本机 dsh-thincoder-suite 客户端记过同源真机事故。
    // ctx / get 本身也可能不可用或抛错（老宿主 / 服务未注册），一律收敛成「没有」。
    function workspaceService() {
      if (!panelContext || typeof panelContext.get !== 'function') return null
      try { return panelContext.get(WORKSPACE_SERVICE) || null } catch (e) { return null }
    }

    // 可用的目录选择服务：服务不存在 / pickDirectory 不是函数（老宿主）→ null。
    // 属性访问也兜住：宿主若用 getter 暴露服务，读它本身可能抛。
    function directoryPicker() {
      var service = workspaceService()
      if (!service) return null
      try { return typeof service.pickDirectory === 'function' ? service : null } catch (e) { return null }
    }

    // 自身超时的失败文案（t-63 确认评审 ①）。说清「等什么 / 为什么可能有这回事 / 下一步」，
    // 不谎报有服务端诊断（拿不到就是拿不到）：
    var START_REQUEST_TIMEOUT_HINT = '可能是宿主路由卡住或连接中断——点「重试」再来一次，或按下面的命令手动起服务。'

    // 「服务端自己的等待是 30 秒」= lib/panel-route.mjs 的 START_TIMEOUT_MS（30000，t-89）——两个 bundle
    // 无法共享模块：SERVER_START_TIMEOUT_MS 必须与它相等（测试锁相等），文案由同一常量派生。
    function startTimeoutMessage(ms) {
      return '启动请求超时：' + waitText(ms) + '内没有等到宿主回应（服务端自己的等待是 '
        + waitText(SERVER_START_TIMEOUT_MS) + '，'
        + '这里给它的回包留了余量）。' + START_REQUEST_TIMEOUT_HINT
    }

    // 自带判定失败的 fetch 包装：计时器到点即判失败，同时用 AbortController 让挂住的请求真的收尾
    // （不 abort 的话它在浏览器里会一直占着连接）。成功/失败/超时三条路都清计时器。
    function withStartTimeout(request, ms, onTimeout) {
      return new Promise(function raceRequest(resolveRequest, rejectRequest) {
        var timer = setTimeout(function onTimeoutTick() {
          rejectRequest(onTimeout())
        }, ms)
        request.then(function onRequestOk(value) {
          clearTimeout(timer)
          resolveRequest(value)
        }, function onRequestFail(error) {
          clearTimeout(timer)
          rejectRequest(error)
        })
      })
    }

    // 服务端回包 → 数据；非 2xx 与 error 都收敛成 throw（调用方只处理成功/失败两条路）。
    function readStartResponse(response) {
      return response.text().then(function parseStartBody(text) {
        var data = null
        try { data = text ? JSON.parse(text) : null } catch (e) { data = null }
        if (!response.ok) {
          var message = data && typeof data.error === 'string' && data.error
            ? data.error
            : 'HTTP ' + response.status
          throw new Error(message)
        }
        return data
      })
    }

    // 响应 → 数据：非 2xx 一律 throw 服务端的 error 文本（面板只处理成功 / 失败两条路）。
    function readJsonResponse(response) {
      return response.text().then(function parseJsonBody(text) {
        var data = null
        try { data = text ? JSON.parse(text) : null } catch (e) { data = null }
        if (!response.ok) {
          var message = data && typeof data.error === 'string' && data.error
            ? data.error
            : 'HTTP ' + response.status
          throw new Error(message)
        }
        return data
      })
    }

    // t-72：sync 端点统一走「自带超时 + AbortController」的包装（与启动请求同一套收尾语义）。
    function fetchJsonWithTimeout(url, init, label) {
      var timeoutMs = panelConfig.syncRequestTimeoutMs
      var controller = typeof AbortController === 'function' ? new AbortController() : null
      var requestInit = init
      if (controller) requestInit.signal = controller.signal
      var request = fetch(url, requestInit).then(readJsonResponse)
      return withStartTimeout(request, timeoutMs, function onSyncTimeout() {
        try { if (controller) controller.abort() } catch (e) { /* 已结束 */ }
        return new Error(label + '超时：' + waitText(timeoutMs) + '内没有等到宿主回应——点「重试」再来一次。')
      })
    }

    function getJson(url, label) {
      return fetchJsonWithTimeout(url, { headers: { accept: 'application/json' } }, label || '请求')
    }

    // 通用 POST（自带超时）。timeoutMs / timeoutHint 缺省走 sync 的一档与普通重试文案；
    // 加仓显式传 addRequestTimeoutMs 与「init 可能仍在后台继续」的专用提示（计划 §7.33 #2）。
    function postJsonWithTimeout(url, payload, label, timeoutMs, timeoutHint) {
      var ctl = typeof AbortController === 'function' ? new AbortController() : null
      var init = {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(payload),
      }
      if (ctl) init.signal = ctl.signal
      var ms = validTimeoutMs(timeoutMs) ? timeoutMs : panelConfig.syncRequestTimeoutMs
      var hint = typeof timeoutHint === 'string' && timeoutHint ? timeoutHint : '点「重试」再来一次。'
      var request = fetch(url, init).then(readJsonResponse)
      return withStartTimeout(request, ms, function onPostTimeout() {
        try { if (ctl) ctl.abort() } catch (e) { /* 已结束 */ }
        return new Error((label || '请求') + '超时：' + waitText(ms) + '内没有等到宿主回应——' + hint)
      })
    }

    function postJson(url, payload, label) {
      return postJsonWithTimeout(url, payload, label, panelConfig.syncRequestTimeoutMs)
    }

    // 不可变地写一个键（bundle 里保持 ES5 风格，不引 Object.assign）。
    function withKey(source, key, value) {
      var next = {}
      for (var k in source) {
        if (Object.prototype.hasOwnProperty.call(source, k)) next[k] = source[k]
      }
      next[key] = value
      return next
    }

    // POST /dsh-lore/start（计划 §7.25）。服务端成功后回 { running:true, port, url }；
    // 失败回 200 + { running:false, error }（不用 5xx）；400 是「请求闸没过 / 仓没登记 / 请求体坏」。
    // **自身超时**（t-63 确认评审 ①）：默认 45 秒，见上面的 START_REQUEST_TIMEOUT_MS。
    //
    // **请求体同时带 repo 与 loreDir**（t-63 修的真 bug）：缺 name 的仓在 /dsh-lore/repos 里由服务端
    // 用 loreDir 兜底成显示名，所以这里 repo 会等于 loreDir 文本——只按仓名精确匹配必然 400。
    // 带上 loreDir 后，服务端**先按名字、匹配不到再按 resolve(loreDir) 二次匹配**（仍只认注册表内条目）。
    // content-type 必须是 application/json（服务端请求闸之一，这里如实带上）。
    function postStart(repo) {
      var timeoutMs = panelConfig.startRequestTimeoutMs
      var controller = typeof AbortController === 'function' ? new AbortController() : null
      var init = {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ repo: repo.name, loreDir: repo.loreDir }),
      }
      if (controller) init.signal = controller.signal
      var request = fetch(START_ENDPOINT, init).then(readStartResponse)
      return withStartTimeout(request, timeoutMs, function onTimeout() {
        // 先定失败（人话），再 abort 收尾；abort 产生的 AbortError 已被 race 忽略（不覆盖人话）。
        try { if (controller) controller.abort() } catch (e) { /* 已结束 */ }
        return new Error(startTimeoutMessage(timeoutMs))
      })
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

      // 自动启动状态（计划 §7.25）：{ loreDir, phase: 'starting' | 'done' | 'error', error }。
      // loreDir 用来判定「这条状态属于当前选中的仓」——切仓之后旧仓的回包不得改写新仓的 UI。
      var startStateState = React.useState(null)
      var startState = startStateState[0]
      var setStartState = startStateState[1]

      // 启动请求序号：「重试」按一下 +1，只用来重新触发下面的自动启动 effect。
      var startSeqState = React.useState(0)
      var startSeq = startSeqState[0]
      var setStartSeq = startSeqState[1]

      var framePhaseState = React.useState('loading')
      var framePhase = framePhaseState[0]
      var setFramePhase = framePhaseState[1]

      var frameSeqState = React.useState(0)
      var frameSeq = frameSeqState[0]
      var setFrameSeq = frameSeqState[1]

      // —— t-72 / S2：仓库管理（＋ 加仓 / 移除登记）——
      // 两个写动作都是**点击触发**：没有自动扫描、没有默认 init、移除登记要二次确认（文案写明不删文件）。
      var addOpenState = React.useState(false)
      var addOpen = addOpenState[0]
      var setAddOpen = addOpenState[1]
      var addPathState = React.useState('')
      var addPath = addPathState[0]
      var setAddPath = addPathState[1]
      var addPhaseState = React.useState('idle')
      var addPhase = addPhaseState[0]
      var setAddPhase = addPhaseState[1]
      var addErrorState = React.useState('')
      var addError = addErrorState[0]
      var setAddError = addErrorState[1]

      // t-74：「浏览…」是否已**因调用失败而降级**（宿主拒了 / pickDirectory 抛错）。
      // 服务不存在不写进状态——它在渲染时现取，老宿主一进来就置灰，不必等用户点一次。
      var pickerBrokenState = React.useState(false)
      var pickerBroken = pickerBrokenState[0]
      var setPickerBroken = pickerBrokenState[1]

      var removePhaseState = React.useState('idle')
      var removePhase = removePhaseState[0]
      var setRemovePhase = removePhaseState[1]
      var removeErrorState = React.useState('')
      var removeError = removeErrorState[0]
      var setRemoveError = removeErrorState[1]

      // —— t-72 / S3：写页控制（stale 清单 / 排队改写 / 跑写手）——
      // 写手会花钱：runPhase 的 'confirm' 是**第二次**确认，只有它之后的按钮才发 confirm:true。
      var writeOpenState = React.useState(false)
      var writeOpen = writeOpenState[0]
      var setWriteOpen = writeOpenState[1]
      var planPhaseState = React.useState('idle')
      var planPhase = planPhaseState[0]
      var setPlanPhase = planPhaseState[1]
      var planDataState = React.useState(null)
      var planData = planDataState[0]
      var setPlanData = planDataState[1]
      var planErrorState = React.useState('')
      var planError = planErrorState[0]
      var setPlanError = planErrorState[1]
      var instructionsState = React.useState({})
      var instructions = instructionsState[0]
      var setInstructions = instructionsState[1]
      var queueNotesState = React.useState({})
      var queueNotes = queueNotesState[0]
      var setQueueNotes = queueNotesState[1]
      var runPhaseState = React.useState('idle')
      var runPhase = runPhaseState[0]
      var setRunPhase = runPhaseState[1]
      var runInfoState = React.useState(null)
      var runInfo = runInfoState[0]
      var setRunInfo = runInfoState[1]
      var runErrorState = React.useState('')
      var runError = runErrorState[0]
      var setRunError = runErrorState[1]
      var runStatusState = React.useState(null)
      var runStatus = runStatusState[0]
      var setRunStatus = runStatusState[1]

      var addBusy = addPhase === 'busy'
      var removeBusy = removePhase === 'busy'

      var active = React.useMemo(function findActive() {
        for (var i = 0; i < repos.length; i++) {
          if (repos[i] && repos[i].loreDir === selected) return repos[i]
        }
        return null
      }, [repos, selected])

      // 拉仓库列表：没有选择时默认选第一个 running 的仓（没有 running 就选第一个，好让自动启动面板可见）。
      // **自带超时**（LIST_REQUEST_TIMEOUT_MS）：宿主路由挂住时落进下面既有的 error 分支（带可点的
      // 「重试」），不会永久停在「正在读取仓库列表…」而 loading 态又把「刷新状态」禁用（没有逃生口）。
      // t-64 / S3 卸载清理：cleanup 必须 clearTimeout + abort，且所有回调先看 active 标志——
      // 不泄漏挂起的计时器 / 请求，也绝不向已卸载组件 setState。
      React.useEffect(function loadRepos() {
        var active = true
        var settled = false
        var timer = null
        var timeoutMs = panelConfig.listRequestTimeoutMs
        var controller = typeof AbortController === 'function' ? new AbortController() : null
        setListPhase('loading')
        setListError('')
        var init = { headers: { accept: 'application/json' } }
        if (controller) init.signal = controller.signal
        function clearListTimer() {
          if (timer) { clearTimeout(timer); timer = null }
        }
        timer = setTimeout(function onListTimeout() {
          if (!active || settled) return
          active = false
          settled = true
          timer = null
          try { if (controller) controller.abort() } catch (e) { /* 已结束 */ }
          setListError('读取仓库列表超时：' + waitText(timeoutMs)
            + '内没有等到宿主回应——点「重试」再来一次。')
          setListPhase('error')
        }, timeoutMs)
        fetch(REPOS_ENDPOINT, init)
          .then(function (response) {
            if (!response.ok) throw new Error('HTTP ' + response.status)
            return response.json()
          })
          .then(function (data) {
            if (!active) return
            active = false
            settled = true
            clearListTimer()
            var list = data && Array.isArray(data.repos)
              ? data.repos.filter(function (repo) { return repo && typeof repo.loreDir === 'string' })
              : []
            setRepos(list)
            setNote(data && typeof data.note === 'string' ? data.note : '')
            // 已有选择时保持不动（自动启动成功后的重读不得把用户踢到别的仓）；
            // 没有选择时：上次选的仓（DSH 侧 localStorage）> 第一个 running 的仓 > 第一个仓。
            // 记住的仓不在列表里（被移除 / 换了注册表）= 不可用 → 回落，绝不停在一个不存在的选项上。
            setSelected(function keepSelection(previous) {
              if (previous && findRepo(list, previous)) return previous
              var remembered = findRepo(list, readRememberedRepo())
              if (remembered) return remembered.loreDir
              var running = firstRunning(list)
              return running ? running.loreDir : (list.length ? list[0].loreDir : null)
            })
            setListPhase('ready')
          }, function onError(error) {
            if (!active) return
            active = false
            settled = true
            clearListTimer()
            setListError(String((error && error.message) || error))
            setListPhase('error')
          })
        return function cleanup() {
          active = false
          settled = true
          clearListTimer()
          try { if (controller) controller.abort() } catch (e) { /* 已结束 */ }
        }
      }, [listSeq])

      // 切仓 / 重试 → iframe 回到 loading。
      React.useEffect(function resetFramePhase() {
        setFramePhase('loading')
      }, [selected, frameSeq])

      // 换仓：写页面板的所有读数都属于上一个仓，必须清空（否则会把 A 仓的 stale 页展示成 B 仓的、
      // 或让轮询继续读旧仓的 status）。selected 不变时（列表刷新）本 effect 不重跑。
      React.useEffect(function resetSyncPanelsOnRepoChange() {
        setPlanPhase('idle')
        setPlanData(null)
        setPlanError('')
        setInstructions({})
        setQueueNotes({})
        setRunPhase('idle')
        setRunInfo(null)
        setRunError('')
        setRunStatus(null)
      }, [selected])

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

      // 自动启动（计划 §7.25）：选中的仓没在跑 → 自动 POST /dsh-lore/start。
      // 依赖只有 [selected, listPhase, startSeq]：失败后**不会自己重试**（要用户点「重试」或换仓），
      // 所以不会出现「每帧一发启动请求」的风暴；「刷新状态」在失败态也不再自动重起。
      React.useEffect(function autoStartWiki() {
        if (listPhase !== 'ready') return undefined
        if (!active || active.running) return undefined
        // 当前仓已经报过失败：等用户明确点「重试」（startSeq+1）或换一个仓，不自动再来一次。
        if (startState && startState.phase === 'error' && startState.loreDir === active.loreDir) {
          return undefined
        }
        var target = active
        var cancelled = false
        setStartState({ loreDir: target.loreDir, phase: 'starting', error: '' })
        postStart(target)
          .then(function onStarted(result) {
            if (cancelled) return
            if (result && result.running === true && result.url) {
              setStartState({ loreDir: target.loreDir, phase: 'done', error: '' })
              // 成功：重设 iframe（url 由列表刷新带回来，key 变化即重挂）并重读列表。
              setFramePhase('loading')
              setFrameSeq(function next(n) { return n + 1 })
              reloadList()
              return
            }
            setStartState({
              loreDir: target.loreDir,
              phase: 'error',
              error: (result && typeof result.error === 'string' && result.error !== '')
                ? result.error
                : '启动失败：服务端没有返回原因',
            })
          })
          .catch(function onStartFailed(error) {
            if (cancelled) return
            setStartState({
              loreDir: target.loreDir,
              phase: 'error',
              error: String((error && error.message) || error),
            })
          })
        return function cleanup() { cancelled = true }
      }, [selected, listPhase, startSeq])

      // t-72 / S3：写手运行中 → 轮询 GET /dsh-lore/sync/run/status（running:false 即收场）。
      // 依赖只有 [runPhase, selected]：轮询只在「用户确认开跑后」启动，不会自己变成后台定时任务。
      React.useEffect(function pollSyncRun() {
        if (runPhase !== 'running') return undefined
        if (!active) return undefined
        var cancelled = false
        var timer = null
        function tick() {
          getJson(SYNC_RUN_STATUS_ENDPOINT + '?repo=' + encodeURIComponent(active.loreDir), '读取写手状态')
            .then(function onStatus(status) {
              if (cancelled) return
              setRunStatus(status)
              if (status && status.running === false) {
                setRunPhase('done')
                // 写手跑完 stale 清单已经变了（重写过的页不再 stale）：自动重拉一次，
                // 否则面板还显示着跑之前的清单，用户必须手动点「刷新 stale」才能看到真实状态（§7.33 #9）。
                loadPlan()
                return
              }
              timer = setTimeout(tick, panelConfig.syncPollMs)
            })
            .catch(function onStatusFailed(error) {
              if (cancelled) return
              setRunPhase('error')
              setRunError('读取写手状态失败：' + String((error && error.message) || error))
            })
        }
        tick()
        return function cleanup() {
          cancelled = true
          if (timer) clearTimeout(timer)
        }
      }, [runPhase, selected])

      function retryFrame() {
        setFramePhase('loading')
        setFrameSeq(function next(n) { return n + 1 })
      }

      function reloadList() {
        setListSeq(function next(n) { return n + 1 })
      }

      // 「重试」：清掉失败态并 +1 序号 → 自动启动 effect 重新跑一次（服务端单飞保证不会双开）。
      function retryStart() {
        setStartState(null)
        setStartSeq(function next(n) { return n + 1 })
      }

      // —— t-72 / S2：加仓 / 移除登记（都只在用户点击后发生；没有自动扫描）——
      // t-74：把选中的目录填进输入框。**只填、不提交**——加仓仍必须点「确认加仓」（安全边界不变：
      // 没有自动加仓、后端只跑 init）。返回空串 / 非字符串（取消）→ 原状不动，也不给任何错误提示。
      function fillPickedPath(value) {
        if (typeof value !== 'string') return
        var picked = value.trim()
        if (!picked) return
        setAddPath(picked)
        setAddError('')
      }

      // t-74：「浏览…」→ 宿主系统目录框。三种收场：
      //   · 返回字符串 → 只填空（见上）；· 返回空/取消 → 保持原状、无提示；
      //   · 抛错 / 被拒 → **静默降级**成「老宿主」那条说明（按钮置灰），绝不把异常抛给用户。
      function browseDirectory() {
        var service = directoryPicker()
        if (!service) {
          setPickerBroken(true)
          return
        }
        var pending = null
        try {
          pending = service.pickDirectory()
        } catch (error) {
          setPickerBroken(true)
          return
        }
        // 宿主可能返回 Promise（系统对话框是异步的），也可能直接给字符串/空值——两种都接住。
        if (!pending || typeof pending.then !== 'function') {
          fillPickedPath(pending)
          return
        }
        pending.then(fillPickedPath, function onPickFailed() { setPickerBroken(true) })
      }

      function confirmAdd() {
        var target = addPath.trim()
        if (!target || addBusy) return
        setAddPhase('busy')
        setAddError('')
        // 加仓用**单独的超时**（服务端 init 上限 60 秒，见 ADD_REQUEST_TIMEOUT_MS）：超时时说清
        // 「init 可能仍在后台继续」，别让用户以为失败又点一次（那会再跑一次 init）。
        postJsonWithTimeout(REPOS_ADD_ENDPOINT, { path: target }, '加仓',
          panelConfig.addRequestTimeoutMs, 'init 可能仍在后台继续，稍后点「刷新状态」查看。')
          .then(function onAdded(data) {
            if (data && data.ok === true) {
              setAddPhase('idle')
              setAddOpen(false)
              setAddPath('')
              reloadList()
              return
            }
            setAddPhase('error')
            setAddError(data && typeof data.error === 'string' && data.error
              ? data.error
              : '加仓失败：服务端没有返回原因')
          })
          .catch(function onAddFailed(error) {
            setAddPhase('error')
            setAddError(String((error && error.message) || error))
          })
      }

      function confirmRemove() {
        if (!active || removeBusy) return
        var target = active
        setRemovePhase('busy')
        setRemoveError('')
        postJson(REPOS_REMOVE_ENDPOINT, { loreDir: target.loreDir }, '移除登记')
          .then(function onRemoved(data) {
            if (data && data.ok === true) {
              setRemovePhase('idle')
              setRemoveError('')
              // 选中的仓已被摘掉：清空选择，让列表重读后按既有优先级重新选（绝不停在已移除的项上）。
              setSelected(null)
              reloadList()
              return
            }
            setRemovePhase('error')
            setRemoveError(data && typeof data.error === 'string' && data.error
              ? data.error
              : '移除登记失败：服务端没有返回原因')
          })
          .catch(function onRemoveFailed(error) {
            setRemovePhase('error')
            setRemoveError(String((error && error.message) || error))
          })
      }

      // —— t-72 / S3：stale 清单 / 排队改写 / 跑写手（写手必须二次确认）——
      function loadPlan() {
        if (!active) return
        var target = active
        setPlanPhase('loading')
        setPlanError('')
        getJson(SYNC_PLAN_ENDPOINT + '?repo=' + encodeURIComponent(target.loreDir), '读取 stale 清单')
          .then(function onPlan(data) {
            setPlanData(data || null)
            setPlanPhase('ready')
          })
          .catch(function onPlanFailed(error) {
            setPlanPhase('error')
            setPlanError(String((error && error.message) || error))
          })
      }

      function toggleWritePanel() {
        if (writeOpen) {
          setWriteOpen(false)
          return
        }
        setWriteOpen(true)
        loadPlan()
      }

      function queueRewrite(page) {
        if (!active) return
        var target = active
        var instruction = (instructions && instructions[page]) || ''
        setQueueNotes(function markBusy(previous) { return withKey(previous, page, '排队中…') })
        var payload = instruction
          ? { repo: target.loreDir, page: page, instruction: instruction }
          : { repo: target.loreDir, page: page }
        postJson(SYNC_REWRITE_ENDPOINT, payload, '排队改写')
          .then(function onQueued(data) {
            if (data && data.ok === false) {
              setQueueNotes(function markFailed(previous) {
                return withKey(previous, page, '排队失败：' + ((data && data.error) || '服务端没有返回原因'))
              })
              return
            }
            setQueueNotes(function markQueued(previous) { return withKey(previous, page, '已排队') })
            loadPlan()
          })
          .catch(function onQueueFailed(error) {
            setQueueNotes(function markError(previous) {
              return withKey(previous, page, '排队失败：' + String((error && error.message) || error))
            })
          })
      }

      // 第一次点「跑写手」：先读 plan 并**展示**页数（不 spawn 写手）；第二次点「确认开跑」才发 confirm:true。
      function beginRunConfirm() {
        if (!active) return
        var target = active
        setRunPhase('planning')
        setRunError('')
        setRunInfo(null)
        getJson(SYNC_PLAN_ENDPOINT + '?repo=' + encodeURIComponent(target.loreDir), '读取 stale 清单')
          .then(function onPlanForRun(plan) {
            var list = plan && Array.isArray(plan.worklist)
              ? plan.worklist.filter(function (item) { return item && item.ai === true })
              : []
            setPlanData(plan || null)
            setPlanPhase('ready')
            setRunInfo({
              pages: list.length,
              ai: list.length,
              pagesList: list.map(function (item) { return item.page }),
            })
            setRunPhase('confirm')
          })
          .catch(function onPlanForRunFailed(error) {
            setRunPhase('error')
            setRunError(String((error && error.message) || error))
          })
      }

      function confirmRun() {
        if (!active || !runInfo) return
        var target = active
        setRunPhase('starting')
        setRunError('')
        postJson(SYNC_RUN_ENDPOINT, { repo: target.loreDir, mode: 'write', confirm: true }, '启动写手')
          .then(function onStarted(data) {
            if (data && data.ok === true) {
              setRunInfo({ pages: data.pages, ai: data.ai, pagesList: (runInfo && runInfo.pagesList) || [] })
              setRunStatus({ running: true, pid: data.pid, startedAt: data.startedAt, tail: '' })
              setRunPhase('running')
              return
            }
            setRunPhase('error')
            setRunError(data && typeof data.error === 'string' && data.error
              ? data.error
              : '启动写手失败：服务端没有返回原因')
          })
          .catch(function onRunFailed(error) {
            setRunPhase('error')
            setRunError(String((error && error.message) || error))
          })
      }

      var options = repos.map(function toOption(repo) {
        return h('option', { key: repo.loreDir, value: repo.loreDir },
          repo.name + (repo.running ? '' : '（未运行）'))
      })
      if (repos.length === 0) {
        options.push(h('option', { key: '__empty', value: '' }, listPhase === 'loading' ? '读取中…' : '没有已登记的仓'))
      }

      // 启动中 = 选中仓没在跑、列表已就绪、且该仓没有报错（报错时按钮要能点，好让用户重试/刷新）。
      var startBusy = Boolean(active && !active.running && listPhase === 'ready'
        && (!startState || startState.loreDir !== active.loreDir || startState.phase !== 'error'))
      // 任何「正在写」的动作都禁用会改注册表 / 起进程的按钮（启动中也不许加仓/移除，避免和自动启动打架）。
      var busy = listPhase === 'loading' || startBusy || addBusy || removeBusy
      var worklist = planData && Array.isArray(planData.worklist) ? planData.worklist : []
      var aiWorklist = worklist.filter(function onlyAi(item) { return item && item.ai === true })
      var aiCount = aiWorklist.length

      var toolbar = h('div', { style: TOOLBAR },
        h('span', { style: { fontWeight: 600 } }, '仓库：'),
        h('select', {
          value: selected == null ? '' : selected,
          onChange: function onSelect(event) {
            // 用户主动选的仓才写「上次选的仓」（自动选择不写，避免把默认值固化成用户选择）。
            setSelected(event.target.value)
            rememberRepo(event.target.value)
          },
          disabled: repos.length === 0,
          style: SELECT,
        }, options),
        h('button', {
          type: 'button',
          onClick: function toggleAdd() {
            setAddOpen(function flip(open) { return !open })
            setAddError('')
          },
          disabled: busy || listPhase !== 'ready',
          style: (busy || listPhase !== 'ready') ? BUTTON_DISABLED : BUTTON,
        }, '＋ 加仓'),
        active
          ? h('button', {
            type: 'button',
            onClick: function openRemoveConfirm() {
              setRemovePhase('confirm')
              setRemoveError('')
            },
            disabled: busy,
            style: busy ? BUTTON_DISABLED : BUTTON,
          }, '移除登记')
          : null,
        h('button', {
          type: 'button',
          onClick: reloadList,
          disabled: listPhase === 'loading' || startBusy,
          style: (listPhase === 'loading' || startBusy) ? BUTTON_DISABLED : BUTTON_RIGHT,
        }, '刷新状态'),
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
        // 自动启动的两态（计划 §7.25）：启动中 → 「正在启动 wiki…」+ 按钮 disabled；
        // 失败 → 服务端 error 文本 + 「重试」+「刷新状态」（手动命令作为兜底信息保留）。
        var startPhase = startState && startState.loreDir === active.loreDir ? startState.phase : 'starting'
        var startError = startState && startState.loreDir === active.loreDir ? startState.error : ''
        if (startPhase === 'error') {
          body = h('div', { style: CENTER },
            h('div', { style: { fontWeight: 600 } }, 'wiki 启动失败：' + active.name),
            h('div', { style: { opacity: 0.85, maxWidth: '620px', wordBreak: 'break-word' } }, startError),
            h('div', { style: ROW },
              h('button', { type: 'button', onClick: retryStart, style: BUTTON }, '重试'),
              h('button', { type: 'button', onClick: reloadList, style: BUTTON }, '刷新状态')),
            h('div', { style: { opacity: 0.7 } }, '也可以手动起服务：'),
            h('div', { style: { opacity: 0.7 } }, START_HINT),
            h('code', { style: CODE }, startCommand(active)))
        } else {
          body = h('div', { style: CENTER },
            h('div', { style: { fontWeight: 600 } }, '正在启动 wiki…'),
            h('div', { style: { opacity: 0.8, maxWidth: '560px' } },
              '正在拉起 ' + active.name + ' 的 wiki 服务，就绪后自动加载看板。'),
            h('div', { style: ROW },
              h('button', { type: 'button', disabled: true, style: BUTTON_DISABLED }, '刷新状态'),
              h('button', { type: 'button', disabled: true, style: BUTTON_DISABLED }, '重试')))
        }
      } else {
        // 默认进主页（计划 §7.26-3）：url 是服务端给的裸 origin 路径，统一补 #home。
        var frameSrc = active.url + HOME_HASH
        body = h('div', { style: BODY },
          h('iframe', {
            key: frameSrc + '#' + frameSeq,
            src: frameSrc,
            title: 'Lore wiki · ' + active.name,
            referrerPolicy: 'no-referrer',
            onLoad: function onFrameLoad() { setFramePhase('loaded') },
            onError: function onFrameError() { setFramePhase('failed') },
            style: FRAME,
          }),
          framePhase === 'failed'
            ? h('div', { style: OVERLAY },
              h('div', { style: { fontWeight: 600 } }, '启动可能失败：' + active.name + ' 的 wiki 没有响应'),
              h('div', { style: { opacity: 0.8, maxWidth: '620px', wordBreak: 'break-word' } }, '地址：' + active.url + '（超过 8 秒没有加载完成，或连接被拒绝）'),
              h('button', { type: 'button', onClick: retryFrame, style: BUTTON }, '重试'))
            : null)
      }

      // —— t-72 / S2：加仓行 / 移除确认行（都只在用户点击后出现）——
      // t-74：目录选择入口的可用性在**渲染时**现取（服务可能晚于装配才 provide，所以每次渲染都重查）；
      // pickerBroken 只由「调用失败」置真。老宿主 → 按钮置灰 + 一行说明，手动输入框照旧可用。
      var pickerAvailable = Boolean(directoryPicker()) && !pickerBroken
      var browseDisabled = !pickerAvailable || addBusy
      var addRow = addOpen
        ? h('div', { style: CONTROLS },
          h('input', {
            type: 'text',
            value: addPath,
            placeholder: '项目根绝对路径（如 G:/Code/my-repo）',
            onChange: function onAddPath(event) { setAddPath(event.target.value) },
            style: INPUT,
          }),
          h('button', {
            type: 'button',
            onClick: browseDirectory,
            disabled: browseDisabled,
            title: pickerAvailable ? '用系统的目录对话框选一个项目根' : PICKER_UNSUPPORTED_HINT,
            style: browseDisabled ? BUTTON_DISABLED : BUTTON,
          }, '浏览…'),
          h('button', {
            type: 'button',
            onClick: confirmAdd,
            disabled: addBusy || addPath.trim() === '',
            style: (addBusy || addPath.trim() === '') ? BUTTON_DISABLED : BUTTON,
          }, addBusy ? '正在加仓…' : '确认加仓'),
          h('button', {
            type: 'button',
            onClick: function cancelAdd() {
              setAddOpen(false)
              setAddError('')
            },
            disabled: addBusy,
            style: addBusy ? BUTTON_DISABLED : BUTTON,
          }, '取消'),
          pickerAvailable ? null : h('span', { style: PICKER_HINT }, PICKER_UNSUPPORTED_HINT))
        : null
      var removeRow = removePhase === 'confirm' && active
        ? h('div', { style: CONTROLS },
          h('span', { style: { opacity: 0.85 } },
            '移除登记「' + active.name + '」？只会从 ~/.lore/repos.json 摘掉这条登记，不会删任何文件。'),
          h('button', {
            type: 'button',
            onClick: confirmRemove,
            disabled: removeBusy,
            style: removeBusy ? BUTTON_DISABLED : BUTTON,
          }, removeBusy ? '正在移除…' : '确认移除'),
          h('button', {
            type: 'button',
            onClick: function cancelRemove() {
              setRemovePhase('idle')
              setRemoveError('')
            },
            disabled: removeBusy,
            style: removeBusy ? BUTTON_DISABLED : BUTTON,
          }, '取消'))
        : null
      var addErrorLine = addError ? h('div', { style: ERROR_LINE }, addError) : null
      var removeErrorLine = removeError ? h('div', { style: ERROR_LINE }, removeError) : null

      // —— t-72 / S3：写页控制（只在仓的 wiki 正在运行时出现；写手必须二次确认）——
      var writePanel = null
      if (active && active.running && active.url) {
        var planRows = worklist.map(function toPlanRow(item) {
          var page = item.page
          var noteText = queueNotes[page]
          return h('div', { key: 'plan-' + page, style: PLAN_ROW },
            h('span', { style: PLAN_PAGE }, page),
            h('span', { style: PLAN_REASON }, (item.reason || 'stale') + (item.ai ? ' · AI' : ' · 机械')),
            h('input', {
              type: 'text',
              value: (instructions && instructions[page]) || '',
              placeholder: '改写要求（可选）',
              onChange: function onInstruction(event) {
                var value = event.target.value
                setInstructions(function keepInstruction(previous) { return withKey(previous, page, value) })
              },
              style: INPUT,
            }),
            h('button', {
              type: 'button',
              onClick: function onQueue() { queueRewrite(page) },
              style: BUTTON,
            }, '排队改写'),
            noteText ? h('span', { style: PLAN_NOTE }, noteText) : null)
        })
        var runConfirm = runPhase === 'confirm' && runInfo
          ? h('div', { style: { paddingTop: '4px' } },
            h('div', null, '将重写 ' + runInfo.pages + ' 页（AI 工单）：'
              + (runInfo.pagesList || []).slice(0, 8).join('、')
              + ((runInfo.pagesList || []).length > 8 ? ' 等' : '')),
            h('div', { style: ROW },
              h('button', {
                type: 'button',
                onClick: confirmRun,
                style: BUTTON,
              }, '确认开跑（' + runInfo.pages + ' 页）'),
              h('button', {
                type: 'button',
                onClick: function cancelRun() {
                  setRunPhase('idle')
                  setRunInfo(null)
                },
                style: BUTTON,
              }, '取消')))
          : null
        var runLine = null
        if (runPhase === 'planning') {
          runLine = h('div', null, '正在读取 stale 清单并计算页数…')
        } else if (runPhase === 'running') {
          runLine = h('div', null, '写手运行中…' + (runStatus && runStatus.pid ? '（pid ' + runStatus.pid + '）' : ''))
        } else if (runPhase === 'done') {
          var tailText = runStatus && typeof runStatus.tail === 'string' && runStatus.tail
            ? '：' + runStatus.tail.split('\n').slice(-3).join(' / ')
            : ''
          runLine = h('div', null, '写手已结束' + tailText)
        } else if (runPhase === 'error') {
          runLine = h('div', { style: { color: '#c0392b' } }, runError)
        }

        writePanel = h('div', { style: WRITE_PANEL },
          h('div', { style: ROW },
            h('button', {
              type: 'button',
              onClick: toggleWritePanel,
              style: BUTTON,
            }, writeOpen ? '收起写页' : '写页…'),
            writeOpen && planPhase === 'ready'
              ? h('span', { style: PLAN_NOTE }, 'stale：' + worklist.length + ' 页（AI ' + aiCount + ' 页）')
              : null),
          writeOpen
            ? h('div', { style: WRITE_BODY },
              planPhase === 'loading' ? h('div', null, '正在读取 stale 清单…') : null,
              planPhase === 'error' ? h('div', { style: { color: '#c0392b' } }, planError) : null,
              planPhase === 'error'
                ? h('button', { type: 'button', onClick: loadPlan, style: BUTTON }, '重试')
                : null,
              planPhase === 'ready' && worklist.length === 0
                ? h('div', { style: PLAN_NOTE }, '没有 stale 页')
                : null,
              planRows,
              h('div', { style: ROW },
                h('button', {
                  type: 'button',
                  onClick: beginRunConfirm,
                  disabled: runPhase === 'planning' || runPhase === 'starting' || runPhase === 'running',
                  style: (runPhase === 'planning' || runPhase === 'starting' || runPhase === 'running')
                    ? BUTTON_DISABLED
                    : BUTTON,
                }, runPhase === 'planning' ? '正在算页数…' : ('跑写手（' + aiCount + ' 页）')),
                h('button', {
                  type: 'button',
                  onClick: loadPlan,
                  disabled: planPhase === 'loading',
                  style: planPhase === 'loading' ? BUTTON_DISABLED : BUTTON,
                }, '刷新 stale')),
              runConfirm,
              runLine)
            : null)
      }

      return h('div', { style: BLOCK },
        toolbar,
        addRow,
        addErrorLine,
        removeRow,
        removeErrorLine,
        note ? h('div', { style: NOTE }, note) : null,
        writePanel,
        body)
    }

    // apply(ctx, config)：config 只有五个可注入值（全为**可测性**存在，生产宿主不传、走缺省）：
    //   startRequestTimeoutMs（启动请求自身，默认 45000ms = SERVER_START_TIMEOUT_MS 30000 + 余量 15000）
    //   listRequestTimeoutMs（仓库列表请求，默认 10000ms）
    //   syncRequestTimeoutMs（t-72：sync plan/rewrite/run 请求，默认 15000ms）
    //   syncPollMs（t-72：写手状态轮询间隔，默认 2000ms）
    //   addRequestTimeoutMs（t-73：加仓请求，默认 75000ms——服务端 init 上限 60 秒 + 余量）
    function apply(ctx, config) {
      var injected = config && typeof config === 'object' ? config : {}
      // t-74：把客户端上下文留给组件（factory 层拿不到 apply 的 ctx）。只读引用，不缓存服务实例。
      panelContext = ctx || null
      panelConfig.startRequestTimeoutMs = validTimeoutMs(injected.startRequestTimeoutMs)
        ? injected.startRequestTimeoutMs
        : START_REQUEST_TIMEOUT_MS
      panelConfig.listRequestTimeoutMs = validTimeoutMs(injected.listRequestTimeoutMs)
        ? injected.listRequestTimeoutMs
        : LIST_REQUEST_TIMEOUT_MS
      panelConfig.syncRequestTimeoutMs = validTimeoutMs(injected.syncRequestTimeoutMs)
        ? injected.syncRequestTimeoutMs
        : SYNC_REQUEST_TIMEOUT_MS
      panelConfig.syncPollMs = validTimeoutMs(injected.syncPollMs)
        ? injected.syncPollMs
        : SYNC_POLL_MS
      panelConfig.addRequestTimeoutMs = validTimeoutMs(injected.addRequestTimeoutMs)
        ? injected.addRequestTimeoutMs
        : ADD_REQUEST_TIMEOUT_MS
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
