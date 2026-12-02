# 安全审计 —— 景德镇艺术职业大学（树维 `#manualArrangeCourseTable` 纯 DOM 提取 + 双楼栋 10 节表）

> **宿主策略更新（2026-11-09）**：现行策略对所有适配器一律不自动断网：不拦截网页请求或导航，也不改写页面网络接口。`allowHosts` 用于请求目标声明、桥注入和宿主图片下载。

审计对象：`jw-adapters/jdzvua/` 下的 `extract.js`（240 行）/ `parse.js`（876 行）/ `manifest.json`（59 行），移植自上游 `shiguang_warehouse` 的 `resources/JDZVUA/jdzvua.js`（186 行；快照 `30a1a15`，2026-12-01；脚本提交 `cd38011`，2026-10-13；MIT，作者 `Haooz`）。上游同目录 `resources/JDZVUA/adapters.yaml` 的 `import_url` 为 `https://jwc.jdzvua.edu.cn/`，原样作为 `manifest.json` 的 `loginUrl` 与 `scheduleUrlHint`；`allowHosts` 为 `[]`。

审计方式：逐行核对上游脚本、`adapters.yaml` 与移植件；`check.js` 自检（8 对人工手推期望 fixture 用 Rhino 1.8.0 实跑、载荷校验、ES5 与控制字节扫描、`allowHosts` 检查）；`extract.js` 用 Playwright 在系统 Edge 内核实跑 13 个场景（`.test/port-batch41/jdzvua/smoke.py`，全部请求拦截在内存假站，不联网），并把输出交给 Rhino 实跑 `parse.js`；临时目录变异测试 4 处。扫描结果：

- 绝对 URL：仅 `extract.js`（L6）、`parse.js`（L5）头部注释写有上游仓库地址（非请求目标）。代码里写死的教务主机名 `JW_HOST = 'jwc.jdzvua.edu.cn'`（`extract.js` L24）仅用于 `onJwHost()`（L114）判断当前页面主机（同时允许 `http:` 与 `https:`）。
- 网络调用：**零网络请求**。`extract.js` 仅做当前文档与可见同源 `iframe`/`frame` 的纯 DOM 只读提取；`parse.js` 为纯函数转换，无任何网络或 DOM 调用。
- 凭据、本地存储、动态执行、信标、WebSocket、`new Image`：全部无命中。`check.js` 提示 `extract.js` 出现 `password` 字样来自 `hasVisibleLoginInLiveDoc()`（L92）的选择器 `input[type="password"]`，仅用于判断当前页面及可见同源子框架是否处于登录页，不读取、不存储、不发送输入框的值。
- 隐私隔离：不读取页面上的学生姓名、学号、身份证号、手机号与隐藏节点文本；`readTermNameFromDoc()`（`extract.js` L166）仅通过 `TERM_PATTERN`（L155）截取 `20XX-20XX` 学年学期字符串。
- 上游宿主桥调用（`showAlert`、`saveImportedCourses`、`savePresetTimeSlots`、`showToast`、`notifyTaskCompletion`）：移植件不调用任何桥。

## 1. 与模板 `xyafu` 的主要差异

1. **零网络请求纯 DOM 提取**：`xyafu` 会按需请求 `xkjg.wdkb.jsp` 与 `wsxk.xskcb10319.jsp` 并处理 GBK/UTF-8 互退与学号 `xh`；`jdzvua` 依本校上游 `JDZVUA/jdzvua.js` 为纯树维 DOM 提取，不发任何 `fetch`/XHR 请求，`allowHosts` 为 `[]`，入口允许 `http:` 与 `https:` 的 `jwc.jdzvua.edu.cn`。
2. **表格定位与提取结构**：`xyafu` 采集 `#mytable` 单元格内 `padding-bottom` 块与 `rawLines`；`jdzvua` 递归查找主文档及同源 `iframe`/`frame` 内可见的 `#manualArrangeCourseTable`（`findCourseTableContext()` L131），采集可见 `td[id^="TD"]` 的 `{ id, rowspan, title }`（`collectCells()` L193）。
3. **学期读取与开学日推算**：`xyafu` 必选 `#xnxq` 并按学期序号 `0`/`1` 锚定 `09-01`/`02-20` 周一；`jdzvua` 上游无独立学期接口，仅可选从可见下拉框或标题白名单匹配 `20XX-20XX` 学年学期（L155-191），`firstDay` 统一按 `today`（当前日期）所在周周一推算并提醒（`parse.js` L186）。
4. **分号交替对、地点归一与双楼栋作息组**：`jdzvua` 在 `parse.js` 解码 `TD{n}_` 坐标，按分号切分 `课程名(编码) (教师)` 与 `(周次,地点)` 交替对，对 `(景艺` / `(景艺))` 做括号归一（`normalizeRoom()` L350），按楼栋命中统计（`countA > countB` 选 08:20 起 A 组，否则选 08:00 起 B 组）决定 `periodTimes`，混入另一组楼栋时明确给出 10~20 分钟差时提醒（L754-776）。

