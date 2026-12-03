# 安全审计 —— 重庆工程学院（cqie，Bearer 同源只读接口）

审计对象：`jw-adapters/cqie/` 下的 `manifest.json`（59 行）、`extract.js`（608 行）、`parse.js`（971 行）与 `fixtures/`（8 对合成用例）。
上游：`shiguang_warehouse` 的 `CQIE/cqie_01.js`（430 行，MIT，作者及 `adapters.yaml` 维护者 `haha12358`，脚本提交 `e78acad` 2026-08-30，快照 `30a1a15` 2026-12-01）；上游 `adapters.yaml` 的 `import_url` 为 `https://i.cqie.edu.cn/`（作为 `manifest.json` 的 `loginUrl`），`scheduleUrlHint` 为 `https://njw.cqie.edu.cn/`，`allowHosts` 为 `["njw.cqie.edu.cn"]`。快照目录未作修改且未在其内运行任何程序。

审计方式：逐行核对上游脚本、`adapters.yaml` 与移植件；运行 `check.js`（8 对人工手推期望 fixtures 经 Rhino 1.8.0 实跑、载荷校验、ES5 与控制字节扫描、`allowHosts` 校验）、在系统临时目录完成 7 处变异测试并清理、再用 Playwright（Edge）假教务站实跑 `extract.js` + Rhino `parse.js`（34 个场景，不联网）。

## 0. 平台与模板

- 上游为重庆工程学院新教务系统（`https://njw.cqie.edu.cn/`）Bearer 同源只读接口（已彻底删除上游 `POST /api/userserver/user-switch-session` 写操作）。
- 参照模板 `jw-adapters/qhnu/`、`jw-adapters/huat/` 与 `jw-adapters/cust/`（零请求入口守卫、可见密码框及可见同源子框架递归检查、不扫 query 放行 `?loginFrom=portal`、8 秒 `AbortController` 超时、`redirect: 'manual'` 拦截、多形态周次与 `3-204` 防吞并、非正整数休息行过滤与整表回退、H3 顺推至 `23:59` 截停、不同教师不合并）。

## 1. 请求域与请求清单（与代码逐条对应）

`extract.js` 在发起任何请求前先执行 `checkEntryGuard()`（第 155–166 行）与 `readToken()`（第 168–190 行）：
- 强制 `location.hostname.toLowerCase() === 'njw.cqie.edu.cn'`、`location.protocol` 为 `http:` 或 `https:`、端口为标准端口（`''`、`'80'` 或 `'443'`）；明确拒绝 `i.cqie.edu.cn` 统一门户、非标准端口及其他主机，不满足则零请求抛错。
- 调用 `isLoginRoute(loc.pathname, loc.hash)`（第 136–153 行，仅查 `pathname` 与去 `?` 后的 SPA `hash`，命中 `/login`、`/authserver`、`/cas`、`/sso`、`/oauth`、`/pass` 或对应 hash 路由时拦截，不扫 query，放行 `?loginFrom=portal`）与 `hasVisiblePassword(window.document, window, 0)`（第 113–134 行，结合 `isNodeVisible()` 第 82–111 行过滤 `hidden`/`aria-hidden="true"`/`display:none`/`visibility:hidden`/`opacity:0` 与 0 宽高子框架，递归检查可见同源 `iframe`/`frame` 内的可见密码框）；命中则零请求抛错。
- 仅按 `localStorage` → `sessionStorage` 顺序读取 `cqu_edu_ACCESS_TOKEN` / `cqu_edu_CURRENT_TOKEN`（`readToken()` 第 168–190 行，去除双引号 `"`），缺失或空白时零请求报登录提示，绝不写入输出或报错。

`allowHosts` 为 `["njw.cqie.edu.cn"]`（因 `loginUrl` 为门户 `https://i.cqie.edu.cn/`，教务数据主机为 `https://njw.cqie.edu.cn/`）。全文件通过 `requestJson()`（第 234–305 行，同源相对路径、`credentials: 'include'`、`cache: 'no-store'`、`redirect: 'manual'`、8 秒 `AbortController` 超时及完成时 `clearTimeout`、请求头携带 `Authorization: Bearer <token>`）按以下清单发起只读请求（401/403/HTML/`opaqueredirect` 均立刻阻断报错）：

