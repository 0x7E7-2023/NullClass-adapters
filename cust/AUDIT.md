# 安全审计 —— 长春理工大学（朝阳校区）（cust，kbpro 融合课表同源 2 GET 接口）

审计对象：`jw-adapters/cust/` 下的 `manifest.json`（62 行）、`extract.js`（290 行）、`parse.js`（815 行）与 `fixtures/`（9 对合成用例）。
上游：`shiguang_warehouse` 的 `CUST/cust_chaoyang.js`（481 行，MIT，作者及 `adapters.yaml` 维护者 `itdong`，脚本提交 `b8c3b4b` 2026-10-13，快照 `30a1a15` 2026-12-01）。快照目录未作修改且未在其内运行任何程序。

审计方式：逐行对照上游脚本与移植件，跑 `check.js` 静态检查与 Rhino 1.8.0 实跑 9 对手推 fixtures、在系统临时目录执行 6 处变异测试并清理，再用 Playwright（Edge）假教务站实跑 `extract.js` + Rhino `parse.js`（22 个场景）。

## 0. 平台与模板

- 上游为长春理工大学（朝阳校区）kbpro 融合课表系统（`https://kbpro.cust.edu.cn/Schedule/`）同源 2 GET 接口（`/Schedule/scheduleInfo`、`/Schedule/getSchedulejson`）；`CUST/adapters.yaml` 中本科（`CUST_01`）与研究生（`CUST_02`）共用同一套接口与朝阳校区脚本。
- 参照模板 `jw-adapters/hust/`（入口零请求守卫、可见密码框及可见同源子框架递归检查、不扫 query 放行 `?loginFrom=portal`、8 秒 `AbortController` 超时、`redirect: 'manual'` 拦截、按周合并节次与 H3 顺推）与 `jw-adapters/gztrc/`（多形态异常处理、20 字截短、满 20 条提醒收口及 `AUDIT.md`/冒烟结构）。

## 1. 请求域与请求清单（与代码逐条对应）

`extract.js` 在发起任何请求前先执行 `checkEntryGuard()`（第 127–138 行）：
- 强制 `location.hostname.toLowerCase() === 'kbpro.cust.edu.cn'`、标准端口（`location.port` 为 `''`/`'80'`/`'443'`）、`location.protocol` 为 `http:` 或 `https:`；拒绝外校主机及非标准端口（如 `8443`），不满足则零请求抛错。
- 调用 `isLoginRoute(loc.pathname, loc.hash)`（第 108–125 行，仅查 `pathname` 与去 `?` 后的 SPA `hash`，命中 `/login`、`/authserver`、`/cas`、`/sso`、`/oauth`、`/pass` 或对应 hash 路由时拦截，不扫 query，放行 `?loginFrom=portal`）与 `hasVisiblePassword(window.document, window, 0)`（第 85–106 行，结合 `isNodeVisible()` 第 54–83 行过滤 `hidden`/`aria-hidden="true"`/`display:none`/`visibility:hidden`/`opacity:0` 与 0 宽高子框架，递归检查可见同源 `iframe`/`frame` 内的可见密码框）；命中则零请求抛错。

`allowHosts` 为 `[]`。全文件通过 `requestJson()`（第 140–223 行，`credentials: 'include'`、`cache: 'no-store'`、`redirect: 'manual'`、8 秒 `AbortController` 超时及完成时 `clearTimeout`）依次向同源相对路径发起 2 个 GET 请求：

| 顺序 | 方法 | 路径 | 干什么 | 取不到或失败时 |
|---|---|---|---|---|
| 1 | `GET` | `/Schedule/scheduleInfo` | 读取学期名称 `termName`、开学日期 `schoolStartTime`、当前周 `weekNum` 与 `dateList` | `opaqueredirect`、`401`/`403`、空响应或 `<` 开头 HTML 登录页立即报登录失效；其他非 2xx、超时、网络错或非 JSON 记 `infoFailed: true` 并继续抓取课表 |
| 2 | `GET` | `/Schedule/getSchedulejson` | 读取朝阳校区课程明细数组 | `opaqueredirect`、`401`/`403`、空响应或 `<` 开头 HTML 报登录失效；其他非 2xx 报「教务系统返回错误（代码 N）」；非 JSON 或 `!Array.isArray(rawSchedule)` 报错；`[]` 由 `parse.js` 拦截 |

`parse.js` 为纯函数，在 Rhino 1.8.0 中执行，不发起网络请求，不碰页面或存储。

## 2. 读了什么、交出去什么（逐字段白名单）

