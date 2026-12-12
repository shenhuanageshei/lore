# mal-analyze

AI Agent 驱动的二进制样本静态分析 CLI 工具。支持多种文件格式和工具链：

- **Native PE/ELF**：调用 IDA Pro headless 模式导出反编译代码、导入导出表、交叉引用等
- **ARM64（AArch64）PE/ELF**：先认出架构，再强制走 Ghidra（IDA 不支持 ARM64）；显式指定 IDA 也会被改判。Ghidra 没装时报「缺工具」而不是降级硬跑。**验证边界：ARM64 的 ELF 已用真实样本跑通（190 函数、9 项断言全真）；ARM64 的 PE 目前一份真实样本都没有，该面只能算「未测」——不要当成已支持。**
- **.NET 程序集**：调用 ILSpyCmd 反编译为 C# 源码
- **PyInstaller**：调用官方 `pyi-archive-viewer` 解包，产出反汇编等字节码证据；主 PE 走 IDA 分析
- **Inno Setup 6.7+**：静态提取安装包 metadata、IFPS、run/uninstall_run 字符串和释放载荷
- **压缩包/MSI**：安全解包 + 递归分析内嵌的 PE/ELF 文件

生成结构化分析计划（`analysis_plan.json`），引导 AI Agent 按两阶段流程完成分析：

- **Phase 1 Triage（分诊）**：全局扫描 + Top-N 关键函数代码分析 → 黑白定性
- **Phase 2 Deep Analysis（深度分析）**：仅恶意/灰色样本 → 行为流程图 + 代码注释 + IOCs

> **设计理念**：CLI 只负责"出数据"，AI Agent 负责"做分析"。不内置 LLM 调用，不执行动态分析。

### 三种产品形态

mal-analyze 以三种形态服务不同用户：

| 产品 | 用户 | 定位 |
|------|------|------|
| **CLI + mal-analyze Skill** | 专业样本分析师（有本地 Agent） | 分析师的全能工具箱。默认不做自动限制——mode/budget 由分析师主动选择。 |
| **mal-analyze-saas** | 有本地 Agent，需要远程公开证据 | 手工分析服务。任务冻结为 `saas_full`，用户 Agent 只读取签名发布物并提交报告。 |
| **mal-analyze-server** | 无 Agent/无专业知识的终端用户 | 全自动分析服务。任务冻结为 `server_report`，只交付公开报告，并通过受限接口处理技术追问。 |

> 详见 [Mode 与 Budget 机制参考文档](docs/mode-budget-mechanism.md)。

### 最近进展（2026-10-14 → 10-21 · CLI 能力线）

> 逐批细节见 [CHANGELOG.md](CHANGELOG.md)；本节只讲「对你的使用有什么变化」。

**主线是三个能力（C1／C2／C3），不是文字修补**：

**① 扫描回执与五量计数（C1，产品码已交付）**

以前「没扫到」和「扫了且干净」在结果上长得一样。现在工具会分开说：**声明范围**与**执行范围**两张账，没扫的部分按原因码标清楚（无输入／源缺失／能力不支持／预算耗尽），并给出五类计数（来源、方法版本、状态×原因码闭集）。一句话：**你能看出这次分析到底覆盖了什么、没覆盖的为什么没覆盖**。

**② 受证据约束的解码核（C2）——代码已落地，但能力尚未接通**

解码核本体已实现：入口步 0–4、八条判定按首失败定码、轴面 A×C、引用三层、交付校验、四维预算硬上限；两条 producer 已注册。

**但按 AGENTS 影响矩阵（C3-01，L1–L9 × 7 条能力 = 63 格）的实际判定：C-FR3（置换解码）0 格 available／3 partial／6 absent；C-FR4（精度小项）0／2／7。** 具体说：结论不进 canonical（L2 absent）、查询注册表没有这两个 kind（L3 absent）、Hunt 无该信号（L4 absent）、**context pack／分析计划／readiness 不读它（L5 absent）——LLM 拿不到**、报告不出现（L6 absent）、不参与缓存身份与 IOC 继承（L7 absent）。

**一句话：算得出来，但没有任何下游读它。对使用者而言，这项能力尚未生效。** 接通需要：生产者接线、四个消费面接线、真实样本重放。

**③ 能力终验与报告一致性（C3，已收口）**

九层传播清单（C3-01）；两引擎声明逐变体对拍（C3-05，11 pair）；递归 IOC 与旧缓存／旧账本兼容终验（C3-06，23 case、坐标 51/51）；ARM64 识别与路由；报告六处「说错」修复；六个超大档拆分（如 2822→269 行）。

**使用者能看到的具体变化**：

- 覆盖率有缺口时报「部分完成」并列出缺口（不再一边写 406 处没看、一边说「完整」）；有文件被延后同理。
- 「一个文件都没分析」不再算「合格」：真测到 0 个、被阻断、被截断——三种统一降为「不予评定」；而「根本没测量」不当成 0。
- 单节熵很高、节名像随机生成时，报告新增「疑似加壳：是」与理由，但不擅自翻转「确定加壳」。
- 错误原因不再说反：路径不存在不报「权限不足」；配置带 BOM 不崩；**缺 7z／unrar 不再一句「文件损坏」**。
- 一行 89 万位数字曾让域名扫描跑 **85 分钟**，现在毫秒级，召回不变。
- **ARM64 能认了**：PE/ELF 认 AArch64 后强制走 Ghidra，显式指定 IDA 也改判；Ghidra 没装就报「缺工具」，不降级硬跑。**边界：ARM64 的 ELF 有真实样本跑通；PE 无样本，未测。**

**整体质量**：全量测试以前**跑不起来**（收集错误），现能收集 12791 项、0 错误，并拿到第一份全量读数（142 失败、两簇两根因，均属 server 域，已出交接件）。

**仍然没验的（不写成通过）**：SaaS／Server 三入口一致性矩阵未测；ARM64 的 PE 无真实样本；C2 五个精度面的接线与真实样本重放未做；真实样本回归只跑 R1／R2（R3／R4 样本本机不存在）。

### 最近进展（2026-09-28 → 10-12）

> 逐批细节见 [CHANGELOG.md](CHANGELOG.md)；本节只讲「对你的使用有什么变化」。

**本地 CLI 用户（多数读者）**：用法、参数与输出结构**没有变化**。这段时间的改动集中在两点：

- **判定更敢下、也更诚实**：机器分诊提案被合同语义拒绝时（例如想判 benign 但覆盖不足），三个入口统一降级为 `unknown + low` 并说明原因，不再烧尽重试预算；判定资格里的「未检视字节」阈值改为 `max(1MiB, 10%×体积)`——大样本按比例恢复判定资格，真低覆盖仍如实标 `partial`。
- **失败看得懂**：失败文本带结构化原因（`(reason=… detail=…)`，取异常链最内层、路径脱敏）；公开报告头部声明发布形态（降级原因／模式／样本体积），**降级只减分析深度、不改判定语义**。

**Server 自动分析用户**：这段时间变化最大——引擎底座（BAC）连升到 **0.7.1**；「到底有没有人读的报告」在 Admin 详情页分四态显示（真文／空壳／无记录／读不到）；写好的正文不再被下一趟清空（半截写入一律不发布）；推荐的读取清单过薄时按证据上限扩档、到字节帽即止；诊断库新增三类可查事件（重读计数／读窗口未计费／每轮菜单投影），运维能直接回答「这次为什么读得浅」。

**SaaS 手工分析用户**：与本地 CLI 同源，判定与报告形态改动同步生效。三场景（本地／SaaS／Server）对齐仍在补验——Authenticode 签名者身份、样本归属记忆库等批的服务端读数待部署后补测，边界写在各自 CHANGELOG 条目末尾。

### 2026-10-12 更新（Server 自动分析：引擎底座 0.7.1 ＋ 报告诚实面 ＋ 诊断可观测）

- **引擎底座升位（只影响 Server 自动分析）**：Server 侧的 Agent Runtime（BAC）由 0.6.1 升至 **0.7.1**（经 0.7.0 中转）。**本地 CLI 不使用该底座，CLI 的用法、参数与输出结构不变。**
- **「有没有人读的报告」在 Admin 详情页可见**：交付形态分四态显示——真文 / 空壳 / 无记录 / 记录读不到。不再以同一句「全流程成功」覆盖空壳。
- **写好的正文不再被覆盖**：若终趟没有完整正文，发布面回退到最近一趟完整正文并带显式诊断码；半截写入一律不发布。
- **推荐的读取清单（菜单）过薄时**：按可用证据上限扩档、到字节帽即止（不静默截尾）；同一档位不重复交付。
- **运维诊断**：诊断库新增三类可查事件——重读计数、读窗口未计费、每轮菜单投影；便于回答「这次分析为什么读得浅」。
- **部署口径**：迁移 064–069 随本批，装载顺序**先迁移后重启**；已登记迁移不得修改。每次部署保留上一版回滚位，镜像内底座版本与 wheel 逐 sha 校验。
- **门失败不再被读成「引擎异常」**：交付物校验失败现在落到它本来的终态（`final_deliverable_invalid`）并带细分码（`gate_failed_validation` / `gate_failed_without_reason`，形状不合则退化为 `gate_failed_unclassified`）；BAC 携带的业务理由出现在报告的限制面。**判据未变**（该过还是过、该不过还是不过），改的是呈现与归因。

