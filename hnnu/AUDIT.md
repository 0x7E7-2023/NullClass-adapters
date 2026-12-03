# 安全审计 —— 淮南师范学院（hnnu，`X-Access-Token` 分批 GET 接口）

审计对象：`jw-adapters/hnnu/` 下的 `manifest.json`（57 行）、`extract.js`（405 行）、`parse.js`（677 行）与 `fixtures/`（8 对合成用例）。
上游：`shiguang_warehouse` 的 `HNNU/hnnu_01.js`（190 行，MIT，作者及 `adapters.yaml` 维护者 `Haooz`，脚本提交 `943eac2` 2026-09-02，快照 `30a1a15` 2026-12-01）。未修改快照，未在快照目录运行任何程序。

## 0. 通读结论与模板选择

上游 `HNNU/hnnu_01.js` 针对淮南师范学院库表图融合门户（`xxmh.hnnu.edu.cn`）：读取 `localStorage.getItem('token')` 放入 `X-Access-Token` 请求头，依次请求 `/zhxyApi/term/rhptTerm/get/nowTerm` 获取学年与日期、弹窗让用户选学期后，轮询第 1 至 20 周 `/zhxyApi/workhall/api/weeklySchedule` 并按内置 11 节表保存课表。本件参照模板 `jw-adapters/cqut/`、`jw-adapters/ysu/` 与 `jw-adapters/huat/` 的入口零请求守卫、限并发超时控制、ES5 纯转换与 `ux-writing` 规范完成移植，去掉选学期弹窗改用接口返回或日期推算 `termCode`，并修复上游 `mergeCourses` 按 `day-startSection-name` 合并导致不同教师/教室/节次长度被误并的缺陷。

## 1. 请求清单（与 `extract.js` 一致）

所有请求均在 `checkEntryGuard()`（`extract.js:112-126`）与 `readToken()`（`extract.js:128-144`）通过后发出，全部使用同源相对路径（`NOW_TERM_PATH` / `WEEKLY_SCHEDULE_PATH`，`extract.js:23-24`）。`apiGet()`（`extract.js:153-233`）固定设置 `method: 'GET'`、`credentials: 'include'`、`cache: 'no-store'`、`redirect: 'manual'`，携带 `Accept` 与 `X-Access-Token: token`，启用单请求 `8s` `AbortController` 超时并在 `finish()`（`extract.js:183-188`）中 `clearTimeout`。

### 入口零请求拦截（`extract.js:51-144, 269-273`）
- 主机与端口校验（`checkEntryGuard()` `extract.js:112-122`）：仅允许 `http:` / `https:`、`hostname === 'xxmh.hnnu.edu.cn'` 及标准端口（`''` / `'80'` / `'443'`），否则零请求报错。
- 登录态路由与可见密码框检查（`isLoginRoute()` `extract.js:102-110`、`hasVisiblePassword()` `extract.js:81-100`、`isElementVisible()` `extract.js:51-79`）：
  - `pathname` 与去 `?` 后的 SPA `hash` 匹配 `/\/(?:login|authserver|cas|sso|oauth|pass)(?:\/|$|[._-])/` 或起始路径（仅查 `pathname` 忽略 query，放行 `?loginFrom=portal`）；
  - 当前页及可见同源 `iframe`/`frame`（校验 `getBoundingClientRect` 宽高 > 0）内存在可见 `<input type="password">`（检查 `getClientRects().length > 0` 且自身与祖先无 `hidden`/`aria-hidden="true"`/`display:none`/`visibility:hidden`/`opacity:0`）→ 零请求报登录提示。
- 令牌读取与隔离（`readToken()` `extract.js:128-144, 270-273`）：读取 `localStorage.getItem('token')`（去除首尾空白及成对单双引号），缺失或为空时零请求报登录提示；`token` 仅作内存局部变量传入 `X-Access-Token` 请求头，绝不写入输出或报错文本。

### 同源 2 接口请求（`extract.js:276-404`）
| 顺序 | 方法 | 路径 | 失败处理 |
|---|---|---|---|
| 1 | GET | `/zhxyApi/term/rhptTerm/get/nowTerm` | 必选；401/403/HTML/`opaqueredirect`/非 JSON/业务码 401/403 报登录失效；`success !== true` 或缺 `schoolYearKey` 直接报错；若响应含合法 `termCode`（`autumn`/`spring`）则采用，否则按 `nowDate`（兜底本机日期）推算（2–7 月 `spring`，其余 `autumn`）并置 `termCodeInferred: true` |
| 2 | GET | `/zhxyApi/workhall/api/weeklySchedule?_t=<ts>&schoolYear=<enc>&termCode=<enc>&count=<1..20>` | 第 1 至 20 周按每批 3 并发（`BATCH_SIZE = 3`）、单请求 `8s` 超时、总截止 `20s`（`TOTAL_DEADLINE_MS`）抓取；429/5xx 且余量 `> 5s` 重试 1 次；401/403/HTML/`opaqueredirect` 立刻报错中止后续批次；部分周失败记入 `failedWeeks` 降级继续，超过 10 周失败报错 |

