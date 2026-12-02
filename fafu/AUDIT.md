# 安全审计 —— 福建农林大学（经典正方教务；纯同源课表网格 DOM + 12 节固定时间表）

> **宿主策略更新（2026-11-09）**：现行策略对所有适配器一律不自动断网：不拦截网页请求或导航，也不改写页面网络接口。`allowHosts` 用于请求目标声明、桥注入和宿主图片下载。

审计对象：`jw-adapters/fafu/` 下的 `extract.js`（470 行）/ `parse.js`（892 行）/ `manifest.json`，移植自上游 `shiguang_warehouse` 的 `resources/FAFU/FAFU.js`（273 行，`FAFU_01`；快照 `30a1a15`，2026-12-01；脚本提交 `264f154`，2026-09-02；MIT，作者 `Haooz`）。上游同目录 `adapters.yaml` 的 `import_url` 为 `http://jwgl.fafu.edu.cn/`，原样作为 `manifest.json` 的 `loginUrl` 与 `scheduleUrlHint`，主调度确定 `allowHosts` 为 `[]`。

审计方式：逐行核对上游脚本与移植件；`check.js` 自检（8 对手推期望 fixture 用 Rhino 1.8.0 实跑、载荷校验、ES5 与控制字节扫描、`allowHosts` 检查）；`extract.js` 用 Playwright 在系统 Edge 内核实跑 12 个场景（`.test/port-batch41/fafu/smoke.py`，全部请求拦截在内存假站，不联网），并把输出交给 Rhino 实跑 `parse.js`；临时目录变异测试 5 处。扫描结果：

- 绝对 URL：仅 `extract.js`、`parse.js` 头部注释写有上游仓库链接（非请求目标）。`extract.js` 不发任何网络请求；代码里写死的教务主机名 `jwgl.fafu.edu.cn` 仅用于判断当前页面主机。
- 网络调用：`extract.js` 与 `parse.js` 均无任何网络请求（纯 DOM 提取 + 纯转换）。
- 凭据、本地存储、动态执行、信标、WebSocket、`new Image`：全部无命中。`check.js` 提示 `extract.js` 出现 `password` 字样来自 `hasVisibleLoginInLiveDoc()`（L98）的选择器 `input[type="password"]`，仅用于判断当前页面或可见同源框架是不是登录页，不读取、不存储、不发送输入框的值。
- 隐藏元素与 PII 隔离：`walkCellLines()`（L336）逐节点过滤 `hidden`、`aria-hidden="true"`、内联/计算样式为 `display:none`/`visibility:hidden` 的节点，不读学号、姓名等个人信息；`readTermHint()`（L240）仅读 `#xnd`/`#xqd` 选中项线索。
- 上游宿主桥调用（`showAlert`、`showToast`、`savePresetTimeSlots`、`saveImportedCourses`、`notifyTaskCompletion`）：移植件不调用任何桥。

## 1. 与模板 `xyafu` / `ahzyygz` 的主要差异

1. **纯 DOM 零网络提取**：`xyafu` 与 `ahzyygz` 属青果教务 v2，需在未命中同源 `#mytable` 时 GET `xkjg.wdkb.jsp` 与 `wsxk.xskcb10319.jsp`；`fafu` 属经典正方网格课表，全程零网络请求，只读当前页及可见同源 `iframe`/`frame` 内正文同时含 `上午`、`第1节`、`/星期[一二三四五六日]/` 的最内层可见 `table`（`locateGridTable()` L174）。
2. **几何列匹配与逻辑列回落**：`xyafu`/`ahzyygz` 按 `tr.cells` 末尾 7 格取值；`fafu` 照本校上游由 `buildColumnInfo()`（L288）与 `dayFromRect()`（L324）基于表头 `getBoundingClientRect()` 匹配 `dayByRect`，同时在 `parseGridCells()`（L387）维护 `rowspan`/`colspan` 占位矩阵输出 `colIndex`（`1..7`），在单元宽度为 0 时提供逻辑列回落。
3. **空行切块与 3/4 行兼容**：`xyafu`/`ahzyygz` 拆 `div` 或 `rawLines`；`fafu` 由 `cellLines()`（L358）按 `<br>` 切出保留空行的文本列表，在 `parse.js` 由 `splitBlocks()`（L463）按空行切块，过滤 `上午`/`下午`/`晚上`/`第X节` 等纯表头标签块（`isHeaderLabelBlock()` L481），兼容标准 4 行块（保留第 4 行合法地点并对多余备注行提醒）与缺地点 3 行块（置 `null` 并提醒）。
4. **经典正方信息行与 `|2节/周`**：`parseInfoLine()`（L409）支持 `星期?/周([一二三四五六日天])`（缺失用 `dayByRect`/`colIndex`）、`第(\d+(?:,\d+|\s*-\s*\d+)*)节` 非连续拆段（`parseSectionExpression()` L382）及 `rowSectionStart..rowSectionStart+rowSpan-1` 兜底，支持 `{第1-17周|2节/周}` 剥除 `|N节/周`（`weeksOf()` L227）。
5. **12 节固定表与开学日**：`parse.js` 逐节照抄 `FAFU/FAFU.js`（L230-243）12 节固定时间表；`#xnd`/`#xqd` 对应第 1 学期 `xq=1`（`xn-09-01` 周一）与第 2 学期 `xq=2`（`(xn+1)-02-20` 周一），无学期线索时按 `now` 所在周周一推算（`estimateStart()` L188）。

