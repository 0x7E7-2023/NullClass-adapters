# 安全审计 —— 华中科技大学（hust，HUB 系统 REST GET `/LsController/findNameCourse`）

审计对象：`jw-adapters/hust/` 下的 `manifest.json`（58 行）、`extract.js`（253 行）、`parse.js`（584 行）与 `fixtures/`（8 对合成用例）。
上游：`shiguang_warehouse` 的 `HUST/hust.js`（187 行，MIT，作者及 `adapters.yaml` 维护者 `Lucas04-nhr`，脚本提交 `1fe584c` 2026-08-23，快照 `30a1a15` 2026-12-01）。快照未作任何修改（只读），未在快照目录运行任何程序。

审计方式：逐行对照上游脚本与移植件，跑 `check.js` 静态检查与 Rhino 1.8.0 实跑 8 对手推 fixtures、在临时目录执行 5 处变异测试并清理，再用 Playwright（Edge）假教务站实跑 `extract.js` + Rhino `parse.js`（21 个场景）。

## 0. 平台与模板

- 上游为华中科技大学 HUB 系统同源 REST GET `/LsController/findNameCourse?kcbxqh=<termCode>`。
- `extract.js` 入口守卫（可见密码框及可见同源 iframe 递归检查、不扫 query 放行 `?loginFrom=portal`）、8 秒 `AbortController` 超时、`redirect: 'manual'` 拦截与白名单结构参照模板 `jw-adapters/dlnu/` 与 `jw-adapters/hrbeu/`。
- `parse.js` 同课同师同地同星期按周合并节次、不同教师不合并、占位词过滤转 `null`、H3 节次顺推、20 字截断与满 20 条提醒收口参照 `jw-adapters/dlnu/` 与 `jw-adapters/hrbeu/`。

## 1. 请求域与请求清单（与代码逐条对应）

`extract.js` 在发起任何请求前先执行 `checkEntryGuard()`（第 108–119 行）：
- 强制 `location.hostname.toLowerCase() === 'mhub.hust.edu.cn'`、空端口（`location.port === ''`）、`location.protocol` 为 `http:` 或 `https:`；不满足则零请求抛错。
- 调用 `isLoginRoute(loc.pathname, loc.hash)`（第 91–106 行，仅查 `pathname` 与去 `?` 后的 SPA `hash`，命中 `/login`、`/authserver`、`/cas`、`/pass` 或 `#login`/`#/login` 路由时拦截，不扫 query，放行 `?loginFrom=portal`）与 `hasVisiblePassword(window.document, window, 0)`（第 68–89 行，结合 `isNodeVisible()` 第 39–66 行过滤 `hidden`/`aria-hidden="true"`/`display:none`/`visibility:hidden`/`opacity:0` 与 0 宽高子框架，并递归检查可见同源 `iframe`/`frame` 内的可见密码框）；命中则零请求抛错。

`allowHosts` 为 `[]`。全文件仅 1 处 `fetch()` 调用（`fetchCourses()` 第 163–237 行）：

| 谁 | 方法 | 地址与参数 | 干什么 | 取不到或失败时 |
|---|---|---|---|---|
| `extract.js` | `GET` | `/LsController/findNameCourse?kcbxqh=<termCode>`（`credentials: 'include'`，`redirect: 'manual'`，头 `Accept: application/json, text/plain, */*`，8 秒 `AbortController` 超时） | 读取 `getDefaultTerm()`（第 121–131 行）自动计算的当前学期全部课程 `payload.data`（`academicYear = month === 0 ? year - 1 : year`，`semester = month in [1..6] ? 2 : 1`） | `opaqueredirect`/空响应/`<` 开头 HTML/`code` 401/403 报登录失效；非 2xx 或其他 `code != '200'` 报「教务系统返回错误（代码 N）」；非法结构或空列表（`[]` 由 `parse.js` 拦截）报大白话错 |

`parse.js` 为纯函数，在 Rhino 1.8.0 中执行，不发起网络请求，不碰 `window`/`document`/存储/桥。

## 2. 读了什么、交出去什么（逐字段白名单）