`parse.js` 为纯函数，在 Rhino 1.8.0 中执行，不发网络请求，不碰 DOM/存储/桥。

## 2. 读了什么、交出什么（逐字段白名单）

- **认证令牌边界（`extract.js:128-144, 167, 270`）**：`localStorage.getItem('token')` 仅在内存局部变量保存并用于 `X-Access-Token` 请求头，**绝不写入输出 JSON、报错文本或 fixtures**。
- **`extract.js` 输出白名单（`extract.js:255-267, 392-402`）**：
  - `semester`：`{ schoolYearKey, nowDate, termCode, termCodeInferred, failedWeeks }`；
  - `items`（非空 `count` 跨周去重，空 `count` 按 `queryWeek` 保留）：`[{ courseName, teacherName, address, WEEK, SESSION, continuedSession, count, queryWeek }]`；
  - `now`：本机日期（`yyyy-MM-dd`）。
- **不读取也不交出**：页面正文、密码框输入值、`sessionStorage`/`document.cookie` 文本，以及响应中夹带的学号、姓名、身份证号、手机号、院系等个人身份字段。

## 3. 移植手册 §5 八条逐条结论

1. **不碰凭据**：通过。密码框仅检测可见性不读值；仅读取本校门户登录态必需的 `localStorage('token')` 且绝不输出。
2. **不外发**：通过。仅有上述 `xxmh.hnnu.edu.cn` 同源 `/zhxyApi/*` 请求，无 `sendBeacon` / `WebSocket` / `new Image` / 第三方域名；`allowHosts: []`。
3. **请求域可控**：通过。`manifest.json` 明确声明 `loginUrl` 与 `scheduleUrlHint`（均为 `https://xxmh.hnnu.edu.cn/zhxy/`），`allowHosts: []`，无通配符。
4. **只读课表**：通过。仅查 `rhptTerm/get/nowTerm` 与 `workhall/api/weeklySchedule`，不查成绩、学籍或个人档案接口。
5. **不埋点**：通过。无统计、上报、遥测或控制台上报。
6. **不 eval 远程代码**：通过。无 `eval`、`new Function`，仅对响应文本调用 `JSON.parse()`。
7. **不写页面**：通过。仅在 `extract.js` 只读检查位置、可见性与 `localStorage('token')`，不改 DOM、不填表、不触发点击。
8. **不依赖硬编码秘密**：通过。无硬编码学号、密码或令牌；fixtures 与冒烟全部使用合成数据，token 与 PII 零泄漏。

## 4. 与模板 `cqut` / `ysu` / `huat` 的差异

- 相比 `cqut`：`cqut` 为同源 POST 3 接口且有校区节次时间接口；本件为同源 GET 两接口并携带 `X-Access-Token` 头，节次时间直接使用上游 11 节内置表并在 `maxPeriod > 11` 时按 H3 顺推至 `23:59` 截停。
- 相比 `ysu`：`ysu` 从 Cookie/`localStorage`/`sessionStorage` 读 `satoken` 且以富文本 `classTimeRange` 解析星期节次周次；本件仅读 `localStorage('token')`（去首尾引号与空白），星期/节次/连上节数由数值字段给出，周次解析 `item.count` 并在空串时回落 `[item.queryWeek]`。
- 相比 `huat`：`huat` 为冬夏双套 11 节表并从 JWT 解码 `studId`；本件为单套 11 节表，不需要解码令牌，重点在 20 周分批并发容错（`failedWeeks` 超过 10 周报错，否则降级）与 `termCode` 自动推算。

## 5. 上游删改清单及理由