## 2. 请求清单（与代码逐条对应）

| 谁 | 方法 | 地址 | 干什么 | 超时与失败处理 |
|---|---|---|---|---|
| 无 | — | — | `extract.js` 与 `parse.js` 均为纯 DOM / 纯内存执行，不发起任何 `fetch` / `XMLHttpRequest` / 导航请求 | — |

**`allowHosts` 与 `scheduleUrlHint`**：所有数据均来自用户已打开的 `jwgl.fafu.edu.cn` 页面同源 DOM，不额外请求外部或其它主机，故 `allowHosts` 为 `[]`；`loginUrl` 与 `scheduleUrlHint` 均为 `"http://jwgl.fafu.edu.cn/"`。

**零请求保护**（`extract.js` L451-456）：检查协议为 `http:`/`https:` 且主机名等于 `jwgl.fafu.edu.cn`（`onJwHost` L124），`pathname` 不含登录路径（`isLoginPath` L49，不误判 `default2.aspx`/`xs_main.aspx`，不扫 `search`，放行 `?loginFrom=portal`），且当前页及可见同源 `iframe`/`frame` 内无可见密码框或登录表单（`hasVisibleLoginInLiveDoc` L98，过滤隐藏弹窗）；不满足时直接抛出大白话提示。

## 3. 读了什么与交出什么（逐字段白名单）

`extract.js`（L465-469）交出的对象仅包含以下三个顶层键：

| 键 | 白名单字段 | 用途 |
|---|---|---|
| `now` | `yyyy-MM-dd` 本地日期串 | 无 `#xnd`/`#xqd` 线索时推算开学日 |
| `term` | `{ xn, xq, name, source }` 或 `null` | 确定学年学期、学期名称与来源提醒 |
| `cells` | `[{ rowSectionStart, rowSpan, dayByRect, colIndex, lines }]` | 星期列、节次兜底及按空行切块的逐行文本（每行 ≤200 字） |

**不带出**：学号、姓名、身份证号、手机号、页面隐藏文本节点、单元格事件属性（`onclick`/`title` 等）。

## 4. 移植改动清单（对应 `extract.js` / `parse.js` 文件头）

| # | 文件 | 改动 | 理由 |
|---|---|---|---|
| E1 | extract | 只取数交 `parse.js` | CI 仅能执行 `parse.js`，`extract.js` 只交原始行、几何列、逻辑列与学期线索 |
| E2 | extract | 入口守卫（零请求） | 校验主机 `jwgl.fafu.edu.cn`、`pathname` 登录路径与可见密码框/表单，放行已登录 `default2.aspx`、`?loginFrom=portal` 与隐藏改密弹窗 |
| E3 | extract | 隐匿节点过滤与 PII 隔离 | 走 DOM 树跳过隐藏节点并限长 200 字，避免带出隐藏学号/姓名 |
| E4 | extract | 宽度为 0 时逻辑列回落 | `width > 0` 用 `getBoundingClientRect()` 匹配 `dayByRect`，否则用 `rowspan`/`colspan` 占位矩阵给出 `colIndex` |
| E5 | extract | 删除上游宿主桥调用 | 由空课宿主统一接管课程、学期与节次时间持久化 |
| P1 | parse | 块切分与 3/4 行兼容 | 空行切块并过滤纯表头/节次标签块；兼容 4 行块（含多余备注提醒）与缺地点 3 行块（`null` 并提醒） |
| P2 | parse | 信息行与非连续节次解析 | 支持 `星期?/周X`（缺失用 `dayByRect`/`colIndex`）、`第1,2,4节` 拆段与 `rowSectionStart+rowSpan` 兜底，无节次且无 `rowSectionStart` 跳过提醒 |
| P3 | parse | 周次全写法解析 | 支持 `{第1-17周|2节/周}`、全套单双前后缀粘合、全角空格逗号、`共 N 周` 仅剥备注、混入节次摘除、序号/备注括号、逆序、单双同写与超 30 周丢弃 |
| P4 | parse | 占位词清洗与合并 | `未知`/`待定`/`暂无`/`无` 等转 `null` 并提醒，数字教室 `1-101` 保留；同名同师同地同星期合并周次与连续节次，不同教师分开 |
| P5 | parse | 12 节固定表与 H3 补齐 | 逐节照抄上游 12 节表，超 12 节按 H3 顺推并截停越过 `23:59` 的节次 |
| P6 | parse | 开学日推算与提醒收口 | 按学期锚点或 `now` 推算开学日并必出提醒；总周数默认 20 最高抬至 30；动态原文过 `shortName`（≤20 字），超 20 条准确汇总剩余条数 |

