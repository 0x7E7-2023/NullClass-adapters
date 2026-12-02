# 安全审计 —— 重庆理工大学（cqut，`/api/courseSchedule/*` 同源 POST JSON 接口）

审计对象：`jw-adapters/cqut/` 下的 `manifest.json`（57 行）、`extract.js`（449 行）、`parse.js`（716 行）与 `fixtures/`（8 对合成用例）。
上游：`shiguang_warehouse` 的 `CQUT/cqut_01.js`（518 行，MIT，作者及 `adapters.yaml` 维护者 `Dawn Drizzle`，脚本提交 `ff4ef8d` 2026-08-23，快照 `30a1a15` 2026-12-01）。未修改快照，未在快照目录运行任何程序。

## 0. 通读结论与模板选择

上游 `CQUT/cqut_01.js` 针对重庆理工大学课表站点（`timetable-cfc.cqut.edu.cn`）：登录后通过同源相对路径 `/api/courseSchedule/*` 的 3 个 POST JSON 接口（`getUserInfo`、`getCampusTimeInfo`、`listWeekEvents`）获取用户标识与校区名、校区节次时间及各周课程事件列表。本件参照模板 `jw-adapters/capu/` 与 `jw-adapters/fjpit/` 的入口守卫、限并发超时控制、ES5 纯转换与 `ux-writing` 规范完成移植，严格保留本校 `userID` 内存局域化、缺校区/节次降级、非连续 `sessionList` 拆段及 `yearTerm` 一致性校验逻辑。

## 1. 请求清单（与 `extract.js` 一致）

所有请求均在 `checkEntryGuard()`（`extract.js:108-122`）通过后发出，全部使用同源相对路径（`USER_INFO_PATH` / `CAMPUS_TIME_PATH` / `WEEK_EVENTS_PATH`，`extract.js:19-21`）。`apiPost()`（`extract.js:131-200`）固定设置 `method: 'POST'`、`credentials: 'include'`、`cache: 'no-store'`、`redirect: 'manual'`，携带 `Accept` 与 `Content-Type: application/json`，启用单请求 `8s` `AbortController` 超时并在 `finish()`（`extract.js:162-167`）中 `clearTimeout`。

### 入口零请求拦截（`extract.js:47-122`）
- 主机与端口校验（`checkEntryGuard()` `extract.js:108-118`）：仅允许 `http:` / `https:`、`hostname === 'timetable-cfc.cqut.edu.cn'` 及标准端口（`''` / `'80'` / `'443'`），否则零请求报错。
- 登录态路由与可见密码框检查（`isLoginRoute()` `extract.js:98-106`、`hasVisiblePassword()` `extract.js:77-96`、`isElementVisible()` `extract.js:47-75`）：
  - `pathname` 匹配 `/\/(?:login|authserver|cas|sso|oauth|pass)(?:\/|$|[._-])/`（仅查 `pathname` 忽略 query，放行 `?loginFrom=portal`）；
  - SPA `hash` 去 `?` 后匹配 `#/login`、`#/auth/login` 等登录路由；
  - 当前页及可见同源 `iframe`/`frame`（校验 `getBoundingClientRect` 宽高 > 0）内存在可见 `<input type="password">`（检查 `getClientRects().length > 0` 且自身与祖先无 `hidden`/`aria-hidden="true"`/`display:none`/`visibility:hidden`/`opacity:0`）→ 零请求报登录提示。

### 同源 3 接口请求（`extract.js:281-447`）
| 顺序 | 方法 | 路径 | 请求体 | 失败处理 |
|---|---|---|---|---|
| 1 | POST | `/api/courseSchedule/getUserInfo` | `{}` | 仅取内存局部变量 `userID` 与 `campusName`；401/403/HTML/`opaqueredirect` 报登录失效，缺失 `username` 报错 |
| 2a | POST | `/api/courseSchedule/listWeekEvents` | `{"userID":"…","weekNum":null,"yearTerm":null}` | 与 2b 并发；自动选定 `overview.yearTerm` 或 `yearTermList` 首项，均为空报错 |
| 2b | POST | `/api/courseSchedule/getCampusTimeInfo` | `{"campusName":"…"}` | 仅当 `campusName` 非空时并发请求（无 `campusName` 直接跳过并置 `timeSlotsFailed: true`）；遇 401/403/HTML/`opaqueredirect` 报登录失效，其余非 2xx 或超时降级置 `timeSlotsFailed: true` |
| 3 | POST | `/api/courseSchedule/listWeekEvents` | `{"userID":"…","weekNum":"1","yearTerm":"…"}` | 校验响应 `yearTerm`（非空且不等于选定 `yearTerm` 则报错）；从 `weekList` 取有效正整数（补充 `1`）并提取首周 `weekDayList[0].weekDate` 与 `eventList` |
| 4 | POST | `/api/courseSchedule/listWeekEvents` | `{"userID":"…","weekNum":w,"yearTerm":"…"}` | 对除第 1 周外在 `1..30` 内的周次按每批 3 个、总截止 `20s`（`TOTAL_DEADLINE_MS`）并发抓取；429/5xx 且余量 `> 5s` 重试 1 次；返回 `yearTerm` 不一致或 401/403/HTML/`opaqueredirect` 直接报错；部分周失败记入 `failedWeeks`，`failedWeeks.length > Math.floor(restWeeks.length / 2)` 直接报错 |