## 2. 请求清单（与代码逐条对应）

| 谁 | 方法 | 地址 | 干什么 | 超时与失败处理 |
|---|---|---|---|---|
| `extract.js` | **无请求** | — | 仅只读遍历当前 `window.document` 与可见同源 `iframe`/`frame` 的 DOM，跳过跨域 `contentDocument` 访问异常 | 不涉及网络超时；无课表设 `hasTable=false` 由 `parse.js` 给出提示 |

**`allowHosts` 与 `scheduleUrlHint`**：`loginUrl` 与 `scheduleUrlHint` 均为 `https://jwc.jdzvua.edu.cn/`，脚本不向其它域发请求，因此 `allowHosts: []`。

**零请求保护**（`extract.js` L214-219）：
- 协议非 `http:`/`https:` 或主机非 `jwc.jdzvua.edu.cn`（`onJwHost()` L114，拒绝 `sso.jdzvua.edu.cn`、`portal.jdzvua.edu.cn` 及外校）；
- 或 `window.location.pathname` 与 SPA `hash`（`#/...` 去 `?` 后）含登录路径片段（`isLoginPath()` L42，不扫 query，放行 `?loginFrom=portal`）；
- 或当前页及可见同源 `iframe`/`frame` 内存在可见密码框或登录表单（`hasVisibleLoginInLiveDoc()` L89，使用 `getClientRects()` 与 `getComputedStyle()` 跳过隐藏改密弹窗）：
以上情况直接抛出大白话报错。

## 3. 读了什么与交出什么（逐字段白名单）

`extract.js`（L234-239）交出的对象仅包含以下四个顶层键：

| 键 | 白名单字段 | 用途 |
|---|---|---|
| `termName` | 字符串（仅匹配 `20XX-20XX` 学年学期格式，≤40 字，读不到为空串 `""`） | 填充学期名与切学期提示 |
| `today` | `'YYYY-MM-DD'`（本地日期） | 推算当前周周一 `firstDay` |
| `hasTable` | 布尔值（是否找到可见 `#manualArrangeCourseTable`） | 区分未进入课表页与空课表 |
| `cells` | `[{ id, rowspan, title }]`（可见 `td[id^="TD"]`，`rowspan` 为正整数，`title` ≤4000 字） | 解码星期/节次与课程分号对 |

**不带出**：学生姓名、学号、身份证号、手机号、页眉/页脚文本、`td` 内显示文字（仅取 `title`）、隐藏元素（`display:none` / `visibility:hidden` / `hidden` / `aria-hidden="true"`）及 `<script>` 内容。`smoke.py` 对 `SECRETS` 在请求和输出中逐一断言零泄漏。

## 4. 上游删改清单与移植改动（对应 `extract.js` / `parse.js` 文件头）

| # | 文件 | 改动 | 理由 |
|---|---|---|---|
| E1 | extract | 入口零请求守卫与隐藏登录过滤 | 限制 `jwc.jdzvua.edu.cn`（允许 `http`/`https`）；仅查 `pathname` 与 `#/` hash 登录路径放行 `?loginFrom=portal`，递归检测可见密码框并过滤隐藏改密弹窗 |
| E2 | extract | 纯 DOM 提取交 `parse.js` | CI 仅能运行 `parse.js`，将坐标解码、分号对解析、周次、地点归一、楼栋作息选组与合并全部移入 `parse.js` |
| E3 | extract | 增加学期名白名单读取与隐藏格子过滤 | 仅截取 `20XX-20XX` 学年学期串，过滤祖先隐藏的 `td` 与无 `title` 空格，跳过跨域/空 `frame` |
| E4 | extract | 删除弹窗与全部上游桥调用 | 去掉 `showAlert`/`saveImportedCourses`/`savePresetTimeSlots` 等桥调用，由空课宿主接管 |
| P1 | parse | 放宽 `>10` 节限制并保留安全上限 | 上游 `endSection > 10` 直接丢课；改由 `MAX_SAFE_PERIOD = 50` 过滤异常坐标，超过 10 节按 H3 补齐并提醒 |
| P2 | parse | 分号对容错与占位词清洗 | 兼容半角/全角分号与括号；孤立元信息块与缺少配对/逗号块跳过并计数提醒；`cleanField` 将 `未知`/`待定`/`暂无`/`无`/`未指定` 等转 `null` 并汇总提醒 |
| P3 | parse | 完整周次解析、`(景艺` 归一与合并 | 支持空格/逗号多段、单双前缀/后缀/裸前置粘合、`共 N 周` 剥离、序号/备注括号、逆序与超 30 周丢弃；按最后一个逗号拆分周次与地点并保留外层平衡括号内的 `(景艺)`；同课同师同地同星期合并、不同教师分开 |
| P4 | parse | 逐节照抄双楼栋 10 节表与差时提醒 | `countA > countB` 选 08:20 起 A 组，否则选 08:00 起 B 组；同时存在另一组课程时出一条提醒说明相差 10~20 分钟；第 11~13 节按 H3 顺推、第 14 节越 `23:59` 截停 |
| P5 | parse | 推算 `firstDay`/总周数与提醒收口 | `firstDay` 按 `today` 周一推算，总周数默认 20 更晚抬高至最多 30；动态原文过 `shortName`（≤20 字），单条 ≤200 字，超 20 条第 20 条替换为 `total - 19` |