## 安装

```bash
pip install .
```

### 可选工具

| 工具 | 用途 | 安装 |
|------|------|------|
| Ghidra 11.x | Native PE/ELF 反编译（默认，免费） | 下载解压，设置 `$MAL_GHIDRA_PATH` |
| IDA Pro 7.6+ | Native PE/ELF 反编译 | 商业许可证 |
| ILSpyCmd | .NET 反编译 | `dotnet tool install -g ilspycmd` |
| PyInstaller（`pyi-archive-viewer`） | PyInstaller 样本解包（官方 viewer，独立进程调用；PATH 上的实际文件名是 `pyi-archive_viewer`，两种拼写都探测） | `pip install pyinstaller` |
| 外部 Python 反编译器（可选） | pyinst 字节码→源码（L2，已实现、未正向验证） | `pycdc` / `uncompyle6` / `decompyle3` 任一，或用 `--pyinst-decompiler` 指定路径 |
| 7-Zip (`7z`) | RAR/MSI 解压 | `apt install p7zip-full` / `brew install p7zip` |

Windows 可用更新脚本安装 CLI/Skill 并发现本机工具路径：

```powershell
# 交互式更新；缺少 UPX 时可确认下载官方 Windows x64 release
.\scripts\install-update.ps1

# 显式指定已有 Ghidra 与 UPX
.\scripts\install-update.ps1 -GhidraPath C:\Tools\ghidra -UpxPath C:\Tools\upx\upx.exe

# 非交互更新且禁止工具下载
.\scripts\install-update.ps1 -NonInteractive -SkipDownloads
```

脚本按“显式参数 → 既有配置 → PATH/`tools/`”复用 Ghidra 与 UPX，并将解析后的路径原子写回 `~/.mal-analyze/config.json`。它不会自动下载 Ghidra；缺少 UPX 时，交互模式可确认下载，`-NonInteractive` 默认自动下载，`-SkipDownloads` 则禁止下载。UPX release metadata 提供 SHA-256 digest 时脚本会执行比对，并在验证归档内容与 `upx --version` 后落盘。

Python 依赖 `filetype`、`pefile`、`py7zr` 会随 `pip install` 自动安装。

## 快速开始

```bash
# 分析未知样本（自动查找 idat64）
mal-analyze export ./sample.exe

# 指定 idat 路径和输出目录
mal-analyze export ./sample.exe --idat /opt/idapro-9.0/idat64 -o ./output/

# 确认是恶意样本，跳过分类判定，直接进入深度分析
mal-analyze export ./sample.exe --preset malware

# 确认是良性程序，仅做功能概述
mal-analyze export ./sample.exe --preset benign

# 快速模式（Top-3 函数分析）
mal-analyze export ./sample.exe --mode light

# 输出报告模板
mal-analyze template

# 输出推荐的 Agent system prompt（含防 prompt injection 指令）
mal-analyze system-prompt

# 智能分析（自动检测文件格式并路由）
mal-analyze analyze ./sample.exe

# 分析 .NET 程序集
mal-analyze analyze ./dotnet_sample.dll

# 分析压缩包（自动解包 + 递归分析）
mal-analyze analyze ./samples.zip

# 分析 Inno Setup 安装包（静态提取 + 可递归分析释放载荷）
mal-analyze analyze ./setup.exe --no-recurse

# 从样本中切片并解压 LZ4 block payload
mal-analyze decrypt ./loader.exe --algo raw --offset 0xf00 --length 339530 \
  --decompress lz4-block --uncompressed-size 562872 -o ./payload.bin

# 指定大小上限和文件数限制
mal-analyze analyze ./big_archive.zip --max-size 300 --max-files 50

# 人类可读输出
mal-analyze analyze ./sample.exe --format text

# 路由式去混淆（不给 -o 只打印计划）
mal-analyze deobf ./loader.exe -o ./out/ --deobf-deep

# 仿真写事件观测（不给 -o 只打印计划）
mal-analyze emulate ./loader.exe -o ./out/ --watch write

# PNG 载体观测（不给 -o 只打印计划）
mal-analyze png-steg ./carrier.png -o ./out/
```

## CLI 参数

### `export` — 导出分析数据

| 参数 | 说明 | 默认值 |
|------|------|--------|
| `<sample_path>` | 样本文件路径 | 必需 |
| `-o, --output` | 输出目录 | `./<name>_<sha1[:8]>/` |
| `--idat` | idat64 路径 | `$MAL_IDAT_PATH` → 配置文件 → 自动搜索 |
| `--preset` | 样本预设: `unknown` / `malware` / `benign` | `unknown` |
| `--mode` | 分析模式: `full` / `light` / `vuln` / `deep` | `full` |
| `--timeout` | idat 超时时间（秒） | `600` |
| `--skip-go-stdlib` | 跳过 Go 标准库函数 | `true`（默认开启） |
| `--no-skip-go-stdlib` | 不跳过 Go 标准库 | - |
| `--include-memory` | 导出内存段 hexdump | `false` |
| `--sanitize` | 过滤明显的 prompt injection 字符串 | `false` |

**`--preset` 说明：**

| 值 | 含义 | 行为 |
|---|---|---|
| `unknown` | 不知道样本性质（默认） | Phase 1 做代码级分析后分类，再决定后续深度 |
| `malware` | 确认是恶意样本 | 两阶段都执行完整恶意分析流程 |
| `benign` | 确认是良性程序 | 仅 Phase 1 Triage，不生成恶意行为章节 |

### `analyze` — 智能分析（自动检测文件格式并路由）

| 参数 | 说明 | 默认值 |
|------|------|--------|
| `<path>` | 文件或目录路径 | 必需 |
| `-o, --output` | 输出目录 | `./<名称>_<sha1[:8]>/` |
| `--idat` | idat64 路径 | `$MAL_IDAT_PATH` → 配置文件 → 自动搜索 |
| `--ilspycmd` | ILSpyCmd 路径 | `$MAL_ILSPYCMD_PATH` → 自动搜索 |
| `--pyi-archive-viewer` | viewer 可执行文件路径（`pip install pyinstaller` 提供；PATH 上的实际文件名是 `pyi-archive_viewer`，两种拼写都探测） | `$MAL_PYI_ARCHIVE_VIEWER` → 配置文件 `pyi_archive_viewer_path` → PATH → 当前/自动探测的解释器 |
| `--pyi-python` | Python 解释器路径：装了 PyInstaller 时供 viewer；存在可执行但没装时钉为 L1 反汇编解释器；路径不存在/不可执行 ⇒ `TOOL_NOT_FOUND` | `$MAL_PYI_PYTHON` → 配置文件 `pyi_python_path` → PATH（未指定时按 magic 自动选 L1 解释器） |
| `--pyinst-decompiler` | 外部反编译器路径（可选，L2 已实现、未正向验证） | `$MAL_PYINST_DECOMPILER` → 配置文件 `pyinst_decompiler_path` → PATH |
| `--preset` | 样本预设: `unknown` / `malware` / `benign` | `unknown` |
| `--mode` | 分析模式: `full` / `light` / `vuln` | `full` |
| `--max-size` | 单文件大小上限（MB，`0` = 不限） | `0` |
| `--max-files` | 目录/压缩包内最大分析文件数（硬上限 50） | `50` |
| `--max-depth` | 目录/压缩包递归最大层级（硬上限 10） | `10` |
| `--timeout` | 单文件超时秒（0=不限，默认取 config.default_timeout） | `0` |
| `--no-recurse` | 不递归分析压缩包内文件 | `false` |
| `--skip-go-stdlib` | 跳过 Go 标准库函数 | `true`（默认开启） |
| `--no-skip-go-stdlib` | 不跳过 Go 标准库 | - |
| `--sanitize` | 过滤明显的 prompt injection 字符串 | `false` |
| `--deobf-level` | 脚本去混淆等级: `minimal` / `moderate` / `aggressive`（`aggressive` 递归解多层 base64/gzip/reverse + 对解出 PE/脚本递归分析） | `aggressive`（也认 `$MAL_DEOBF_LEVEL`） |
| `--semantic-level` | 可选静态语义增强: `off` / `context` / `names-lite` / `names-full` / `deobf-static` / `deobf-llm`；普通模式默认不启用 | `off` |
| `--raw` / `--raw-*` | 显式声明 raw shellcode / flat-binary 假设（arch/base/entry/os/mode），`--no-raw-auto` 可关闭 unknown blob 自动 raw 猜测 | 自动启发式 |
| `--format` | 输出格式: `json` / `text` | `json` |