| 数据 | 来源 | 是否带出及去向 |
|---|---|---|
| 学期与校历信息 | `/Schedule/scheduleInfo` 经 `pickScheduleInfo()`（第 225–244 行）过滤 | 只交 `info: { termName, schoolStartTime, weekNum, dateList: [{ weekOrder }] }`（降级时 `infoFailed: true, info: null`） |
| 本机日期 | 浏览器 `Date`（`localTodayIso()` 第 46–48 行） | 只交 `now`（`yyyy-MM-dd`），仅在缺失学期或开学日兜底时使用 |
| 课程与时段边界 | `/Schedule/getSchedulejson` 经 `pickScheduleItems()`（第 246–261 行）过滤 | 仅交 `items: [{ courseName, teacherName, campus, buildingName, classroomName, dayOfWeek, beginSection, endSection, weekDescription, beginTime, endTime }]` 共 11 项 |
| 密码框 / Cookie / 夹带个人信息 | 响应里的 `studentId`/`studentName`/`idCard`/`phone`/`token` 或页面隐藏文本 | **一律不读或不交**：密码框只读可见性不读 `value`；不读 Cookie/`localStorage`/`sessionStorage`；白名单外字段全部丢弃（冒烟 22 场景 `SECRETS` 零泄漏） |
| 成绩 / 学籍 / 缴费 / 其它模块 | — | 不请求、不读取 |

`parse.js` 实际消费字段：`infoFailed`、`info.{termName, schoolStartTime, dateList[].weekOrder}`、`now`、`items[].{courseName, teacherName, campus, buildingName, classroomName, dayOfWeek, beginSection, endSection, weekDescription, beginTime, endTime}`。

## 3. 移植手册 §5 八条逐条结论

| # | 检查项 | 结论 |
|---|---|---|
| 1 | 不碰凭据 | **过**。不读取密码框输入值、`document.cookie`、`localStorage` 或 `sessionStorage` |
| 2 | 不外发 | **过**。仅向 `kbpro.cust.edu.cn` 同源相对路径发 2 个课表相关 GET 请求，无 `sendBeacon`/`WebSocket`/`new Image`/第三方域 |
| 3 | 请求域可控 | **过**。发请求前强制 `hostname === 'kbpro.cust.edu.cn'`、标准端口（`''`/`'80'`/`'443'`）、`http:`/`https:`；`allowHosts` 为 `[]`，无通配 |
| 4 | 只读课表 | **过**。仅读 `/Schedule/scheduleInfo` 与 `/Schedule/getSchedulejson`，响应夹带 PII 按白名单丢弃 |
| 5 | 不埋点 | **过**。无任何统计、上报、遥测 |
| 6 | 不 eval 远程代码 | **过**。无 `eval`/`new Function`；仅对接口响应文本做 `JSON.parse` |
| 7 | 不写页面 | **过**。仅只读检测 `window.location` 与密码框可见性，不写 DOM、不改表单、不触发提交 |
| 8 | 不依赖用户输入之外的秘密 | **过**。无硬编码密钥、他人学号或固定令牌；fixtures 与冒烟数据全为合成数据 |

静态检查：`extract.js` 与 `parse.js` 全文（含注释）严格符合 ES5，无控制字节、无 UTF-8 BOM，用户可见报错与提醒遵守 `docs/ux-writing.md`。

## 4. 与模板 `hust` / `gztrc` 的差异

1. **取数与降级链路**：`hust` 单 GET、`gztrc` 读 Cookie 后 3 接口；本件不读 Cookie，走 `/Schedule/scheduleInfo`（`401`/`403`/HTML/`opaqueredirect` 立即报登录失效，其余失败记 `infoFailed: true` 降级）+ `/Schedule/getSchedulejson`（必选）。
2. **周次编码（`weekDescription`）**：`parseWeekDescription()`（第 263–285 行）保留上游第 0 位开学前周忽略、下标 `i >= 1` 对应第 `i` 周的规则；非 `'0'`/`'1'`、长度 `< 2` 或无有效周次跳过并提醒，超 30 周部分截断、全超跳过并提醒。
3. **教师顺序归一化与地点拼接**：`parseTeacherInfo()`（第 226–250 行）按空白拆分去重并过滤占位词，展示保留首次出现顺序并用 `、` 连接，合并比较键使用排序后集合（`张老师 李老师` 与 `李老师 张老师` 跨周/跨段可合并，不同教师绝不合并）；`buildLocation()`（第 252–261 行）清洗 `[campus, buildingName, classroomName]` 过滤占位词后空格拼接，全空置 `null`（不再写入 `'未指定'`）。
4. **节次时间表与边界覆盖**：内置朝阳校区 12 节预设表 `SCHOOL_PERIOD_TIMES`（第 39–52 行，`08:00–21:20`，含 9-10、11-12 零课间 `prevEnd <= curStart`）；支持合法 `HH:mm` 的 `beginTime`/`endTime` 覆盖首节 `start` / 末节 `end`，覆盖后调用 `isValidPeriodTable()`（第 669–678 行）整表重校验，冲突或越界时回退内置 12 节值并提醒；`maxPeriod > 12` 时按 H3 顺推至第 15 节 `23:50`（第 16 节越 `23:59` 截停并提醒）。

## 5. 上游删改清单及理由

