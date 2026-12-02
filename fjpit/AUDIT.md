# 安全审计 —— 福建信息职业技术学院（fjpit，福信智慧教务 `jw-api.fjpit.com/api`）

审计对象：`jw-adapters/fjpit/` 下的 `manifest.json`（64 行）、`extract.js`（403 行）、`parse.js`（673 行）与 `fixtures/`（9 对合成用例）。
上游：`shiguang_warehouse` 的 `FJPIT/fjpit_01.js`（444 行，MIT，作者及 `adapters.yaml` 维护者 `Panda君`，脚本提交 `cc23003` 2026-11-20，快照 `30a1a15` 2026-12-01）。未修改快照，未在快照目录运行任何程序。

## 0. 通读结论与模板选择

上游 `FJPIT/fjpit_01.js` 针对福信智慧教务（前端 `jw.fjpit.com`，后端跨源 CORS 接口 `jw-api.fjpit.com/api`）：页面加载后从 Vue Pinia `_s` 集合读取 `accessToken` 并以 `ba-token` + `server: 1` 头调用 `/semesters`、`/semesterConfig`、`/scheduleTime`、`/schedule` 4 个接口取数。本件参照模板 `jw-adapters/capu/` 与 `jw-adapters/hust/` 的入口守卫、超时控制、ES5 纯转换与 `ux-writing` 规范完成移植，严格保留本校 Pinia `forEach` 读令牌、跨源 CORS 请求头及休息行剔除重编号逻辑。

## 1. 请求清单（与 `extract.js` 一致）

所有请求均在 `checkEntryGuard()`（`extract.js:113-127`）与 `getAccessToken()`（`extract.js:129-161`）通过后发出，目标主机全部为 `allowHosts` 声明的 `jw-api.fjpit.com`（`API_BASE = 'https://jw-api.fjpit.com/api'`，`extract.js:18`）。`apiRequest()`（`extract.js:175-234`）固定设置 `credentials: 'include'`、`mode: 'cors'`、`cache: 'no-store'`，携带 `Accept`、`Content-Type`、`server: '1'`、`unique-request-id`、`Accept-Language`、`ba-token` 头，并启用单请求 `8s` `AbortController` 超时且在 `finish()`（`extract.js:203-208`）中 `clearTimeout`。

### 入口零请求拦截（`extract.js:52-161, 274-276`）
- 主机与端口校验（`checkEntryGuard()` `extract.js:119-123`）：仅允许 `http:` / `https:`、`hostname === 'jw.fjpit.com'` 及标准端口（`''` / `'80'` / `'443'`），否则零请求报错。
- 登录态路由与可见密码框检查（`isLoginRoute()` `extract.js:103-111`、`hasVisiblePassword()` `extract.js:82-101`、`isElementVisible()` `extract.js:52-80`）：
  - `pathname` 匹配 `/\/(?:login|authserver|cas|sso|oauth|pass)(?:\/|$|[._-])/`（不扫 query，放行 `?loginFrom=portal`）；
  - SPA `hash` 去 `?` 后匹配 `#/auth/login`、`#/login` 等登录路由；
  - 当前页及可见同源 `iframe`/`frame`（校验 `getBoundingClientRect` 宽高 > 0）内存在可见 `<input type="password">`（检查 `getClientRects().length > 0` 且自身与祖先无 `hidden`/`aria-hidden="true"`/`display:none`/`visibility:hidden`/`opacity:0`）→ 零请求报登录提示。
- 令牌检查（`getAccessToken()` `extract.js:129-161, 275-276`）：通过 `stores.forEach(function (store, key) { ... })` 遍历 `#app`（或 `document.body.firstElementChild`）`__vue_app__.config.globalProperties.$pinia._s`（兼容普通对象），优先键名含 `access` 的 `store.accessToken`；取不到时零请求立即报错「未检测到登录状态，请先登录教务系统后再提取课表」。

### 跨源 4 接口请求（`extract.js:279-402`）
| 顺序 | 方法 | URL | 请求体 | 失败处理 |
|---|---|---|---|---|
| 1 | GET | `https://jw-api.fjpit.com/api/semesters` | 无 | 要求 `code === 1` 且 `data.semesters` 非空，选 `isCurrent` 或首项；失败直接报错 |
| 2 | POST | `https://jw-api.fjpit.com/api/semesterConfig` | `{"semester":"<value>"}` | 与 `/scheduleTime` 并发；必须成功且 `totalWeeks >= 1`（整型），否则报错 |
| 3 | POST | `https://jw-api.fjpit.com/api/scheduleTime` | `{"dqz":1}` | 可选；失败置 `scheduleTimeFailed: true` 与 `timeSlots: null`，不阻断主流程 |
| 4 | POST | `https://jw-api.fjpit.com/api/schedule` | `{"semester":"<value>","week":w,"showxxq":0\|1}` | 遍历 `1..Math.min(totalWeeks, 30)`，每批并发 3 个、总截止 `20s`（`TOTAL_DEADLINE_MS`）；单周失败若余量 `> 5s` 重试 1 次，仍失败记入 `failedWeeks`；`failedWeeks.length > Math.floor(fetchWeeks / 2)` 直接报错 |