| 顺序 | 方法 | 路径与参数 | 干什么 | 取不到或失败时 |
|---|---|---|---|---|
| 1 | `GET` | `/api/resourceapi/session/info-detail` | 必选；提取 `curSessionId` 与 `sessionFinder` `[{ id, name }]` | 401/403/HTML/`opaqueredirect`/非 2xx/格式异常均报错中止 |
| 2 | `GET` | `/api/timetable/optionFinder/session-release-schedule` | 可选；提取已发布课表学期 `[{ id, name, beginDate }]` | 鉴权异常立即报错；其余错误降级使用 `sessionFinder` |
| 3 | `GET` | `/api/resourceapi/session/list` | 可选；提取 `sessionVOList` `[{ id, beginDate }]` 补全日期 | 鉴权异常立即报错；其余错误降级按现有日期或学期名排序 |
| 4 | `GET` | `/authserver/simple-user` | 按需只读；当 `USER_INFO` / `*_USER_INFO` 缓存无有效学号时取 `code`/`userCode`/`account`（经 `isPlausibleStudentId()` 校验） | 鉴权异常立即报错；仍取不到学号则报登录提示，学号绝不进输出 |
| 5 | `GET` | `/api/resourceapi/session/detail/<encodeURIComponent(id)>` | 可选并发；仅提 `beginDate` | 鉴权异常立即报错；其余错误置 `detailFailed: true` 并沿用已有 `beginDate` 或由 `parse.js` 推算 |
| 6 | `GET` | `/api/timetable/course/maxWeek/<encodeURIComponent(id)>` | 可选并发；仅提正整数 `maxWeek` | 鉴权异常立即报错；其余错误置 `null` 由 `parse.js` 按 20 周基准及课表抬高 |
| 7 | `GET` | `/api/resourceapi/timePattern/get-large-period` | 可选并发；展开 `groups[0].periodList`（为空时展平全组），白名单 `{ smallPeriod, startTime, endTime }` | 鉴权异常立即报错；其余错误置 `timeSlotsFailed: true` 由 `parse.js` 省略或按内置 12 节 + H3 补齐 |
| 8 | `POST` | `/api/timetable/class/timetable/stu/schedule-detail?sessionId=<encodeURIComponent(id)>` | 主课表查询（请求体 `JSON.stringify([studentId])`），解包 `classTimetableVOList` | 401/403/HTML/`opaqueredirect` 直接报错不回退；为空或非鉴权失败时回退第 9 项 |
| 9 | `POST` | `/api/timetable/class/timetable/student/my-table-detail?sessionId=<encodeURIComponent(id)>` | 备用课表回退（请求体与结构同第 8 项），经 `pickScheduleItems()`（第 530–545 行）按 8 字段白名单裁剪 | 任何失败均直接报错；返回为空交由 `parse.js` 报空课表 |

`parse.js` 为纯函数，在 Rhino 1.8.0 中执行，不发起网络请求，不碰页面或存储。

## 2. 读了什么、交出去什么（逐字段白名单）