`parse.js` 为纯函数，在 Rhino 1.8.0 中执行，不发网络请求，不碰 DOM/存储/桥。

## 2. 读了什么、交出什么（逐字段白名单）

- **用户标识与校区边界（`extract.js:281-320`）**：`getUserInfo` 返回的 `username` 仅作内存局部变量 `userID`、`userCustomSetting.campusName` 仅作 `campusName` 用于后续请求参数，**绝不写入输出 JSON、报错信息或 fixtures**。
- **`extract.js` 输出白名单（`extract.js:220-265, 433-444`）**：
  - `semester`：`{ yearTerm, firstWeekDate, weekList, failedWeeks, timeSlotsFailed }`；
  - `timeSlots`：`[{ sessionNum, startTime, endTime }]` 或 `null`；
  - `events`（跨周精确去重）：`[{ eventName, memberName, address, weekDay, sessionStart, sessionLast, sessionList, weekList }]`；
  - `now`：本机日期（`yyyy-MM-dd`）。
- **不读取也不交出**：页面正文、密码框输入值、`localStorage`/`sessionStorage`/`document.cookie` 文本，以及响应中夹带的学号、姓名、身份证号、手机号、院系等个人身份字段。

## 3. 移植手册 §5 八条逐条结论

1. **不碰凭据**：通过。密码框仅检测可见性不读值，不读取本地存储或 Cookie 文本。
2. **不外发**：通过。仅有上述 `timetable-cfc.cqut.edu.cn` 同源 `/api/courseSchedule/*` 请求，无 `sendBeacon` / `WebSocket` / `new Image` / 第三方域名；`allowHosts: []`。
3. **请求域可控**：通过。`manifest.json` 明确声明 `loginUrl` 与 `scheduleUrlHint`（均为 `https://timetable-cfc.cqut.edu.cn/`），`allowHosts: []`，无通配符。
4. **只读课表**：通过。仅查 `getUserInfo`（仅取 `username` 与 `campusName` 作请求参数）、`getCampusTimeInfo` 与 `listWeekEvents`，不查成绩、学籍或个人档案接口。
5. **不埋点**：通过。无统计、上报、遥测或控制台上报。
6. **不 eval 远程代码**：通过。无 `eval`、`new Function`，仅对响应文本调用 `JSON.parse()`。
7. **不写页面**：通过。仅在 `extract.js` 只读检查位置与元素可见性，不改 DOM、不填表、不触发点击。
8. **不依赖硬编码秘密**：通过。无硬编码学号、密码或令牌；fixtures 与冒烟全部使用合成数据，`userID`/`campusName` 与 PII 零泄漏。

## 4. 与模板 `capu` / `fjpit` 的差异

- 相比 `capu`：`capu` 为金智 EMAP `jwapp` 表单提交 4 接口，通过起止时间反查节次号并解析富文本单元格；本件为 `/api/courseSchedule/*` POST JSON 3 接口，无富文本课程字符串，重点在 `userID`/`campusName` 零泄漏隔离、非连续 `sessionList` 整数拆段、`firstWeekDate`（`MM/DD`）结合 `yearTerm` 推算年份及学期锚点兜底。
- 相比 `fjpit`：`fjpit` 为跨源 CORS 接口并从 Pinia 读 `ba-token` 携带 `server: 1` 及休息行重编号；本件为同源 Cookie 接口（`allowHosts: []`），`parseTimeSlots()`（`parse.js:229-266`）按 `sessionNum` 去重排序校验 `1..M` 连续且 `prevEnd <= curStart`，并对非连续 `sessionList`（如 `[1,2,5,6]`）按连续整数段拆分为独立上课安排。

## 5. 上游删改清单及理由