`parse.js` 为纯函数，在 Rhino 1.8.0 中执行，不发网络请求，不碰 DOM/存储/桥。

## 2. 读了什么、交出什么（逐字段白名单）

- **Pinia 令牌边界（`extract.js:129-161`）**：仅读取 `$pinia._s` 中 `store.accessToken` 放入请求头 `ba-token`，**绝不写入输出**，也不读取或输出其它 store 内的个人身份字段。
- **`extract.js` 输出白名单（`extract.js:236-272, 385-399`）**：
  - `semester`：`{ value, label }`（内部仅用 `isCurrent`/`isXxq` 计算 `showxxq`，不输出）；
  - `config`：`{ startDate, totalWeeks }`（保留原始 `totalWeeks` 供 `parse.js` 截断 30 周并提醒）；
  - `timeSlots`：`[{ jcdm, jcmc, jcskkssj, jcskjssj }]` 或 `null` 与 `scheduleTimeFailed`；
  - `entries`：`[{ week, day, startNode, endNode, course, teacherName, spaceName }]`（由 `rec.DayIndex !== undefined ? rec.DayIndex : rec.day` 映射到 `day`）；
  - `failedWeeks`：失败周次编号数组；
  - `now`：本机日期（`yyyy-MM-dd`）。
- **不读取也不交出**：页面正文、密码框输入值、`localStorage`/`sessionStorage`/`document.cookie` 文本、响应中夹带的学号/姓名/身份证/手机号/院系/用户 ID 等个人信息。

## 3. 移植手册 §5 八条逐条结论

1. **不碰凭据**：通过。仅从内存 Vue Pinia 读取 `accessToken` 作为本校接口 `ba-token` 请求头，不外发、不写入输出；密码框仅查可见性不读值。
2. **不外发**：通过。仅向 `allowHosts` 声明的 `jw-api.fjpit.com` 发起上述 4 类课表接口请求，无 `sendBeacon` / `WebSocket` / `new Image` / 第三方域名。
3. **请求域可控**：通过。`manifest.json` 明确声明 `loginUrl`（`jw.fjpit.com`）与 `allowHosts: ["jw-api.fjpit.com"]`，无通配符。
4. **只读课表**：通过。仅读取学期列表、学期配置、节次时间与周课表，不读取成绩、学籍、缴费或个人档案接口。
5. **不埋点**：通过。无任何统计、上报、遥测或控制台上报。
6. **不 eval 远程代码**：通过。无 `eval`、`new Function`，仅对接口响应调用 `resp.json()`。
7. **不写页面**：通过。仅在 `extract.js` 只读检查位置与元素可见性，不改 DOM、不填表、不触发点击。
8. **不依赖硬编码秘密**：通过。无硬编码学号、密码或令牌；fixtures 与冒烟全部使用合成数据，token 与 PII 零泄漏。

## 4. 与模板 `capu` / `hust` 的差异

- 相比 `capu`：`capu` 为金智 `jwapp` 同源 4 接口（表单提交、`allowHosts: []`）且通过起止时间反查节次号并解析富文本分段；本件为跨源 CORS JSON 接口（`allowHosts: ["jw-api.fjpit.com"]`，从 Pinia `$pinia._s` 读取 `ba-token` 并带 `server: 1`），无富文本周次解析，核心在 `parseTimeSlots()` 剔除休息行并建立 `nodeMap` 重编号及无效时禁用 `nodeMap` 折算。
- 相比 `hust`：`hust` 为单次 GET 且无校历/节次接口；本件有 `/semesterConfig` 与 `/scheduleTime` 接口，支持逐周 3 批并发、单周余量 >5s 轻量重试、半数以上周次失败报错及部分周失败降级。

## 5. 上游删改清单及理由

