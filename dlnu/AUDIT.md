# 安全审计 —— 大连民族大学（移动强智 `/njwhd/` REST 接口）

审计对象：`jw-adapters/dlnu/` 下的 `manifest.json`、`extract.js`、`parse.js` 与 `fixtures/`。
上游：`shiguang_warehouse` 的 `DLNU/dlnu.js`（MIT，维护者 `ZGxudQ`，脚本最后修改 `16b188a` 2026-11-20，快照 `30a1a15` 2026-12-01）。快照未作任何修改（只读）。

审计方式：逐行对比上游脚本与移植件，跑 `check.js` 静态检查与 Rhino 1.8.0 实跑 7 对手推 fixtures、在临时目录执行 4 处变异测试，再用 Playwright（Edge）假教务站实跑 `extract.js` + Rhino `parse.js`（15 个场景）。

## 0. 平台与模板

- 上游为大连民族大学移动强智 `/njwhd/` REST 接口（同源 `POST` 表单参数 + `token` 请求头）。
- `extract.js` 令牌边界与白名单思路参照已审计模板 `cqu`（令牌仅读自浏览器存储且只进入本校同源请求头，绝不带出）；`parse.js` 同课按周合并与满 20 条提醒收口参照已审计模板 `tjut` 与批次三十九修正规则。

## 1. 请求域与请求清单（与代码逐条对应）

`extract.js` 在发任何请求前先执行 `checkEntryGuard()`（第 95–108 行）：强制 `location.hostname.toLowerCase() === 'jwyd.dlnu.edu.cn'`、空端口、`location.protocol` 为 `http:` 或 `https:`；同时拒绝 `pathname` 含 `/login`、SPA `hash` 匹配 `/^#\/login(\/|\?|$)/i`、以及当前页面存在可见密码框（`isNodeVisible`，第 66–84 行，检查 `getClientRects().length > 0` 且祖先无 `hidden`/`aria-hidden="true"`/`display:none`/`visibility:hidden`/`opacity:0`）。不满足直接抛错，零请求。

`allowHosts` 为 `[]`（全部请求均由 `originOf() + '/njwhd/' + route` 拼出，仅访问 `loginUrl` 同源主机 `jwyd.dlnu.edu.cn`，无写死第三方域、无通配）。全部请求使用 `method: 'POST'`、`credentials: 'same-origin'`、`redirect: 'manual'`（拦截 `opaqueredirect`）、8 秒超时（`AbortController` + `setTimeout`），请求头仅携带 `token` 与 `Content-Type: application/x-www-form-urlencoded; charset=UTF-8`。

| 谁 | 方法 | 地址与参数 | 干什么 | 取不到或失败时 |
|---|---|---|---|---|
| `extract.js` | POST | `/njwhd/getXnxqList`（空请求体） | 读学期列表，白名单 `{ id, name, current }`；自动选 `isdqxq === '1'`（`source: 'current'`）否则首项（`source: 'first'`） | 401/403/`code` 失效报登录失效；列表空或网络/格式错整次报错 |
| `extract.js` | POST | `/njwhd/Get_sjkbms`（空请求体） | 读校区列表，按 `kbjcmsid` 去重，白名单 `{ id, name }`；1 个直接用（`only`），多个且提问桥可用时 `__ncSelect` 问一次（`selected`），取消/不可用/报错回落首项（`default`） | 列表空或网络/格式错整次报错 |
| `extract.js` | POST | `/njwhd/student/curriculum`（`xnxq01id=<term>&kbjcmsid=<campus>&week=all`） | **必填**：读整学期排课 `block.item[]` 白名单 10 个字段 | `block.item != null && !Array.isArray(block.item)` 或网络/状态错整次报错；空数组由 `parse.js` 报无课程 |
| `extract.js` | POST | `/njwhd/student/curriculum`（`xnxq01id=<term>&kbjcmsid=<campus>&week=1`） | **可选**：只提取 `block.date[]` 中合法 `YYYY-MM-DD` 的 `mxrq` 至 `firstWeekDates` | 失败、`opaqueredirect` 或 `code === '1' && data == null` 均交 `null`，由 `parse.js` 按 `today` 推算周一并提醒 |
| `extract.js` | POST | `/njwhd/teachingWeek`（`semester=<term>`） | **可选**：只提取 `{ count, maxWeek }` 至 `teachingWeeks` | 失败或 `code === '1' && data == null` 均交 `null`，由 `parse.js` 回落 20 周并提醒 |

`parse.js` 为纯函数，在 Rhino 中执行，不发起网络请求、不碰 `window`/`document`/桥。

## 2. 读了什么、交出去什么（逐字段白名单）