> `--pyinstxtractor` 已退役：传入会打印迁移说明并以退出码 2 终止。迁移方式：`pip install pyinstaller` 后直接运行；或用 `--pyi-python` 指定装了 PyInstaller 的解释器；或用 `--pyi-archive-viewer` 指定 viewer 可执行文件。

**静态语义增强（普通模式默认关闭）**：`context` 生成 `function_context.json` 和 `semantic_cost.json`，只读现有静态产物，约 5-60s / 0 token；`names-lite` 在 analyst deep/显式模式下基于行为切片命中的可疑函数做 top N 名称建议，约 30-120s / 30k-120k input tokens；`names-full` 约 2-8min / 150k-600k input tokens；`deobf-static` 生成 `static_deobf/`，约 10s-3min / 0 token；`deobf-llm` 仅 deep 且显式预算时运行，约 1-5min/函数、20k-120k tokens/函数。所有 worker-side 新产物都是静态分析，不执行样本、不访问样本 URL。

本地 `analyze` 与 SaaS gateway 的 **deep 模式在未显式指定语义等级时使用 `deobf-static`**，以补充静态 loader/解码例程和潜在载荷证据；`full`、`light`、`vuln` 仍为 `off`。传入显式 `off` 可关闭 deep 默认。`names-lite`、`names-full` 与 `deobf-llm` 仍需显式选择，其中 LLM 等级还必须提供明确预算，绝不因 deep 自动开启。

语义增强会对 raw/flat binary 地址按 `raw_profile.base` 做规范化，避免 `0x35116` 与 `0x10035116` 混用；`analysis_brief.md` 会在 raw C2 增强后刷新。`function_context.json` 现在包含 `evidence_paths`、`handler_table`、`confidence_reasons` 与规范化 `decompile/...` 路径；`static_deobf/` 包含 `manifest.selection_reasons`、`string_candidates.json`、`decoder_patterns.json` 等静态 hint。`semantic_cost.json` 有 chat usage 时记录 actual tokens，否则记录 deterministic estimate；可用 `python tools/semantic_eval.py <output_dir> --max-functions 40` 先评估 names-lite 覆盖和 token 成本。

**运行耗时/成本产物**：`runtime_metrics.json` 记录静态分析阶段耗时（如 `toolchain/decompile`、`analysis/postprocess`），不包含样本内容。PG/S3 server 会在任务完成时吞入 `runtime_metrics.json` 和 `semantic_cost.json`，管理后台可按总计、今日、每日和单任务查看 worker/反编译/分析耗时、LLM token、LLM 耗时和成本；成本金额仅在配置 `LLM_INPUT_COST_PER_1K` / `LLM_OUTPUT_COST_PER_1K` 后显示。

**工具链路由：**

| 文件格式 | 编译器/类型 | 工具链 |
|---------|------------|--------|
| PE (.exe) | Inno Setup 6.7+ | InnoToolchain（静态提取 metadata/custom_actions/释放载荷） |
| PE (.exe/.dll) | .NET | DotNetToolchain（ILSpyCmd） |
| PE (.exe/.dll) | PyInstaller | PyInstToolchain（官方 pyi-archive-viewer 解包 + 字节码证据 + 主 PE IDA） |
| PE (.exe/.dll) | Native/Go/MFC 等 | NativeToolchain（IDA） |
| ZIP/7Z/RAR/TAR/MSI/CAB | 压缩包 | ExtractToolchain（解包 + 递归分析） |
| 脚本 (ps1/js/vbs/vba/bat/hta/wsf/html/py/sh) | 内容嗅探（扩展名不可信） | ScriptToolchain（按语言抽信号+行号 + 去混淆 + 解出物递归） |
| 未知二进制 / payload dump / shellcode | code-like raw blob | RawIDAToolchain（IDA raw loader；可用 `--raw-*` 显式声明 profile） |
| ELF | Linux 二进制 | NativeToolchain（IDA） |

#### 路由支持与下游适用性

格式识别并成功选择工具链，只表示该输入具有受支持的分析路由，不表示每个下游 consumer
都适用。三入口共享 `analysis_capability_profile/v1`、canonical facts、profile identity 和
报告事实；详细状态由中央 registry 生成到
[`analysis-capability-matrix.md`](docs/superpowers/reports/2026-08-17-analysis-capability-matrix.md)，
不是 README 或 Skill 各自维护的第二份事实源。

- `not_applicable` 表示该 consumer 对此格式族在结构上不适用，不表示“扫描后未发现”；
- `unsupported` 表示能力缺口，不能显示为 `passed`；
- Local CLI 可读取本地私有分析产物；SaaS 手工入口只读取签名公开静态材料并提交分析员报告；
  Server 自动入口只读取签名公开报告/静态材料并通过受限追问接口补充解释。

当前只完成 Workstream A 的适用性、能力守恒和重跑基础。它不代表 Workstream B—E、报告正文
质量、candidate 验收、部署或 BAC authority 已完成。

本合同逐项覆盖 PE32/PE32+、ELF32/ELF64、thin/fat Mach-O、显式 x86/x64 shellcode、
flat binary、自动 eligible raw、.NET、PyInstaller、Inno、九类脚本、LNK、目录输入，以及
ZIP/7Z/RAR/TAR/GZ/BZ2/XZ/CAB/ISO/ASAR/MSI。standalone LZMA 仍为 partial 且不宣传；
Office/PDF 与 APK/DEX/JAR 仍为 observed-only/unsupported；其他 installer/protector 识别
仍为 detection-only。

### `decrypt` — 纯数据解密/解码/解压

| 参数 | 说明 |
|------|------|
| `<input_file>` / `--data` / `--data-hex` | 输入文件、字面量或 hex 字节 |
| `--algo` | `aes-*` / `tea` / `xtea` / `chacha20` / `xor` / `rc4` / `base64` / `reverse` / `raw` / `rolling-xor` |
| `--offset`, `--length`, `--overlay` | 文件切片或 PE overlay 提取 |
| `--decompress` | `gzip` / `deflate` / `zlib` / `lzma` / `lzma-raw` / `lz4-frame` / `lz4-block` |
| `--uncompressed-size` | `lz4-block` 必填；支持十进制或 `0x` 前缀 |
| `--patch OFFSET=HEX` | 在算法**之前**改写输入字节，可重复（最多 64 条）；偏移**相对 carve 后输入**；越界 / 重叠 / 畸形一律 `PATCH_INVALID` |
| `--key-update` | 仅 `rolling-xor`：`add-plaintext` / `add-cipher` / `inc` |
| `--direction` | 仅 `rolling-xor`：`asc` / `desc` |
| `--range START:END` | 仅 `rolling-xor`：半开区间；省略即整段；`start == end` 判 `INVALID_RANGE` |

`decrypt` 只做纯数据变换，不加载、不执行输出。LZ4 block 没有自描述大小，需从 loader 头、节表或反编译逻辑中取得 `uncompressed_size`。

**`rolling-xor` 只接受 1 字节 key**（多字节滚动的更新语义没有统一定义，不猜）。`--range` 用在其它 algo 上返回具名 `RANGE_NOT_APPLICABLE`，**不静默忽略**。

### `deobf` — 路由式去混淆（R0–R6）

```bash
mal-analyze deobf ./loader.exe -o ./out/               # 不给 -o 只打印计划
mal-analyze deobf ./loader.exe -o ./out/ --deobf-deep  # 执行并落盘
```

| 参数 | 说明 |
|------|------|
| `<sample>` | 样本路径 |
| `-o, --output` | 输出目录；**省略时只打印计划、不创建目录或产物** |
| `--deobf-deep` | 走完 R5（规范化 + 定点补丁）；不传时 R5 记 `skipped` / `deep_not_requested` 且不产 `patch_manifest.json` |

路由链：`R0`（自算信号）→ `R1`（引擎优先）→ `R2`（边界重建）→ `R3`（切片）→ `R4`（定向反编译）→ `R5`（规范化/补丁）→ `R6`（汇编回退）。每一档退出都**具名**——例如 `merr_not_a_stack_model_code` 表示 merr 码不是栈模型码、故**正确地不补丁**，不是静默跳过。

产物：`route_trace.json`、`decompile_attempts.json`（`has_function` 与 `decompiled` **分列**）、`patch_manifest.json`（仅在真的落补丁时产生）、`cfg_normalization.json`、`function_boundaries.json`。

### `emulate` — 仿真写事件观测（E1 上限）

```bash
mal-analyze emulate ./loader.exe                          # 不给 -o 只打印计划
mal-analyze emulate ./loader.exe -o ./out/ --watch write  # 执行并落盘
```

| 参数 | 说明 |
|------|------|
| `<sample>` | 样本路径 |
| `-o, --output` | 输出目录；**省略时零文件写入** |
| `--watch write` | 观测写事件（区域 / 顺序 / diff 三件套） |
| `--entry` | 入口地址（可选） |
| `--instructions` | 指令上限（默认 200000） |
| `--events-cap` | 事件数上限（默认 50000） |