## 5. 节次表逐节对照、提醒限长与开学日推算

`parse.js`（L43-80）逐节照抄 `JDZVUA/jdzvua.js`（L9-41）：

| 节次 | A 组（08:20 起，10 栋楼） | B 组（08:00 起，13 栋楼/默认） | 上游一致性 |
|---|---|---|---|
| 第 1 节 | 08:20 - 09:05 | 08:00 - 08:45 | 完全一致 |
| 第 2 节 | 09:15 - 10:00 | 08:55 - 09:40 | 完全一致 |
| 第 3 节 | 10:35 - 11:20 | 10:25 - 11:10 | 完全一致 |
| 第 4 节 | 11:30 - 12:15 | 11:20 - 12:05 | 完全一致 |
| 第 5 节 | 14:20 - 15:05 | 14:00 - 14:45 | 完全一致 |
| 第 6 节 | 15:15 - 16:00 | 14:55 - 15:40 | 完全一致 |
| 第 7 节 | 16:35 - 17:20 | 16:25 - 17:10 | 完全一致 |
| 第 8 节 | 17:30 - 18:15 | 17:20 - 18:05 | 完全一致 |
| 第 9 节 | 19:20 - 20:05 | 19:20 - 20:05 | 完全一致 |
| 第 10 节 | 20:15 - 21:00 | 20:15 - 21:00 | 完全一致 |

- **超 10 节 H3 补齐**：两组第 10 节均于 `21:00` 下课，内置 `DEFAULT_PERIOD_TIMES`（L83-96）第 11 节 `20:20 < 21:00` 接不上，故从第 11 节起按课间 5 分钟、每节 45 分钟顺推：第 11 节 `21:05-21:50`、第 12 节 `21:55-22:40`、第 13 节 `22:45-23:30`；第 14 节 `23:35-24:20` 越过 `23:59` 即停止并生成提醒（`h3-extend`）。
- **提醒限长**：课名、学期名、异常编号/坐标、孤立说明、备注原文在拼接进 `warn()` 前全部过 `shortName()`（`NAME_TEXT_LIMIT = 20`），`warn()` 再做 `MAX_WARNING_TEXT = 200` 兜底；总条数超过 `MAX_WARNINGS = 20` 时保留前 19 条，第 20 条替换为「另有 N 条核对提示超出上限未显示，请以教务系统为准核对」（`N = warnings.length - 19`）。
- **开学日推算**：上游不提供开学日，`estimateStart()`（L186）按 `today`（当前日期）所在周周一推算并固定输出提醒。

## 6. 移植手册 §5 八条逐条结论

| # | 检查项 | 结论 |
|---|---|---|
| 1 | 不碰凭据 | 通过。不读密码框值、`localStorage` 或 `Cookie`；`hasVisibleLoginInLiveDoc()`（L89）仅判断是否存在可见登录输入框/表单。 |
| 2 | 不外发 | 通过。零网络请求；`parse.js` 为纯函数；无信标、WebSocket、`new Image`。 |
| 3 | 请求域可控 | 通过。不发起任何网络请求，`allowHosts: []`；非 `jwc.jdzvua.edu.cn` 页面零操作直接报错。 |
| 4 | 只读课表 | 通过。仅只读访问可见 `#manualArrangeCourseTable` 内 `td[id^="TD"]` 的 `id`/`rowspan`/`title` 与学年学期白名单文本；不读取学生姓名、学号、成绩或缴费信息。 |
| 5 | 不埋点 | 通过。无统计、上报、遥测代码。 |
| 6 | 不 eval 远程代码 | 通过。无 `eval`、`new Function`。 |
| 7 | 不写页面 | 通过。不修改页面 DOM、表单或属性。 |
| 8 | 不依赖秘密 | 通过。无硬编码学号、口令、密钥。 |

## 7. fixtures 清单（8 对，全部人工手推期望）