| 数据 | 来源 | 是否带出及去向 |
|---|---|---|
| `cqu_edu_ACCESS_TOKEN` / `cqu_edu_CURRENT_TOKEN` | `readToken()`（`extract.js` 第 168–190 行） | **仅留在内存局部变量 `token` 中**作 `Authorization: Bearer` 请求头，**绝不写入** `extract.js` 输出、报错或测试样例 |
| 学号与用户信息（`USER_INFO`、`*_USER_INFO`、`simple-user`） | `getCachedStudentId()` / `fetchStudentId()`（第 199–226、442–460 行） | **仅留在内存局部变量 `studentId` 中**作课表 `POST` 请求体 `[studentId]`，**绝不写入**输出或报错（冒烟 34 场景零泄漏） |
| 选定学期与日期 | `fetchSessionInfo()` + `fetchSessionBeginDate()` | 只交 `semester: { id, name, beginDate, termInferred, detailFailed }` |
| 最大周数与节次时间 | `fetchMaxWeek()` + `fetchTimeSlots()` | 只交 `maxWeek`（整数或 `null`）、`timeSlotsFailed`、`timeSlots: [{ smallPeriod, startTime, endTime }]` |
| 本机日期 | 浏览器 `Date`（`localTodayIso()` 第 78–80 行） | 只交 `now`（`yyyy-MM-dd`），仅在缺失学期名或日期兜底时使用 |
| 课表行 | `fetchSchedule()` + `pickScheduleItems()`（第 530–572 行） | 仅交 `items: [{ courseName, instructorName, position, roomName, weekDay, periodFormat, teachingWeekFormat, teachingWeek }]`，丢弃其余夹带隐私字段 |
| 密码框 / 成绩 / 学籍 / 缴费 | — | 密码框仅检测可见性不读 `value`；其余模块不请求、不读取 |

`parse.js` 实际消费字段：`semester.{id, name, beginDate, termInferred, detailFailed}`、`maxWeek`、`timeSlotsFailed`、`timeSlots[].{smallPeriod, startTime, endTime}`、`now`、`items[].{courseName, instructorName, position, roomName, weekDay, periodFormat, teachingWeekFormat, teachingWeek}`。

## 3. 移植手册 §5 八条逐条结论

| # | 检查项 | 结论 |
|---|---|---|
| 1 | 不碰凭据 | **过**。不读取密码框输入值、Cookie 或用户密码；按上游契约仅读 `cqu_edu_ACCESS_TOKEN`/`cqu_edu_CURRENT_TOKEN` 与缓存学号用于本校同源只读请求，且绝不写入输出或报错 |
| 2 | 不外发 | **过**。仅向 `njw.cqie.edu.cn` 同源相对路径发课表与基础学期/节次只读请求，无 `sendBeacon`/`WebSocket`/`new Image`/第三方域 |
| 3 | 请求域可控 | **过**。发请求前强制 `hostname === 'njw.cqie.edu.cn'`、标准端口与 `http:`/`https:`；`allowHosts` 精确声明 `["njw.cqie.edu.cn"]`，无通配 |
| 4 | 只读课表 | **过**。彻底删除上游 `user-switch-session` 写接口，仅读学期、节次时间与个人课表，夹带个人信息按白名单丢弃 |
| 5 | 不埋点 | **过**。无任何统计、上报、遥测 |
| 6 | 不 eval 远程代码 | **过**。无 `eval`/`new Function`；仅对接口响应与存储缓存文本做 `JSON.parse` |
| 7 | 不写页面 | **过**。仅只读检测 `window.location`、密码框可见性与只读存储键，不写 DOM、不改表单、不触发提交 |
| 8 | 不依赖用户输入之外的秘密 | **过**。无硬编码密钥、他人学号或固定令牌；fixtures 与冒烟数据全为合成数据 |

静态检查：`extract.js` 与 `parse.js` 全文（含注释）严格符合 ES5，无控制字节、无 UTF-8 BOM，用户可见报错与提醒遵守 `docs/ux-writing.md`。

## 4. 与模板 `qhnu` / `huat` / `cust` 的差异