- 删除：上游 `showSingleSelection` 选学期弹窗、`shiguangBridge` toast/保存桥、`console.warn`/`console.error` 日志，以及 `const`/`let`/箭头函数/`async`/`await`/`for..of`/`Set`/`Array.from`/模板字符串/展开运算符/`includes` 语法。理由：空课要求自动确定当前学期、ES5 兼容 Rhino 1.8.0 与旧 WebView、由宿主统一预览保存。
- 改进与修 bug：
  1. **入口零请求守卫与认证异常阻断**（`extract.js:51-233`）：补全标准端口校验、只查 `pathname`/去问号 `hash` 放行 `?loginFrom=portal` 及同源可见 iframe 密码框；缺失 `token` 零请求拦截；`apiGet()` 对 401/403/`opaqueredirect`/HTML/业务码 401/403 标记 `authExpired: true` 立刻中止并发批次，并加上 8s 单请求超时与 20s 总截止。
  2. **自动确定学期与周次并发容错**（`extract.js:235-403`）：`resolveTermCode()` 优先采用接口返回的 `autumn`/`spring`，缺失时按 `nowDate`（兜底本地日期）推算并标记 `termCodeInferred: true`；第 1 至 20 周按每批 3 个并发抓取（429/5xx 余量 > 5s 重试 1 次），超过 10 周失败报错，否则传入 `failedWeeks` 降级继续。
  3. **修复上游课程合并 bug**（`parse.js:418-524`）：上游 `mergeCourses` 仅以 `day-startSection-name` 作键会错误合并不同教师、不同教室与不同节次长度的课程；本件改为先按 `(name, teacher, location, day)` 合并同周邻接/重叠节次（不同节次长度分块保留），再按 `(name, teacher)` 分组（不同教师绝不合并）并切分极大 `ALL`/`ODD`/`EVEN` 周段。
  4. **周次全形态、节次与文案规范**（`parse.js:218-416, 526-660`）：`parseWeeksText()` 支持单双前后缀、裸单双含 `周` 字（先于末尾全局单双识别）、末尾全局单双、`共 N 周`/节次/学分/序号剥离、数字教室防吞并，空 `count` 回落 `[queryWeek]`；`continuedSession` 显式非法（如 `<= 0`）跳过提醒；内置 11 节表及 H3 顺推（12–14 节、第 15 节越 `23:59` 截停）；开学日按 `09-01`/`02-20` 对齐周一并必出提醒，动态原文经 `shortName()` 截到 20 字，提醒满 20 条于第 20 条准确汇总。

## 6. 自检、变异测试与冒烟记录

- **自检**：`node D:/NullClass/.test/port-batch5/tools/check.js D:/NullClass/jw-adapters/hnnu` → 8 对合成 fixtures（`basic`、`different-teachers-and-rooms`、`weeks-forms-and-queryweek-fallback`、`partial-failed-weeks-and-inferred-term`、`period-h3-and-over-2359`、`placeholders-and-dirty`、`long-warnings`、`overflow`）全部 `MATCH`，`RESULT: PASS`。
- **变异测试**：在 `C:/Users/23703/AppData/Local/Temp/hnnu-port45/hnnu` 副本对 `parse.js` 注入 6 处变异并跑 `check.js`，6 处全部变红（exit 1），临时目录已清理删除：
  - `M1_merge_diff_teachers`（`ckey` 去掉 `slotItem.teacher` 错误合并不同教师）：`different-teachers-and-rooms` `DIFF`（`RESULT: FAIL (1)`）。
  - `M2_bare_suffix_norm`（关闭裸单双后缀 `周?` 规整）：`weeks-forms-and-queryweek-fallback` `DIFF`（`RESULT: FAIL (1)`）。
  - `M3_queryweek_fallback`（禁用空 `count` 回落 `queryWeek`）：`weeks-forms-and-queryweek-fallback` `DIFF`（`RESULT: FAIL (1)`）。
  - `M4_h3_over_2359`（`DAY_END_MINUTES` 放宽至 `25 * 60` 不截停第 15 节）：`period-h3-and-over-2359` `DIFF`（`RESULT: FAIL (1)`）。
  - `M5_overflow_count`（`warningsOut()` 溢出计数少算第 20 条）：`overflow` `DIFF`（`RESULT: FAIL (1)`）。
  - `M6_short_name_limit`（`NAME_LIMIT` 由 `20` 改为 `30`）：`long-warnings` `DIFF`（`RESULT: FAIL (1)`）。
- **浏览器冒烟**（`$env:NC_PW_CHANNEL='msedge'; python -I -X utf8 D:/NullClass/.test/port-batch45/hnnu/smoke.py all`）：**17/17 OK**（`normal-https`、`normal-http`、`no-token`、`inferred-spring`、`inferred-autumn`、`partial-weeks-retry`、`majority-weeks-fail`、`auth-401`、`auth-html`、`auth-redirect`、`portal-hidden-pw`、`login-path`、`login-hash`、`login-pw-vis`、`login-iframe-pw`、`other-host`、`bad-port`），`token` 与 6 项伪造 PII 零泄漏。

## 7. 已知风险与未验证项

- 无淮南师范学院真实门户账号，未在真实校园网/统一身份认证/真机 WebView 环境实测；接口路径、请求头与响应字段均依据上游 `HNNU/hnnu_01.js` 静态代码。
- 接口不返回历史学期切换参数与真实开学日期，本件自动选用当前学年与 `termCode`（缺失时按日期推算）并按默认锚点（`09-01`/`02-20`）对齐周一，已通过 `warnings` 提示学生在「学期管理」里核对。
- 若部分周次超过 20 周且在 `item.count` 中省略（`count` 为空），仅能从第 1 至 20 周请求返回中按 `queryWeek` 恢复第 1 至 20 周的排课。

0x7E7-2023（批次四十五移植，2026-12-03）