- 删去 `redirectToSchedulePage()` 中的 `window.location.replace(SCHEDULE_PAGE_URL)` 自动跳转、`setTimeout(..., 1000)` 人工延迟、`shiguangBridge` 保存回调、`showToast()`、`notifyTaskCompletion()` 与控制台日志：空课要求入口零请求守卫立即反馈且由宿主统一预览保存。
- 删去 ES6+ 语法（`const`/`let`/箭头函数/模板字符串/`async`/`await`/`Set`/`Map`/`Array.from`/`startsWith`/`includes`/`??`/`...`），全量改为 ES5 与 Promise 链以适配 Rhino 1.8.0 与旧版 WebView。
- 补全零请求入口守卫（主机、标准端口、`http:`/`https:`、登录路径与 SPA hash、可见密码框及可见同源子框架）、8 秒 `AbortController` 超时、`redirect: 'manual'` 拦截、`/Schedule/scheduleInfo` 分类降级（鉴权失效立即中止、其余降级）与逐字段白名单裁剪。
- 在 `parse.js` 中补全周次编码校验与超 30 周截断/跳过、教师/地点占位词过滤转 `null`、同教师集合首次出现顺序保留与跨日/跨周合并、节次边界覆盖重校验与 H3 顺推、`schoolStartTime` 周一对齐与合理性校验、`dateList` 总周数提取与超 30 截顶、20 字 `shortName()` 截短与满 20 条提醒汇总。

## 6. 变异测试记录

在系统临时目录 `C:/Users/23703/AppData/Local/Temp/cust-port44/mut/<case>/cust` 复制本目录修改 `parse.js` 并跑 `check.js`，6 处全部变红（exit 1），跑完已清理删除临时目录 `cust-port44`：

| # | 变异点 | 变红用例 |
|---|---|---|
| 1 | `parse.js` 第 270 行 `parseWeekDescription()` 下标从 `0` 开始遍历（取消忽略第 0 位开学前周） | `weeks-bitmap-and-over30`、`placeholders-and-dirty` `DIFF`（`RESULT: FAIL (2)`） |
| 2 | `parse.js` 第 248 行 `parseTeacherInfo()` 返回未排序 `ordered.join('、')` 作比较键 | `teacher-order-and-merge` `DIFF`（`RESULT: FAIL (1)`） |
| 3 | `parse.js` 第 700 行去掉 `overrideRejected ||`（仅校验 `!isValidPeriodTable` 导致合法与非法混排未整体回退） | `timeslot-conflict-fallback` `DIFF`（`RESULT: FAIL (1)`） |
| 4 | `parse.js` 第 700 行去掉 `|| !isValidPeriodTable(periodTimes)`（禁用覆盖后整表冲突重校验） | `overflow` `DIFF`（`RESULT: FAIL (1)`） |
| 5 | `parse.js` 第 30 行 H3 顺推 `EXTEND_CLASS_MINUTES` 从 `45` 改为 `40` | `timeslot-overrides-and-h3`、`overflow`、`timeslot-conflict-fallback` `DIFF`（`RESULT: FAIL (3)`） |
| 6 | `parse.js` 第 221 行 `warningsOut()` 溢出计数 `allWarnings.length - (MAX_WARNINGS - 1)` 改为 `- MAX_WARNINGS` | `overflow` `DIFF`（`RESULT: FAIL (1)`） |

## 7. 自检与冒烟记录

- 自检：`node D:/NullClass/.test/port-batch5/tools/check.js D:/NullClass/jw-adapters/cust` → 9 对手推合成 fixtures（`basic`、`teacher-order-and-merge`、`timeslot-overrides-and-h3`、`weeks-bitmap-and-over30`、`placeholders-and-dirty`、`info-failed-fallback`、`long-warnings`、`overflow`、`timeslot-conflict-fallback`）全部 `MATCH`，`RESULT: PASS`。
- 浏览器冒烟：`$env:NC_PW_CHANNEL='msedge'; python -I -X utf8 D:/NullClass/.test/port-batch44/cust/smoke.py all` → **22/22 OK**（`normal-https`、`normal-http`、`info-http-500`、`info-non-json`、`info-http-401`、`info-html-body`、`sched-http-500`、`sched-html-body`、`sched-non-array`、`empty-courses`、`portal-hidden-pw`、`login-path`、`authserver-path`、`cas-path`、`sso-path`、`oauth-path`、`pass-path`、`login-hash`、`visible-pw`、`iframe-visible-pw`、`other-host`、`bad-port`），全程拦截假站不联网，隐私字段 `SECRETS` 零泄漏。

## 8. 已知风险与未验证项

- **未在真实教务系统验证**：手头无长春理工大学（朝阳校区）融合课表账号，未在真实校园网/统一认证/真机 WebView 环境实测，接口路径、`scheduleInfo` 与 `getSchedulejson` 字段结构均依据上游 `CUST/cust_chaoyang.js` 推演。
- **仅适用朝阳校区节次时间**：按上游 `cust_chaoyang.js` 约定内置朝阳校区 12 节预设表（`08:00–21:20`），若春明湖校区共用 `kbpro.cust.edu.cn` 且作息不同，需依课程返回边界或由学生在「学期管理」里调整。
- **30 周与 20 节硬上限**：超出第 30 周周位截断（全超跳过），超出第 20 节时段跳过；第 16 节及以后因 H3 顺推越过 `23:59` 不生成 `periodTimes` 项（课程照常导入并提醒）。

签名：0x7E7-2023（批次四十四移植，2026-12-02）
