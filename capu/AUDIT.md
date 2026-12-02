# 安全审计 —— 成都航空职业技术大学（capu，金智 EMAP jwapp/sys/kbapp）

审计对象：`jw-adapters/capu/` 下的 `manifest.json`、`extract.js`（415 行）、`parse.js`（798 行）与 `fixtures/`（8 对合成用例）。
上游：`shiguang_warehouse` 的 `CAPU/capadap.js`（426 行，MIT，作者及 `adapters.yaml` 维护者 `Xuan-Xuann`）。
上游快照 `30a1a15`（2026-12-01），本校脚本最后修改 `1fe584c`（2026-08-23）。未修改快照，未在快照目录运行任何程序。

## 0. 通读结论与模板选择

上游 `CAPU/capadap.js` 为金智 EMAP `jwapp/sys/kbapp` 纯接口取数：登录首页后无需跳转课表页即可直接调用同源 4 个接口获取学期、节次表、教学周及按周排课详情。本件以 `jw-adapters/wynu/`（`kbapp` 部分）与 `jw-adapters/hrbeu/`（入口可见性/路由守卫与纯转换规范）为模板，严格按 `CAPU/capadap.js` 的 4 个接口路径、参数及分段解析优先级完成移植。

## 1. 请求清单（与 `extract.js` 一致）

所有请求均在 `inspectLocation()`（`extract.js:99-111`）通过校验后发出，全部使用同源相对路径（`USER_PATH` / `SECTION_PATH` / `WEEKS_PATH` / `DETAIL_PATH`，`extract.js:24-27`），`request()`（`extract.js:124-189`）固定携带 `credentials: 'include'`、`cache: 'no-store'`、`redirect: 'manual'`，启用 `8s` `AbortController` 超时并在 `finish()` 中 `clearTimeout`。

### 入口零请求拦截（`extract.js:47-111`）
- 协议或主机检查（`inspectLocation()` `extract.js:104-106`）：仅允许 `http:` / `https:` 且 `hostname === 'jwxt.cap.edu.cn'`，否则零请求报错。
- 登录态检查（`isLoginRoute()` `extract.js:90-97`、`hasVisiblePassword()` `extract.js:71-88`、`isElementVisible()` `extract.js:47-69`）：
  - `pathname` 匹配 `/\/(?:authserver|login|cas)(?:\/|$|[._-])/`（仅查 `pathname` 忽略 query，放行 `?loginFrom=portal`）；
  - SPA `hash` 去 `?` 后匹配登录路由（如 `#/login`）；
  - 当前页及可见同源 `iframe`/`frame` 内存在可见 `<input type="password">`（检查 `getClientRects().length > 0` 且自身与祖先无 `hidden`/`aria-hidden="true"`/`display:none`/`visibility:hidden`）→ 零请求报登录提示。

### 同源 4 接口请求（`extract.js:292-415`）
| 顺序 | 方法 | 路径 | 请求体 | 失败处理 |
|---|---|---|---|---|
| 1 | GET | `/jwapp/sys/homeapp/api/home/currentUser.do` | 无 | 必须取到 `datas.welcomeInfo.xnxqdm`，否则报错 |
| 2 | POST | `/jwapp/sys/kbapp/api/wdkbcx/getMySectionList.do` | `XNXQDM=<xnxqdm>&XQDM=01` | 可选；失败或非数组置 `sectionFailed: true` 传空数组，由 `parse.js` 省略 `periodTimes`（`maxPeriod > 12` 时用内置 12 节表 H3 顺推）并提醒 |
| 3 | POST | `/jwapp/sys/homeapp/api/home/getTermWeeks.do` | `termCode=<xnxqdm>` | 可选；失败或非数组置 `weeksFailed: true` 传空数组，由 `parse.js` 按本机日期周一与 20 周兜底并提醒 |
| 4 | POST | `/jwapp/sys/kbapp/api/wdkbcx/getMyScheduleDetail.do` | `XNXQDM=<xnxqdm>&XQDM=01&ZC=<zc>` | 遍历 `1..Math.min(termWeeks.length || 20, 30)`，每批并发 3 个请求，总耗时超 `20s`（`TOTAL_DEADLINE_MS`）截停；单周失败或超时记入 `skippedWeeks`，全部周次均失败才报错 |

## 2. 读了什么、交出什么（逐字段白名单）

