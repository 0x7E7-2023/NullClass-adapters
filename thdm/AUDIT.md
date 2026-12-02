# 安全审计 —— 南昌科技职业大学（thdm，联奕科技教务 19995 端口）

审计对象：`jw-adapters/thdm/` 下的 `manifest.json`（57 行）、`extract.js`（450 行）、`parse.js`（772 行）与 `fixtures/`（8 对合成用例）。
上游：`shiguang_warehouse` 的 `THDM/THDM_01.js`（252 行，MIT，作者及 `adapters.yaml` 维护者 `HOLLOWDREAM`，脚本提交 `80ba8f4` 2026-08-31，快照 `30a1a15` 2026-12-01）。未修改快照，未在快照目录运行任何程序。

## 0. 通读结论与模板选择

上游 `THDM/THDM_01.js` 为联奕科技教务（`http://jw.tellhowedu.com:19995/`）同源 3 接口取数。本件参照 `jw-adapters/capu/`（入口守卫、8s 超时与 3 并发 20s 批处理、完整周次解析及提醒收口）与 `jw-adapters/hust/`（同课同师同地同星期按周合并相邻/重叠节次、内置 12 节 H3 顺推与 `clipText` 防代理对截断）完成移植。

## 1. 请求清单（与 `extract.js` 逐行对应）

所有请求均在 `inspectLocation()`（`extract.js:113-126`）通过校验后发出，全部使用同源相对路径（`SEMESTER_PATH` / `QUERY_WEEK_PATH` / `SCHEDULE_PATH`，`extract.js:23-25`），`requestJson()`（`extract.js:128-213`）固定携带 `credentials: 'include'`、`cache: 'no-store'`、`redirect: 'manual'`、`'X-Requested-With': 'XMLHttpRequest'`，启用 `8s` `AbortController` 超时并在 `finish()` 中 `clearTimeout`。不伪造 `Origin` / `Referer` 请求头。

### 入口零请求拦截（`extract.js:52-126`）
- 协议、主机与端口检查（`inspectLocation()` `extract.js:119-121`）：仅允许 `http:` / `https:`、`hostname === 'jw.tellhowedu.com'` 且 `port === '19995'`，否则零请求报错。
- 登录态检查（`isLoginRoute()` `extract.js:104-111`、`hasVisiblePassword()` `extract.js:82-102`、`isElementVisible()` `extract.js:52-80`）：
  - `pathname` 与去 `?` 后 SPA `hash` 匹配 `/login`、`/authserver`、`/cas`、`/sso`、`/oauth`/`/oauth2`、`/pass` 登录路由（不扫 query，放行 `?loginFrom=portal`）；
  - 当前页及可见同源 `iframe`/`frame`（递归深度 ≤4）内存在可见 `<input type="password">`（检查 `getClientRects().length > 0`、框架宽高 >0 且自身与祖先无 `hidden`/`aria-hidden="true"`/`display:none`/`visibility:hidden`/`opacity:0`）→ 零请求报登录提示。

### 同源 3 接口请求（`extract.js:327-449`）
| 顺序 | 方法 | 路径与参数 | 用途 | 失败处理 |
|---|---|---|---|---|
| 1 | `GET` | `/api/baseInfo/semester/selectCurrentXnXq?_t=<ts>` | 读取 `data.semester` 与 `data.ksrq` | 失败或缺失 `semester` 时由 `inferSemesterCode()`（`extract.js:44-50`）按当前日期动态推算 `Y-(Y+1)-1` / `(Y-1)-Y-2`（1 月归上一学年第一学期），置 `ksrq: null, source: 'inferred'`，不阻断主流程 |
| 2 | `GET` | `/api/arrange/teacherServer/queryWeek?schoolYear=<semester>&_t=<ts>` | 读取教学周列表 | 校验 `code === 200 && Array.isArray(data)`，过滤 1..30 正整数去重排序（记录超 30 周标记 `over30QueryWeeks`）；空数组或失败直接抛大白话错 |
| 3 | `POST` | `/api/arrange/CourseScheduleAllQuery/studentCourseSchedule?_t=<ts>`，JSON 体 `{ studentId: '', oddOrDouble: 1, source: 'xs', semester, weeks: [w], queryType: 'single' }` | 逐周拉取排课格子 | 按 `BATCH_SIZE = 3` 并发、总耗时上限 `20s`（`TOTAL_DEADLINE_MS`）抓取；单周失败或超时未请求记入 `failedWeeks`，全部周次均失败才报错 |

## 2. 读了什么、交出什么（逐字段白名单）