1) 依赖 `unicorn`（CPU 仿真）。未装时 `tier` 停在 E1，**只报「环境不足」(`EMU_ENV_TIER_INSUFFICIENT`) 而不报「无行为」**——两者语义完全不同。

2) **低地址零页默认不映射**：开零页会用伪写事件掩盖真写（实测同一导出在零页映射下产生 31,889 次 `.text` 写、不映射时只有 49 次真代码写），故 `low_page_masking=true` 时写计数与解密判定**一律降级为未观测**。

3) **退出码恒 0**：探针失败要读产物里的 `status` / `reason`，不要读退出码。

产物：`emulation_writes.json`（`region` / `phase` / `junk_boundary` / `page_diffs` 五字段 / 解密判定）、`emulation_summary.json`（`tier` / `env_items` / 独立 `stop_reason` / `decrypt_*` 投影）。

### `png-steg` — PNG 载体观测（IDAT 隐写读数）

```bash
mal-analyze png-steg ./carrier.png                      # 不给 -o 只打印计划
mal-analyze png-steg ./carrier.png -o ./out/            # 执行并落盘
mal-analyze png-steg ./dir_with_pngs -o ./out/          # 目录：逐个 PNG + 汇总
```

把 PNG 当成**可承载额外字节的容器**来看，而不是当成一张图。**按魔数判定**（`89 50 4E 47 0D 0A 1A 0A`），**不信扩展名**——实测真实载体可以完全不带 `.png` 后缀。

| 参数 | 说明 |
|------|------|
| `<file>` / `<dir>` | 单个 PNG、任意后缀的文件，或目录（逐个 PNG + 汇总） |
| `-o, --output` | 输出目录；**省略时只打印能力/适用性计划，零文件写入** |

**三态判定**（AGENTS §28：三者必须两两可分）：

| `verdict` | 含义 |
|-----------|------|
| `suspicious` | 发现异常，看 `reasons` 证据码 |
| `no_indicator` | 该 PNG 未发现异常（**不等于**无隐写） |
| `undecidable` | 判不了：超限 / IHDR 不支持 / CRC 坏 / zlib 错 / 畸形，各有具名 reason |

证据码（`reasons[]`）：`appended_data_after_zlib_stream` / `trailing_data_after_iend` / `idat_len_over_expected` / `uniform_like_pixel_stream` / `lsb_plane_anomaly` / `crc_invalid` / `unsupported_ihdr` / `malformed_png` / `zlib_error` / `size_bound_exceeded`。

**统计层的样本量诚实性**：小图可能不足以让熵规则达到显著，此时 `statistics.readings.insufficient_sample = true` 且 `statistics.reason = insufficient_sample_for_statistics`。**它不会改变 verdict**——「统计判不了」与「统计没发现」是两件事，必须分开看。

**有界读**：默认上限 64 MiB / 4096 个 IDAT 块 / 1 MiB 统计样本；超限判 `undecidable` + `size_bound_exceeded`，**仍会落盘**（不会静默消失）。

**分析流水线里也会自动跑**（`analyze` 的 `aux_artifacts` 阶段，对每个 PNG 产物），实测耗时增量约 **0.115 s**。产物 `png_idat_steg_report.json`（schema `png_idat_steg_report/v1`）属**私有面**，不进公开白名单。

**不做什么**：不识别具体隐写算法、不解密/解压/执行疑似载荷、**不进 gate**、不改 `verdict` / `quality` / `outcome`。**退出码恒 0**——探针失败要读产物里的 `status` / `reason`，不要读退出码。

### `template` — 输出报告模板

```bash
mal-analyze template [malware|rat|ransomware|generic]
```

### `system-prompt` — 输出 Agent 系统提示词

```bash
mal-analyze system-prompt
```

输出推荐的 AI Agent system prompt，包含防 prompt injection 安全指令。

## idat 路径查找优先级

所有外部工具路径查找优先级相同：

1. CLI 命令行参数（`--idat`、`--ilspycmd`）
2. 环境变量（`$MAL_IDAT_PATH`、`$MAL_ILSPYCMD_PATH`）
3. `~/.mal-analyze/config.json` 配置
4. PATH 中自动搜索

### 配置文件

`~/.mal-analyze/config.json`：

```json
{
  "idat_path": "/opt/idapro-9.0/idat64",
  "ilspycmd_path": "ilspycmd",
  "sevenzip_path": "7z",
  "die_path": "/opt/die/diec",
  "die_enabled": true,
  "upx_path": "upx",
  "max_file_size_mb": 0,
  "max_archive_files": 50,
  "max_depth": 10,
  "default_mode": "full",
  "default_preset": "unknown",
  "default_timeout": 0,
  "skip_go_stdlib": true,
  "deobf_level": "aggressive"
}
```

> 优先级：**命令行参数 > config.json > 内置默认**。上面这些键（`max_file_size_mb` / `max_archive_files` /
> `max_depth` / `default_timeout` / `default_mode` / `default_preset` / `skip_go_stdlib` / `deobf_level`）现在都会被 `analyze` 真正读取
> （不传对应命令行参数时回退到 config 值）。`default_timeout: 0` 表示不限超时（传正整数才截断）。

### DIE（Detect-It-Easy）主识别引擎

mal-analyze 已集成 DIE 作为**主文件识别引擎**，替代/增强编译器/框架/加壳器检测；DIE 不可用时自动回落旧逻辑，行为等同现状。

配置 DIE 路径（按优先级）：

1. 命令行：`mal-analyze analyze sample.exe --die-path /opt/die/diec`
2. 环境变量：`export MAL_DIE_PATH=/opt/die/diec`
3. 配置文件：`~/.mal-analyze/config.json` 加 `"die_path": "/opt/die/diec"`（Windows 用 `C:\\tools\\die\\diec.exe`）
4. 自动：已知路径 / PATH 搜索（DIE portable 需 `db/` 与二进制同级）

自检命令：`mal-analyze die --check`
禁用 DIE：`mal-analyze analyze sample.exe --no-die`
本地安装：`mal-analyze die --install`（从 GitHub releases 下载到 `~/.mal-analyze/die/`；气隙环境请把 DIE 二进制打进镜像）

### 反编译器选择

Native PE/ELF 默认用 **Ghidra**（免费、可打进镜像）。如需 IDA：

- 全局（**当前可用**）：`~/.mal-analyze/config.json` 设 `"default_decompiler": "ida"`
- 单次：`mal-analyze analyze sample.exe --prefer-ida` 或 `--decompiler ida`

## 输出文件

### `analyze` 命令输出（所有工具链）

```
<sample_name>_<sha1[:8]>/
├── file_info.json               # 预分析结果（格式、编译器、加壳、路由）
├── decompile/                   # 反编译代码
│   ├── Native: .c 文件（每函数一个）
│   └── .NET: .cs 文件（每类一个）
├── index.json                   # 智能索引（各工具链统一摘要）
├── decoded_findings.json        # Native: 规范化解码发现（如存在）
├── code_coverage.json           # Native: 规范化静态代码覆盖账本
├── cfg_recovery.json            # Native: 有界 CFG 恢复结果与 blocker
├── file_list.json               # .cs 文件清单（仅 .NET 工具链）
├── manifest.json                # 子文件/释放载荷清单（压缩包/PyInstaller/Inno/脚本递归）
├── msi_tables.json              # MSI: CustomAction/Property/signals 触发链证据（如存在）
├── custom_actions/              # Inno: IFPS 原始字节与 run/uninstall_run 字符串
├── extracted/                   # 解包/安装包释放文件（可执行名会追加 .bin 防误执行）
├── pyinst_extract.json          # PyInstaller: 解包元数据（受限产物，不进入公开投影）
├── pyinst_bytecode/             # PyInstaller: 字节码证据（受限）：manifest.json / strings.jsonl / disasm / pyc / sources
├── analysis_plan.json           # Agent 分析计划
└── ...                          # IDA 导出的其他文件（仅 Native）
```

通用目录/压缩包选择和共享 payload resolver 会接收调用方显式传入的 `--max-depth`/`max_depth`，并将深度限制在硬上限 10；直接使用 payload resolver 而未传值时默认深度为 5（CLI 配置默认值仍见上文 `config.json`）。Inno 等专用工具链仍有独立递归控制，不能据此假设所有嵌套路径共用同一硬上限。MSI CustomAction 的 Binary DLL 子载荷使用最长 255 字符的 `symbol_identity` 精确匹配 export，同时保留最长 200 字符的 `symbol` 兼容展示字段。结果合同保留 `partial`、`deferred`、`no_artifact`、`unsupported` 等非完整状态，并将相应 coverage 标为 `partial`/`blocked`，防止后续聚合误写成完整成功。

