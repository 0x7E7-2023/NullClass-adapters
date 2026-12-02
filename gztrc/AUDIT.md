# 安全审计 —— 铜仁学院（gztrc，联奕教务 17232 端口同源三接口）

审计对象：`jw-adapters/gztrc/` 下的 `manifest.json`（57 行）、`extract.js`（362 行）、`parse.js`（786 行）与 `fixtures/`（8 对合成用例）。
上游：`shiguang_warehouse` 的 `GZTRC/gztrc.js`（272 行，MIT，作者及 `adapters.yaml` 维护者 `Daoguan-king`，脚本提交 `1fe584c` 2026-08-23，快照 `30a1a15` 2026-12-01）。快照目录未作修改且未在其内运行任何程序。

审计方式：逐行对照上游脚本与移植件，跑 `check.js` 静态检查与 Rhino 1.8.0 实跑 8 对手推 fixtures、在系统临时目录执行 6 处变异测试并清理，再用 Playwright（Edge）假教务站实跑 `extract.js` + Rhino `parse.js`（23 个场景）。

## 0. 平台与模板

- 上游为铜仁学院新版联奕教务系统（`https://gztrc.edu.cn:17232/`）同源 3 接口（`selectCurrentXnXq`、`selectXnXqListTy`、`studentCourseSchedule`）。
- 参照模板 `jw-adapters/hust/`（入口零请求守卫、可见密码框及可见同源子框架递归检查、不扫 query 放行 `?loginFrom=portal`、8 秒 `AbortController` 超时、`redirect: 'manual'` 拦截、按周合并节次与 H3 顺推）与 `jw-adapters/capu/`（多形态周次解析、防 `3-204` 数字教室误吞、整串末尾单双周全局标记与「共 N 周」剥离）。

## 1. 请求域与请求清单（与代码逐条对应）

`extract.js` 在发起任何请求前先执行 `checkEntryGuard()`（第 124–135 行）与 `readStudentIdFromCookie()`（第 137–161 行）：
- 强制 `location.hostname.toLowerCase() === 'gztrc.edu.cn'`、`String(location.port || '') === '17232'`、`location.protocol` 为 `http:` 或 `https:`；明确拒绝 `17230` 旧版移动教务端口、无端口页面及外校主机，不满足则零请求抛错。
- 调用 `isLoginRoute(loc.pathname, loc.hash)`（第 105–122 行，仅查 `pathname` 与去 `?` 后的 SPA `hash`，命中 `/login`、`/authserver`、`/cas`、`/sso`、`/oauth`、`/pass` 或对应 hash 路由时拦截，不扫 query，放行 `?loginFrom=portal`）与 `hasVisiblePassword(window.document, window, 0)`（第 82–103 行，结合 `isNodeVisible()` 第 51–80 行过滤 `hidden`/`aria-hidden="true"`/`display:none`/`visibility:hidden`/`opacity:0` 与 0 宽高子框架，递归检查可见同源 `iframe`/`frame` 内的可见密码框）；命中则零请求抛错。
- 通过 `readStudentIdFromCookie()` 从 `document.cookie` 解析 `user=` 键（URL 解码 JSON）读取 `userName`；缺失、JSON 非法或无 `userName` 时零请求报大白话登录提示。

`allowHosts` 为 `[]`。全文件通过 `requestJson()`（第 163–246 行，`credentials: 'include'`、`cache: 'no-store'`、`redirect: 'manual'`、8 秒 `AbortController` 超时及完成时 `clearTimeout`）发起 3 个同源相对路径请求：

| 顺序 | 方法 | 路径与参数 | 干什么 | 取不到或失败时 |
|---|---|---|---|---|
| 1 | `GET` | `/api/baseInfo/semester/selectCurrentXnXq` | 并发读取当前学期 `semester` 与开学日期 `ksrq` | 失败、`code !== 200` 或格式不匹配 `/^\d{4}-\d{4}-\d$/` 不阻断，转为回落列表 |
| 2 | `GET` | `/api/baseInfo/semester/selectXnXqListTy` | 并发读取学期列表并过滤 `/^\d{4}-\d{4}-\d$/`，取最新有效学期 | 当前学期有效时优先用当前学期；若当前与列表均无可用学期则报错 |
| 3 | `POST` | `/api/arrange/CourseScheduleAllQuery/studentCourseSchedule`（体 `{ semester, weeks: [1..25], studentId, querySource: 'single', oddOrDouble: 1, startWeek: '1', stopWeek: '25' }`） | 读取选定学期全部排课 `payload.data` | `opaqueredirect`/空响应/`<` 开头页面/`code` 401/403 报登录失效；非 2xx 或其他 `code !== 200` 报「教务系统返回错误（代码 N）」；`[]` 由 `parse.js` 拦截 |

`parse.js` 为纯函数，在 Rhino 1.8.0 中执行，不发起网络请求，不碰页面或存储。

## 2. 读了什么、交出去什么（逐字段白名单）