- **`currentUser.do` 隐私边界（`extract.js:292-297`）**：仅白名单读取 `userDatas.welcomeInfo.xnxqdm`，绝不读取、存储或输出姓名、学号、身份证号、手机号、学院、人员 ID 等任何个人信息。
- **`extract.js` 输出白名单（`extract.js:191-271, 400-411`）**：
  - `term`：`{ code }`（仅 `xnxqdm`）；
  - `today`：本机日期（`yyyy-MM-dd`）；
  - `sectionList`：`[{ name, startTime, endTime }]` 与 `sectionFailed`；
  - `termWeeks`：`[{ serialNumber, startDate, endDate, curWeek }]` 与 `weeksFailed`；
  - `arrangedList`（按 `courseCode/courseName + teachClassId + dayOfWeek + beginSection + endSection + beginTime + endTime + week + placeName` 跨周去重）：`courseCode`、`courseName`、`teachClassId`、`dayOfWeek`、`beginSection`、`endSection`、`beginTime`、`endTime`、`week`、`campusName`、`placeName`、`tags` 文本、`cellWeekTeacherClassroomDetail`（`[{ text }]`）、`multiCourseTitleDetail`、`titleDetail`；
  - `skippedWeeks`：失败或未请求周次编号列表。
- **不读取也不交出**：页面正文、Cookie 文本、本地存储、密码框输入值，以及接口响应中夹带的任何个人身份字段。

## 3. 移植手册 §5 八条逐条结论

1. **不碰凭据**：通过。密码框仅通过 `getClientRects()` 与计算样式判断可见性，不读值、不读本地存储与 Cookie 文本。
2. **不外发**：通过。仅有上述 `jwxt.cap.edu.cn` 同源相对路径请求，无 `sendBeacon` / `WebSocket` / `new Image` / 第三方请求；`allowHosts: []`。
3. **请求域可控**：通过。`manifest.json` 明确声明 `loginUrl` 与 `scheduleUrlHint`（均为 `jwxt.cap.edu.cn`），`allowHosts: []`，无通配符。
4. **只读课表**：通过。仅查 `currentUser.do`（单取 `xnxqdm`）、`getMySectionList.do`、`getTermWeeks.do`、`getMyScheduleDetail.do`，不查成绩、学籍或个人档案。
5. **不埋点**：通过。无遥测、统计或控制台日志上报。
6. **不动态执行远程代码**：通过。无 `eval`、`new Function`。
7. **不写页面**：通过。仅在 `extract.js` 只读检查页面 URL 与密码框可见性，不改 DOM、不填表、不触发点击。
8. **不依赖硬编码秘密**：通过。无硬编码学号、密钥或令牌；fixtures 与冒烟全部使用合成数据，PII 零泄漏验证通过。

## 4. 与模板的主要差异

- 相比 `wynu`：本件仅单 `kbapp` 模式且保留上游在登录首页直接提取的便利性（放行 `jwxt.cap.edu.cn` 下全部非登录页面），请求走相对路径 `/jwapp/sys/...`；`extract.js` 按跨周去重键（补全 `endSection`/`beginTime`/`endTime`/`week`/`placeName`）输出 `arrangedList` 与 `sectionFailed`/`weeksFailed`，不做 `DOMParser` 改写；`parse.js` 省略无效或失败的学校节次表（`maxPeriod > 12` 时才基于内置 12 节表 H3 顺推），按 `cellWeekTeacherClassroomDetail` → `multiCourseTitleDetail.slice(1)`（滤纯数字逗号班级行与空行）→ `titleDetail[1]` → 单段兜底解析，由 `xnxqdm` 生成学期名。
- 相比 `hrbeu`：`hrbeu` 为 `wdkb` 7 个 POST 接口（含实验课表与调课停课），本件为 `kbapp` 4 接口按周并发 3 批抓取、时间反查节次号及分段 HTML 文本解析；共通复用可见密码框（含祖先与同源可见 iframe）与不扫 query 的登录路由守卫。

## 5. 上游里删改的内容及理由