| 数据 | 来源 | 是否带出及去向 |
|---|---|---|
| 学年与学期代码 | `getDefaultTerm(new Date())` | 只交 `academicYear`、`semester`、`termCode` |
| 本机日期 | 浏览器 `Date`（`localTodayIso()` 第 35–37 行） | 只交 `today`（`yyyy-MM-dd`），仅在缺失学年学期时供 `parse.js` 兜底推算学期与周一 |
| 课程与时段行 | `/LsController/findNameCourse` 的 `payload.data` 经 `pickCourses()`（第 133–161 行）过滤 | 仅交 `{ KCMC, tr: [{ XQS, QSJC, JSJC, QSZC, JSZC, XM, JSMC }] }` 共 1+7 个白名单字段 |
| 密码框 / 存储 / Cookie / 夹带个人信息 | 响应里的 `studentId`/`studentName`/`idCard`/`phone`/`XH` 等或页面隐藏文本 | **一律不读或不交**：密码框只读可见性不读 `value`；不读 `localStorage`/`sessionStorage`/`document.cookie`；白名单外字段全部丢弃（冒烟 21 场景 `SECRETS` 零泄漏） |
| 成绩 / 学籍 / 缴费 / 其它模块 | — | 不请求、不读取 |

`parse.js` 实际消费字段：`academicYear`、`semester`、`today`、`courses[].{KCMC, tr[].{XQS, QSJC, JSJC, QSZC, JSZC, XM, JSMC}}`。

## 3. 移植手册 §5 八条逐条结论

| # | 检查项 | 结论 |
|---|---|---|
| 1 | 不碰凭据 | **过**。不读取账号、密码输入值、表单数据、`localStorage`/`sessionStorage` 或 `document.cookie` 文本 |
| 2 | 不外发 | **过**。仅 `fetchCourses()`（第 163–237 行）向同源相对路径 `/LsController/findNameCourse` 发起单次 `GET`，无 `sendBeacon`/`WebSocket`/`new Image`/第三方域 |
| 3 | 请求域可控 | **过**。发请求前强制 `hostname === 'mhub.hust.edu.cn'`、空端口、`http:`/`https:`；`allowHosts` 为 `[]`，无通配 |
| 4 | 只读课表 | **过**。仅读 `/LsController/findNameCourse` 课表接口，夹带 PII 按白名单丢弃 |
| 5 | 不埋点 | **过**。无任何统计、上报、遥测 |
| 6 | 不 eval 远程代码 | **过**。无 `eval`/`new Function`；仅对接口响应文本做 `JSON.parse` |
| 7 | 不写页面 | **过**。仅只读检测 `window.location` 与密码框可见性，不写 DOM、不改表单、不触发提交 |
| 8 | 不依赖用户输入之外的秘密 | **过**。无硬编码密钥、他人学号或固定令牌；fixtures 与冒烟数据全为合成数据 |

静态检查：`extract.js` 与 `parse.js` 全文（含注释）严格符合 ES5，无控制字节、无 UTF-8 BOM，用户可见报错与提醒遵守 `docs/ux-writing.md`。

## 4. 与模板 `dlnu` / `hrbeu` 的差异

1. **取数与认证**：`dlnu` 读存储 `token` 走 5 个 `POST /njwhd/...`，`hrbeu` 走 7 个 `POST /jwapp/sys/wdkb/...`；本件不读存储也不发多接口，直接按浏览器登录态（`credentials: 'include'`）单次 `GET /LsController/findNameCourse?kcbxqh=<termCode>`。
2. **学期与开学日**：`dlnu`/`hrbeu` 从教务接口读学期列表与校历；本件无校历接口，自动按 `getDefaultTerm()` 计算学期，生成 `<year> 年秋季/春季学期` 并按锚点（`09-01` / `02-20`）回退当周周一推算 `firstDay`（缺失学年学期回退 `today` 所在周周一）且必出提醒。
3. **周次与节次来源**：`dlnu` 解析中文周次与 `weekNoteDetail`/`classTime`，`hrbeu` 解析 `SKZC` 位串与调课；本件直接解析整型 `XQS`、`QSJC`、`JSJC`、`QSZC`、`JSZC`（支持多 `tr` 时段连堂合并、周次切 `ALL`/`ODD`/`EVEN` 与超 30 周截断/跳过）。
4. **节次时间策略**：`hust` 上游不提供节次时间；本件在 `maxPeriod <= 12` 时省略 `periodTimes` 交应用默认 12 节表，`maxPeriod > 12` 时从空课内置 12 节表（`DefaultPeriodTimes.kt`，`08:00-22:00`）按 H3 顺推（第 13 节 `22:05-22:50`、第 14 节 `22:55-23:40`、第 15 节越 `23:59` 停）。注：任务卡文字曾顺带写「08:00-21:40」，实核 `DefaultPeriodTimes.kt` 与 `dlnu/parse.js` 第 71–84 行内置 12 节表均为 `08:00-22:00`，本件与内置表对齐。

## 5. 上游删改清单及理由

