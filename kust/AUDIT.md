# 昆明理工大学（`kust`）适配器 —— 安全审计

| | |
|---|---|
| 上游 | [shiguang_warehouse](https://github.com/XingHeYuZhuan/shiguang_warehouse) → `resources/KUST/kust.js`（MIT，作者 ZGxudQ） |
| 上游快照 | `30a1a15`（2026-12-01），本校脚本提交 `056ca0a`（2026-11-21） |
| 上游平台 | 树维 for-std 双校区双路径：呈贡校区 `jwctsp.kust.edu.cn`（`datum` + `print-data`）、迎新校区 `cityjw.kust.edu.cn`（`datum`） |
| 本适配器 | `jw-adapters/kust/`。`extract.js` 只取数，`parse.js` 纯转换（CI 只跑它） |
| 结论 | **安全性通过**（§2）。**正确性未在真机验证**：没有本校账号，夹具与浏览器冒烟均为合成数据 |
| 移植者 | 0x7E7-2023（批次四十移植，2026-12-02） |

## 1. 请求清单

只在页面主机为 `jwctsp.kust.edu.cn` 或 `cityjw.kust.edu.cn`、且 `pathname`（及 SPA `hash`）不是登录路径、且当前页没有可见密码框（`getClientRects().length > 0` 且祖先无隐藏）时发请求；否则**零请求**直接报错。全部请求使用同源相对路径（前缀 `/integration`），单请求 8 秒超时（`AbortController` + `setTimeout`）。

| # | 方法 | 地址 | 干什么 | 取不到或失败时 |
|---|---|---|---|---|
| 1 | GET | `/integration/for-std/course-table` | **条件发送**：仅当当前不在课表路径或当前页找不到有效学期下拉框时才发；用 `DOMParser` 解析独立文档（校验无非隐藏密码框/登录表单），读 `#semesters` / `#allSemesters` / `[name="semesterId"]`、唯一 `stdPersonId` 或 `dataId` | 离线文档含登录特征报「登录状态已失效」；无学期列表报「未找到学期列表」 |
| 2 | GET | `/integration/for-std/course-table/get-data?bizTypeId=2&semesterId={id}` | 读 `lessonIds`、`lessonId2Flag`、`timeTableLayoutId`、`lessons`（仅取 `id, code`） | 校验 `lessonIds` 为数组、有课时 `lessonId2Flag` 为非数组对象；全未公开或无课直接报错 |
| 3 | GET | `/integration/ws/semester/get/{id}` | 可选请求，取 `startDate`、`endDate`、`weekStartOnSunday` | `optionalOf` 降级为 `null`，由 `parse.js` 按当天推算开学日并提醒 |
| 4a | POST | `/integration/ws/schedule-table/datum` | 有唯一 `stdPersonId` 时发；请求体 `{lessonIds: publishedIds, studentId: null, stdPersonId, weekIndex: null}` | 401/403 或跳回登录页报登录失效；`result` 不全报错 |
| 4b | GET | `/integration/for-std/course-table/semester/{id}/print-data?semesterId={id}&hasExperiment=true` | 无 `stdPersonId` 且在呈贡校区时发；若遇 400/404/405/422 且页面存在 `dataId`，重试 `.../print-data/{dataId}?semesterId={id}&hasExperiment=true` | 缺少 `activities` 数组报错 |
| 5 | POST | `/integration/ws/schedule-table/timetable-layout` | 可选请求，请求体 `{timeTableLayoutId}`；`datum` 路径在有 `timeTableLayoutId` 时与 `datum` 并行发送，`print` 路径仅在内嵌 `timeTableLayout` 不足课表最大节次时发送 | `optionalOf` 降级为 `null`，由 `parse.js` 回落到 13 节默认节次时间并提醒 |

迎新校区（`cityjw.kust.edu.cn`）若未匹配到唯一 `stdPersonId`，在发 `get-data` 之前直接报错提示打开个人课表页面再试。`stdPersonId` 只用于请求 4a 请求体，`dataId` 只用于请求 4b 回落路径，均不进入 `extract.js` 输出或报错信息。

## 2. 移植手册 §5 八条

| # | 检查项 | 结论 |
|---|---|---|
| 1 | 不碰凭据 | 通过。不读密码框的值、不读 Cookie 或本地存储；仅依赖当前登录页面的同源会话（`credentials: 'same-origin'`） |
| 2 | 不外发 | 通过。全部同源相对路径，不向任何第三方域名或另一校区主机跨域外发 |
| 3 | 请求域可控 | 通过。`loginUrl` 与 `scheduleUrlHint` 使用 `jwctsp.kust.edu.cn`，`allowHosts` 声明 `["cityjw.kust.edu.cn"]`，无通配符 |
| 4 | 只读课表 | 通过。不请求成绩、学籍、缴费、个人信息接口；输出 JSON 按白名单字段过滤（§3） |
| 5 | 不埋点 | 通过 |
| 6 | 不 eval | 通过。无 `eval`、`new Function` |
| 7 | 不写页面 | 通过。当前页 DOM 与下拉框只读不改；`DOMParser` 解析的离线文档独立存在，不插入页面 |
| 8 | 不硬编码秘密 | 通过。无学号、姓名、身份证号、固定令牌；`stdPersonId` 与 `dataId` 均仅在当前会话取用且不带出 |

## 3. 读了什么、交出什么（逐字段白名单）

`extract.js` 输出 JSON 白名单：

- 公共字段：`mode`（`'datum'` / `'print'`）、`campus`（`'呈贡校区'` / `'迎新校区'`）、`term`（`id`, `label`, `pickedBy`）、`semesters`（每项 `id`, `label`, `selected`）、`semesterMeta`（`startDate`, `endDate`, `weekStartOnSunday`，可 `null`）、`publishedIds`、`unpublishedCount`、`courseUnitList`（每项 `indexNo`, `startTime`, `endTime`，可 `null`）。
- `datum` 模式另交：`lessonList`（每项 `id`, `courseName`, `name`, `teacherNames` 字符串数组）、`scheduleList`（每项 `lessonId`, `weekday`, `weekIndex`, `startTime`, `endTime`, `personName`, `roomName`）。
- `print` 模式另交：`indexedIds`、`indexLessons`（每项 `id`, `code`）、`activities`（每项 `lessonId`, `lessonCode`, `courseName`, `weekday`, `startUnit`, `endUnit`, `weekIndexes`, `teachers`, `campus`, `room`）。

严禁带出：`stdPersonId`、`dataId`、`studentId`、`studentCode`、`studentName`、`idCard` 及 `person` 对象的其他字段。`parse.js` 额外仅接受测试夹具字段 `today`（`extract.js` 永不输出）。

## 4. 与模板（`cwnu` / `xauat`）及上游的差异

1. **双校区双路径**：相比仅单主机单路径的 `cwnu` 与 `xauat`，`kust` 兼容 `jwctsp.kust.edu.cn` 与 `cityjw.kust.edu.cn` 两主机，并按页面是否提供唯一 `stdPersonId` 分流到 `datum` 或 `print-data`（含 `400/404/405/422` 携带 `dataId` 重试）。
2. **条件读当前页与离线登录检查**：当前页已在 `/integration/for-std/course-table` 且含有效学期下拉框时直接读 DOM 与 `<script>`（参照上游 `readTimetablePage`），减少一次多余 HTML 请求；通过 `GET` 取回的 HTML 先做非隐藏密码框/登录表单校验，防止会话过期返回 200 登录页时误判。
3. **13 节默认节次与 H3 顺推**：`cwnu` 用写死冬/夏令 12 节，`xauat` 无默认节次按课表推导；`kust` 优先校历/在线 `courseUnitList`（跳过 `indexNo <= 0` 或非正整数休息行并提醒），不合法或短于最大节次时回落上游 13 节默认表（`08:00`~`21:05`），超出 13 节按课间 5 分钟、每节 45 分钟顺推（越 23:59 停止）。
4. **教师分组与合并**：`datum` 路径先按 `(lessonId, day, week, startPeriod, endPeriod)` 合并同周多教师（排序 `、` 拼接，缺时回落 `lesson.teacherNames`）与多教室（排序 ` / ` 拼接），再按 `(lessonId, teacher)` 分组保留不同周次的授课教师（与 `cwnu` 同口径，区别于 `xauat` 的合为一门）；教师末尾数字工号剥离及占位词（`未知/待定/暂无/无` 及后缀）置 `null`。
5. **上游删改清单**：去掉拾光桥（`showToast` / `showAlert` / `showSingleSelection` / `save*` / `notifyTaskCompletion`）、全局并发锁与 ES6+ 语法；将 `print` 缺少可核对编号直接整次报错改为逐条跳过并提醒；增加单请求 8 秒超时、动态原文 20 字截短与满 20 条提醒溢出汇总。

## 5. 夹具、变异测试与浏览器冒烟

### 夹具（8 对）

| 用例 | 覆盖要点 |
|---|---|
| `datum-basic` | 呈贡 `datum`、`lesson.name` 回落、同周多教师排序合并与工号剥离、多教室合并、重复行去重、`ALL`/`ODD`/`EVEN` 与零散周、占位词转 `null`、未公开课统计 |
| `print-basic` | `print` 路径、`lessonId` 与唯一 `lessonCode` 核对、未核对跳过提醒、未公开过滤、`800`/`0850`/`9:50:00` 时间兼容、`[campus, room]` 拼接 |
| `sunday-start` | `weekStartOnSunday: "1"` 周日起始、周一开学日回退对齐周日、校历周数计算 |
| `teacher-split-and-approx` | 同课不同教师拆成两条课程、未对齐区间匹配（`approx`）、`<= 60` 分钟最接近匹配、`> 60` 分钟跳过提醒 |
| `layout-rest-and-h3` | `0` 号与文字休息行跳过、在线节次短于最大节次回落 13 节默认表、H3 顺推第 14~15 节 |
| `no-meta-fallbacks` | 无 `semesterMeta` / 无 `courseUnitList` / 无学期名回退推算、`pickedBy: 'first'`、多学期提示、超 20 周抬高至 22 周 |
| `long-warnings` | 超 20 字课名与学期名在提醒中截短至 20 字、超 30 周裁断、未排课点名、单条提醒 `<= 200` 字 |
| `overflow` | 超过 20 条提醒（21 条）时前 19 条正常展示，第 20 条替换为「另有 2 条提醒没有显示，请到教务页面核对原课表。」 |

### 自检、变异与冒烟记录

- **自检**：`node D:/NullClass/.test/port-batch5/tools/check.js D:/NullClass/jw-adapters/kust` → **`RESULT: PASS`**（8 对夹具全部 `MATCH`，载荷校验与 ES5 / 控制字节检查全部通过）。
- **变异测试**（在临时目录 `C:/Users/23703/AppData/Local/Temp/kust-port40/` 副本修改 `parse.js` 后跑 `check.js`，真目录未动，测完已删除临时目录）：
  1. **M1 分组键去掉教师**（`dCourseKey` 移除 `finalTeacher`）→ `teacher-split-and-approx` `DIFF`（`RESULT: FAIL`）。
  2. **M2 忽略周日起始**（`sundayFirst` 恒置 `false`）→ `sunday-start` `DIFF`（`RESULT: FAIL`）。
  3. **M3 禁用超 13 节 H3 顺推**（跳过 `maxCoursePeriod > periodTimes.length` 顺推循环）→ `layout-rest-and-h3` `DIFF`（`RESULT: FAIL`）。
  4. **M4 溢出计数少算被替换项**（`warnings.length - MAX_WARNINGS` 替代 `warnings.length - (MAX_WARNINGS - 1)`）→ `overflow` `DIFF`（`RESULT: FAIL`）。
  5. **M5 禁用占位词识别**（`isPlaceholder` 恒返回 `false`）→ `datum-basic`、`print-basic` `DIFF`（`RESULT: FAIL`）。
- **浏览器冒烟**（`$env:NC_PW_CHANNEL='msedge'; python -I -X utf8 D:/NullClass/.test/port-batch40/kust/smoke.py all`，Playwright Edge 拦截假教务站，不联网）：**16/16 OK**：
  - `chenggong-datum`、`chenggong-from-home`、`chenggong-print`、`chenggong-print-fallback`（含 `print-data` 404 回落 `print-data/{dataId}`）、`city-datum`、`city-no-person-id`（零请求拒绝）、`url-semester`、`live-switched`、`login-path`（零请求）、`visible-pwd`（零请求）、`hidden-pwd-query`（忽略隐藏改密框与 `?loginFrom=portal`）、`other-host`（零请求）、`meta-layout-fail`（降级默认 13 节与 20 周）、`expired-401`、`offline-login-html`、`datum-hang`（8 秒超时）。
  - 所有场景均核验请求不跨域、不外带 `stdPersonId` / `dataId` / 姓名 / 学号 / 身份证号，`datum` 请求体 `studentId` 为 `null`。

## 6. 已知风险与未验证项

1. **未在真机与真实教务环境验证**：无昆明理工大学真实账号，呈贡/迎新双校区的页面脚本变量写法（`data["stdPersonId"]`、`dataId`）、`print-data` 结构与 `lessonId2Flag` 字段值均依据上游代码 `KUST/kust.js` 推演。
2. **正则回退路径**：Chromium 冒烟环境均使用 `DOMParser`，无 `DOMParser` 时的正则回退分支未在浏览器中实测。
3. **跨校区跳转**：若从 `jwctsp.kust.edu.cn` 登录跳转到 `cityjw.kust.edu.cn`（或相反），`extract.js` 按当前页面所属域名发同源请求，跨域名跳转需先在目标校区页面打开后提取。

## 7. 签名

0x7E7-2023（批次四十移植，2026-12-02）