| 数据 | 来源 | 是否带出及去向 |
|---|---|---|
| **登录令牌** | 依次查 `sessionStorage` → `localStorage` 的 `Token`、`token`、`access_token`、`Access-Token`（加 `try/catch`） | **绝不带出**：仅放入同源 `/njwhd/` 请求的 `token` 头；不进输出 JSON、报错与提醒（冒烟已逐字检索） |
| 学期元信息 | `/njwhd/getXnxqList` | 只交白名单 `term: { id, name, source, count }` |
| 校区元信息 | `/njwhd/Get_sjkbms` 与 `__ncSelect` 下标 | 只交白名单 `campus: { id, name, source, count }` |
| 本机日期 | 浏览器 `Date` | 只交 `today`（`YYYY-MM-DD`），仅作无有效第一周日期时推算周一兜底 |
| 第一周日期 | `curriculum(week=1)` 的 `block.date[].mxrq` | 校验 `YYYY-MM-DD` 合法日历日期后交字符串数组 `firstWeekDates`（或 `null`） |
| 教学周汇总 | `teachingWeek` 行长度与整数 `week` | 只交 `{ count, maxWeek }`（或 `null`） |
| 排课行 | `curriculum(week=all)` 的 `block.item[]` | 只交 10 个白名单字段：`courseName`、`teacherName`、`location`、`classWeekDetails`、`classWeek`、`weekNoteDetail`、`classTime`、`startTime`、`endTIme`（保留上游拼写）、`endTime` |
| 响应夹带或页面中的个人信息 | 响应里的 `studentId`/`studentName`/`idCard`/`phone`/`personCode` 等 | **一律丢弃**：白名单外字段全部不读不交；冒烟已验证全程零外泄 |
| 成绩 / 学籍 / 缴费 / 其它模块 | — | 不请求、不读取 |

`parse.js` 实际消费字段：`term.{id, name, source, count}`、`campus.{name, source}`、`today`、`firstWeekDates`、`teachingWeeks.{count, maxWeek}`、`rows[].{courseName, teacherName, location, classWeekDetails, classWeek, weekNoteDetail, classTime, startTime, endTIme, endTime}`。

## 3. 移植手册 §5 八条逐条结论

| # | 检查项 | 结论 |
|---|---|---|
| 1 | 不碰凭据 | **过**。不读账号密码与表单值、不读 `document.cookie`；登录令牌仅按上游做法读自同源存储并只写入发往本校 `/njwhd/` 的 `token` 头，不带出、不进报错/提醒 |
| 2 | 不外发 | **过**。全部请求集中在 `extract.js` `requestRoute`（第 139–225 行），仅发往 `originOf() + '/njwhd/...'`；无 `sendBeacon` / `WebSocket` / `new Image` / 第三方域 |
| 3 | 请求域可控 | **过**。发请求前强制 `hostname === 'jwyd.dlnu.edu.cn'`、空端口、`http:`/`https:`；`allowHosts` 为 `[]`，无通配 |
| 4 | 只读课表 | **过**。5 条请求仅用于学期、校区、课表与校历；响应夹带个人信息按白名单丢弃 |
| 5 | 不埋点 | **过**。无任何统计、上报、遥测 |
| 6 | 不 eval 远程代码 | **过**。无 `eval` / `new Function`；仅对接口响应文本做 `JSON.parse` |
| 7 | 不写页面 | **过**。仅只读查询密码框可见性与本地存储，不写 DOM、不改表单、不触发提交 |
| 8 | 不依赖用户输入之外的秘密 | **过**。无硬编码密钥、他人学号或固定令牌 |

静态检查：两段脚本全文（含注释）严格符合 ES5，无控制字节、无 BOM，`parse.js` 无网络/DOM/桥调用，用户提示无术语黑名单词。

## 4. 与模板 `cqu` / `tjut` 的差异

1. **取数与认证**：`cqu` 为 `Bearer` 令牌 + 页面读 `[学号]` 作请求体（GET/POST 混合）；本件读 `sessionStorage`/`localStorage` 4 个候选键，全部走同源 `POST /njwhd/...` + `token` 头，不读页面用户信息。
2. **校区询问与节次表**：`cqu`/`tjut` 无多校区弹窗；本件在多校区时通过 `__ncSelect` 询问校区，并内置上游开发区/金石滩两套 12 节表，未知校区在 `<=12` 节时省略 `periodTimes`，`>12` 节时按内置 12 节底表 H3 顺推。
3. **周次与节次编码**：`cqu`/`tjut` 主路径解析 `01` 位串；本件解析 `classWeekDetails`/`classWeek` 中文周次表达式及 `weekNoteDetail`/`classTime` 数字编码（支持闭区间展开）。
4. **逐课上下课时间**：`cqu` 在缺节次时用上下课时间找最近节次；本件均有节次编码，若单一连续段给出的 `startTime`/`endTIme`/`endTime` 与所选校区节次表不一致则汇总提醒。
5. **无调课/实验课分支**：上游无独立调课/实验接口，本件不臆造。

## 5. 上游删改清单及理由

