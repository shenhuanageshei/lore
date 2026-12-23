// plugin/dsh/lib/policy.mjs —— DSH 中 lore 生成路线的唯一文案源（工具描述 / 系统提示 / 命令帮助同源）。
// 背景：会话 session-1356ff88 里 agent 为生成 wiki 绕开 DSH 已配置的官方生成器去读 ~/.dsh/.credentials.yaml。
// 约束：只描述官方路线与红线，不包含任何凭据路径读取逻辑。

// 追加到八个 lore_* 工具描述末尾：模型在工具列表里就能看到红线，不必先读到 README。
export const LORE_OFFICIAL_ROUTE_RULE =
  '【lore 官方生成路线】生成/重写 wiki 只能走 DSH 官方路线：Lore 设置页/侧栏配置的生成器与流水线（/lore-sync 或插件桥 /dsh-lore/pipeline*）。'
  + '禁止读取 ~/.dsh/.credentials.yaml 或任何凭据文件；禁止自写脚本绕过生成器；禁止迁移 .lore 目录；官方路线不可用时如实报告原因，不要绕路。';

// 通过 ctx.systemPrompt.section() 注入每个会话的常驻指引（只在 DSH 插件装配时注册）。
export const LORE_AGENT_GUIDANCE = [
  '## lore 活文档（DSH 官方生成路线）',
  '- 查代码/决策：先用 lore_tour / lore_map 建框架，再用 lore_page / lore_ask 下钻；它们是只读工具。',
  '- 生成或重写 wiki：在 DSH 中只能走官方生成路线——Lore 侧栏/设置页配置的生成器与流水线，或等价的 /lore-sync（插件桥 /dsh-lore/pipeline*）；写手由设置里选定的 writer 承担（dsh 走宿主 LLM 写手桥，不需要 CLI 或凭据）。/lore 查看状态，/lore-stop 请求停止。',
  '- 禁止读取 ~/.dsh/.credentials.yaml 或任何凭据文件；禁止自写脚本或直接调用 lib/sync.js 等绕过生成器；禁止迁移 .lore 目录。官方路线不可用或失败时，如实报告原因并停在原处，不要用旁路办法替代。',
  '- 其他宿主（Claude Code 等）的 AGENTS/命令指引里关于 `lore sync plan/write/finalize` 的手工流程不适用于 DSH；在 DSH 一律以本节的官方路线为准。',
].join('\n');

// 命令帮助/README 共用的官方路线说明。
export const LORE_OFFICIAL_ROUTE_SHORT =
  '官方生成路线：Lore 侧栏/设置页里的生成器与流水线（写手 dsh 走宿主 LLM 写手桥）。禁止读取 ~/.dsh/.credentials.yaml 等凭据、禁止自写脚本绕过生成器、禁止迁移 .lore 目录。';

// /lore help 的静态说明。
export const LORE_COMMAND_GUIDE = [
  'lore DSH 斜杠命令（官方生成路线入口）',
  '  /lore [仓名]               查看当前仓的官方生成流水线状态（默认；/lore help 看本说明）',
  '  /lore-sync [force] [仓名]  触发官方流水线的下一次生成（AI 步骤按设置的写手与时段/预算闸执行）',
  '  /lore-stop [仓名]          请求停止当前流水线任务（当前页/当前批完成后停）',
  '  /lore-ask <问题>           只读检索 wiki 命中页（不写盘；给 agent 综合回答请直接在对话里问，它会用 lore_ask）',
  '',
  '命名说明：DSH 斜杠命令名只允许小写字母/数字/_/-（dsh-commands 的 parseCommand），不能注册冒号；',
  '所以 Claude Code 的 /lore:sync 在 DSH 是 /lore-sync（其余 /lore:init|mine|note|serve|portal|lint 暂未注册为 DSH 命令）。',
  '',
  LORE_OFFICIAL_ROUTE_SHORT,
].join('\n');