| 数据 | 来源 | 是否带出及去向 |
|---|---|---|
| `user=` Cookie 的 `userName` | `readStudentIdFromCookie()`（第 137–161 行） | **仅留在内存局部变量 `studentId` 中**用于同源 `POST studentCourseSchedule` 请求体，**绝不写入** `extract.js` 输出或错误文案 |
| 学期与开学日 | `selectCurrentXnXq` / `selectXnXqListTy`（第 295–334 行） | 只交 `semester: { code, ksrq, source }`（`source` 为 `'current'` 或 `'list'`） |
| 本机日期 | 浏览器 `Date`（`localTodayIso()` 第 47–49 行） | 只交 `now`（`yyyy-MM-dd`），仅在缺失学年学期或日期兜底时使用 |
| 课程与时段项 | `studentCourseSchedule` 的 `payload.data` 经 `pickScheduleItems()`（第 248–276 行）过滤 | 仅交 `items: [{ weekCode, courses: [{ courseName, teacherName, classroomName, time, weeks }] }]` |
| 密码框 / Cookie 原文 / 夹带个人信息 | 响应里的 `studentId`/`userName`/`studentName`/`idCard`/`phone`/`token` 或页面隐藏文本 | **一律不读或不交**：密码框只读可见性不读 `value`；Cookie 仅取 `userName` 传同源 POST；白名单外字段全部丢弃（冒烟 23 场景 `SECRETS` 零泄漏） |
| 成绩 / 学籍 / 缴费 / 其它模块 | — | 不请求、不读取 |

`parse.js` 实际消费字段：`semester.{code, ksrq, source}`、`now`、`items[].{weekCode, courses[].{courseName, teacherName, classroomName, time, weeks}}`。

## 3. 移植手册 §5 八条逐条结论

| # | 检查项 | 结论 |
|---|---|---|
| 1 | 不碰凭据 | **过**。不读取密码框输入值、`localStorage`/`sessionStorage`；`document.cookie` 仅按上游接口契约读取 `user` 键中的 `userName` 传同源课表接口且绝不输出 |
| 2 | 不外发 | **过**。仅向 `gztrc.edu.cn:17232` 同源相对路径发 3 个课表相关请求，无 `sendBeacon`/`WebSocket`/`new Image`/第三方域 |
| 3 | 请求域可控 | **过**。发请求前强制 `hostname === 'gztrc.edu.cn'`、`port === '17232'`、`http:`/`https:`；`allowHosts` 为 `[]`，无通配 |
| 4 | 只读课表 | **过**。仅读学期与个人课表接口，响应夹带 PII 按白名单丢弃 |
| 5 | 不埋点 | **过**。无任何统计、上报、遥测 |
| 6 | 不 eval 远程代码 | **过**。无 `eval`/`new Function`；仅对接口响应文本做 `JSON.parse` |
| 7 | 不写页面 | **过**。仅只读检测 `window.location`、密码框可见性与 `document.cookie`，不写 DOM、不改表单、不触发提交 |
| 8 | 不依赖用户输入之外的秘密 | **过**。无硬编码密钥、他人学号或固定令牌；fixtures 与冒烟数据全为合成数据 |

静态检查：`extract.js` 与 `parse.js` 全文（含注释）严格符合 ES5，无控制字节、无 UTF-8 BOM，用户可见报错与提醒遵守 `docs/ux-writing.md`。

## 4. 与模板 `hust` / `capu` 的差异

1. **取数与端口守卫**：`hust` 强制空端口单 GET，`capu` 走金智 `kbapp` 4 接口；本件强制 `gztrc.edu.cn:17232`（拒绝 `17230` 旧版端口与无端口页面），读 `user=` Cookie 取 `userName`（不写入输出），并发 `selectCurrentXnXq`（失败不阻断）与 `selectXnXqListTy` 后再 `POST studentCourseSchedule`。
2. **星期编码与节次拆段**：本件保留上游联奕 `weekCode` 映射（`'1'→7, '2'→1 ... '7'→6`）；`parseTimeSegments()`（第 232–284 行）支持将 `"1,2,5,6"` 等不连续节次按连续段拆分为多个区间，同时兼容 `"1,2,3"` / `"1-2"` / `"3"`。
3. **周次解析**：`parseWeeksText()`（第 286–360 行）在上游分号与 `"2-16 双"`/`"3-17 单"` 基础上兼容逗号/顿号分隔、单双周前后缀与裸单双、整串末尾单双全局生效、「共 N 周」与学分/序号剥离、防 `3-204` 等数字教室误吞以及超 30 周截断/跳过。
4. **节次时间策略**：本件内置上游 10 节表（`08:00–20:40`，第 9 节 `19:00` 与空课默认 `18:30` 不同），故始终输出 `periodTimes`；当 `maxPeriod > 10` 时按 H3 补齐（第 11–13 节顺推至 `20:45–23:10`，第 14 节越 `23:59` 截停并提醒）。

## 5. 上游删改清单及理由