- 删去 `shiguangBridgePromise` 保存回调、`native.showToast`、`notifyTaskCompletion` 与选学期/确认弹窗：空课由宿主保存载荷，学期自动选当前项。
- 将多校区 `showSingleSelection` 改为 `__ncCapabilities.ask && __ncSelect`（限 50 项、每项 60 字），取消或不可用时回落第 1 项并提醒，避免阻断导入。
- 将节次范围限制从 `01-12` 放宽到 `01-20`，以配合 H3 顺推与载荷 `MAX_PERIOD=20` 上限。
- 将周次上限从上游 60 周收紧为 30 周，仅丢弃 >30 周部分并提醒（全超则整行跳过并计数提醒），防止因单门脏数据整次导入失败。
- 将「未知」「待定」「暂无」「无」等占位词转为 `null` 并分门汇总提醒；补充周次全写法（裸前置、无逗号连写、只剥「共 N 周」、逆序/单双同写）。
- 补全单请求 8 秒 `AbortController` 超时、`opaqueredirect` 拦截与可见密码框/SPA 登录路由零请求守卫。

## 6. 变异测试记录

在系统临时目录 `C:/Users/23703/AppData/Local/Temp/dlnu-port40/mut/` 复制本目录修改并跑 `check.js`，4 处全部变红（跑完已删除临时目录，主目录未改）：

| # | 变异点 | 变红用例 |
|---|---|---|
| 1 | `readSectionCodes`：`classTime` 两节区间不再展开 `s0..s1`，只推首尾两节 | `sections-and-dirty` DIFF |
| 2 | 校区匹配：禁用 `campusName.indexOf('金石滩') >= 0` 分支 | `campus-jinshitan`、`overflow` DIFF |
| 3 | `weeksOf`：去掉逆序周次 `start`/`end` 交换 | `weeks-forms`、`overflow` DIFF |
| 4 | `warningsOut`：将 `allWarnings.length - (MAX_WARNINGS - 1)` 改为 `- MAX_WARNINGS` | `overflow` DIFF |

## 7. 自检与冒烟记录

- 自检：`node D:/NullClass/.test/port-batch5/tools/check.js D:/NullClass/jw-adapters/dlnu` 7 对 fixture 全部 MATCH，`RESULT: PASS`。
- 浏览器冒烟：`$env:NC_PW_CHANNEL='msedge'; python -I -X utf8 D:/NullClass/.test/port-batch40/dlnu/smoke.py all` **15/15 OK**（`normal-session`、`normal-local`、`campus-cancel`、`campus-no-bridge`、`hidden-password`、`login-hash`、`login-path`、`visible-password`、`other-host`、`bad-port`、`no-token`、`optional-fail`、`http-401`、`code-minus-one`、`empty`）。

## 8. 已知风险与未验证项

- **未在真实教务系统验证**：手头无大连民族大学账号，未在真实校园网/统一认证/客户端 WebView 环境抓包与实测，响应体字段形状与两校区节次表均依据上游 `DLNU/dlnu.js` 推演。
- **未选学期**：按规范自动选当前学期（或首项）且不弹窗；若学生要导历史学期，需在教务端切换或后续增加可选学期支持。
- **多校区非标名称**：除含「开发区」「金石滩」字样外，其余校区名（如新增校区或改名）在 `<=12` 节时会省略 `periodTimes` 交由应用默认 12 节，并提醒核对。
- **30 周与 20 节硬上限**：超出第 30 周的部分丢弃并提醒，超出第 20 节的 `weekNoteDetail`/`classTime` 按缺失节次跳过并提醒。

签名：0x7E7-2023（批次四十移植，2026-12-02）

## 9. 1.0.1 修正（2026-12-30，对照上游快照 6e802a4）

- 上游 110d2d4 的改动不用跟：校区节次表本件一直会导入，周次与节次的解析结果一致。
- 修：周次写成「第 1 周-第 16 周」（数字与「周」之间有空格）时，原来只得到第 1、16 周，现在取完整区间。
- 修：认不出校区时原来跳过逐课钟点核对，现在按默认节次时间核对并点名。
- 「3 周-101教室」这类备注仍只取第 3 周，不会连成 3-101 周；认不出校区且课排到第 13 节时，钟点提醒说的是默认节次时间。用例 `week-note-unknown-campus`。
- 周次解析与上游 `parseWeeks` 随机对跑 3000 条，结果全部一致。
- 前两处由用例 `spaced-weeks-default-times` 覆盖。没有真实账号，教务是否真会返回带空格的写法未核实。

签名：0x7E7-2023（2026-12-30）

## 1.0.1 补充：连写周次

- 「第1周第3周」「1-8周10-16周」这类连写以前会把两段数字粘成一个，或整条不导入；现在后一段自己写了「周」时在中间补分隔。钉在 weeks-forms 用例里。
- 改动前后用 2500 条不重复的有分隔写法对比：8 条不同，抽看 3 条都是「(单)5至10周 12周(双) 第19~22周(单)」这类空格分隔、单双前后混写的，改后读对。2500 条连写与逗号写法一致。
- 数字粘成很长一串时原来会逐周循环到卡死，现在区间终点封顶，超出部分照旧计入「超出周次」提醒。
- 这一处改动在复审之后，没有再复审。