- **`extract.js` 输出白名单（`extract.js:237-318, 439-446`）**：
  - `semester`：`{ code, ksrq, source }`（`source` 为 `'api'` 或 `'inferred'`）；
  - `queryWeeks`：去重排序后的 `1..30` 整数周次列表；
  - `over30QueryWeeks`：布尔标记，指示 `queryWeek` 响应中是否出现 >30 的周次；
  - `failedWeeks`：请求失败或超时未请求的周次编号列表；
  - `slots`（经 `pickSlot()` / `pickCourse()` / `dedupSlots()` 白名单过滤并按 `queryWeek + timeCode + weekCode + courseName + teacherName + classroomName + weeks` 去重）：`[{ queryWeek, timeCode, startTime, endTime, weekCode, courses: [{ courseName, teacherName, classroomName, weeks }] }]`；
  - `now`：本机日期（`yyyy-MM-dd`，`localTodayIso()` `extract.js:40-42`）。
- **不读取也不交出**：页面正文、Cookie 文本、`localStorage`/`sessionStorage`、密码框输入值，以及接口响应中夹带的任何个人身份字段（`xh`、`xm`、`sfzh`、`sjh`、`studentId`、`userId`、`studentName`、`deptName`、`ryid` 等）。
- **`parse.js` 消费与输出**：仅消费上述白名单对象并输出标准 `specVersion: 1, kind: 'schedule'` 载荷。

## 3. 移植手册 §5 八条逐条结论

1. **不碰凭据**：通过。密码框仅通过 `getClientRects()` 与计算样式判断可见性，不读输入值、不读存储与 Cookie 文本。
2. **不外发**：通过。仅有上述 `jw.tellhowedu.com:19995` 同源相对路径请求，无 `sendBeacon` / `WebSocket` / `new Image` / 第三方域请求；`allowHosts: []`。
3. **请求域可控**：通过。`manifest.json` 明确声明 `loginUrl` 与 `scheduleUrlHint`（均为 `http://jw.tellhowedu.com:19995/`），`allowHosts: []`，无通配符。
4. **只读课表**：通过。仅查 `selectCurrentXnXq`、`queryWeek`、`studentCourseSchedule`，不查成绩、学籍、缴费或个人档案。
5. **不埋点**：通过。无统计、遥测或控制台上报。
6. **不动态执行远程代码**：通过。无 `eval`、`new Function`，仅对响应文本做 `JSON.parse`。
7. **不写页面**：通过。仅只读检测 `window.location` 与密码框可见性，不改 DOM、不填表、不触发提交。
8. **不依赖硬编码秘密**：通过。无硬编码学号、密钥或令牌；fixtures 与冒烟全部使用合成数据，PII 零泄漏验证通过。

## 4. 与模板的主要差异

- **相比 `capu`**：`capu` 为金智 EMAP `jwapp/sys/kbapp` 4 个表单接口与 HTML 详情分段解析，本件为联奕科技 `19995` 端口 3 个 JSON 接口（`GET` 学期与周次 + `POST JSON` 按周课表）；本件入口守卫增加强端口校验 `port === '19995'` 与 `/sso`、`/oauth`/`/oauth2`、`/pass` 路由拦截；`parse.js` 以单节 `timeCode`（`start === end`）收集校方节次时间并显式识别块级 `1_2`/`3_4` 编码，结合 `hust` 风格的按周合并相邻/重叠节次算法，支持 `weekCode`（`1→7`、`2..7→weekCode-1`）与空 `c.weeks` 回落 `queryWeek`。
- **相比 `hust`**：`hust` 为单次 `GET /LsController/findNameCourse` 且无校历接口与节次时间表；本件为 3 步接口（含 3 并发 20s 批处理与部分周降级 `failedWeeks`），有 `selectCurrentXnXq` 返回 `ksrq` 与单节 `startTime`/`endTime` 校验，缺失或仅块级编码时再回落 `now` 推算与默认 12 节 / H3 顺推。

## 5. 上游里删改的内容及理由