| fixture | 覆盖场景 |
|---|---|
| `basic-group-b` | B 组多数楼栋（08:00 起 10 节表）、`(景艺` 补全与 `(景艺))` 去冗余括号、未匹配场地、当前日期周一推算 `2026-09-07` |
| `group-a-mixed` | A 组多数楼栋（08:20 起 10 节表）、混入 B 组课程（`形体训练`）10~20 分钟差时提醒、缺学期名回退 |
| `weeks-forms` | 空格/逗号多段、`单1-7周(双) 8-14周`、`(单)1-7周,9-12周`、`共10周`、混入 `第3-4节`、序号/备注括号、逆序区间、超 30 周丢弃与总周数抬高到 22 |
| `h3-extend` | `rowspan=5` 从第 10 节跨到第 14 节：按 H3 顺推第 11 至 13 节、第 14 节越过 `23:59` 截停提醒、周次超 30 截顶到 30 |
| `placeholders-messy` | 非法 ID（`BAD_0`）、越界坐标（`TD70_0`）、孤立括号块、缺少配对、缺逗号、坏周次、全超周、`未知教师`/`暂无教室`/`待定`/`无`/`未指定地点` 转 `null`、数字教室 `1-101` 保留 |
| `long-warnings` | 超长学期名（截 40 字、提示内截 20 字）、长课名、长错误编号、长孤立说明、长周次备注全部经 `shortName` 截到 20 字且单条 ≤200 字 |
| `overflow` | 触发 21 条提醒，前 19 条正常展示、第 20 条替换为「另有 2 条核对提示超出上限未显示，请以教务系统为准核对」 |
| `dedupe` | 同名同师同地同星期跨格合并（1-2 节与 3-4 节合并为 1-4 节）及多周合并、不同教师（张老师 vs 李老师）分开保留、无编码括号整串作课名 |

## 8. 变异测试记录

在临时目录 `C:/Users/23703/AppData/Local/Temp/jdzvua-port41/jdzvua/` 副本对 `parse.js` 逐项注入 4 处故障，跑 `check.js` 全部变红（exit=1），测试后已清理删除临时目录：

| 编号 | 改坏的位置 | 变红的 fixture |
|---|---|---|
| m1 | A 组第 1 节开始时间由 `08:20` 改为 `08:00` | `group-a-mixed` DIFF、`h3-extend` DIFF（`RESULT: FAIL (2)`） |
| m2 | 禁用 `normalizeRoom` 末尾 `(景艺` 补全右括号 | `basic-group-b` DIFF（`RESULT: FAIL (1)`） |
| m3 | 去掉 `cleanField` 中 `PLACEHOLDER_RE` 占位词过滤 | `placeholders-messy` DIFF（`RESULT: FAIL (1)`） |
| m4 | 溢出计数改为 `warnings.length - MAX_WARNINGS`（漏算第 20 条） | `overflow` DIFF（`RESULT: FAIL (1)`） |

## 9. 冒烟记录

运行 `$env:NC_PW_CHANNEL='msedge'; python -I -X utf8 D:/NullClass/.test/port-batch41/jdzvua/smoke.py all`，**13/13 OK**：
- 主文档与嵌套框架取数：`main-doc-group-b`（隐藏 `td` 跳过 + `(景艺` 归一 + B 组 08:00 表 + 隐私零泄漏）、`nested-iframe-group-a`（跨域 + `about:blank` + 两层嵌套 `iframe` + A 组 08:20 表与混合差时提醒）、`frameset-frame`（`<frameset><frame>` 嵌套）、`http-allowed`（`http:` 协议放行）
- 隐藏密码框放行：`hidden-password-portal`（`?loginFrom=portal` + `display:none` / `visibility:hidden` 密码框放行）
- 无表与空表拦截：`no-table`、`empty-schedule`
- 零请求与越界守卫：`other-host`、`sso-host`、`login-path`、`hash-login`（`#/login?from=home`）、`visible-password`、`iframe-visible-password`

## 10. 已知风险与未验证项

- **无本校真实账号与真实页面样本**：全部 8 对 fixture 与 13 个冒烟场景均依据上游 `JDZVUA/jdzvua.js` 合成，若真实树维页面更改 `#manualArrangeCourseTable`、`td[id^="TD"]` 或 `title` 的分号格式，可能触发无法识别或需要反馈适配。
- **混楼栋差时与开学日需学生核对**：空课每个学期只支持一套 `periodTimes`，当课表同时包含 08:20 起与 08:00 起两套楼栋课程时，少数楼栋课程存在 10~20 分钟时间差（已在提醒中标明）；`firstDay` 由当前日期推算，需用户在「学期管理」核对。

## 11. 签名

0x7E7-2023（批次四十一移植，2026-12-02）