**PyInstaller 样本（`toolchain: "pyinst"`）**：调用官方 `pyi-archive-viewer`（`pip install pyinstaller` 提供）在独立进程中解包 CArchive 与 PYZ，再产出字节码证据；不执行样本与解出物。`pyinst_extract.json` 与 `pyinst_bytecode/` 是**受限产物**，不进入公开投影。证据分两层：**L1 反汇编**（`disasm/`，按 PYZ magic 选择匹配的 Python 解释器；解释器缺失时逐模块记 `interpreter_missing`）与 **L2 源码还原**（`sources/`，外部反编译器，**已实现、未正向验证**）。没有反编译器或版本不支持时只产出反汇编（`sources/` 为空），此时以 `disasm/` 为证据。`main_pe.status=none` 表示样本内没有主 PE（onefile 常见），此时 `files_analyzed` 由有证据的字节码模块数构成。

### `export` 命令输出（Native 样本，向后兼容）

```
<sample_name>_<sha1[:8]>/
├── decompile/                   # 反编译 C 文件（每函数一个文件）
│   ├── main__0000000000401000.c
│   └── ...
├── asm/                         # 汇编 fallback（反编译失败的函数）
├── imports.txt                  # 导入表（文本格式）
├── imports_xrefs.json           # 导入表交叉引用（API → 调用者函数）
├── exports.txt                  # 导出表
├── exports.json                 # 导出表（JSON）
├── strings.txt                  # 字符串表
├── strings_xrefs.json           # 字符串交叉引用
├── segments.json                # 段信息（名称、范围、权限、位数）
├── functions_index.json         # 函数索引（反编译状态、跳过原因）
├── call_graph.json              # 内部函数调用图（callers/callees）
├── summary.json                 # 样本元数据（处理器、位数、计数）
├── data_xrefs.json             # 数据引用清单（native_data_xrefs/v1；IDA / Ghidra 共用同一 schema，engine 字段区分；私有面，START_HERE 打码）
├── index.json                   # 智能索引（后处理生成）
└── analysis_plan.json           # Agent 分析指引（后处理生成）
```

### `index.json` — 智能索引

CLI 后处理生成，包含：

| 字段 | 说明 |
|------|------|
| `sample` | 样本元数据（名称、SHA256/SHA1/MD5、大小、架构、入口点） |
| `behavior_score` | 样本整体行为分数（0-100），仅供参考信号 |
| `notable_functions` | 高行为分数函数列表（≥30 分），含评分原因和使用的 API |
| `critical_path` | 从入口点出发的关键路径（DFS 遍历调用图） |
| `import_categories` | 导入 API 按行为类别分类（网络/加密/注入/持久化等 9 类） |
| `string_highlights` | 高亮字符串（URL/IP/域名/文件路径/密钥/Mutex/可疑关键词） |
| `function_index` | 完整函数索引（地址、名称、大小、反编译状态、文件路径） |

### `analysis_plan.json` — Agent 分析指引

包含两阶段分析步骤、每步要读取的文件列表、报告模板章节定义、安全声明。

### Native behavior slices 与 Active Hunt

Native PE/ELF 后处理会生成确定性行为切片和证据图。这些文件是 Agent/analyst 的 hunt seed，不是最终结论；空切片或 `not_found` 只能说明 deterministic layer 暂未恢复，不能据此写“无 C2”“未发现网络 IOC”或类似否定结论。Server analyst 会额外生成 `hunt_manifest.json`、`coverage_matrix.json`、`hunt_trace.jsonl`、`evidence_ledger.json`，并把 Active Hunt 原始 coverage、evidence ledger、hunt trace 与 gate status 细节汇总到 `analysis_evidence.md`。最终 human report 正文只写简洁的 confidence/limits 摘要并引用 `analysis_evidence.md` 附件；不要把 `Active Hunt Coverage` 或 `Active Hunt Evidence Ledger` 明细倾倒进正文。需要给出负结论时，仍必须先用 coverage/evidence/hunt trace 证明相关 domain 已闭合或不适用。

Native 解码与 CFG 恢复遵循单一事实来源：`decoded_findings.json`（`decoded_findings/v1`）保存规范化的解码 C2/config 值，`code_coverage.json`（`native_code_coverage/v1`）是规范化静态代码覆盖账本，`cfg_recovery.json`（`native_cfg_recovery/v1`）记录受预算约束的基本块恢复、冲突和 blocker。行为切片、固定图查询、Active Hunt、analyst context、报告门禁与证据附件均从这些产物派生，不在下游重新推断相同事实。IDA/Ghidra 使用 engine-neutral schema 和查询合同；未闭合的 decoder/CFG/子载荷 blocker 会阻止“未发现 C2”等否定结论。跨引擎验收见 [`docs/2026-07-25-native-cfg-c2-parity-validation.md`](docs/2026-07-25-native-cfg-c2-parity-validation.md)。

| Hunt | 当前状态 | 产物 |
|------|----------|------|
| `c2` | 已实现 | `behavior_slices/c2.json` |
| `command_dispatch` | 已实现 | `behavior_slices/command_dispatch.json` |
| `decoder` | 已实现 | `behavior_slices/decoder.json` |
| `persistence` | 已实现 | `behavior_slices/persistence.json` |
| `shellcode_loader` | 已实现，产物名为 `shellcode` | `behavior_slices/shellcode.json` |
| `file_destruction` | 已实现 | `behavior_slices/file_destruction.json` |
| `protocol` / `config` / `dga` | 已实现 | `behavior_slices/protocol.json`、`behavior_slices/config.json`、`dga_reconstruction/manifest.json` |

> 注意：不生成 `behavior_slices/loader.json`；外部表格里的 `shellcode_loader` 对应当前实现中的 `behavior_slices/shellcode.json`。旧输出目录如果只含 `behavior_slices/c2.json`，需要重新跑分析才能得到 PR-A-E 后新增的切片。

Active Hunt Protocol 的验收样本是 `D:\Sample\20260627\e5a138c5301bc07e9b161cbab762b6c5`。通过标准包括恢复 `socialsuport.com:443` 和 fallback `38.134.189.51:443`，最终报告正文包含 `network_c2` findings、主要行为/危害与 confidence/limits 摘要，结构化证据和 `analysis_evidence.md` 附件包含 coverage/evidence ledger、hunt trace、Winsock API hash 或 dynamic API table、`getaddrinfo/connect/send/recv` wrapper 以及命令分发/session loop 证据；灰判或“未发现 C2”均视为失败。集成审查见 `docs/superpowers/reviews/2026-06-29-active-hunt-protocol-integration-review.md`。

## 新增分析能力（2026-11-09）

这一节只回答一个问题：**这些新产物能告诉你什么，agent 该怎么用**。每条都写清三件事：跑什么命令 · 什么情况下它**不会**产出（别把「没产」读成「没有」）· 读到之后下一步看什么。

### 1. 分支取值观测：某条跳转到底走哪边

**一句话**：它能告诉你「这个分支实际走的是哪一边」，而不是让你从反汇编里猜。

```bash
python scripts/watch_branches.py --sample <PE> --points '[{"pc":"0x1400046e4","targets":["0x14000474e"],"fallthrough":"0x1400046e6","expect":"taken"},{"pc":"0x1400046e6"},{"pc":"0x14000474e"}]' --entry 0x1400046d8 --out <dir>
```

- **什么时候不产**：不给 `--out` 就**不落盘**（只打印）；点集里只放分支点、不放两侧目标 ⇒ 结果只能是 `unknown`（这不是失败，是没观测对象）。
- **读到之后**：看每个分支点的 `outcome` —— `taken` / `not_taken` 是结论，`unknown` 是「没判」、`not_reached` 是「执行没走到那里」（两者不能互相顶替）。

### 2. 运行期 loader 事实：这一节到底被映射成了什么

**一句话**：它能告诉你「运行时真正映射的区间，和文件里节表写的范围差在哪」——脱壳/自改样本里，这个差就是线索。

```bash
mal-analyze unpack <PE>    # 仅 PECompact3 路径；产物默认落在输出目录
```

- **什么时候不产**：解包失败 ⇒ 机器报告里 `state=unavailable`，且 `path` + `sha256` **整对**不出现（不留半对）。
- **产物名**：`loader_section_mapping.json`（私有面；与 `run_report` 里的 `loader_section_mapping` 成对引用：`path` + `sha256`）。
- **读到之后**：看 `counts.mismatched` 与 `reason`；`truncated=true` 表示只看了前 N 条节，**计数才是全量**。

### 3. payload 的 PE 头：这个载荷到底是什么文件

**一句话**：它能告诉你「被解出来的载荷是 PE 还是别的东西」，以及它的机器类型与子系统。

```bash
mal-analyze analyze <sample>   # 读输出目录里的 payload_graph.json
```

- **什么时候不产**：样本里**没有嵌入载荷** ⇒ `payload_graph.json` 的 `status` 是 `not_found`（那是「找过没有」，不是「没找」）。
- **读到之后**：看 `nodes[].pe.state` —— `pe` = 是 PE（读 `machine`/`format`/`subsystem`）；`not_pe` = 明确不是 PE；**`unknown` = 没判**（不要读成「不是 PE」）。

### 4. 子分析有没有结论：它跑成了没有