- 删除：上游 `selectYearTerm` 交互弹窗、`shiguangBridge` toast/保存桥、`console.error` 日志，以及 `const`/`let`/箭头函数/`async`/`await`/`for..of`/`Set`/`Map`/`padStart`/`Array.from`/`?.`/`??` 语法。理由：空课要求自动取当前学期、ES5 兼容 Rhino 1.8.0 与旧 WebView、由宿主统一预览保存。
- 改进与修 bug：
  1. **入口零请求守卫与认证异常识别**（`extract.js:47-200`）：补全标准端口校验、只查 `pathname`/去问号 `hash` 放行 `?loginFrom=portal` 及同源可见 iframe 密码框；`apiPost()` 对 `401`/`403`/`opaqueredirect`/HTML 响应标记 `authExpired: true`，确保即便在可降级的 `getCampusTimeInfo` 中遇到登录失效也立即报错而不吞错。
  2. **隐私隔离与弹性降级**（`extract.js:281-445`）：`userID` 与 `campusName` 绝不写入输出或报错信息；缺失 `campusName` 时直接跳过 `getCampusTimeInfo` 并置 `timeSlotsFailed: true`；周请求按每批 3 个、20s 总截止（`429`/`5xx` 且余量 `> 5s` 重试 1 次），校验 `yearTerm` 一致性，仅半数以上失败才报错。
  3. **学期名、开学日与节次校验**（`parse.js:229-273, 529-655`）：`YYYY-YYYY-N` 格式化为 `"YYYY-YYYY学年 第N学期"`，非标准串保留、空按 `now` 推导并提醒；`firstWeekDate`（`MM/DD`）结合 `yearTerm` 拼出合法日期后对齐周一，缺失/非法按学期锚点（`'1'`→`09-01`、`'2'`→`02-20`）或 `now` 推算周一；节次时间无效/失败时省略 `periodTimes`（`maxPeriod > 12` 基于内置 12 节表 H3 顺推至越 `23:59` 截停）。
  4. **非连续节次拆段与聚合汇总**（`parse.js:276-485, 658-697`）：`extractSessionRanges()` 支持 `sessionList` 按连续整数段拆段及 `sessionStart + sessionLast` 回落；`weekList` 过滤 `1..30` 并提醒；占位词（含 `未知/待定/暂无/无/未指定/未安排/空`）转 `null`；同课同师同地同星期按周合并相邻/重叠节次（不同教师不合并）；动态原文过 `shortName()` 截到 20 字，提醒满 20 条于第 20 条准确汇总。

## 6. 自检、变异测试与冒烟记录

- **自检**：`node D:/NullClass/.test/port-batch5/tools/check.js D:/NullClass/jw-adapters/cqut` → 8 对合成 fixtures（`basic`、`noncontiguous-sessions-and-merge`、`timeslots-invalid-and-h3`、`weeks-over30-and-partial-fail`、`start-date-fallbacks`、`placeholders-messy`、`long-warnings`、`overflow`）全部 `MATCH`，`RESULT: PASS`。
- **变异测试**：在 `C:/Users/23703/AppData/Local/Temp/cqut-port44/cqut` 副本对 `parse.js` 注入 5 处变异并跑 `check.js`，5 处全部变红（exit 1），临时目录已清理删除：
  - `M1_noncontiguous_sessions`（`extractSessionRanges()` 禁用非连续 `sessionList` 拆段，首尾直接合并）：`noncontiguous-sessions-and-merge` `DIFF`（`RESULT: FAIL (1)`）。
  - `M2_merge_diff_teachers`（`ckey` 去掉 `slotItem.teacher` 错误合并不同教师）：`noncontiguous-sessions-and-merge` `DIFF`（`RESULT: FAIL (1)`）。
  - `M3_timeslots_overlap_allow`（`parseTimeSlots()` 关闭 `prevEnd > curStart` 冲突校验）：`timeslots-invalid-and-h3` `DIFF`（`RESULT: FAIL (1)`）。
  - `M4_h3_minutes`（H3 顺推 `CLASS_MINUTES` 从 `45` 改为 `40`）：`timeslots-invalid-and-h3` `DIFF`（`RESULT: FAIL (1)`）。
  - `M5_overflow_count`（`warningsOut()` 溢出计数 `allWarnings.length - (MAX_WARNINGS - 1)` 改为 `allWarnings.length - MAX_WARNINGS`）：`overflow` `DIFF`（`RESULT: FAIL (1)`）。
- **浏览器冒烟**（`$env:NC_PW_CHANNEL='msedge'; python -I -X utf8 D:/NullClass/.test/port-batch44/cqut/smoke.py all`）：**17/17 OK**（`normal`、`no-campus`、`time-info-500`、`time-info-500-h3`、`partial-weeks-retry`、`majority-weeks-fail`、`yearterm-mismatch`、`auth-401`、`auth-html`、`auth-redirect`、`portal-hidden-pw`、`login-path`、`login-hash`、`login-pw-vis`、`login-iframe-pw`、`other-host`、`bad-port`），`userID`、`campusName` 及 5 项伪造 PII 零泄漏。

## 7. 已知风险与未验证项

- 无重庆理工大学真实教务账号，未在真实校园网/统一身份认证/真机 WebView 环境实测；接口路径、请求参数与响应字段均依据上游 `CQUT/cqut_01.js` 静态代码。
- 本件按自动导入原则自动选用接口返回的 `overview.yearTerm`（或 `yearTermList` 首项），未弹窗切换历史学期；若用户需导入历史学期，可在教务页面切换后再次提取。
- 若教务系统返回非标准的 `firstWeekDate` 格式或跨学年 1 月开学的第 1 学期未按 `yearTerm` 起始年编排，可能触发回退至学期锚点（`09-01` / `02-20`）并在 `warnings` 中提示用户于「学期管理」核对。

0x7E7-2023（批次四十四移植，2026-12-02）