- **删除**：上游 `runImportFlow()` 里的 `shiguangBridge` toast/保存桥、`notifyTaskCompletion()`、`console.error`、`Origin`/`Referer` 伪造请求头、硬编码默认学期 `'2026-2027-1'` 与硬编码开学日期 `'2026-09-01'`，以及 ES6+ 语法（`const`/`let`/箭头函数/`async`/`await`/展开运算符/`Set`/`Map`/`Array.from`/`includes`）。理由：由空课宿主统一预览保存、禁止伪造请求头与硬编码学期日期，并兼容 Rhino 1.8.0 与旧 WebView。
- **修复与改进**：
  1. **修复块级 `timeCode` 节次时间错位 bug**（`parse.js:336-386` `collectPeriodTable()`）：上游直接用 `timeCode.split('_')[0]` 当节号存时间，遇到 `1_2`/`3_4` 会缺偶数节；移植件仅采纳连续 `1..N` 且格式合法、无同节冲突、递增不重叠的单节（`start === end`）时间，块级编码或残缺冲突则省略（`maxPeriod > 12` 基于内置 12 节表 H3 顺推）并明确提醒。
  2. **完整周次解析与空周次回落**（`parse.js:277-334, 448-477` `readWeekDescription()`）：上游 `parseWeeks()` 只认逗号与 `-`；移植件支持顿号/分号/全角、单双前缀后缀、裸单双、整串末尾 `(单周)`/`(双周)`、「共 N 周」、节次/学分/序号剥离及超 30 周截断，并在 `c.weeks` 为空或未完全认出时回落 `[slot.queryWeek]`。
  3. **学期与开学日校验与动态推算**（`extract.js:44-50, 327-345`；`parse.js:148-186, 614-639`）：`selectCurrentXnXq` 失败按当前日期推算学期；`ksrq` 截取日期后对齐周一并做 `isReasonableStartDate()` 合理性校验，不合理或缺失按 `now` 推算周一并提醒。
  4. **入口守卫与并发超时控制**（`extract.js:52-213, 376-447`）：零请求拦截非 `jw.tellhowedu.com:19995`、登录路径与可见密码框（含可见同源 iframe）；单请求 8s `AbortController` 超时并 `clearTimeout`，按周 3 并发 20s 总截止与 `failedWeeks` 降级，完整字段去重。
  5. **合并、占位词与提醒规范**（`parse.js:58-80, 492-611, 710-753`）：按周合并相邻/重叠节次、不同教师不合并、占位词转 `null`、动态原文经 `shortName()`（`clipText`）截到 20 字、满 20 条于第 20 条准确汇总未显示条数。

## 6. 自检、变异测试与冒烟记录

- **自检**：`node D:/NullClass/.test/port-batch5/tools/check.js D:/NullClass/jw-adapters/thdm` → 8 对合成 fixtures（`basic`、`block-timecode-fallback`、`weeks-forms`、`period-h3`、`start-date-and-term-inferred`、`placeholders-messy`、`long-warnings`、`overflow`）全部 `MATCH`，`RESULT: PASS`。
- **变异测试**：在 `C:/Users/23703/AppData/Local/Temp/thdm-port43/mut` 副本上注入 5 处变异并跑 `check.js`，5 处全部变红（exit 1），临时目录已清理删除：
  - `M1_block_timecode`（`parse.js:347` 禁用 `collectPeriodTable` 块级 `tc.start !== tc.end` 过滤）：`basic`、`block-timecode-fallback`、`weeks-forms`、`period-h3` `DIFF`（`RESULT: FAIL (6)`）。
  - `M2_weekcode_sunday`（`parse.js:274` `parseWeekCode` 取消 `1→7、2..7→wc-1` 映射）：8 对 fixtures 全部 `DIFF`（`RESULT: FAIL (10)`）。
  - `M3_trailing_global`（`parse.js:304` `readWeekDescription` 禁用整串末尾 `(单周)` 全局标记）：`weeks-forms` `DIFF`（`RESULT: FAIL (3)`）。
  - `M4_h3_minutes`（`parse.js:25` H3 顺推 `CLASS_MINUTES` 从 `45` 改为 `50`）：`period-h3` `DIFF`（`RESULT: FAIL (3)`）。
  - `M5_overflow_count`（`parse.js:750` 溢出汇总 `allWarnings.length - (MAX_WARNINGS - 1)` 改为 `allWarnings.length - MAX_WARNINGS`）：`overflow` `DIFF`（`RESULT: FAIL (3)`）。
- **浏览器冒烟**（`$env:NC_PW_CHANNEL='msedge'; python -I -X utf8 D:/NullClass/.test/port-batch43/thdm/smoke.py all`）：**18/18 OK**（`normal`、`semester-fail-infer`、`queryweek-fail`、`queryweek-empty`、`partial-weeks`、`all-weeks-fail`、`portal-hidden-pw`、`login-path`、`login-authserver`、`login-cas`、`login-sso`、`login-oauth`、`login-pass`、`login-hash`、`login-pw-vis`、`login-iframe-pw`、`wrong-port`、`other-host`，9 项伪造 PII `SECRETS` 零泄漏）。

## 7. 已知风险与未验证项

- 无南昌科技职业大学真实教务账号，未在真实校园网/统一身份认证/真机 WebView 环境下实测，全部接口路径、请求参数与响应格式均基于上游 `THDM/THDM_01.js` 静态代码推演。
- 上游 `studentCourseSchedule` 请求体固定 `studentId: ''`、`oddOrDouble: 1`、`source: 'xs'`、`queryType: 'single'`，若部分年级或校区接口要求非空 `studentId` 或不同端口映射，需以实测为准调整。
- 若教务 `queryWeek` 返回非连续教学周或 `ksrq` 与实际校历存在偏差，总周数与开学周一可能需用户在「学期管理」内微调；超过第 30 周与第 20 节的排课按硬上限截断或跳过并提醒。

0x7E7-2023（批次四十三移植，2026-12-02）