1. **取数链路与身份定位**：`qhnu` 读 `sys-auth-token` 分页 GET 双接口、`huat` 从 JWT `sub` 取学号、`cust` 无令牌双 GET；本件读 `cqu_edu_ACCESS_TOKEN`/`cqu_edu_CURRENT_TOKEN`（去双引号），按 `USER_INFO` / `*_USER_INFO` 缓存 → `/authserver/simple-user` 取内存局部变量 `studentId`（过滤 `0/200/401/403/404/500` 且长度 ≥ 4），并发拉取 `detail` / `maxWeek` / `get-large-period` 与 `stu/schedule-detail`（为空或非鉴权失败时回退 `my-table-detail`）。
2. **自动选定学期**：优先使用服务端 `curSessionId`（与会话一致，无需调用写接口切换学期）；仅当 `curSessionId` 为空时按 `beginDate`/学期名排序选最新并标 `termInferred: true` 与提醒。
3. **周次与节次规则**：`parse.js` 优先解析 `teachingWeekFormat`（支持区间、逗号、单双周前后缀/裸单双/末尾全局、`共 N 周` 与学分/序号剥离、`3-204` 防吞并），无有效说明时回落 0 基 `teachingWeek` 二进制串（`index + 1`）；`periodFormat` 支持逆序 `"4-3"` 与非连续 `"1,2,5,6"` 拆段；教师拆去 `[...]` 标签与末尾 `-\d+` 工号并保序去重以 `、` 拼接；地点先洗 `position` 再回落 `roomName`。
4. **节次时间校表与回退**：类似 `cust` 整表校验，先过滤 `smallPeriod` 非正整数休息行再校验连续 `1..N`、`HH:mm`、`start < end`、`prevEnd <= curStart`（任一正整数行非法即整表回退）；缺失或整表回退且 `maxPeriod <= 12` 时省略 `periodTimes` 并提醒，`maxPeriod > N`（或省略时 `> 12`）按内置 12 节 + H3 顺推至 ≤`23:59` 截停。

## 5. 上游删改清单及理由

- 彻底删去 `POST /api/userserver/user-switch-session` 切换学期写操作、`showSingleSelection` 选学期弹窗、`showAlert` 确认弹窗、`showPrompt` 手动输入学号弹窗、`shiguangBridge` 保存回调、`showToast` 与控制台日志：空课要求严格只读、无弹窗自动导入（优先 `curSessionId`），避免修改服务端会话状态或在无弹窗环境下阻塞/索要学号。
- 删去 ES6+ 语法（`const`/`let`/`for..of`/箭头函数/`async`/`await`/`??`/可选链/`Set`/`Map`/`replaceAll`/`endsWith`/`flatMap`），全量改为 ES5 与 Promise 链以适配 Rhino 1.8.0 与旧版 WebView。
- 补全零请求入口守卫（限定 `njw.cqie.edu.cn` 标准端口、拒绝 `i.cqie.edu.cn`、检查 `pathname` 与去 `?` 后的 SPA `hash` 登录路由并放行 `?loginFrom=portal`、递归检查可见密码框并过滤隐藏改密弹窗）、缺令牌零请求拦截、8 秒 `AbortController` 超时、`redirect: 'manual'` 与 HTML 阻断（含 `schedule-detail` 鉴权失败直接报错不掩盖）及全白名单裁剪。
- 补齐周次全形态解析与超 30 周截断/跳过、逆序与非连续节次拆段、教师工号/标签清洗与占位词转 `null`、不同教师不合并、`timeSlots` 休息行过滤与整表回退、H3 顺推与 23:59 截停、所有动态原文 `shortName` 20 字截断及满 20 条精确溢出计数。

## 6. 变异测试记录

在系统临时目录 `C:/Users/23703/AppData/Local/Temp/cqie-port45/mut/<case>` 复制本目录修改 `parse.js` 并跑 `check.js`，7 处全部变红（exit 1），跑完已清理删除临时目录 `cqie-port45`：