## 5. 移植手册 §5 八条逐条结论

| # | 检查项 | 结论 |
|---|---|---|
| 1 | 不碰凭据 | 通过。不读密码框值、`localStorage`、`sessionStorage` 或 `Cookie`；仅检测可见密码框是否存在。 |
| 2 | 不外发 | 通过。零网络请求；无信标、WebSocket、`new Image`。 |
| 3 | 请求域可控 | 通过。不发起任何网络请求，`allowHosts` 为 `[]`，仅在 `jwgl.fafu.edu.cn` 页面执行。 |
| 4 | 只读课表 | 通过。仅读课表网格与 `#xnd`/`#xqd` 下拉框，不读成绩、学籍、缴费。 |
| 5 | 不埋点 | 通过。无统计、上报、遥测代码。 |
| 6 | 不 eval 远程代码 | 通过。无 `eval`、`new Function`。 |
| 7 | 不写页面 | 通过。不修改页面 DOM、表单或属性，不触发表单提交。 |
| 8 | 不依赖秘密 | 通过。无硬编码学号、口令、密钥。 |

## 6. 变异测试记录

在临时目录 `C:/Users/23703/AppData/Local/Temp/fafu-port41/` 副本对 `parse.js` 逐项注入 5 处故障，跑 `check.js` 全部变红（`RESULT: FAIL`），测试后已清理删除临时目录：

| 编号 | 改坏的位置 | 变红的 fixture |
|---|---|---|
| m1 | 禁用 3 行块兼容（`block.length < 3` 改为 `< 4`） | `three-line-and-noncontig` DIFF |
| m2 | 去掉 `|2节/周` 剥离规则 | `weeks-forms` DIFF |
| m3 | `cleanField` 不再过滤占位词 | `placeholders-messy`、`long-warnings`、`overflow` DIFF |
| m4 | 溢出计数漏算第 20 条（`warnings.length - MAX_WARNINGS`） | `overflow` DIFF |
| m5 | 去掉 H3 顺推 `23:59` 越界截停判断 | `h3-extend`、`overflow` DIFF |

## 7. 冒烟记录

运行 `$env:NC_PW_CHANNEL='msedge'; python -I -X utf8 D:/NullClass/.test/port-batch41/fafu/smoke.py all`，**12/12 OK**：
- 同源框架与几何列：`iframe-grid-rect`（同源 `iframe`、`getBoundingClientRect` 匹配 `dayByRect`、空行分块与隐匿 PII 过滤，零请求）
- 已登录放行、学期切换与回落：`https-default2-postlogin`（`https`、`default2.aspx` 登录后放行、`#xqd` 切换第 2 学期 `source: 'page'`、`2027-02-15` 开学日、3 行缺地点与 `第1,2,4节` 拆段）、`no-selected-first`（无 `selected` 属性且含空占位首项时触发 `source: 'first'` 与「按列表第一项」提醒）、`zero-width-colindex`（宽度为 0 时 `dayByRect=0` 回落到 `colIndex=3`）
- 隐藏密码框与查询串放行：`hidden-pwd-portal`（`?loginFrom=portal` 与隐藏改密弹窗/隐藏假表放行）
- 登录与越界零请求拦截：`default2-login-visible-pwd`、`visible-pwd-in-iframe`、`login-path`、 `other-host-sso`、`other-host-external`（全部零请求直接报错）
- 无表与空表：`no-table`（`没有找到课表`）、`empty-schedule`（`在教务系统里还没有课`）

## 8. 已知风险与未验证项

- **无本校真实账号与真实页面样本**：当前 8 对 fixture 与冒烟页面均依据上游脚本推演合成，真实正方页面若出现非标准合并单元格、不同学期下拉框 ID 或未预见的登录提示形式，可能导致少课或无法识别学期线索。
- **开学日固定推算**：上游未提供校历接口，开学日均按第 1 学期 9 月 1 日所在周周一、第 2 学期 2 月 20 日所在周周一或当前日期所在周周一推算，若与学校实际校历不一致需学生在「学期管理」核对修改。
- **单行 200 字截断**：单元格单行文本超过 200 字会被截断。

## 9. 签名

0x7E7-2023（批次四十一移植，2026-12-02）