- 删去 `buildTermOptions()`、`selectTerm()`（`showSingleSelection` 选学期弹窗）、`saveCourses()`、`saveCourseConfig()`、`showToast()`、`notifyTaskCompletion()` 与控制台日志：空课由宿主预览保存且要求无弹窗自动提取当前学期。
- 删去 ES6+ 语法（`const`/`let`/箭头函数/模板字符串/`async`/`await`/可选链/空值合并/`Number.isInteger`/`Number.parseInt`/`startsWith`），全部改为 ES5 与 Promise 链以适配 Rhino 1.8.0 与旧 WebView。
- 补全零请求入口守卫（主机、空端口、`http:`/`https:`、登录路径片段、可见密码框及可见同源 iframe）、单请求 8 秒 `AbortController` 超时及 `redirect: 'manual'`。
- 将上游对 `slot.XQS === "<待定>" || slot.QSJC === "<待定>"` 的静默跳过改为覆盖全部 5 个排课字段（`XQS`/`QSJC`/`JSJC`/`QSZC`/`JSZC`）的 `<待定>`/`待定` 检测，并汇总记入 `warnings` 及整门跳过提醒，避免静默丢课。
- 教师 `XM` 与教室 `JSMC` 先清洗并过滤 `<待定>`/`未知`/`暂无`/`无`/`未指定` 等占位词转 `null` 并汇总提醒；增加第 30 周截断（部分截断 / 全超跳过）、同课同师同地同星期按周合并连堂、不同教师分开保留、H3 节次顺推、20 字 `shortName`（`clipText` 防代理对截断）及 20 条提醒溢出汇总。

## 6. 变异测试记录

在系统临时目录 `C:/Users/23703/AppData/Local/Temp/hust-port42/mut/<case>/hust` 复制本目录修改 `parse.js` 并跑 `check.js`，5 处全部变红（exit 1），跑完已删除临时目录 `hust-port42`：

| # | 变异点 | 变红用例 |
|---|---|---|
| 1 | `parse.js` 第 246–255 行禁用 `isPendingSlotValue` 待定检测 | `pending-and-dirty`、`long-warnings`、`overflow` `DIFF`（`RESULT: FAIL (3)`） |
| 2 | `parse.js` 第 416 行 `ckey` 去掉 `slotItem.teacher`（错误合并不同教师） | `spring-and-raised` `DIFF`（`RESULT: FAIL (1)`） |
| 3 | `parse.js` 第 28 行 H3 顺推 `EXTEND_CLASS_MINUTES` 从 `45` 改为 `40` | `period-h3`、`overflow` `DIFF`（`RESULT: FAIL (2)`） |
| 4 | `parse.js` 第 286 行禁用 `endWeek > MAX_WEEK` 30 周截断 | `weeks-over-30`、`overflow` `DIFF`（`RESULT: FAIL (2)`） |
| 5 | `parse.js` 第 203 行 `warningsOut` 溢出计数 `allWarnings.length - (MAX_WARNINGS - 1)` 改为 `- MAX_WARNINGS` | `overflow` `DIFF`（`RESULT: FAIL (1)`） |

## 7. 自检与冒烟记录

- 自检：`node D:/NullClass/.test/port-batch5/tools/check.js D:/NullClass/jw-adapters/hust` → 8 对合成 fixtures 全部 `MATCH`，`RESULT: PASS`。
- 浏览器冒烟：`$env:NC_PW_CHANNEL='msedge'; python -I -X utf8 D:/NullClass/.test/port-batch42/hust/smoke.py all` → **21/21 OK**（`term-autumn`、`term-jan`、`term-spring`、`pending-and-dirty`、`portal-hidden-pw`、`login-path`、`authserver-path`、`cas-path`、`pass-path`、`login-hash`、`visible-pw`、`iframe-visible-pw`、`other-host`、`bad-port`、`http-500`、`html-body`、`empty-body`、`bad-json`、`code-401`、`code-500`、`empty-courses`），全程拦截假站不联网，隐私字段 `SECRETS` 零泄漏。

## 8. 已知风险与未验证项

- **未在真实教务系统验证**：手头无华中科技大学 HUB 账号，未在真实校园网/统一身份认证/真机 WebView 环境实测，接口参数 `kcbxqh` 与返回字段 `KCMC`/`tr[]` 均依据上游 `HUST/hust.js` 推演。
- **自动选学期限制**：遵循不弹窗规则按 `getDefaultTerm()` 自动选择当前学期；若用户在教务页面切到其他历史学期或校历开学日与 `09-01`/`02-20` 锚点周有偏差，需在导入后到「学期管理」核对。
- **30 周与 20 节硬上限**：超出第 30 周部分截断（全超跳过），超出第 20 节时段跳过；第 15 节及以后因 H3 顺推越过 `23:59` 不生成 `periodTimes` 项（课程照常导入并提醒）。

签名：0x7E7-2023（批次四十二移植，2026-12-02）