**一句话**：它能告诉你「这个子载荷的分析到底跑成没跑成」——跑成了是「按设计不产结论」，没跑成会直接说 `unavailable`，而不是假装正常。

- **什么时候不产**：子分析走的是「只落证据、不产结论」的设计 ⇒ `verdict_binding.state=not_produced` 是**正常态**。
- **读到之后**：`not_produced` = 跑成了但按设计不产 verdict；`not_applicable` = 被去重等跳过；**`unavailable` 才是异常**（这时去查子分析的 `status`/`reason`）。

### 5. 32 位栈槽读数：ret 弹出来的到底是不是返回地址

**一句话**：它能告诉你「某次 `ret` 弹出的值，是不是这次调用真正压进去的返回地址」——栈失衡时它会明确报出来，并指到「这个值是谁写的」。

```bash
mal-analyze stack-slots <PE> --out <dir>
```

- **什么时候不产**：64 位样本 ⇒ `status=invalid` / `reason=bits_unsupported`（这个面只做 32 位）；不给 `--out` 就**不落盘**。
- **读到之后**：四态 —— `matched` 正常、`mismatch` 槽被覆盖、`stale` 最后写者不是 `call`（失衡候选）、`unknown_pre_window` 是窗口外历史（**不算本期问题**）；每条都带 `last_writer`（谁写的、写的什么）。

### 6. `payload_graph.json` 本身怎么读

**一句话**：它是父子载荷的关系图；`status=not_found` 表示「找过、没有嵌入载荷」，`nodes` 只有一个 root 时别去找子节点。

- **读到之后**：先看 `status`，再看 `nodes` / `edges`；每个子节点的 `status` 决定它是「跑成了」「被去重」还是「失败」（配套上面第 4 条读 `verdict_binding`）。

## 两阶段分析流程

```
Phase 1: Triage（所有样本执行）
├── 1.1 元数据与全局扫描（summary + index + imports + strings）
├── 1.2 关键路径浅层代码分析（入口函数 + Top-N 高分函数反编译代码）
├── 1.3 分类判定 → 恶意 / 灰色 / 良性
│
│   良性 → 仅完成 Triage 报告，结束分析
│   恶意/灰色 ↓
│
Phase 2: Deep Analysis（仅恶意/灰色）
├── 2.1 关键路径深度代码分析（所有关键函数 + imports_xrefs + call_graph）
├── 2.2 补充分析（剩余高行为分数函数 + strings_xrefs + exports）
└── 2.3 生成完整报告
```

### 报告结构

**Triage 部分（所有样本）：**
1. 样本基础信息 — 文件名、哈希、架构、编译器、加壳、入口点
2. 分类判定 — 恶意/灰色/良性 + 详细判定依据

**Deep Analysis 部分（仅恶意/灰色）：**
3. 黑白定性与家族识别 — 恶意类型 + 家族名（AgentTesla/RedLine/AsyncRAT 等）
4. 行为流程图 — Mermaid 或文本格式，标注函数地址
5. 恶意功能代码分析 — 关键代码片段 + 逐行注释
6. 落地文件与系统痕迹 — ⚠️ 标记路径、注册表项、计划任务
7. 网络通信与 C2 分析 — C2 地址、协议、加密、User-Agent
8. 反分析与持久化 — 反调试、反沙箱、字符串加密、启动方式
9. IOCs — 文件/网络/系统三类 IOC
10. 总结与处置建议 — 风险等级、影响评估、处置建议

## 行为指标系统

### API 类别（9 类）

| 类别 | 权重 | 典型 API |
|------|------|---------|
| process_injection | 12 | CreateRemoteThread, WriteProcessMemory, VirtualAllocEx |
| anti_debug | 10 | IsDebuggerPresent, CheckRemoteDebuggerPresent |
| keyboard_hook | 10 | SetWindowsHookEx, GetAsyncKeyState |
| shellcode_loader | 10 | CallWindowProcA, EnumSystemLocales |
| network | 8 | WSASocket, connect, HttpSendRequest, InternetOpen |
| crypto | 6 | CryptEncrypt, CryptDecrypt, BCryptGenRandom |
| persistence | 6 | RegSetValueEx, CreateService |
| privilege_escalation | 6 | AdjustTokenPrivileges |
| screenshot | 6 | BitBlt, GetDC, GetDesktopWindow |

### 函数评分（0-100）

- **基础分**（上限 60）：函数使用的不重复 API 类别权重之和
- **加分项**（上限 40）：关键路径(+15) / 引用可疑字符串(+10) / 高扇出(+10) / 工具函数(+5)

`behavior_score` 仅作为 Agent 参考信号，**最终判定必须基于代码分析**。

## Sidecar 配置解密

归档分析包含通用的证据驱动 sidecar 框架。初次成员路由只建立有界候选；deferred
post-analysis revisit 会等待同一 container lineage 的 sibling consumer 完成代码分析，再建立
association 和 recipe。`decoded_findings.json` 中带 provenance 的规范化 finding 是配置与 IOC 的
唯一事实来源；`sidecar_analysis.json` 与 `crypto_evidence.json` 只解释候选、尝试和证据。

`--sidecar-mode observe` 是默认值，只记录 recipe 与 `profile_not_evaluated`；`enforce` 仅执行已闭合
证据和预算的 recipe，`off` 可关闭协调。授权有两条路径：consumer-bound crypto evidence 支持的
code-linked association，或由 normalized family finding 选择版本化 family profile；后者仍要由
association、layout 与 material evidence 闭合 recipe。认证只是 profile 执行成功后的结果，不是
family 路径的前置条件。两条路径都必须绑定 consumer/member 身份、同一 lineage、路径或 flow
evidence 和材料 digest。首个 profile 是
`sidecar.scfg-aes-256-gcm.v1`。每个 recipe 只尝试一次，不做字典、猜测或材料目录扫描，提供零暴力、
零枚举保证。

本地 CLI、SaaS 手工分析和 Server 自动分析传播相同 canonical IDs、limits 和 status；IDA 与 Ghidra
共用 engine-neutral crypto schema，映射不一致时产生 `address_mapping_conflict`，不会静默选边。
普通产物包括 `sidecar_analysis.json`、`crypto_evidence.json`、`decoded_findings.json` 及其有界切片、
图、Hunt 和报告投影。`restricted_crypto_material/`、`recovered_configs/` 与
`sidecar_findings.json` 属于受限 key/plaintext 边界，不由 SaaS 列出、读取或打包。

以下示例只使用 synthetic 输入和保留域，不代表真实 IOC：

```powershell
mal-analyze analyze synthetic-sidecar.zip -o output --sidecar-mode observe
# synthetic expected endpoint: https://config.example.invalid/api
```

运维、迁移、预算、blocker、PG/S3 分类与回滚说明见
[`docs/sidecar-config-decryption.md`](docs/sidecar-config-decryption.md)。三 surface 的操作合同分别位于
`skills/mal-analyze/SKILL.md`、`skills/mal-analyze-saas/SKILL.md` 和
`skills/mal-analyze-server/SKILL.md`（源目录自足：`scripts/` 与
`references/` 随目录走，`build_skill_zip.py` 打包产物与源树逐字节一致，
手动复制目录即完成 skill 安装）。实现与验收阶段的脱敏踩坑记录见
[`docs/2026-08-05-sidecar-config-decryption-lessons.md`](docs/2026-08-05-sidecar-config-decryption-lessons.md)。

Server 自动分析（worker）的归档成员预算分配支持加权策略：环境变量
`MAL_WORKER_ARCHIVE_BUDGET_STRATEGY=weighted_v1`（需配合
`MAL_WORKER_EXECUTION_BUDGET_V2=enabled`；缺省 `flat_v1` 保持平摊
语义，本地 CLI 默认无预算不受影响）。加权按成员优先级×大小分配
反编译窗口（critical 大载荷拿大头），策略版本进入分析缓存身份
（见 CHANGELOG「D2 归档成员反编译预算加权」条目与设计文档
`docs/superpowers/specs/2026-09-09-d2-archive-budget-weighting-design.md`）。
[`docs/2026-08-05-sidecar-config-decryption-lessons.md`](docs/2026-08-05-sidecar-config-decryption-lessons.md)。

## 安全性

### 风险与防护

| 风险 | 防护 |
|------|------|
| Prompt Injection | `analysis_plan.json` 含 `security_notice` 标记数据为 UNTRUSTED；`system-prompt` 命令输出防注入指令 |
| 样本意外执行 | `idat64 -A` 只做静态分析；ILSpyCmd 纯 IL 解析不加载 CLR；MSI 使用 7z 静态解压（绝不使用 `msiexec`） |
| 数据泄露 | Docker `network_mode: none` 禁止网络 |
| 文件系统越权 | Docker `read_only: true` + `no-new-privileges` |

所有 v0.3 工具链均为纯静态操作，不涉及反射加载、代码执行、反序列化实例化。

### Docker 部署