- 删去 `showSingleSelection` 选学期弹窗、`shiguangBridge` 保存回调（`saveCourseConfig`/`savePresetTimeSlots`/`saveImportedCourses`）、`showToast`、`notifyTaskCompletion` 与控制台日志：空课由宿主统一预览保存且要求无弹窗自动选定学期。
- 删去 ES6+ 语法（`const`/`let`/`for..of`/箭头函数/`async`/`await`/`Array.from`/`startsWith`），全量改为 ES5 与 Promise 链以适配 Rhino 1.8.0 与旧版 WebView。
- 补全零请求入口守卫（严格 `17232` 端口、登录路径 `/login`/`/authserver`/`/cas`/`/sso`/`/oauth`/`/pass` 与 SPA hash、可见密码框及可见同源子框架）、缺/非法 `user` Cookie 零请求报错、8 秒 `AbortController` 超时、`redirect: 'manual'` 拦截与白名单裁剪。
- 修复上游 `parseSection` 对 `"1,2,5,6"` 直接取首尾合并成 `1-6` 的潜在错误，改为 `parseTimeSegments()` 按连续段拆分后在同课同师同地点同星期同周次内合并相邻/重叠节次，不同教师保持独立不合并。
- 补充 `ksrq` 回退对齐周一与合理性校验（缺失或异常按学期/日期推算周一并提醒）、占位词转 `null` 并汇总、超 30 周截断/跳过、20 字 `shortName()` 截短与满 20 条提醒汇总。

## 6. 变异测试记录

在系统临时目录 `C:/Users/23703/AppData/Local/Temp/gztrc-port43/mut/<case>/gztrc` 复制本目录修改 `parse.js` 并跑 `check.js`，6 处全部变红（exit 1），跑完已清理删除临时目录 `gztrc-port43`：

| # | 变异点 | 变红用例 |
|---|---|---|
| 1 | `parse.js` 第 270 行 `parseTimeSegments()` 连续判断 `nums[j] === end + 1` 改为 `true`（取消 `"1,2,5,6"` 拆段） | `noncontiguous-time-and-merge` `DIFF`（`RESULT: FAIL (1)`） |
| 2 | `parse.js` 第 577 行 `ckey` 去掉 `slotItem.teacher`（错误合并不同教师） | `noncontiguous-time-and-merge` `DIFF`（`RESULT: FAIL (1)`） |
| 3 | `parse.js` 第 313 行禁用 `trailingAll` 整串末尾单双全局标记 | `weeks-forms` `DIFF`（`RESULT: FAIL (1)`） |
| 4 | `parse.js` 第 308–309 行裸单双周前后缀去掉可选 `周?`（退回仅匹配 `[单双]`） | `weeks-forms` `DIFF`（`RESULT: FAIL (1)`） |
| 5 | `parse.js` 第 29 行 H3 顺推 `EXTEND_CLASS_MINUTES` 从 `45` 改为 `40` | `period-h3`、`overflow` `DIFF`（`RESULT: FAIL (2)`） |
| 6 | `parse.js` 第 227 行 `warningsOut()` 溢出计数 `allWarnings.length - (MAX_WARNINGS - 1)` 改为 `- MAX_WARNINGS` | `overflow` `DIFF`（`RESULT: FAIL (1)`） |

## 7. 自检与冒烟记录

- 自检：`node D:/NullClass/.test/port-batch5/tools/check.js D:/NullClass/jw-adapters/gztrc` → 8 对手推合成 fixtures（`basic`、`noncontiguous-time-and-merge`、`weeks-forms`、`period-h3`、`start-date-fallbacks`、`placeholders-messy`、`long-warnings`、`overflow`）全部 `MATCH`，`RESULT: PASS`。
- 浏览器冒烟：`$env:NC_PW_CHANNEL='msedge'; python -I -X utf8 D:/NullClass/.test/port-batch43/gztrc/smoke.py all` → **23/23 OK**（`normal-https`、`normal-http`、`fallback-list`、`portal-hidden-pw`、`no-cookie`、`bad-cookie`、`login-path`、`authserver-path`、`cas-path`、`sso-path`、`oauth-path`、`pass-path`、`login-hash`、`visible-pw`、`iframe-visible-pw`、`old-port-17230`、`no-port`、`other-host`、`sched-http-500`、`sched-html-body`、`sched-code-500`、`sched-code-401`、`empty-courses`），全程拦截假站不联网，隐私字段 `SECRETS` 零泄漏。

## 8. 已知风险与未验证项

- **未在真实教务系统验证**：手头无铜仁学院教务账号，未在真实校园网/真机 WebView 环境下实测，接口路径、Cookie 结构与返回字段均依据上游 `GZTRC/gztrc.js` 推演。
- **自动选学期限制**：按要求去掉选学期弹窗，优先取 `selectCurrentXnXq`，失败时自动取 `selectXnXqListTy` 最新有效学期；若需导入历史学期，可在导入后到「学期管理」核对。
- **30 周与 20 节硬上限**：超出第 30 周部分截断（全超跳过），超出第 20 节时段跳过；第 14 节及以后因 H3 顺推越过 `23:59` 不生成 `periodTimes` 项（课程照常导入并提醒）。

签名：0x7E7-2023（批次四十三移植，2026-12-02）