- 删除：上游 `fjpitWaitForLogin` 5 分钟轮询、原生 `showToast` / `showAlert` 汇总弹窗、`shiguangBridge*` 保存桥、`console.*` 日志，以及 `const`/`let`/箭头函数/`async`/`await`/`for..of`/`Object.values`/`Array.from`/`crypto.randomUUID` 裸调用。理由：空课要求无轮询零请求拦截、ES5 兼容 Rhino 1.8.0 与旧 WebView、由宿主统一预览保存。
- 改进与修 bug：
  1. **ES5 遍历 Pinia 与安全边界**（`extract.js:129-161`）：将 `for..of` 改写为 `stores.forEach(...)`（兼容普通对象），严禁将 `accessToken` 写入输出；补全标准端口、只查 `pathname`/去问号 `hash` 放行 `?loginFrom=portal` 及同源可见 iframe 密码框的零请求入口守卫。
  2. **请求超时与并发容错**（`extract.js:175-234, 316-376`）：单请求加 8s `AbortController` 超时并 `clearTimeout`，周并发限为每批 3 个、总上限 20s（余量 >5s 重试 1 次），`failedWeeks` 超半数才报错；`/scheduleTime` 失败置 `scheduleTimeFailed: true` 降级而不阻断。
  3. **休息行重编号与失败回落防错算**（`parse.js:226-310, 355-356, 572-615`）：`parseTimeSlots()` 过滤 `/中午|午休|午间|晚休|休息/`（全滤光则保留全量）并校验 `00:00–23:59`、`start < end`、`prevEnd <= curStart`、同节无冲突与从 1 起步；失败/为空/校验不通过时**禁用 `nodeMap` 折算**并省略 `periodTimes`（`maxPeriod > 12` 按内置 12 节 H3 顺推）；有效但超出 `M` 节时先接内置 12 节再按 H3 顺推至越 `23:59` 截停。
  4. **不静默丢课与聚合校验**（`parse.js:326-465, 626-654`）：按缺课名、非法星期、非法节次、非法周次与超 30 周分类计数进 `warnings`，整门全跳过单独提示；教师/教室占位词转 `null` 并汇总；同课同师同教室同星期同周次合并相邻/重叠节次，不同教师不合并；动态文本经 `shortName()` 截到 20 字，满 20 条在第 20 条准确汇总 `total - 19`。

## 6. 自检、变异测试与冒烟记录

- **自检**：`node D:/NullClass/.test/port-batch5/tools/check.js D:/NullClass/jw-adapters/fjpit` → 9 对合成 fixtures（`basic`、`schedule-time-failed-and-partial`、`weeks-and-over30`、`period-h3`、`invalid-timeslots-fallback`、`placeholders-messy`、`no-term-fallback`、`long-warnings`、`overflow`）全部 `MATCH`，`RESULT: PASS`。
- **变异测试**：在 `C:/Users/23703/AppData/Local/Temp/fjpit-port43/fjpit` 副本对 `parse.js` 注入 5 处变异并运行 `check.js`，5 处全部变红（exit 1），临时目录已清理删除：
  - `M1_break_row`（`parseTimeSlots()` 禁用休息行过滤）：`basic`、`period-h3` `DIFF`（`RESULT: FAIL (2)`）。
  - `M2_invalid_nodemap_leak`（`parseTimeSlots()` 在 `prevEnd > curStart` 校验失败分支泄漏非空 `nodeMap`）：`invalid-timeslots-fallback` `DIFF`（`RESULT: FAIL (1)`）。
  - `M3_merge_diff_teachers`（`ckey` 去掉 `slotItem.teacher` 错误合并不同教师）：`placeholders-messy` `DIFF`（`RESULT: FAIL (1)`）。
  - `M4_h3_minutes`（H3 顺推 `CLASS_MINUTES` 从 `45` 改为 `40`）：`period-h3` `DIFF`（`RESULT: FAIL (1)`）。
  - `M5_overflow_count`（`warningsOut()` 溢出计数 `allWarnings.length - (MAX_WARNINGS - 1)` 改为 `allWarnings.length - MAX_WARNINGS`）：`overflow` `DIFF`（`RESULT: FAIL (1)`）。
- **浏览器冒烟**（`$env:NC_PW_CHANNEL='msedge'; python -I -X utf8 D:/NullClass/.test/port-batch43/fjpit/smoke.py all`）：**14/14 OK**（`normal`、`schedule-time-500`、`schedule-time-500-h3`、`partial-weeks`、`majority-weeks-fail`、`missing-token`、`portal-hidden-pw`、`login-hash`、`login-hash-short`、`login-path`、`login-pw-vis`、`login-iframe-pw`、`other-host`、`bad-port`），token 与 6 项伪造 PII 零泄漏。

## 7. 已知风险与未验证项

- 无福建信息职业技术学院真实教务账号，未在真实校园网/福信智慧教务/真机 WebView 实测；Pinia store 键名/字段及 `/semesters`、`/semesterConfig`、`/scheduleTime`、`/schedule` 契约完全依据上游 `FJPIT/fjpit_01.js` 静态代码。
- 若学校未来变更 Pinia store 中 `accessToken` 的属性名或前端启用打包混淆导致 `$pinia._s` 结构变化，`extract.js` 将在零请求下提示未检测到登录状态。
- 跨源接口依赖浏览器登录 Cookie（`credentials: 'include'`）与 `ba-token` 请求头，且若 `/scheduleTime` 节次编排不从 `jcdm: 1` 起步，本件会保守判为异常并回落默认节次表而不做 `nodeMap` 折算。

0x7E7-2023（批次四十三移植，2026-12-02）