```bash
# 构建（含 .NET Runtime + ILSpyCmd + 7-Zip）
docker build -t mal-analyze .

# 智能分析（最严格安全模式）
docker run --rm \
    --network none \
    --read-only \
    --tmpfs /tmp \
    --security-opt no-new-privileges:true \
    -v /opt/idapro-9.0:/ida:ro \
    -v ./samples:/samples:ro \
    -v ./output:/output \
    mal-analyze analyze /samples/malware.exe -o /output/

# 分析 .NET 样本
docker run --rm --network none \
    -v /opt/idapro-9.0:/ida:ro \
    -v ./samples:/samples:ro -v ./output:/output \
    mal-analyze analyze /samples/dotnet.dll -o /output/

# 或使用 docker-compose
docker compose run mal-analyze analyze /samples/malware.exe -o /output/
```

## 异步 worker 服务（M2）

把单次 CLI 包成异步 job 队列服务。共享卷 `JOBS_ROOT`（默认 `/jobs`）下 `queue/running/done/failed` 即状态机。

- 启动 worker（可多实例）：`JOBS_ROOT=/jobs python -m server.worker`
- 启动 cleaner（单实例，回收崩溃 job + TTL 清理）：`JOBS_ROOT=/jobs python -m server.cleaner`
- 投递 job（M3 gateway 也用此入口）：`server.jobproto.enqueue(JOBS_ROOT, sample_path, options, now_ms)`
- 取结果：完成后在 `done/<job_id>/output/`

参数（env）：`WORKER_POLL_INTERVAL=2` `HEARTBEAT_INTERVAL=10` `HEARTBEAT_TIMEOUT=60` `MAX_ATTEMPTS=3` `JOB_TTL=86400` `CLEANER_INTERVAL=30` `SUBPROCESS_GRACE=30`（subprocess 超时 = job.timeout + 此值）。

## Gateway（M3 + Strategy A）

SaaS Agent 经 MCP + HTTP 访问异步分析服务。

- 启动：`pip install .[gateway] && API_KEYS=k1 SIGN_SECRET=s PUBLIC_BASE_URL=http://host:8995 JOBS_ROOT=/jobs uvicorn server.gateway.app:app --port 8995`
- **MCP 工具**（需 `Authorization: Bearer <API_KEYS 之一>`）：
  - `create_analysis` / `get_status` / `get_result` / `cancel_analysis` / `decrypt` — 原有工具
  - `get_queue_status(job_id="")` — 当前 worker 队列与服务端 `auto_analyze` 队列快照；传 `job_id` 返回该任务所在队列与 position
  - `list_artifacts(job_id)` — shell-free 列 `done/<job>/output/` 文件树，返回 `{files:[{path,size,kind,score?}]}`；decompile 项按行为 score 排序
  - `read_artifact(job_id, path, offset=0, limit=0)` — 内联读单文件，路径安全（realpath 约束），分页（默认 64KB 上限）；返回 `{content, encoding, size, truncated, next_offset, security_notice}`
  - `submit_report(job_id, report_md)` — A 模式**唯一完成口**，服务端 linter 校验章节+证据锚定；通过→`{accepted:true,score}`，任务翻转 `reported`；拒绝→`{accepted:false,missing[],hint}`
  - `get_report(job_id)` — 取已提交报告，返回 `{state, report_md?, score?, quality?}`
- **`get_status` long-poll**：新增 `wait_ms` 参数（`>0` 挂至状态变或超时，上限 `GET_STATUS_MAX_WAIT_MS` 默认 25s）
- **`get_result` 增强**：`done` 时额外内联 `analysis_plan` + `next_steps` 自驱 directive；`download_url` 不变（向后兼容）
- **任务状态 `reported`**（终态成功）：`done` 降级为"数据就绪"，**`submit_report` 后才转 `reported`**；`done≠完成`
- **HTTP `GET /stats`**（API-key 鉴权）：可观测端点，返回 `done_total / reported_total / abandoned_at_done / avg_report_score / rejections_by_reason`
- **HTTP `GET /queue?job_id=<id>`**（API-key 鉴权）：队列快照；返回 worker `pending/uploading/queued/running`、analyst `waiting/analyzing`，以及可选 job position。ETA 暂不承诺，`estimate_quality="position_only"`。
- **上传后格式过滤**：PG/S3 路径在样本上传落盘后、S3 入样本区和 worker 入队前执行 `generate_file_info()` 预检；`routing.toolchain=="unknown"` 时 `PUT /upload` 返回 422，job 标记 `failed`，`error_code="UNSUPPORTED_FILE_TYPE"`，不重试。
- **MCP prompt `analyze_sample` + resource `guide://usage`**：注入式工作流指令 + 完整使用指南
- **可选语义参数**：`create_analysis(..., semantic_level="off|context|names-lite|names-full|deobf-static|deobf-llm", semantic_max_functions=N, semantic_llm_budget_tokens=N)`；gateway `mode="deep"` 留空时使用 `deobf-static`，显式 `off` 可关闭，其他 mode 留空仍为 `off`。`names-lite`/`names-full`/`deobf-llm` 只给 analyst 建议，不替代证据，且不会被 deep 自动开启。
- **raw/flat-binary 能力暴露**：`create_analysis` 和 `reanalyze(mode="full"|"decompile")` 支持 `raw=true`, `raw_arch`, `raw_base`, `raw_entry`, `raw_os`, `raw_mode`, `raw_auto=false`；`scripts/submit.py` 同步提供 `--raw*` 参数，方便下游显式声明 shellcode/flat-binary profile。
- **Admin 成本耗时**：管理后台新增 `/admin/metrics`，dashboard 显示总体成本/耗时，任务详情显示单 job 阶段耗时与 LLM 用量；统计包含 worker 总耗时、反编译阶段、分析阶段、LLM token/耗时/成本。
- **Admin 状态与重跑**：概览优先显示最近任务，并通过 `display_status` 给出唯一面向用户的状态；“产物已就绪”仅表示反编译/提取产物可用，只有“全流程成功”表示报告已生成。任务列表与详情可从指定 `source_job_id` 发起“重分析”（复用精确产物）或“全流程重跑”（强制重新反编译并分析）。
- **反编译质量与报告分层**：native 产物包含 `decompile_quality.json`，分别裁决全局函数质量和关键启动根覆盖；`analysis_evidence.md` 保存原始质量、coverage/trace/ledger 与工具诊断，主报告只写读者可理解的结论和局限。
- 流程（shell-free）：`create_analysis` → PUT → `get_status(wait_ms=20000)` → `get_result` → `list_artifacts` → `read_artifact` 逐个读 → `submit_report`
- 安全：单租户 API key；预签名 token 绑 job+op+过期；仅 upload（无 SSRF）；上传 `MAX_UPLOAD_MB` 上限；结果 UNTRUSTED
- 参数（env）：`API_KEYS` `SIGN_SECRET` `PUBLIC_BASE_URL` `MAX_UPLOAD_MB=200` `INCOMING_TIMEOUT=3600` `GET_STATUS_MAX_WAIT_MS=25000` `READ_ARTIFACT_MAX_KB=64` `SUBMIT_MAX_ATTEMPTS=3`

## 部署（M4）

`docker compose` 一键起全套（gateway + worker 池 + cleaner，共享 jobs 卷）：

```bash
cp .env.example .env
# 编辑 .env：SIGN_SECRET=$(openssl rand -hex 32)，API_KEYS 改成自己的
docker compose up -d --scale ghidra-worker=3      # 主力 worker 扩到 3
```

更省事：`./scripts/deploy.sh`（自动生成 .env + 起栈 + 等 healthy + 打印接入信息），`./scripts/e2e_smoke.sh` 跑端到端 smoke。**完整部署/接入/排错见 [`docs/DEPLOY.md`](docs/DEPLOY.md)，项目盘点见 [`docs/PROJECT_STATUS.md`](docs/PROJECT_STATUS.md)。**

- Agent 配 MCP client 指向 `http://<host>:8995/mcp`，带 `Authorization: Bearer <API_KEYS 之一>`
- worker/cleaner 在 internal `backend` 网（无外网出口、可达 PG/MinIO）+ 只读 rootfs + 子进程 seccomp 沙箱；gateway 唯一对外（:8995，默认绑 127.0.0.1）
- 存储后端：PostgreSQL（元数据/队列）+ MinIO/S3（样本/产物/报告）+ Redis（SSE）；样本 sha256 去重缓存
- 健康检查：`docker compose ps`（gateway healthy 即就绪）
- 单次 CLI（气隙）：`docker compose run --rm mal-analyze analyze /samples/x.exe -o /output/`
- **代码/容器分离**：镜像不打 app 代码，`server/`+`mal_analyze/` 运行时 ro 挂载；改 Python 代码 `restart` 即生效、免 rebuild（见 DEPLOY §12）
- **气隙/内网（PG+S3 全栈）**：联网机 `scripts/save-image.sh` 打多镜像离线包（app + pg/minio/mc/redis）→ 气隙机 `scripts/offline-deploy.sh` 一键（load + 全量随机密钥 + 起栈 + smoke，不 build/pull，见 DEPLOY §10）
- **IDA 可选（正版）**：`IDA_HOST_PATH=/path ./scripts/deploy.sh`（或 `offline-deploy.sh`）自动探测 `idat64`，无则 Ghidra-only 不静默；libpython 已 bake 进镜像（见 DEPLOY §11）
- **接入方 Agent skill**：`mal-analyze system-prompt --saas` 或打包 `skills/mal-analyze-saas/`（见 [`docs/SAAS_AGENT_SKILL.md`](docs/SAAS_AGENT_SKILL.md)）

