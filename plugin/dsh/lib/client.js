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
    // 生成流水线代理端点（设计 §2.5；与 lib/panel-route.mjs 的 PIPELINE_*_ROUTE_PATH 同值）。
    var PIPELINE_ENDPOINT = '/dsh-lore/pipeline'
    var PIPELINE_STEP_ENDPOINT = '/dsh-lore/pipeline/step'
    var PIPELINE_SKIP_ENDPOINT = '/dsh-lore/pipeline/skip'
    var PIPELINE_STOP_ENDPOINT = '/dsh-lore/pipeline/stop'
    var PANEL_ID = 'lore'
    // 计划 §7.21 评审 #5：iframe 8 秒没 load 就覆盖提示 + 重试；判定只在客户端（服务端不参与，避免假阳性）。
    var LOAD_TIMEOUT_MS = 8000
    // 默认进主页：壳的 hash 路由（site/index.html 的 currentHash 默认 home，但 iframe 不带 hash 时
    // 落到哪由壳内部状态决定）。
    var HOME_HASH = '#home'
    // 问一句（让写手回答）：在 wiki iframe 里用 #ask 打开壳的问答面板（下一批壳实现）。
    var ASK_HASH = '#ask'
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
    // 流水线状态轮询（设计 §2.7-5）：面板打开期间每 1.5s 刷新一次；不在跑时也轮询以更新时段/状态。
    var PIPELINE_POLL_MS = 1500
    // 同步步骤（地图 / 计划 / 终装）由服务端等待完成后一次性回包：给足大仓余量。
    var PIPELINE_REQUEST_TIMEOUT_MS = 120000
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
      pipelinePollMs: PIPELINE_POLL_MS,
      pipelineRequestTimeoutMs: PIPELINE_REQUEST_TIMEOUT_MS,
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
    // t-74 降级说明：flexBasis 100% 让它在加仓那一行里**独占一行**（不被挤在按钮中间）。
    var PICKER_HINT = { flexBasis: '100%', fontSize: '12px', opacity: 0.72 }
    var WRITE_PANEL = { flex: '0 0 auto', maxHeight: '46%', overflow: 'auto', padding: '6px 12px', borderBottom: '1px solid rgba(127,127,127,.28)', fontSize: '12px' }
    var WRITE_BODY = { display: 'flex', flexDirection: 'column', gap: '4px', paddingTop: '4px' }
    var PLAN_ROW = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px', padding: '3px 0' }
    var PLAN_PAGE = { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', minWidth: '150px' }
    var PLAN_REASON = { opacity: 0.72, minWidth: '120px' }
    var PLAN_NOTE = { opacity: 0.8 }

    // 流水线六步（设计 §2.3 固定顺序；中文名用于主按钮「继续：<下一步名>」与步骤条）。
    var STEP_DEFS = [
      { key: 'map', name: '地图', detail: '扫描源码，生成模块地图、依赖边与入口', cost: '零 AI · 不花钱' },
      { key: 'glossary', name: '术语表', detail: '为候选术语各写一句人话解释', cost: 'AI · 每批最多 3 词 1 次调用' },
      { key: 'plan', name: '计划', detail: '对比地图与页面指纹，算出待写与待重写页面', cost: '零 AI · 不花钱' },
      { key: 'write', name: '写页', detail: '按计划逐页写 wiki 页面', cost: 'AI · 每页调用，重试也计数' },
      { key: 'finalize', name: '终装', detail: '把已写内容组装成页面、盖代码指纹并重建索引', cost: '零 AI · 不花钱' },
      { key: 'home', name: '首页', detail: '生成或刷新首页的 AI 摘要段落', cost: 'AI · 通常 1 次调用，两段式改写 2 次' },
    ]

    // —— 设计 §2.7 面板顶部重设计：内联样式（沿用中性半透明灰 + currentColor，深浅主题都可读）——
    var TOPBAR = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', padding: '8px 12px', borderBottom: '1px solid rgba(127,127,127,.28)', fontSize: '13px' }
    var STATUS_DOT = { display: 'inline-block', width: '8px', height: '8px', borderRadius: '50%', flex: '0 0 auto' }
    var PRIMARY = { padding: '6px 14px', fontSize: '13px', fontWeight: 600, color: 'inherit', background: 'rgba(37,99,235,.14)', border: '1px solid rgba(37,99,235,.55)', borderRadius: '8px', cursor: 'pointer' }
    var PRIMARY_DISABLED = { padding: '6px 14px', fontSize: '13px', fontWeight: 600, color: 'inherit', background: 'rgba(127,127,127,.10)', border: '1px solid rgba(127,127,127,.28)', borderRadius: '8px', cursor: 'default', opacity: 0.55 }
    var TOPBAR_RIGHT = { marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: '6px' }
    var STATUS_TEXT = { display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '12px', whiteSpace: 'nowrap' }
    var MENU_WRAP = { position: 'relative', display: 'inline-flex' }
    var MENU = { position: 'absolute', right: 0, top: 'calc(100% + 4px)', zIndex: 30, minWidth: '196px', display: 'flex', flexDirection: 'column', gap: '2px', padding: '4px', background: 'Canvas', color: 'CanvasText', border: '1px solid rgba(127,127,127,.35)', borderRadius: '10px', boxShadow: '0 8px 24px rgba(0,0,0,.18)' }
    var MENU_ITEM = { display: 'block', width: '100%', boxSizing: 'border-box', textAlign: 'left', padding: '6px 10px', fontSize: '13px', color: 'inherit', background: 'transparent', border: 'none', borderRadius: '6px', cursor: 'pointer', whiteSpace: 'normal' }
    var MENU_ITEM_DISABLED = { opacity: 0.45, cursor: 'default' }
    // 流水线详情不再插在 iframe 上面（那会把主页挤到屏幕下半截）：
    // 默认收起，只在点顶栏进度开关时作为覆盖层盖在 iframe 上，关闭后主页仍是首屏主体。
    var PIPELINE_TOGGLE_ACTIVE = { fontWeight: 600, borderColor: 'rgba(37,99,235,.55)', background: 'rgba(37,99,235,.12)' }
    var PIPELINE_BACKDROP = { position: 'absolute', inset: 0, zIndex: 20, background: 'rgba(15,23,42,.18)' }
    var PIPELINE_DRAWER = { position: 'absolute', top: '10px', left: '12px', right: '12px', zIndex: 21, maxHeight: 'calc(100% - 20px)', overflow: 'auto', boxSizing: 'border-box', background: 'Canvas', color: 'CanvasText', borderRadius: '14px', border: '1px solid rgba(127,127,127,.3)', boxShadow: '0 18px 48px rgba(0,0,0,.24)' }
    var PIPELINE_CLOSE = { marginLeft: 'auto', padding: '2px 9px', fontSize: '12px', color: 'inherit', background: 'rgba(127,127,127,.10)', border: '1px solid rgba(127,127,127,.35)', borderRadius: '999px', cursor: 'pointer', whiteSpace: 'nowrap' }
    var PIPELINE_CARD = { padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: '8px', fontSize: '12px' }
    var PIPELINE_HEAD = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' }
    var PIPELINE_TITLE = { fontWeight: 600, fontSize: '13px' }
    var STEPS_ROW = { display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'stretch' }
    var STEP_CARD = { flex: '1 1 120px', minWidth: '104px', boxSizing: 'border-box', padding: '6px 8px', borderRadius: '10px', border: '1px solid rgba(127,127,127,.22)', display: 'flex', flexDirection: 'column', gap: '4px' }
    var STEP_HEAD = { display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0 }
    var STEP_NAME = { fontWeight: 600, fontSize: '12px', whiteSpace: 'nowrap' }
    var STEP_SUMMARY = { fontSize: '11px', opacity: 0.78, wordBreak: 'break-word', whiteSpace: 'normal' }
    var STEP_DETAIL = { marginTop: '4px', paddingTop: '6px', borderTop: '1px solid rgba(127,127,127,.18)', display: 'flex', flexDirection: 'column', gap: '6px', whiteSpace: 'normal', wordBreak: 'break-word' }
    var STEP_META = { opacity: 0.78, fontSize: '11px', lineHeight: 1.45 }
    var STEP_ERROR = { color: '#b42318', fontSize: '12px', wordBreak: 'break-word', whiteSpace: 'normal', lineHeight: 1.45 }
    var RUNNING_LINE = { fontSize: '12px', fontWeight: 600, wordBreak: 'break-word', whiteSpace: 'normal' }
    var PROGRESS_WRAP = { display: 'flex', flexDirection: 'column', gap: '4px' }
    var PROGRESS_TRACK = { width: '100%', height: '6px', borderRadius: '999px', background: 'rgba(127,127,127,.22)', overflow: 'hidden' }
    var PROGRESS_FILL = { height: '100%', borderRadius: '999px', background: 'rgba(37,99,235,.75)' }
    var BUDGET_ROW = { display: 'flex', flexWrap: 'wrap', gap: '12px', opacity: 0.86, fontSize: '12px' }
    var ACTION_ROW = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' }
    var CHIP_BASE = { display: 'inline-flex', alignItems: 'center', gap: '5px', padding: '2px 8px', borderRadius: '999px', fontSize: '11px', border: '1px solid rgba(127,127,127,.28)', whiteSpace: 'normal', wordBreak: 'break-word' }
    var CHIP_IDLE = { display: 'inline-flex', alignItems: 'center', gap: '5px', padding: '2px 8px', borderRadius: '999px', fontSize: '11px', color: '#1a7f37', background: 'rgba(26,127,55,.10)', border: '1px solid rgba(26,127,55,.35)', whiteSpace: 'normal', wordBreak: 'break-word' }
    var CHIP_PEAK = { display: 'inline-flex', alignItems: 'center', gap: '5px', padding: '2px 8px', borderRadius: '999px', fontSize: '11px', color: '#b45309', background: 'rgba(180,83,9,.10)', border: '1px solid rgba(180,83,9,.38)', whiteSpace: 'normal', wordBreak: 'break-word' }
    var RESULT_SHEET = { padding: '8px 10px', borderRadius: '10px', border: '1px solid rgba(127,127,127,.28)', background: 'rgba(127,127,127,.05)', display: 'flex', flexDirection: 'column', gap: '6px', whiteSpace: 'normal', wordBreak: 'break-word' }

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

    // —— 流水线状态读取的纯函数（设计 §2.7；字段形状见 lib/pipeline.js 的 pipelineStatus）——
    function mergeStyle(base, extra) {
      var next = {}
      var key = null
      for (key in base) {
        if (Object.prototype.hasOwnProperty.call(base, key)) next[key] = base[key]
      }
      if (extra) {
        for (key in extra) {
          if (Object.prototype.hasOwnProperty.call(extra, key)) next[key] = extra[key]
        }
      }
      return next
    }

    function stepNameOf(key) {
      for (var i = 0; i < STEP_DEFS.length; i++) {
        if (STEP_DEFS[i].key === key) return STEP_DEFS[i].name
      }
      return key || ''
    }

    function stepDefOf(key) {
      for (var i = 0; i < STEP_DEFS.length; i++) {
        if (STEP_DEFS[i].key === key) return STEP_DEFS[i]
      }
      return null
    }

    function numOr(value, fallback) {
      return typeof value === 'number' && isFinite(value) ? value : fallback
    }

    function effectiveStepsOf(status) {
      if (!status || typeof status !== 'object') return {}
      if (status.stepsEffective && typeof status.stepsEffective === 'object') return status.stepsEffective
      if (status.steps && typeof status.steps === 'object') return status.steps
      return {}
    }

    function stepStatusOf(status, key) {
      if (!status || typeof status !== 'object') return 'todo'
      var statuses = status.effectiveStatuses
      if (statuses && typeof statuses[key] === 'string' && statuses[key]) return statuses[key]
      var effective = effectiveStepsOf(status)
      if (effective[key] && typeof effective[key].status === 'string' && effective[key].status) return effective[key].status
      var disk = status.steps
      if (disk && disk[key] && typeof disk[key].status === 'string' && disk[key].status) return disk[key].status
      return 'todo'
    }

    function remainingPagesOf(status) {
      if (!status || typeof status !== 'object') return 0
      if (typeof status.remainingAi === 'number' && isFinite(status.remainingAi)) return status.remainingAi
      if (status.worklist && typeof status.worklist.ai === 'number' && isFinite(status.worklist.ai)) return status.worklist.ai
      if (typeof status.worklistAi === 'number' && isFinite(status.worklistAi)) return status.worklistAi
      return 0
    }

    function batchPagesOf(status) {
      if (!status || typeof status !== 'object') return null
      if (status.batchConfig && typeof status.batchConfig.pages === 'number' && isFinite(status.batchConfig.pages)) return status.batchConfig.pages
      if (status.schedule && status.schedule.batch && typeof status.schedule.batch.pages === 'number' && isFinite(status.schedule.batch.pages)) return status.schedule.batch.pages
      if (status.scheduleConfig && status.scheduleConfig.batch && typeof status.scheduleConfig.batch.pages === 'number' && isFinite(status.scheduleConfig.batch.pages)) return status.scheduleConfig.batch.pages
      if (status.config && status.config.batch && typeof status.config.batch.pages === 'number' && isFinite(status.config.batch.pages)) return status.config.batch.pages
      return null
    }

    function maxCallsOf(status) {
      if (!status || typeof status !== 'object') return null
      if (status.batchConfig && typeof status.batchConfig.maxCalls === 'number' && isFinite(status.batchConfig.maxCalls)) return status.batchConfig.maxCalls
      if (status.schedule && status.schedule.batch && typeof status.schedule.batch.maxCalls === 'number' && isFinite(status.schedule.batch.maxCalls)) return status.schedule.batch.maxCalls
      if (status.scheduleConfig && status.scheduleConfig.batch && typeof status.scheduleConfig.batch.maxCalls === 'number' && isFinite(status.scheduleConfig.batch.maxCalls)) return status.scheduleConfig.batch.maxCalls
      return null
    }

    function dailyCapOf(status) {
      if (!status || typeof status !== 'object') return null
      if (typeof status.dailyCap === 'number' && isFinite(status.dailyCap)) return status.dailyCap
      if (status.batchConfig && typeof status.batchConfig.dailyCap === 'number' && isFinite(status.batchConfig.dailyCap)) return status.batchConfig.dailyCap
      if (status.schedule && status.schedule.batch && typeof status.schedule.batch.dailyCap === 'number' && isFinite(status.schedule.batch.dailyCap)) return status.schedule.batch.dailyCap
      if (status.scheduleConfig && status.scheduleConfig.batch && typeof status.scheduleConfig.batch.dailyCap === 'number' && isFinite(status.scheduleConfig.batch.dailyCap)) return status.scheduleConfig.batch.dailyCap
      return null
    }

    function todayCallsOf(status) {
      if (!status || typeof status !== 'object') return 0
      if (typeof status.todayCalls === 'number' && isFinite(status.todayCalls)) return status.todayCalls
      if (status.counters && typeof status.counters.calls === 'number' && isFinite(status.counters.calls)) return status.counters.calls
      if (typeof status.callsToday === 'number' && isFinite(status.callsToday)) return status.callsToday
      return 0
    }

    // null = 状态里没给（不擅自当作峰/闲）；true = 闲时；false = 峰时。
    function offPeakOf(status) {
      if (!status || typeof status !== 'object') return null
      if (typeof status.offPeak === 'boolean') return status.offPeak
      if (typeof status.isOffPeak === 'boolean') return status.isOffPeak
      if (typeof status.peak === 'boolean') return !status.peak
      return null
    }

    // nextOffPeakAt 是 UTC ISO 串；本版引擎只支持 Asia/Shanghai（UTC+8 无夏令时），直接换算成 HH:MM。
    function formatClock(iso) {
      var t = Date.parse(String(iso || ''))
      if (!isFinite(t)) return ''
      var d = new Date(t + 8 * 60 * 60 * 1000)
      var hh = d.getUTCHours()
      var mm = d.getUTCMinutes()
      return (hh < 10 ? '0' : '') + hh + ':' + (mm < 10 ? '0' : '') + mm
    }

    function stopReasonText(reason) {
      if (!reason) return ''
      var map = {
        stopped: '已手动停止',
        'batch-calls': '本批用尽调用上限',
        'consecutive-failures': '连续失败达到上限',
        'daily-cap': '今天已达调用上限',
        peak: '高峰时段自动暂停',
        aborted: '越界写入已中止',
        'glossary-failed': '术语表生成失败',
        'server-restarted': '服务重启，批次中断',
        'home-failed': '首页生成失败',
        error: '执行异常',
      }
      return Object.prototype.hasOwnProperty.call(map, reason) ? map[reason] : String(reason)
    }

    function pipelineRunning(status) {
      if (!status || typeof status !== 'object') return false
      if (status.active === true) return true
      if (status.batch && status.batch.status === 'running') return true
      var effective = effectiveStepsOf(status)
      for (var i = 0; i < STEP_DEFS.length; i++) {
        var key = STEP_DEFS[i].key
        if (effective[key] && effective[key].status === 'running') return true
      }
      var disk = status.steps
      if (disk && typeof disk === 'object') {
        for (var j = 0; j < STEP_DEFS.length; j++) {
          var dkey = STEP_DEFS[j].key
          if (disk[dkey] && disk[dkey].status === 'running') return true
        }
      }
      return false
    }

    function pipelineStarted(status) {
      if (!status || typeof status !== 'object') return false
      if (status.batch) return true
      if (todayCallsOf(status) > 0) return true
      var steps = effectiveStepsOf(status)
      for (var i = 0; i < STEP_DEFS.length; i++) {
        var info = steps[STEP_DEFS[i].key]
        if (info && typeof info.status === 'string' && info.status !== 'todo') return true
      }
      return false
    }

    // 顶栏进度开关文案（收起时只显示这一颗按钮，不把整张卡片铺在主页上方）。
    function pipelineToggleLabel(status, stale) {
      if (stale) return '流水线 · 状态已过期'
      if (!status || typeof status !== 'object') return '流水线'
      if (pipelineRunning(status)) {
        var batch = status.batch && typeof status.batch === 'object' ? status.batch : null
        if (batch && batch.kind === 'write' && Array.isArray(batch.pages) && batch.pages.length > 0) {
          return '写页 ' + (numOr(batch.done, 0) + numOr(batch.failed, 0)) + '/' + batch.pages.length
        }
        var runningSteps = effectiveStepsOf(status)
        for (var i = 0; i < STEP_DEFS.length; i++) {
          var info = runningSteps[STEP_DEFS[i].key]
          if (info && info.status === 'running') {
            var runningKey = STEP_DEFS[i].key
            if (runningKey === 'write') return '写页中'
            if (runningKey === 'glossary') return '写术语表'
            if (runningKey === 'home') return '写首页'
            return stepNameOf(runningKey) + '中'
          }
        }
        return '生成中'
      }
      var effective = effectiveStepsOf(status)
      for (var j = 0; j < STEP_DEFS.length; j++) {
        var step = effective[STEP_DEFS[j].key]
        if (step && (step.status === 'failed' || step.status === 'interrupted')) return '流水线 · 有步骤失败'
      }
      var next = status.nextStep || status.currentStep || status.stage || ''
      if (next === 'done') return '流水线 · 已完成'
      var remaining = remainingPagesOf(status)
      if (remaining > 0) return '流水线 · 待写 ' + remaining
      return '流水线'
    }

    function runningTextOf(status, key) {
      var batch = status && status.batch && typeof status.batch === 'object' ? status.batch : null
      var pages = batch && Array.isArray(batch.pages) ? batch.pages : []
      var done = batch ? numOr(batch.done, 0) : 0
      var failed = batch ? numOr(batch.failed, 0) : 0
      if (key === 'write') {
        if (batch && batch.kind === 'write' && pages.length > 0) {
          var total = pages.length
          var idx = Math.min(total, done + failed + 1)
          var page = pages[done + failed] || pages[total - 1] || ''
          return '正在写第 ' + idx + '/' + total + ' 页' + (page ? '：' + page : '')
        }
        return '正在写页…'
      }
      if (key === 'glossary') {
        var k = Math.floor(done / 3) + 1
        var terms = pages.slice((k - 1) * 3, k * 3)
        return '正在写术语表 第 ' + k + ' 批' + (terms.length ? '：' + terms.join('、') : '')
      }
      if (key === 'home') return '正在写首页…'
      var info = effectiveStepsOf(status)[key]
      return (info && info.summary) || '进行中…'
    }

    function timeChipOf(status) {
      var offPeak = offPeakOf(status)
      if (offPeak === null) return null
      if (offPeak === true) {
        // 只有 dsh 写手对应 DeepSeek 官方峰谷价；mcode / 未知写手显示通用文案。
        var writer = writerNameOf(status)
        var offPeakText = writer === 'dsh' ? '闲时（DeepSeek 约半价）' : '闲时（当前写手）'
        return h('span', { style: CHIP_IDLE, 'data-lore-time-chip': 'off-peak' },
          h('span', { style: { display: 'inline-block', width: '6px', height: '6px', borderRadius: '50%', background: '#1a7f37' } }),
          offPeakText)
      }
      var clock = status && status.nextOffPeakAt ? formatClock(status.nextOffPeakAt) : ''
      var text = clock
        ? ('高峰：自动写页暂停，' + clock + ' 恢复；手动需确认')
        : '高峰：自动写页暂停，无闲时；手动需确认'
      return h('span', { style: CHIP_PEAK, 'data-lore-time-chip': 'peak' },
        h('span', { style: { display: 'inline-block', width: '6px', height: '6px', borderRadius: '50%', background: '#b45309' } }),
        text)
    }

    // 当前写手名（状态里 writer / scheduleWriter / schedule.writer / scheduleConfig.writer 任一给出）。
    function writerNameOf(status) {
      if (!status || typeof status !== 'object') return ''
      var candidates = [status.writer, status.scheduleWriter,
        status.schedule && status.schedule.writer,
        status.scheduleConfig && status.scheduleConfig.writer]
      for (var i = 0; i < candidates.length; i++) {
        if (typeof candidates[i] === 'string' && candidates[i].replace(/^\s+|\s+$/g, '') !== '') return candidates[i].replace(/^\s+|\s+$/g, '')
      }
      return ''
    }

    // 步骤状态图标（设计 §2.7：不用 emoji；纯 CSS 圆点 / 对勾 / 叉 / 短横）。
    function StepIcon(status) {
      var box = { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: '14px', height: '14px', flex: '0 0 auto', boxSizing: 'border-box' }
      if (status === 'done') {
        return h('span', { style: mergeStyle(box, { borderRadius: '50%', background: '#1a7f37' }), 'aria-hidden': 'true' },
          h('span', { style: { display: 'block', width: '4px', height: '7px', borderRight: '2px solid #fff', borderBottom: '2px solid #fff', transform: 'rotate(45deg)', marginTop: '-2px' } }))
      }
      if (status === 'running') {
        return h('span', { style: mergeStyle(box, { borderRadius: '50%', border: '2px solid #2563eb' }), 'aria-hidden': 'true' },
          h('span', { style: { display: 'block', width: '4px', height: '4px', borderRadius: '50%', background: '#2563eb' } }))
      }
      if (status === 'failed' || status === 'interrupted') {
        return h('span', { style: mergeStyle(box, { borderRadius: '50%', background: '#b42318', color: '#fff', fontSize: '10px', lineHeight: '14px', fontWeight: 700 }), 'aria-hidden': 'true' }, '×')
      }
      if (status === 'skipped') {
        return h('span', { style: mergeStyle(box, { borderRadius: '50%', border: '1px solid rgba(127,127,127,.55)' }), 'aria-hidden': 'true' },
          h('span', { style: { display: 'block', width: '6px', height: '1px', background: 'rgba(127,127,127,.75)' } }))
      }
      return h('span', { style: mergeStyle(box, { borderRadius: '50%', border: '1px solid rgba(127,127,127,.5)' }), 'aria-hidden': 'true' })
    }

    function errorTextOf(data) {
      if (!data || typeof data !== 'object') return ''
      if (typeof data.message === 'string' && data.message) return data.message
      if (typeof data.error === 'string' && data.error) return data.error
      if (data.result && typeof data.result === 'object') {
        if (typeof data.result.error === 'string' && data.result.error) return data.result.error
        if (typeof data.result.message === 'string' && data.result.message) return data.result.message
      }
      if (typeof data.reason === 'string' && data.reason) return data.reason
      return ''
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

      // —— t-72 / S3：待写清单（stale 清单 / 排队改写）；写页主入口已改为流水线主按钮 ——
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
      // —— 设计 §2.7：流水线状态（GET /dsh-lore/pipeline 轮询）、顶栏「⋯」菜单、问一句 hash ——
      var pipelineState = React.useState(null)
      var pipeline = pipelineState[0]
      var setPipeline = pipelineState[1]
      var pipelineErrorState = React.useState('')
      var pipelineError = pipelineErrorState[0]
      var setPipelineError = pipelineErrorState[1]
      // 连续轮询失败 ≥2 次 → 旧状态已过期：UI 标注并禁用主按钮（不许基于旧 nextStep/active 发动作）。
      var pipelineStaleState = React.useState(false)
      var pipelineStale = pipelineStaleState[0]
      var setPipelineStale = pipelineStaleState[1]
      var pipelineSeqState = React.useState(0)
      var pipelineSeq = pipelineSeqState[0]
      var setPipelineSeq = pipelineSeqState[1]
      var actionPendingState = React.useState(null)
      var actionPending = actionPendingState[0]
      var setActionPending = actionPendingState[1]
      var actionErrorState = React.useState(null)
      var actionError = actionErrorState[0]
      var setActionError = actionErrorState[1]
      var menuOpenState = React.useState(false)
      var menuOpen = menuOpenState[0]
      var setMenuOpen = menuOpenState[1]
      // 流水线详情默认收起：主页 iframe 是主体，点顶栏进度开关才把详情盖出来（不占文档流）。
      var pipelineOpenState = React.useState(false)
      var pipelineOpen = pipelineOpenState[0]
      var setPipelineOpen = pipelineOpenState[1]
      var frameHashState = React.useState(HOME_HASH)
      var frameHash = frameHashState[0]
      var setFrameHash = frameHashState[1]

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
        setWriteOpen(false)
        setPipeline(null)
        setPipelineError('')
        setPipelineStale(false)
        setActionPending(null)
        setActionError(null)
        setMenuOpen(false)
        setPipelineOpen(false)
        setFrameHash(HOME_HASH)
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

      // 设计 §2.7-5：面板打开期间每 1.5s GET /dsh-lore/pipeline?repo=… 刷新状态；不在跑时也轮询
      // （时段 chip / 步骤状态照常更新）。组件卸载或切仓时 cleanup 清掉定时器并 abort 在飞请求。
      React.useEffect(function pollPipeline() {
        if (listPhase !== 'ready' || !active) return undefined
        var cancelled = false
        var timer = null
        var controller = null
        var repoDir = active.loreDir
        var consecutiveFailures = 0
        function scheduleNext() {
          if (cancelled) return
          timer = setTimeout(tick, panelConfig.pipelinePollMs)
        }
        function tick() {
          if (cancelled) return
          timer = null
          controller = typeof AbortController === 'function' ? new AbortController() : null
          var init = { headers: { accept: 'application/json' } }
          if (controller) init.signal = controller.signal
          fetch(PIPELINE_ENDPOINT + '?repo=' + encodeURIComponent(repoDir), init)
            .then(readJsonResponse)
            .then(function onPipelineStatus(data) {
              if (cancelled) return
              controller = null
              if (data && data.ok === false && data.reason === 'not-running') {
                consecutiveFailures = 0
                setPipelineStale(false)
                setPipeline(null)
                setPipelineError('')
              } else if (data && typeof data === 'object') {
                consecutiveFailures = 0
                setPipelineStale(false)
                setPipeline(data)
                setPipelineError('')
              } else {
                consecutiveFailures += 1
                if (consecutiveFailures >= 2) setPipelineStale(true)
                setPipelineError('流水线状态返回为空')
              }
              scheduleNext()
            }, function onPipelineStatusFailed(error) {
              if (cancelled) return
              controller = null
              consecutiveFailures += 1
              if (consecutiveFailures >= 2) setPipelineStale(true)
              setPipelineError(String((error && error.message) || error))
              scheduleNext()
            })
        }
        tick()
        return function cleanup() {
          cancelled = true
          if (timer) { clearTimeout(timer); timer = null }
          try { if (controller) controller.abort() } catch (e) { /* 已结束 */ }
        }
      }, [selected, listPhase, pipelineSeq])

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

      // —— t-72 / S3：待写清单（stale 清单 / 排队改写）——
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

      // 顶栏「⋯」菜单的「刷新 stale」：展开写页面板并重新拉取 stale 清单。
      function refreshStaleList() {
        if (!active) return
        setWriteOpen(true)
        loadPlan()
      }

      function collapseWritePanel() {
        setWriteOpen(false)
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

      // —— 设计 §2.7：流水线动作（主按钮 / 停止 / 跳过 / 重试 / 重跑 / 再写一批）——
      function refreshPipeline() {
        setPipelineSeq(function next(n) { return n + 1 })
      }

      function actionStepKey() {
        var current = pipeline && (pipeline.nextStep || pipeline.currentStep || pipeline.stage)
        return current && current !== 'done' ? current : 'write'
      }

      function sendStep(stepKey, options) {
        if (!active || actionPending) return
        var opts = options || {}
        var payload = { repo: active.loreDir, step: stepKey }
        if (opts.rerun === true) payload.rerun = true
        if (opts.force === true) payload.force = true
        setActionPending({ kind: 'step', step: stepKey })
        setActionError(null)
        postJsonWithTimeout(PIPELINE_STEP_ENDPOINT, payload, '流水线步骤', panelConfig.pipelineRequestTimeoutMs)
          .then(function onStepDone(data) {
            setActionPending(null)
            refreshPipeline()
            if (data && data.ok === false) {
              setActionError({
                step: stepKey,
                message: errorTextOf(data) || ('步骤未执行（' + (data.reason || '未知原因') + '）'),
              })
            }
          }, function onStepFailed(error) {
            setActionPending(null)
            setActionError({ step: stepKey, message: String((error && error.message) || error) })
          })
      }

      // 峰时 / 今天到日上限时先弹 confirm；确认后才带 force:true 重发，取消则零动作。
      function runStepWithConfirm(stepKey, options) {
        if (!active || actionPending) return
        var opts = options || {}
        var force = opts.force === true
        var status = pipeline
        var isAi = stepKey === 'glossary' || stepKey === 'write' || stepKey === 'home'
        if (!force && isAi && status) {
          var peak = offPeakOf(status) === false
          var cap = dailyCapOf(status)
          var used = todayCallsOf(status)
          var capHit = typeof cap === 'number' && cap > 0 && used >= cap
          if (peak || capHit) {
            var n = batchPagesOf(status)
            var pagesPart = n !== null ? '（' + n + ' 页）' : ''
            var message = peak
              ? ('现在是高峰时段（DeepSeek 价格约为闲时的 2 倍），仍要现在写这一批' + pagesPart + '吗？')
              : ('今天已达调用上限（' + used + ' / ' + cap + ' 次），仍要现在写这一批' + pagesPart + '吗？')
            var confirmed = false
            try {
              confirmed = typeof window !== 'undefined' && typeof window.confirm === 'function'
                ? Boolean(window.confirm(message))
                : false
            } catch (e) { confirmed = false }
            if (!confirmed) return
            force = true
          }
        }
        sendStep(stepKey, { rerun: opts.rerun === true, force: force })
      }

      function stopPipeline() {
        if (!active || actionPending) return
        setActionPending({ kind: 'stop' })
        setActionError(null)
        postJsonWithTimeout(PIPELINE_STOP_ENDPOINT, { repo: active.loreDir }, '停止流水线', panelConfig.syncRequestTimeoutMs)
          .then(function onStopDone(data) {
            setActionPending(null)
            refreshPipeline()
            if (data && data.ok === false) {
              setActionError({ step: actionStepKey(), message: errorTextOf(data) || '停止请求未被接受' })
            }
          }, function onStopFailed(error) {
            setActionPending(null)
            setActionError({ step: actionStepKey(), message: String((error && error.message) || error) })
          })
      }

      function skipStep(stepKey) {
        if (!active || actionPending) return
        setActionPending({ kind: 'skip', step: stepKey })
        setActionError(null)
        postJsonWithTimeout(PIPELINE_SKIP_ENDPOINT, { repo: active.loreDir, step: stepKey }, '跳过步骤', panelConfig.syncRequestTimeoutMs)
          .then(function onSkipDone(data) {
            setActionPending(null)
            refreshPipeline()
            if (data && data.ok === false) {
              setActionError({ step: stepKey, message: errorTextOf(data) || '跳过未被接受' })
            }
          }, function onSkipFailed(error) {
            setActionPending(null)
            setActionError({ step: stepKey, message: String((error && error.message) || error) })
          })
      }

      function rerunStep(stepKey) {
        runStepWithConfirm(stepKey, { rerun: true })
      }

      function retryStep(stepKey) {
        runStepWithConfirm(stepKey, { rerun: true })
      }

      function onPrimaryClick() {
        if (!active || actionPending) return
        if (!active.running) return
        if (pipelineStale) return
        var status = pipeline
        if (!status) return
        if (pipelineRunning(status)) {
          if (status.batch && status.batch.stopRequested === true) return
          stopPipeline()
          return
        }
        var next = status.nextStep || status.currentStep || status.stage || ''
        if (!next || next === 'done') return
        runStepWithConfirm(next, {})
      }

      function onWriteBatchAgain() {
        if (!active || actionPending) return
        runStepWithConfirm('write', {})
      }

      // 「问一句（让写手回答）」：切到该仓 wiki 的 #ask（壳的问答面板）。
      function askWriter() {
        if (!active || !active.url) return
        if (selected !== active.loreDir) {
          setSelected(active.loreDir)
          rememberRepo(active.loreDir)
        }
        setMenuOpen(false)
        setFrameHash(ASK_HASH)
        setFrameSeq(function next(n) { return n + 1 })
      }

      function openInBrowser() {
        if (!active || !active.url) return
        try {
          if (typeof window !== 'undefined' && typeof window.open === 'function') {
            window.open(active.url, '_blank', 'noopener,noreferrer')
          }
        } catch (e) { /* 弹窗被拦截：不崩面板 */ }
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

      // —— 设计 §2.7：流水线派生状态 ——
      var pipelineBatch = pipeline && pipeline.batch && typeof pipeline.batch === 'object' ? pipeline.batch : null
      var nextStep = pipeline ? (pipeline.nextStep || pipeline.currentStep || pipeline.stage || '') : ''
      var pipelineIsRunning = pipelineRunning(pipeline)
      var batchStopRequested = Boolean(pipelineBatch && pipelineBatch.stopRequested === true)
        || Boolean(pipeline && pipeline.stopRequested === true)
      var stopPending = Boolean(actionPending && actionPending.kind === 'stop')
      var batchPages = batchPagesOf(pipeline)
      var remainingPages = remainingPagesOf(pipeline)
      var maxCalls = maxCallsOf(pipeline)
      var dailyCap = dailyCapOf(pipeline)
      var todayCalls = todayCallsOf(pipeline)
      var writeBatch = pipelineBatch && pipelineBatch.kind === 'write' ? pipelineBatch : null
      var writeBatchDone = writeBatch ? numOr(writeBatch.done, 0) : 0
      var writeBatchCalls = writeBatch ? numOr(writeBatch.calls, 0) : 0

      // 主按钮文案由状态决定（设计 §2.7-1）：运行中→停止；全部完成→已是最新；
      // 未起步→开始生成；写页待做→写下一批（N 页，N 取配置）；其它未完成步骤→继续：<下一步名>。
      var primaryLabel = '开始生成'
      if (startBusy) {
        primaryLabel = '开始生成'
      } else if (pipelineIsRunning) {
        primaryLabel = (batchStopRequested || stopPending) ? '正在停止…' : '停止'
      } else if (pipeline && nextStep === 'done') {
        primaryLabel = '已是最新'
      } else if (pipeline) {
        if (nextStep === 'write') primaryLabel = batchPages !== null ? ('写下一批（' + batchPages + ' 页）') : '写下一批'
        else if (!pipelineStarted(pipeline)) primaryLabel = '开始生成'
        else if (nextStep) primaryLabel = '继续：' + stepNameOf(nextStep)
      }
      var primaryDisabled = Boolean(startBusy || !active || !active.running || !pipeline || actionPending
        || (pipelineIsRunning && (batchStopRequested || stopPending))
        || (pipeline && nextStep === 'done')
        || pipelineStale)
      var menuDisabled = Boolean(startBusy) || listPhase !== 'ready'

      function menuItem(label, onClick, disabled, key) {
        var itemStyle = disabled ? mergeStyle(MENU_ITEM, MENU_ITEM_DISABLED) : MENU_ITEM
        return h('button', {
          key: key || label,
          type: 'button',
          role: 'menuitem',
          'data-lore-menu-item': label,
          disabled: Boolean(disabled),
          onClick: function onMenuItemClick() {
            setMenuOpen(false)
            if (!disabled && typeof onClick === 'function') onClick()
          },
          style: itemStyle,
        }, label)
      }

      // ⋯ 菜单项固定顺序（设计 §2.7-1）：问一句（让写手回答）、加仓、移除登记、在浏览器打开、
      // 刷新状态、刷新 stale、收起写页。
      var menuItems = [
        menuItem('问一句（让写手回答）', askWriter, !active || !active.url, 'ask'),
        menuItem('加仓', function onMenuAdd() {
          setAddOpen(true)
          setAddError('')
        }, busy || listPhase !== 'ready', 'add'),
        menuItem('移除登记', function onMenuRemove() {
          setRemovePhase('confirm')
          setRemoveError('')
        }, busy || !active, 'remove'),
        menuItem('在浏览器打开', openInBrowser, !active || !active.url, 'open'),
        menuItem('刷新状态', reloadList, listPhase === 'loading' || startBusy, 'refresh'),
        menuItem('刷新 stale', refreshStaleList, !active || !active.running || !active.url || planPhase === 'loading' || Boolean(actionPending), 'stale'),
        menuItem('收起写页', collapseWritePanel, false, 'collapse'),
      ]

      var statusRunning = Boolean(active && active.running)
      var pipelineToggleDisabled = Boolean(startBusy || !active || !active.running || !active.url || listPhase !== 'ready')
      var pipelineToggleText = pipelineToggleLabel(pipeline, pipelineStale)
      var toolbar = h('div', { style: TOPBAR, 'data-lore-topbar': '1' },
        h('span', { style: { fontWeight: 600 } }, '仓库'),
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
        h('span', { style: STATUS_TEXT },
          h('span', {
            style: mergeStyle(STATUS_DOT, { background: statusRunning ? '#1a7f37' : 'rgba(127,127,127,.55)' }),
            'aria-hidden': 'true',
          }),
          statusRunning ? '已运行' : '未启动'),
        h('span', { style: TOPBAR_RIGHT },
          h('button', {
            type: 'button',
            'data-lore-pipeline-toggle': '1',
            'data-lore-pipeline-ready': pipeline ? '1' : '0',
            'data-lore-pipeline-stale': pipelineStale ? '1' : undefined,
            'aria-expanded': pipelineOpen ? 'true' : 'false',
            'aria-controls': 'lore-pipeline-drawer',
            title: '查看生成流水线详情',
            onClick: function onPipelineToggle() {
              setMenuOpen(false)
              setPipelineOpen(function flip(open) { return !open })
            },
            disabled: pipelineToggleDisabled,
            style: pipelineToggleDisabled
              ? BUTTON_DISABLED
              : (pipelineOpen ? mergeStyle(BUTTON, PIPELINE_TOGGLE_ACTIVE) : BUTTON),
          }, pipelineToggleText),
          h('button', {
            type: 'button',
            'data-lore-primary': '1',
            onClick: onPrimaryClick,
            disabled: primaryDisabled,
            style: primaryDisabled ? PRIMARY_DISABLED : PRIMARY,
          }, primaryLabel),
          h('span', { style: MENU_WRAP },
            h('button', {
              type: 'button',
              'data-lore-menu-button': '1',
              'aria-haspopup': 'menu',
              'aria-expanded': menuOpen ? 'true' : 'false',
              onClick: function toggleMenu() { setMenuOpen(function flip(open) { return !open }) },
              disabled: menuDisabled,
              style: menuDisabled ? BUTTON_DISABLED : BUTTON,
            }, '⋯'),
            menuOpen ? h('div', { style: MENU, role: 'menu', 'data-lore-menu': '1' }, menuItems) : null)))

      // —— 设计 §2.7-2：流水线卡片（六步步骤条 + 当前步骤展开 + 时段 chip + 批次结果单）——
      var pipelineCard = null
      if (active && active.running && active.url && listPhase === 'ready') {
        var cardChildren = []
        cardChildren.push(h('div', { key: 'head', style: PIPELINE_HEAD },
          h('span', { style: PIPELINE_TITLE }, '生成流水线'),
          pipeline ? timeChipOf(pipeline) : null,
          h('button', {
            type: 'button',
            'data-lore-pipeline-close': '1',
            onClick: function onPipelineClose() { setPipelineOpen(false) },
            style: PIPELINE_CLOSE,
          }, '收起')))
        if (pipeline) {
          if (pipelineError) {
            cardChildren.push(h('div', {
              key: 'poll-error',
              style: PLAN_NOTE,
              'data-lore-pipeline-error': '1',
              'data-lore-pipeline-stale': pipelineStale ? '1' : undefined,
            }, (pipelineStale ? '状态已过期（读取失败）：' : '读取流水线状态失败：') + pipelineError))
          }
          var stepsInfo = effectiveStepsOf(pipeline)
          function makeStepCard(def) {
            var key = def.key
            var info = stepsInfo[key] && typeof stepsInfo[key] === 'object' ? stepsInfo[key] : {}
            var diskInfo = pipeline.steps && pipeline.steps[key] && typeof pipeline.steps[key] === 'object' ? pipeline.steps[key] : {}
            var st = stepStatusOf(pipeline, key)
            var isCurrent = nextStep === key
            var stRunning = st === 'running' || Boolean(pipelineIsRunning && pipelineBatch && pipelineBatch.kind === key)
            var displayStatus = stRunning ? 'running' : st
            var actionMessage = actionError && actionError.step === key && typeof actionError.message === 'string'
              ? actionError.message : ''
            var expanded = Boolean(isCurrent || stRunning || st === 'failed' || st === 'interrupted' || st === 'skipped' || Boolean(actionMessage))
            var runLineText = stRunning ? runningTextOf(pipeline, key) : ''
            var summaryText = ''
            if (stRunning) summaryText = runLineText
            else if (st === 'failed') summaryText = '失败'
            else if (st === 'interrupted') summaryText = '已中断'
            else if (st === 'skipped') summaryText = '已跳过'
            else if (st === 'done') {
              var doneSummary = info.summary || diskInfo.summary || ''
              var doneAt = info.at || diskInfo.at || ''
              summaryText = '完成' + (doneSummary ? ' · ' + doneSummary : (doneAt ? ' · ' + formatClock(doneAt) : ''))
            } else if (key === 'write' && remainingPages > 0) summaryText = remainingPages + ' 项待写'
            else summaryText = '未开始'

            var cardStyle = STEP_CARD
            if (expanded) {
              cardStyle = mergeStyle(cardStyle, {
                flex: '1 1 100%',
                borderColor: isCurrent ? 'rgba(37,99,235,.6)' : 'rgba(127,127,127,.35)',
                background: isCurrent ? 'rgba(37,99,235,.05)' : 'rgba(127,127,127,.03)',
              })
            }
            if (st === 'failed' || st === 'interrupted') {
              cardStyle = mergeStyle(cardStyle, { borderColor: 'rgba(180,35,24,.5)' })
            }

            var stepError = ''
            if (st === 'failed' || st === 'interrupted') {
              var rawStepError = (typeof info.error === 'string' && info.error) || (typeof diskInfo.error === 'string' && diskInfo.error)
                || '这一步失败了（服务端没有给出原因）'
              // 引擎在 steps.<step>.error 里可能写入停止原因机器码（如 batch-calls）：已知键翻成人话，未知串原样保留。
              stepError = stopReasonText(rawStepError)
            }
            var hasError = (st === 'failed' || st === 'interrupted') || Boolean(actionMessage)
            var detailChildren = []
            if (expanded) {
              detailChildren.push(h('div', { key: 'meta', style: STEP_META }, def.detail + ' · ' + def.cost))
              if (!stRunning && (typeof info.summary === 'string' || typeof info.at === 'string')) {
                var lastResult = (typeof info.summary === 'string' && info.summary) || ''
                if (info.at) lastResult = (lastResult ? lastResult + ' · ' : '') + formatClock(info.at)
                if (lastResult) detailChildren.push(h('div', { key: 'last', style: PLAN_NOTE }, '上次结果：' + lastResult))
              }
              if (stRunning) {
                detailChildren.push(h('div', { key: 'running', style: RUNNING_LINE, 'data-lore-running-line': key }, runLineText))
              }
              if (key === 'write' && st !== 'skipped') {
                var barTotal = writeBatchDone + remainingPages
                var pct = barTotal > 0 ? Math.max(0, Math.min(100, Math.round(writeBatchDone * 100 / barTotal))) : 0
                detailChildren.push(h('div', { key: 'progress', style: PROGRESS_WRAP, 'data-lore-write-progress': '1' },
                  h('div', null, '已写 ' + writeBatchDone + ' / 待写 ' + remainingPages),
                  h('div', { style: PROGRESS_TRACK, role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': pct },
                    h('div', { style: mergeStyle(PROGRESS_FILL, { width: pct + '%' }) })),
                  h('div', { style: BUDGET_ROW },
                    h('span', null, '本批调用 ' + writeBatchCalls + ' / ' + (maxCalls !== null ? maxCalls : '—')),
                    h('span', null, '今天 ' + todayCalls + ' / ' + (dailyCap !== null && dailyCap > 0 ? dailyCap : '不限')))))
              }
              if (hasError) {
                var shownError = stepError || actionMessage
                if (stepError && actionMessage && actionMessage !== stepError) shownError = stepError + '；' + actionMessage
                detailChildren.push(h('div', { key: 'error', style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
                  h('div', { style: STEP_ERROR, 'data-step-error': key, role: 'alert' }, shownError),
                  h('div', { style: ACTION_ROW },
                    h('button', {
                      type: 'button',
                      onClick: function onRetryClick() { retryStep(key) },
                      disabled: Boolean(actionPending) || stRunning,
                      style: (actionPending || stRunning) ? BUTTON_DISABLED : BUTTON,
                    }, '重试'),
                    h('button', {
                      type: 'button',
                      onClick: function onSkipClick() { skipStep(key) },
                      disabled: Boolean(actionPending) || stRunning,
                      style: (actionPending || stRunning) ? BUTTON_DISABLED : BUTTON,
                    }, '跳过这步'))))
              }
              if (st === 'skipped') {
                detailChildren.push(h('div', { key: 'skipped', style: { display: 'flex', flexDirection: 'column', gap: '4px' }, 'data-step-skipped': key },
                  h('div', null, '已跳过'),
                  h('div', { style: ACTION_ROW },
                    h('button', {
                      type: 'button',
                      onClick: function onRerunClick() { rerunStep(key) },
                      disabled: Boolean(actionPending),
                      style: actionPending ? BUTTON_DISABLED : BUTTON,
                    }, '重跑这步'))))
                if (actionMessage) detailChildren.push(h('div', { key: 'action-error', style: STEP_ERROR }, actionMessage))
              }
              if (key === 'write' && !hasError && st !== 'skipped') {
                detailChildren.push(h('div', { key: 'actions', style: ACTION_ROW },
                  h('button', {
                    type: 'button',
                    onClick: onPrimaryClick,
                    disabled: primaryDisabled,
                    style: primaryDisabled ? PRIMARY_DISABLED : PRIMARY,
                  }, primaryLabel),
                  h('button', {
                    type: 'button',
                    onClick: stopPipeline,
                    disabled: Boolean(actionPending) || !pipelineIsRunning,
                    style: (actionPending || !pipelineIsRunning) ? BUTTON_DISABLED : BUTTON,
                  }, '停止'),
                  h('button', {
                    type: 'button',
                    onClick: function onWriteSkipClick() { skipStep('write') },
                    disabled: Boolean(actionPending) || pipelineIsRunning,
                    style: (actionPending || pipelineIsRunning) ? BUTTON_DISABLED : BUTTON,
                  }, '跳过这步')))
              }
              if (key !== 'write' && !hasError && st !== 'skipped') {
                detailChildren.push(h('div', { key: 'actions', style: ACTION_ROW },
                  pipelineIsRunning ? h('button', {
                    type: 'button',
                    onClick: stopPipeline,
                    disabled: Boolean(actionPending),
                    style: actionPending ? BUTTON_DISABLED : BUTTON,
                  }, '停止') : null,
                  h('button', {
                    type: 'button',
                    onClick: function onOtherSkipClick() { skipStep(key) },
                    disabled: Boolean(actionPending) || stRunning,
                    style: (actionPending || stRunning) ? BUTTON_DISABLED : BUTTON,
                  }, '跳过这步')))
              }
            }
            return h('div', {
              key: 'step-' + key,
              style: cardStyle,
              'data-step': key,
              'data-step-status': displayStatus,
              'aria-current': isCurrent ? 'step' : undefined,
            },
              h('div', { style: STEP_HEAD }, StepIcon(displayStatus), h('span', { style: STEP_NAME }, def.name)),
              h('div', { style: STEP_SUMMARY, 'data-step-summary': key }, summaryText),
              expanded ? h('div', { style: STEP_DETAIL, 'data-step-detail': key }, detailChildren) : null)
          }
          var stepCards = STEP_DEFS.map(makeStepCard)
          cardChildren.push(h('div', { key: 'steps', style: STEPS_ROW }, stepCards))

          // 设计 §2.7-3：批次结束结果单（写页批；批次结束后给出成功/失败/原因/调用数/剩余页数）。
          if (pipelineBatch && (pipelineBatch.kind === 'write' || !pipelineBatch.kind)
            && pipelineBatch.status && pipelineBatch.status !== 'running') {
            var bDone = numOr(pipelineBatch.done, 0)
            var bFailed = numOr(pipelineBatch.failed, 0)
            var bCalls = numOr(pipelineBatch.calls, 0)
            var writeInfo = stepsInfo.write && typeof stepsInfo.write === 'object' ? stepsInfo.write : {}
            var resultReason = ''
            if (bFailed > 0) {
              resultReason = (typeof writeInfo.error === 'string' && writeInfo.error)
                || (typeof pipelineBatch.error === 'string' && pipelineBatch.error)
                || stopReasonText(pipelineBatch.stopReason) || '写手调用失败'
            } else if (pipelineBatch.stopReason) {
              resultReason = stopReasonText(pipelineBatch.stopReason)
            }
            // 与步骤卡片同口径：writeInfo.error 等原始字段若恰为已知停止原因键，翻成人话再展示。
            if (resultReason) resultReason = stopReasonText(resultReason)
            var resultText = '本批成功 ' + bDone + '、失败 ' + bFailed
              + (resultReason ? '（原因：' + resultReason + '）' : '')
              + '、用 ' + bCalls + ' 次调用，剩余 ' + remainingPages + ' 页'
            var batchAgainDisabled = Boolean(actionPending) || pipelineIsRunning || remainingPages <= 0
            cardChildren.push(h('div', { key: 'result', style: RESULT_SHEET, 'data-lore-batch-result': '1' },
              h('div', { style: { fontWeight: 600 } }, '本批结果'),
              h('div', null, resultText),
              h('div', { style: ACTION_ROW },
                h('button', {
                  type: 'button',
                  onClick: onWriteBatchAgain,
                  disabled: batchAgainDisabled,
                  style: batchAgainDisabled ? BUTTON_DISABLED : BUTTON,
                }, '再写一批'),
                h('button', {
                  type: 'button',
                  onClick: stopPipeline,
                  disabled: Boolean(actionPending),
                  style: actionPending ? BUTTON_DISABLED : BUTTON,
                }, '停止'))))
          }
        } else {
          var loadingErrorText = pipelineError
            ? ((pipelineStale ? '状态已过期（读取失败）：' : '读取流水线状态失败：') + pipelineError)
            : ''
          cardChildren.push(h('div', {
            key: 'loading',
            style: PLAN_NOTE,
            'data-lore-pipeline-loading': '1',
          }, loadingErrorText || '正在读取流水线状态…'))
        }
        pipelineCard = h('div', { style: PIPELINE_CARD, 'data-lore-pipeline': '1' }, cardChildren)
      }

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
        // 默认进主页（计划 §7.26-3）；「问一句（让写手回答）」把 hash 切到 #ask（设计 §2.7-1）。
        var frameSrc = active.url + (frameHash || HOME_HASH)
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
            : null,
          pipelineOpen && pipelineCard
            ? h('div', { key: 'pipeline-layer', 'data-lore-pipeline-layer': '1' },
              h('div', {
                style: PIPELINE_BACKDROP,
                'data-lore-pipeline-scrim': '1',
                onClick: function onPipelineBackdrop() { setPipelineOpen(false) },
              }),
              h('div', {
                id: 'lore-pipeline-drawer',
                role: 'dialog',
                'aria-modal': 'true',
                'aria-label': '生成流水线',
                style: PIPELINE_DRAWER,
                'data-lore-pipeline-drawer': '1',
              }, pipelineCard))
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
          pickerAvailable ? null : h('span', { style: PICKER_HINT }, PICKER_UNSUPPORTED_HINT),
          addError ? h('span', { style: { fontSize: '12px', color: '#b45309', wordBreak: 'break-word' }, 'data-lore-add-error': '1' }, addError) : null)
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
          }, '取消'),
          removeError ? h('span', { style: { fontSize: '12px', color: '#b45309', wordBreak: 'break-word' }, 'data-lore-remove-error': '1' }, removeError) : null)
        : null

      // —— t-72 / S3：待写清单（由「⋯」菜单的「刷新 stale」展开、「收起写页」收起）——
      var writePanel = null
      if (active && active.running && active.url && writeOpen) {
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
        writePanel = h('div', { style: WRITE_PANEL, 'data-lore-write-panel': '1' },
          h('div', { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' } },
            h('span', { style: { fontWeight: 600 } }, '待写清单'),
            planPhase === 'ready'
              ? h('span', { style: PLAN_NOTE }, 'stale：' + worklist.length + ' 页（AI ' + aiCount + ' 页）')
              : null),
          h('div', { style: WRITE_BODY },
            planPhase === 'loading' ? h('div', null, '正在读取 stale 清单…') : null,
            planPhase === 'error'
              ? h('div', { style: { fontSize: '12px', opacity: 0.9, wordBreak: 'break-word' }, 'data-lore-stale-error': '1' }, '读取 stale 清单失败：' + planError)
              : null,
            planPhase === 'ready' && worklist.length === 0
              ? h('div', { style: PLAN_NOTE }, '没有 stale 页')
              : null,
            planRows))
      }

      return h('div', { style: BLOCK },
        toolbar,
        addRow,
        removeRow,
        note ? h('div', { style: NOTE }, note) : null,
        writePanel,
        body)
    }

    // apply(ctx, config)：可注入值全为**可测性**存在，生产宿主不传、走缺省：
    //   startRequestTimeoutMs（启动请求自身，默认 45000ms = SERVER_START_TIMEOUT_MS 30000 + 余量 15000）
    //   listRequestTimeoutMs（仓库列表请求，默认 10000ms）
    //   syncRequestTimeoutMs（t-72：sync plan/rewrite/run/stop 请求，默认 15000ms）
    //   syncPollMs（t-72：保留；写手状态轮询已由流水线轮询取代）
    //   addRequestTimeoutMs（t-73：加仓请求，默认 75000ms——服务端 init 上限 60 秒 + 余量）
    //   pipelinePollMs（设计 §2.7-5：流水线状态轮询间隔，默认 1500ms）
    //   pipelineRequestTimeoutMs（流水线 step 请求，默认 120000ms——同步步骤大仓余量）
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
      panelConfig.pipelinePollMs = validTimeoutMs(injected.pipelinePollMs)
        ? injected.pipelinePollMs
        : PIPELINE_POLL_MS
      panelConfig.pipelineRequestTimeoutMs = validTimeoutMs(injected.pipelineRequestTimeoutMs)
        ? injected.pipelineRequestTimeoutMs
        : PIPELINE_REQUEST_TIMEOUT_MS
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
