# 四川师范大学（`sicnu`）适配器 —— 安全审计

| | |
|---|---|
| 上游 | [shiguang_warehouse](https://github.com/XingHeYuZhuan/shiguang_warehouse) → `resources/SICNU/school.js`（MIT，作者 llingqing） |
| 上游快照 | `30a1a15`（2026-12-01），本校脚本提交 `1fe584c`（2026-08-23） |
| 上游平台 | 树维 for-std 学生端（`202.115.194.60` / `zhxg.sicnu.edu.cn`，`get-data` GET 接口解析 `scheduleText`） |
| 本适配器 | `jw-adapters/sicnu/`。`extract.js`（536 行）只取数，`parse.js`（825 行）纯转换（CI 只跑它） |
| 结论 | **安全性通过**（§2）。**正确性未在真机验证**：没有本校账号，夹具与浏览器冒烟均为合成数据 |
| 移植者 | 0x7E7-2023（批次四十二移植，2026-12-02） |

## 1. 请求清单

只在页面主机为 `202.115.194.60` 或 `zhxg.sicnu.edu.cn`（协议 `http:` 或 `https:`，见 `extract.js` 第 491–495 行）、且 `pathname`（及去 `?` 后的 SPA `hash`，见 `isLoginPath` 第 91–97 行）不是登录路径、且当前页与可见同源 `iframe` 内没有可见密码框（`isElementVisible` 第 99–119 行与 `checkVisibleFramesForLogin` 第 132–158 行，校验 `getClientRects().length > 0` 且祖先无隐藏）时发请求；否则**零请求**直接报错（第 493–498 行）。仅发 1 个同源相对路径 GET 请求，单请求 8 秒超时（`fetchGetData` 第 407–489 行，`AbortController` + `setTimeout`）。

| # | 方法 | 地址 | 干什么 | 取不到或失败时 |
|---|---|---|---|---|
| 1 | GET | `{CONTEXT_PATH}/for-std/course-table/get-data?bizTypeId={bizTypeId}&semesterId={semesterId}&dataId={dataId}` | 获取当前学期 `lessons` 课程与 `scheduleText` 排课文本；`sanitizeContextPath`（第 351–358 行）校验须以 `/` 开头且不含 `//`/`://`/`..`/空白/`?`/`#`，否则回落 `'/student'` | 401/403 或跳回登录页报登录失效；非 2xx 报「教务系统返回错误（代码 N）」；超时 8 秒报响应太慢；缺 `lessons` 或为空报错 |

`dataId` 来自 `resolveDataId`（第 360–370 行，`studentIds[0]` 或 `personId`），仅用于上述同源查询参数，绝不写入 `extract.js` 输出或报错信息；缺失时零请求报错（第 510–513 行）。

## 2. 移植手册 §5 八条

| # | 检查项 | 结论 |
|---|---|---|
| 1 | 不碰凭据 | 通过。不读密码框的值、不读 Cookie 或本地存储；仅依赖当前登录页面的同源会话（`credentials: 'include'`） |
| 2 | 不外发 | 通过。仅发 1 个同源相对路径请求，不向任何第三方域名外发 |
| 3 | 请求域可控 | 通过。`loginUrl` 与 `scheduleUrlHint` 使用 `202.115.194.60`，`allowHosts` 声明 `["zhxg.sicnu.edu.cn"]`，无通配符 |
| 4 | 只读课表 | 通过。不请求成绩、学籍、缴费、个人信息接口；输出按白名单字段过滤（§3） |
| 5 | 不埋点 | 通过 |
| 6 | 不 eval | 通过。无 `eval`、`new Function` |
| 7 | 不写页面 | 通过。当前页与同源 `iframe` DOM 只读不改，不提交表单 |
| 8 | 不硬编码秘密 | 通过。无学号、姓名、身份证号、固定令牌；`studentIds` / `personId` 仅用于当次请求查询参数且不带出 |

## 3. 读了什么、交出什么（逐字段白名单）

`extract.js` 输出 JSON 白名单（第 529–534 行）：
- `term`：`id`、`label`、`pickedBy`（`selected` / `page` / `first`，由 `resolveSemester` 第 301–349 行产出）
- `semesters`：数组，每项 `id`、`label`、`selected`（由 `sanitizeSemestersList` 第 287–299 行产出）
- `semesterMeta`：`startDate`、`endDate`、`weekStartOnSunday`（可为 `null`，由 `sanitizeSemesterMeta` 第 276–285 行产出）
- `lessons`：数组，每项仅保留 `courseName`（`lesson.course.nameZh || lesson.nameZh`）、`teacher`（`teacherAssignmentString`）与 `scheduleText.{dateTimePlaceText, dateTimePlacePersonText, dateTimeText}.text`（由 `sanitizeLessons` 第 391–405 行与 `sanitizeScheduleText` 第 372–389 行产出，保留换行符以供拆分）

严禁带出：`studentIds`、`personId`、`dataId`、学号、成绩及其余内部对象。`parse.js` 额外仅接受测试夹具字段 `today`（`todayDay` 第 185–190 行，`extract.js` 永不输出）。

## 4. 与模板（`kust` / `cwnu`）及上游的差异

1. **取数链路简化为单 GET 接口**：相比 `kust`/`cwnu` 的页面抓取 + `get-data` + `datum`/`print-data` 多步链路，本校直接从页面及同源 `iframe` 运行上下文读取学期、`CONTEXT_PATH`、`bizTypeId` 与 `dataId`，只发 1 次原生 `fetch` GET `get-data`（去掉上游 jQuery `$.ajax` 依赖），并增加 `CONTEXT_PATH` 合法性校验与 8 秒 `AbortController` 超时。
2. **下拉框读取修复与同源上下文遍历**：`extract.js` 的 `pickRuntimeContext`（第 197–211 行）遍历 `document` 及同源 `iframe`/`frame`（优先含 `currentSemester` 或非空 `semesters`）；`readSelectOption`（第 221–261 行）只查 `defaultSelected` 与 `hasAttribute('selected')`，避免浏览器默认 `el.selected` 吞掉 `first` 分支。
3. **15 节时间表与 H3 顺推**：`parse.js` 内置上游 `SICNU/school.js` 第 1–15 节表（`DEFAULT_PERIODS` 第 44–60 行，`08:10`~`21:35`，第 7 节 `13:30-14:10` 与第 8 节 `14:10-14:55` 零课间），超出 15 节按课间 5 分钟、每节 45 分钟顺推（第 536–556 行，第 18 节起越过 23:59 截停并提醒）。
4. **排课文本解析与合并增强**：上游正则 `(?:\s+(\S+))?(?:\s+(\S+))?` 会截断三词教室且忽略无括号/冲突单双周与无法解析行；本移植按 `/;\s*(?:\r?\n|\r|$)|\r?\n/` 拆行（第 448 行），锚定 `(星期X|周X) 节次` 保留完整剩余地点（第 434、505 行），`parseWeeks`（第 252–367 行）支持多种单双周前缀/后缀/裸单双/整串末尾单双/`共 N 周`/超 30 周丢弃，按 `(课程名, 教师)` 分组（第 577 行，同课不同师不合并），同日同地点同周合并相邻或重叠节次（`mergeIntervals` 第 378–393 行），占位词（`isPlaceholder` 第 110–116 行）转 `null` 并提醒，未识别行与无安排课程记入 `warnings`。
5. **上游删改清单**：去掉拾光桥（`showToast` / `save*` / `notifyTaskCompletion`）、`$.ajax` 与 ES6+ 语法（含 `padStart`、`const`、`let`、箭头函数、模板字符串、`Set`/`Map`）；增加动态原文 20 字截短（`clipName` 第 73–75 行）与 20 条提醒溢出汇总（第 804–809 行）。

## 5. 夹具、变异测试与浏览器冒烟

### 夹具（9 对）

| 用例 | 覆盖要点 |
|---|---|
| `basic` | `currentSemester` 对象日期、15 节时间表、多行分号拆分（`;\n`/`;\r\n`/`;`）、`dateTimePlacePersonText` 与 `dateTimeText` 回落、多词教室（`狮子山 一教 A407`、`成龙 体育馆 主馆`）完整保留、网课无教室 `null`、相邻（`1~2`+`3~4`）与重叠（`3~4`+`4~5`）节次合并、同课（`大学英语`）不同教师分开保留 |
| `semesters-select-and-sunday` | `semesters` + `#allSemesters` 选中项、多学期提示、`weekStartOnSunday: true` 周一开学日回退对齐周日（`2026-09-06`）、校历计算总周数（20 周） |
| `weeks-forms` | 单双前缀/后缀/裸前置（`单1-8周(双) 9-16周`、`1-8周(单) 9-16周(双)`、`(单)1-8周(双)9-16周`、`(单)1-8周，(双)9-16周`、`(单)第1-8周`、`(单)1-8周,9-16周`、`单 1-5周`）、整串末尾单双（`1-9,11-16(单周)`、`1-9,11-16周(单)`）、`共 N 周`、学分备注 `(3学分)`、教学班序号 `(1)`、冲突单双 `(单)(双)`、`周日`/`周天` 与单节 `3节`/`15节`、重复周次去重 |
| `period-h3` | 超 15 节 H3 顺推第 16–17 节（`21:40-22:25`、`22:30-23:15`）、第 18 节起越过 23:59 截停、结束节次截断与开始节次越界跳过提醒、校历 39 周截断至 30 周 |
| `placeholders-and-unparsed` | 教师/教室占位词（`未知教师`、`暂无老师`、`<待定>`、`暂无教室`、`待定地点`、`未指定`）转 `null` 并提醒（未排课课程不重复触发占位教师提醒）、无法解析行、缺课名跳过、孤立单双周标记与缺 `scheduleText` 课提醒 |
| `no-meta-fallbacks` | 无 `semesterMeta` / 无学期名回落推算（`today: "2026-09-10"` → `2026-09-07`）、`pickedBy: 'first'`、多学期提示（还有 2 个学期）、默认 20 周因第 22 周课程抬高至 22 周 |
| `weeks-over-30` | 超 30 周部分裁断（`28~35周` 裁至 `28~30`）与整门越界（`31~33周`）丢弃提醒、校历 19 周因排到第 30 周抬高至 30 周 |
| `long-warnings` | 超 20 字课名、学期名与排课原文在提醒中截短至 20 字（含 `…`），全部提醒不超过 200 字 |
| `overflow` | 超过 20 条提醒（共 22 条）时前 19 条正常展示，第 20 条替换为「另有 3 条提醒没有显示，请到教务页面核对原课表。」 |

### 自检、变异与冒烟记录

- **自检**：`node D:/NullClass/.test/port-batch5/tools/check.js D:/NullClass/jw-adapters/sicnu` → **`RESULT: PASS`**（9 对夹具全部 `MATCH`，载荷校验与 ES5 / 控制字节检查全部通过）。
- **变异测试**（在临时目录 `C:/Users/23703/AppData/Local/Temp/sicnu-port42/` 副本修改 `parse.js` 后跑 `check.js`，真目录未动，测完已删除临时目录并确认 `CLEANED=True`）：
  1. **M1 分组键去掉教师**（`cKey` 移除 `item.teacher`）→ `basic` `DIFF`（`RESULT: FAIL (2)`）。
  2. **M2 忽略周日起始对齐**（`weekStartOf(startDay, false)`）→ `semesters-select-and-sunday` `DIFF`（`RESULT: FAIL (2)`）。
  3. **M3 禁用整串末尾单双周全局生效**（`trailingAll = null`）→ `weeks-forms` `DIFF`（`RESULT: FAIL (2)`）。
  4. **M4 禁用超 15 节 H3 顺推**（跳过 `maxCoursePeriod > periodTimes.length`）→ `period-h3`、`overflow` `DIFF`（`RESULT: FAIL (3)`）。
  5. **M5 溢出计数少算被替换项**（`warnings.length - MAX_WARNINGS`）→ `overflow` `DIFF`（`RESULT: FAIL (2)`）。
  6. **M6 禁用占位词识别**（`isPlaceholder` 恒返回 `false`）→ `placeholders-and-unparsed`、`overflow` `DIFF`（`RESULT: FAIL (3)`）。
- **浏览器冒烟**（`$env:NC_PW_CHANNEL='msedge'; python -I -X utf8 D:/NullClass/.test/port-batch42/sicnu/smoke.py all`，Playwright Edge 拦截假教务站，不联网）：**17/17 OK**：
  - `current-semester-obj`、`zhxg-semesters-select`（`zhxg.sicnu.edu.cn` + `personId` + `/edu/admin`）、`no-selected-first`（无 `selected` 属性不误判 `el.selected`，识别 `pickedBy: 'first'`）、`live-switched`、`same-origin-iframe`（同源 iframe 内上下文识别）、`bad-context-path-url`、`bad-context-path-dotdot`（非法 `CONTEXT_PATH` 回落 `/student`）、`hidden-pwd-query`（忽略隐藏密码框与隐藏改密 iframe，放行 `?loginFrom=portal`）、`login-path`（零请求）、`spa-login-hash`（零请求）、`visible-pwd`（零请求）、`visible-iframe-pwd`（可见同源 iframe 密码框零请求拦截）、`missing-data-id`（零请求）、`other-host`（零请求）、`get-data-500`（`教务系统返回错误（代码 500）`）、`expired-401`（`登录状态已失效`）、`get-data-hang`（8 秒超时）。
  - 所有场景均核验请求不跨域、输出及报错不含姓名/身份证号/学号/`studentIds`/`personId`。

## 6. 已知风险与未验证项

1. **未在真机与真实教务环境验证**：没有四川师范大学真实账号，页面变量形态、`CONTEXT_PATH` 实际值、`scheduleText` 边界写法均依据上游代码 `SICNU/school.js` 推演。
2. **仅 `dateTimePlacePersonText` 回落分支的地点末尾人名**：当 `dateTimePlaceText` 缺失而回落到 `dateTimePlacePersonText` 时，保留 `节` 之后全部非空词作为地点；若教务在此字段末尾附带教师姓名，可能会一并进入 `location`。

## 7. 签名

0x7E7-2023（批次四十二移植，2026-12-02）