| # | 变异点 | 变红用例 |
|---|---|---|
| 1 | `parse.js` 第 283 行 `parseExplicitWeeksText()` 禁用 `trailingAll` 末尾全局单双标记 | `weeks-forms-and-over30` `DIFF`（`RESULT: FAIL (2)`） |
| 2 | `parse.js` 第 341 行 `parseBinaryWeeksText()` 将 `var wk = i + 1;` 改为 `var wk = i;`（破坏 0 基约定） | `fallback-endpoint-and-binary-weeks` `DIFF`（`RESULT: FAIL (2)`） |
| 3 | `parse.js` 第 416 行 `parsePeriodFormat()` 连续判断 `nums[j] === end + 1` 改为 `true`（取消 `"1,2,5,6"` 拆段） | `fallback-endpoint-and-binary-weeks` `DIFF`（`RESULT: FAIL (2)`） |
| 4 | `parse.js` 第 438 行 `cleanTeachers()` 删去 `.replace(/-\d+$/, '')`（取消工号清洗） | `teacher-cleaning-and-placeholders` `DIFF`（`RESULT: FAIL (2)`） |
| 5 | `parse.js` 第 661 行 `ckey` 去掉 `slotItem.teacher \|\| ''`（错误合并不同教师） | `basic`、`teacher-cleaning-and-placeholders` `DIFF`（`RESULT: FAIL (3)`） |
| 6 | `parse.js` 第 33 行 H3 顺推 `EXTEND_CLASS_MINUTES` 从 `45` 改为 `40` | `timeslots-invalid-and-h3`、`overflow` `DIFF`（`RESULT: FAIL (3)`） |
| 7 | `parse.js` 第 253 行 `warningsOut()` 溢出计数 `allWarnings.length - (MAX_WARNINGS - 1)` 改为 `- MAX_WARNINGS` | `overflow` `DIFF`（`RESULT: FAIL (2)`） |

## 7. 自检与冒烟记录

- 自检：`node D:/NullClass/.test/port-batch5/tools/check.js D:/NullClass/jw-adapters/cqie` → 8 对手推合成 fixtures（`basic`、`fallback-endpoint-and-binary-weeks`、`weeks-forms-and-over30`、`teacher-cleaning-and-placeholders`、`timeslots-invalid-and-h3`、`no-meta-fallbacks`、`long-warnings`、`overflow`）全部 `MATCH`，`RESULT: PASS`。
- 浏览器冒烟：`$env:NC_PW_CHANNEL='msedge'; python -I -X utf8 D:/NullClass/.test/port-batch45/cqie/smoke.py all` → **34/34 OK**（覆盖 `https`/`http`、`cqu_edu_ACCESS_TOKEN`/`cqu_edu_CURRENT_TOKEN` 引号剥离、缓存 `USER_INFO`/`*_USER_INFO` 与 `/authserver/simple-user` 补取、`curSessionId` 优先与缺省排序推选、`stu/schedule-detail` 空/500 回退 `my-table-detail`、`release`/`list`/`detail`/`maxWeek`/`timePattern` 非鉴权降级、各接口 401/403/HTML/`opaqueredirect` 阻断与主课表鉴权错不回退、无/空令牌、门户 `i.cqie.edu.cn`、外校主机、非标准端口、6 类登录路径与 SPA `#/login`、可见密码框含 iframe、隐藏密码框与 `?loginFrom=portal` 放行、绝不请求 `user-switch-session`、`SECRETS` 零泄漏及空课表报错），全程拦截假站不联网。

## 8. 已知风险与未验证项

- **未在真实教务系统验证**：手头无重庆工程学院教务账号，未在真实校园网/门户跳转/真机 WebView 环境下实测，接口路径、令牌键名与响应结构均依据上游 `CQIE/cqie_01.js` 推演。
- **自动选学期限制**：按只读要求删除 `user-switch-session` 写操作与选学期弹窗，默认导入服务端当前 `curSessionId`（为空时按 `beginDate`/学期名排序取最新）；若用户门户停留于历史学期，建议在教务页面先切到目标学期或导入后到「学期管理」核对。
- **节次时间缺失与超末节**：当校方 `get-large-period` 缺失/非法且课表末节 ≤ 12 时省略 `periodTimes` 由应用按默认 12 节补齐；课表超过学校节次表（或默认 12 节）时按 H3 顺推至 `23:59` 截停，第 15 节及以后不生成时段并在提醒中说明。

签名：0x7E7-2023（批次四十五移植，2026-12-03）