- 删除：上游 `promptUserToStart` 弹窗、`shiguangBridge` toast/保存桥、`console.log`/`warn`/`error` 与 ES6 语法（改为 ES5 + Promise 链）。理由：由空课宿主统一预览保存并兼容 Rhino 1.8.0。
- 改进与修 bug：
  1. **跨周去重键补全**（`extract.js:273-285` `dedupKey()`）：在原 `courseCode/courseName + teachClassId + dayOfWeek + beginSection` 基础上补全 `endSection`、`beginTime`、`endTime`、`week`、`placeName`，解决同课多周变体被误去重的问题。
  2. **超时与并发控制**（`extract.js:124-189, 321-377`）：单请求加 8s `AbortController` 超时并在 `finish()` 中 `clearTimeout`，按周并发从无限制全并发改为每批 3 个、20s 总截止与 `skippedWeeks` 降级提醒；`sectionList`/`termWeeks` 失败不阻断主流程。
  3. **节次与时间映射**（`parse.js:226-252, 483-504, 691-734`）：`parseSections()` 跳过「午休」「0」等非编号休息行并校验 `00:00-23:59`、`start < end`、`prevEnd <= curStart` 与从 1 连续；时间匹配不到时回落合法 `beginSection`/`endSection` 并汇总提醒；学校节次缺失/校验失败时省略 `periodTimes`（`maxPeriod > 12` 按内置 12 节表 H3 顺推），有效但不足时按 H3 顺推至最多 23:59 截停。
  4. **周次与地点增强**（`parse.js:254-440`）：`readWeekDescription()` 与 `scanWeekPrefixPos()` 支持裸单双、括号单双、整串末尾 `(单周)`/`(双周)`、「共 N 周」、节次/学分/序号剥离，并防止数字教室（如 `3-204`）被吞入周次；`stripToken()` 按分隔边界剥离教师（防止如「未知」拆坏「未知地点」）；占位词转 `null`；所有动态原文经 `shortName()` 截到 20 字，提醒满 20 条于第 20 条准确汇总。

## 6. 自检、变异测试与冒烟记录

- **自检**：`node D:/NullClass/.test/port-batch5/tools/check.js D:/NullClass/jw-adapters/capu` → 8 对合成 fixtures（`basic`、`fallbacks-and-skipped`、`segments-priority`、`weeks-forms`、`rest-and-h3`、`placeholders-messy`、`long-warnings`、`overflow`）全部 `MATCH`，`RESULT: PASS`。
- **变异测试**：在 `C:/Users/23703/AppData/Local/Temp/capu-port42/capu` 副本上对 `parse.js` 逐处注入 6 处变异并跑 `check.js`，6 处全部变红（exit 1），临时目录已清理删除：
  - `M1_rest_row`（`parseSections()` 遇非「第」行直接判无效）：`rest-and-h3` `DIFF`（`RESULT: FAIL (1)`）。
  - `M2_room_3204`（`scanWeekPrefixPos()` 去掉非周次数字教室防吞并守卫）：`weeks-forms` `DIFF`（`RESULT: FAIL (1)`）。
  - `M3_trailing_global`（`readWeekDescription()` 关闭整串末尾 `(单周)` 全局标记）：`weeks-forms` `DIFF`（`RESULT: FAIL (1)`）。
  - `M4_strip_token`（`extractExtraLocation()` 将按边界剥离 `stripToken` 退回全局替换 `stripLiteral`）：`placeholders-messy` `DIFF`（`RESULT: FAIL (1)`）。
  - `M5_h3_minutes`（H3 顺推 `CLASS_MINUTES` 从 `45` 改为 `50`）：`rest-and-h3` `DIFF`（`RESULT: FAIL (1)`）。
  - `M6_overflow_count`（溢出汇总 `warnings.length - (MAX_WARNINGS - 1)` 改为 `warnings.length - MAX_WARNINGS`）：`overflow` `DIFF`（`RESULT: FAIL (1)`）。
- **浏览器冒烟**（`$env:NC_PW_CHANNEL='msedge'; python -I -X utf8 D:/NullClass/.test/port-batch42/capu/smoke.py all`）：12/12 `OK`（覆盖 `normal`、`section-weeks-fail`、`section-fail-h3`、`partial-weeks`、`all-weeks-fail`、`portal-hidden-pw`、`login-authserver`、`login-cas`、`login-hash`、`login-pw-vis`、`login-iframe-pw`、`other-host`，`currentUser.do` 与各表含 8 项伪造 PII 且零泄漏）。

## 7. 已知风险与未验证项

- 无成都航空职业技术大学真实教务账号，未在真实校园网/统一身份认证/真机 WebView 环境下实测，全部接口路径、请求体参数与返回字段均基于上游 `CAPU/capadap.js` 静态代码与同平台金智 `kbapp` 经验。
- `extract.js` 沿用上游 `XQDM=01` 参数请求 `getMySectionList.do` 与 `getMyScheduleDetail.do`；若学校存在多校区且需切换 `XQDM` 或个别年份 `getTermWeeks.do` 缺周次时按 20 周兜底并有提醒。
- 若教务系统对单学期排课数据分页返回，当前按上游口径仅读取 `arrangedList` 数组全量字段。

0x7E7-2023（批次四十二移植，2026-12-02）