## 架构

```
AI Agent
    │
    ├── mal-analyze analyze <path> [options]
    │       ├── 1. Pre-Analysis（预分析）
    │       │   ├── 文件格式识别（filetype + magic bytes）
    │       │   ├── 编译器/框架检测（pefile + 自定义规则）
    │       │   ├── 加壳检测（节名 + 熵值）
    │       │   └── 输出 file_info.json + 路由决策
    │       │
    │       ├── 2. Router（路由）
    │       │   ├── Native PE/ELF → GhidraToolchain（默认，免费）/ IDAToolchain（--prefer-ida）
    │       │   ├── .NET → DotNetToolchain（ilspycmd 反编译）
    │       │   ├── PyInstaller → PyInstToolchain（pyi-archive-viewer 解包 + 字节码证据 + IDA）
    │       │   └── Archive/MSI → ExtractToolchain（解包 + 递归分析）
    │       │
    │       ├── 3. 后处理 → index.json / file_list.json / manifest.json
    │       └── 4. 结构化 JSON 输出
    │
    ├── Phase 1 Triage → 黑白定性
    └── Phase 2 Deep Analysis → 完整报告
```

## 项目结构

```
mal-analyze/
├── mal_analyze/
│   ├── __init__.py              # 包标记 + 版本号
│   ├── cli.py                   # CLI 入口（argparse, 5 个子命令）
│   ├── config.py                # 路径解析、配置文件管理
│   ├── output.py                # 结构化 JSON/text 输出
│   ├── indicators.py            # 行为指标定义（API 类别、字符串模式、评分）
│   ├── export.py                # idat 调用 + 导出编排
│   ├── postprocess.py           # 后处理：index.json 生成
│   ├── plan_generator.py        # analysis_plan.json 生成
│   ├── pre_analysis/            # 预分析模块
│   │   ├── detector.py          # 文件格式 + 编译器检测
│   │   ├── file_info.py         # file_info.json 生成
│   │   └── entropy.py           # PE 节熵值计算
│   ├── router/
│   │   └── router.py            # 工具链路由决策
│   ├── toolchains/              # 工具链处理器
│   │   ├── base.py              # BaseToolchain + ToolchainResult
│   │   ├── ida_toolchain.py     # Native PE/ELF（IDA）
│   │   ├── dotnet.py            # .NET（ILSpyCmd）
│   │   ├── pyinst.py            # PyInstaller
│   │   ├── inno.py              # Inno Setup 安装包
│   │   └── extract.py           # 压缩包/MSI
│   ├── inno_setup.py            # Inno 6.7+ 纯静态解析/提取器
│   ├── scripts/
│   │   ├── ida_export_for_ai.py # IDA 导出脚本
│   │   └── pyinst_disasm.py     # PyInstaller 字节码反汇编 helper（stdlib-only）
│   ├── extractors/              # 配置提取器
│   └── report_templates/
│       └── default.md           # 报告模板
├── server/                      # 异步执行层 + MCP gateway（FS 与 PG+S3 双存储路径）
│   ├── jobproto.py / jobproto_pg.py    # 队列契约（FS os.rename / PG SELECT…FOR UPDATE）
│   ├── worker.py / worker_pg.py        # 认领 job → subprocess 跑 mal-analyze（PG 版含自动降级 + seccomp）
│   ├── cleaner.py / cleaner_pg.py      # 回收 stale running + TTL
│   ├── storage.py / db.py              # MinIO/S3 客户端 / PG 连接池 + provision_roles
│   ├── sandbox_exec.py / sandbox.py    # 子进程 seccomp（封 inet）+ 凭据剥离
│   ├── sse.py / webhook.py             # Redis SSE 推送 / 报告 webhook
│   ├── migrations/ · minio_policies/   # PG schema + 受限角色 / MinIO scoped 策略
│   └── gateway/                 # FastMCP + starlette（app/tools[_pg]/datapath/tokens/auth/packaging/artifacts/report_contract/stats）
├── skills/
│   ├── mal-analyze/             # CLI Agent Skill（专业分析师）
│   ├── mal-analyze-saas/        # SaaS 接入方 skill 包（本地 Agent + 远程工具链）
│   └── mal-analyze-server/      # Server 接入方 skill 包（全自动分析）
├── scripts/                     # deploy / offline-deploy / save-image / load-image / lib/gen-secrets / e2e_smoke / submit / teardown ...
├── tests/                       # 测试用例（pytest；用例数以当次全量收集实测为准，此处不写死过期数）
├── docs/                        # DEPLOY.md / PROJECT_STATUS.md / SAAS_AGENT_SKILL.md + 设计文档
├── Dockerfile                   # 运行时镜像（Ghidra+JDK17+.NET+ILSpyCmd+libpython3.12(IDA)；不打 app 代码）
├── docker-compose.yml           # 联网部署（PG+S3 全栈，代码 ro 挂载）
├── docker-compose.offline.yml   # 气隙离线部署（PG+S3 多镜像预载，不 build/pull）
├── pyproject.toml
└── README.md
```

## Mach-O、路由与 raw 假设

- Thin Mach-O 按 native 路由；universal/fat Mach-O 会在 `slices/<arch>/` 下逐个分析全部受支持架构。
- `UNSUPPORTED_NATIVE_FORMAT` 表示格式已识别但当前 importer 不支持，不能自动降级为 raw。
- `--raw` 是 explicit loader 假设，可覆盖 recognized、malformed 或 conflict 的格式结果；请在报告中说明该覆盖和其限制。
- 处理失败或 universal 结果时，检查 error code、`format_status` 与 slice coverage；`partial`/`deferred_budget` 不代表样本干净或分析完整。

## 远程发布物边界

远程手工分析以 `auto_analyze=false` 创建并冻结为 `saas_full`；服务端自动分析以
`auto_analyze=true` 创建并冻结为 `server_report`，默认报告档位为 `ops`。读取时不能
切换视图，也不能探测内部产物路径。接受请求 ID 的变更调用必须生成并在同一操作重试中复用
`client_request_id`；状态轮询使用 `after_event_seq`，断线后续传原 `job_id`。服务端报告的
技术追问通过 `ask_analysis` / `get_analysis_answer` 完成。

公开 bundle 携带 `public_evidence.json`，报告中的引用形如
`public_evidence.json#finding:<hex>`，可据此核对；受限内容扫描只产生计数与日志，**不改变发布与否**。

## 开发

```bash
# 安装开发模式
pip install -e .

# 运行测试
python -m pytest tests/ -v
```

两道只读静态检查（默认 report-only，不构建镜像、不改运行行为）：

- `scripts/check_dockerfile_cmd_names.py` — Dockerfile 里 `command -v NAME` 的入口名对账（退出码 0 / 10 / 11）。
- `scripts/check_diag_events_registered.py` — 代码里的 diag 事件名 vs 迁移闭集：**按档名重放全部定义、取最后一次**（两种写法 `event IN (…)` 与 `event = ANY (ARRAY[…])` 都读；解析器唯一实现在 `scripts/diag_closed_set.py`，与 `tests/test_diag_event_closed_set.py` 共用）。退出码 0 / 2 / 3 / 4 / 5，各出口由 `tests/test_check_diag_events_registered.py` 钉住。

## 动态脱壳（`unpack`，模拟执行）

PECompact3 样本可在**不原生执行**的前提下用 CPU 模拟器解释壳的 loader（API 走桩）：

~~~text
mal-analyze unpack <sample> -o <outdir>          # 默认安全预算 20 亿条指令 / 60 s
~~~

- 产物：`unpack_stage1.bin` / `unpack_workspace.bin` / `unpack_strings.txt` + **条件化** `unpack_image.bin`（只有真解出内层映像才写）+ `unpack_report.json` / `run_report.json`；
- 终态如实：解不出内层映像 ⇒ `partial_plaintext` + `IMAGE_NOT_FOUND` + `ITEXT_UNMATERIALIZED`，**不报 full**；
- 完整用法、产物语义、安全预算、**7 条已知限制**与 11 层影响矩阵见 [docs/UNPACK_TOOLCHAIN.md](docs/UNPACK_TOOLCHAIN.md)。

## 许可证

MIT

## 致谢

- 行为指标系统参考自 [WPeGPT](https://github.com/wpeace-hch/WPeGPT) 的三阶段分析流水线
- IDA 导出脚本基于 [ida_export_for_ai.py](https://github.com/) 扩展
