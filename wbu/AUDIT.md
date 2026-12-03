# 安全审计 —— `wbu`（武汉商学院 · 超星综合教学管理系统）

移植者签名：0x7E7-2023（批次四十五移植，2026-12-03）

出处：shiguang_warehouse（MIT）`resources/WBU/wbu_02.js`（1306 行，maintainer `HJWqa`，提交 `17fe713` 2026-08-27）与同目录 `adapters.yaml`（`WBU_02` 校园网访问、`WBU_03` WebVPN 访问）。上游快照 `30a1a15`（2026-12-01）。未修改快照。

模板：`jw-adapters/nyist`（超星 `sdpkkbList` / `getZclistByXnxq` 取数与合并结构）、`jw-adapters/gdpu`（直连 + WebVPN 双入口与多校区问询）、`jw-adapters/dlnu`（`periodTimes` 省略边界与溢出口径）。

## 0. 本校与上游的结构分析

上游 `WBU/wbu_02.js` 的执行流程与关键特征：

1. 检查当前页或 `iframe[src*='queryKbForXsd']` 是否处于课表页（带 500ms `sleep` 轮询）。
2. 若不在课表页或缺少 `#xnxq1`，先调 `GET /admin/api/jcsj/xqsj/getXqList` 取 `dataXnxq`，再请求 `GET /admin/xsd/pkgl/xskb/queryKbForXsd?xnxq=<dataXnxq>`（兜底无参）解析 `#xhid`、`#xqdm`、`#xnxq`、`#xnxq1`。
3. 弹出学期分页选择器（`askChooseSemester`）。
4. 调 `GET /admin/xsd/pkgl/xskb/sdpkkbList` 获取排课 JSON（校验 `ret === 0`）；若返回空或失败且当前在课表页，则轮询并回退读取 DOM `td.cell` / `td[id^='Cell']` 与 `td[data-jcindex]`。
5. 若学校有多个校区且在 `maxSection` 范围内 `(semesterStartDate, semesterTotalWeeks, timeSlots)` 不一致，则弹窗让用户选择校区；一致则免弹窗用默认校区。
6. 调 `GET /admin/api/getZclistByXnxq?xnxq=...&role=&userId=&xqid=...` 读取 `zclist` 与 `jcsjszList`。
7. 弹出工号处理与重复课程处理弹窗，最终通过 `shiguangBridgePromise` 保存。

空课移植的对应决定：

- **双入口合并**：`loginUrl` 为 `https://jwxt.wbu.edu.cn/`，`scheduleUrlHint` 为 `https://jwxt.wbu.edu.cn/admin/xsd/pkgl/xskb/queryKbForXsd`，`allowHosts` 为 `["webvpn.wbu.edu.cn"]`。`jwBase()` 兼容直连 `jwxt.wbu.edu.cn` 与 `webvpn.wbu.edu.cn`（`/admin/` 之前前缀、`/http/<tok>`、`/https/<tok>`、`/https-443/<tok>`、`/https://jwxt.wbu.edu.cn`、`/http://jwxt.wbu.edu.cn`），拼接态严格校验目标主机为 `jwxt.wbu.edu.cn`，WebVPN 根路径无反代前缀零请求报错。
- **零请求入口守卫**：仅放行 `jwxt.wbu.edu.cn` 与 `webvpn.wbu.edu.cn` 标准端口（`''`/`'80'`/`'443'`，`http:`/`https:`）；拦截登录路径（`/login`、`/cas`、`/authserver`、`/sso`、`/oauth`、`/pass`、`/admin/login`，仅查 `pathname` 与去 `?` 后的 `hash`，放行 `?loginFrom=portal`）及可见密码框（含可见同源 iframe，忽略隐藏改密框与 `0x0` 隐藏 iframe）。
- **去掉全部交互式弹窗与轮询**：移除 `sleep` 轮询、`askChooseSemester`、`askKeepTeacherId`、`askHandleDuplicateCourses`；`#xnxq1` 读取通过 `defaultSelected`/`hasAttribute('selected')` 与显式切换准确区分 `selected` 与 `first`；教师名末尾 4+ 位工号在 `parse.js` 中自动剥离，同课不同教师绝不合并。
- **多校区策略**：单校区或各校区在 `maxSection` 内一致时零弹窗；仅多校区且在 `maxSection` 内存在差异时，若 `__ncCapabilities.ask && typeof __ncSelect === 'function'` 才弹一次 `__ncSelect` 选择校区，用户取消或桥不可用/异常时回落默认校区并设 `campusFallback: true`（不中止）。

## 1. 请求清单（手册 §5 第 3 条）

全部为同源 `GET` 请求（基址由 `jwBase()` 从当前 `window.location` 算出），带 `credentials: 'include'`、`cache: 'no-store'`、`redirect: 'manual'`（拦截 `opaqueredirect`）与 8 秒单请求超时（`AbortController` + 定时器）。实际只请求当前教务域（`jwxt.wbu.edu.cn` 或已验证前缀的 `webvpn.wbu.edu.cn`）。

| # | 方法 | 路径（拼在 `jwBase()` 之后） | 用途与条件 | 失败处理 |
|---|---|---|---|---|
| 1 | GET | `/admin/api/jcsj/xqsj/getXqList` | 不在课表页时先拉取 `dataXnxq` 与校区列表（复用结果）；或在课表页完成主课表后拉取校区列表 | 401/403/HTML/`opaqueredirect`/跳转登录立即中断报错；500/超时/`ret !== 0` 降级为空校区列表 |
| 2 | GET | `/admin/xsd/pkgl/xskb/queryKbForXsd?xnxq=<enc>`（兜底无参） | 按需：仅当当前页及同源可见 `iframe[src*="queryKbForXsd"]` 缺 `#xhid`/`#xqdm`/学期线索时请求 | 401/403/非 2xx/超时/跳转登录/含非内联隐藏密码框/`opaqueredirect` 均中断报错；`#xhid` 不进报错 |
| 3 | GET | `/admin/xsd/pkgl/xskb/sdpkkbList?xnxq=<enc>&xhid=<enc>&xqdm=<enc>&zdzc=&zxzc=&xskbxslx=0` | 课程主接口（`X-Requested-With: XMLHttpRequest`），校验 `ret === 0` | 401/403/HTML/`opaqueredirect`/跳转登录立即中断报错（不回退 DOM）；返回空或非鉴权失败且当前已在课表页时回退读取可见 DOM，否则报错 |
| 4 | GET | `/admin/api/getZclistByXnxq?xnxq=<enc>&role=&userId=&xqid=<enc>` | 校历与节次时间（单校区调 1 次，多校区按各校区各调 1 次后复用结果） | 401/403/HTML/`opaqueredirect`/跳转登录立即中断报错；其余非鉴权失败降级为 `null` |

## 2. 读了什么与交出什么（手册 §5 第 2、4 条）

- **读了但不交出**：学生标识 `#xhid`（仅作内存局部变量拼入请求 3 的查询串，绝不写入 `extract.js` 输出或任何报错文本）、`#xqdm` 内部校区编号、课表 JSON 与 DOM 中的学号/姓名/身份证号/手机号等非白名单字段、页面其余 HTML。
- **`extract.js` 交出白名单**：
  - `mode`: `'api'` | `'dom'`
  - `term`: `{ code, text, source }`
  - `campusName`: 字符串或 `null`
  - `campusFallback`: 布尔值
  - `now`: 本地日期 `yyyy-MM-dd`
  - `rows[]`: 仅 `{ kcmc, tmc, croommc, xingqi, djc, zcstr, zc }`
  - `domCells[]`: 仅 `{ id, rowspan, text, anchorName, anchorTeacher, anchorPosition }`
  - `domTimeSlots[]`: 仅 `{ jc, kssj, jssj }`
  - `zclist[]`: 仅 `{ zc, minrq, maxrq }`
  - `jcsjszList[]`: 仅 `{ jc, kssj, jssj }`
- **`parse.js` 交出规范载荷**：`specVersion: 1`、`kind: 'schedule'`、`ocrAssisted: false`、`warnings`（<=20 条、每条 <=200 字，动态文本截至 20 字）、`terms[]`（`name`、`firstDay`、`totalWeeks`、`periodTimes`（仅在取到有效表或 `maxPeriod > 12` 补齐时输出，缺失/非法且 `maxPeriod <= 12` 时省略）、`courses`）。拿不到的 `teacher` / `location` 为 `null`。

## 3. 手册 §5 八条逐条结论

| # | 条目 | 结论 |
|---|---|---|
| 1 | 不碰凭据 | 不读取账号、密码、Cookie、`localStorage` / `sessionStorage`；不向任何输出或报错写入 `#xhid` 或个人标识 |
| 2 | 不外发 | 只有同源 `jwBase()` 路径的 `fetch`；无 `sendBeacon`、WebSocket、图片信标、第三方请求 |
| 3 | 请求域可控 | 仅放行 `jwxt.wbu.edu.cn` 与 `webvpn.wbu.edu.cn` 标准端口；`allowHosts: ["webvpn.wbu.edu.cn"]` 无通配；WebVPN 拼接态校验目标主机为 `jwxt.wbu.edu.cn` |
| 4 | 只读课表 | 仅访问校区列表、课表页参数、排课列表、校历节次四个只读课表相关路由，不碰成绩/学籍/缴费/个人信息接口 |
| 5 | 不埋点 | 无统计、上报或遥测逻辑 |
| 6 | 不 eval | 无 `eval`、`new Function`；HTML 响应仅用 `DOMParser` 解析 `#xhid`、`#xqdm`、`#xnxq`、`#xnxq1` |
| 7 | 不写页面 | 不修改教务页面 DOM、不提交表单；已移除上游写库桥与页面交互 |
| 8 | 不硬编码秘密 | 无真实学号、密钥、令牌；全部 fixture 与冒烟用例均使用合成数据 |

## 4. 与模板的主要差异

1. **双入口兼容与非标端口拦截（对比 `gdpu`）**：`wbu` 兼容直连 `jwxt.wbu.edu.cn` 与 `webvpn.wbu.edu.cn`（`/admin/` 前缀、`/http/<tok>`、`/https/<tok>`、`/https-443/<tok>`、拼接态 `/https://jwxt.wbu.edu.cn`、`/http://jwxt.wbu.edu.cn`），显式校验标准端口 `''`/`'80'`/`'443'` 与 `http:`/`https:`，WebVPN 根路径无前缀零请求拦截。
2. **多校区按 `maxSection` 比较（对比 `nyist` / `gdpu`）**：`nyist` 不查校区，`gdpu` 按 `kbList` 出现的校区直接弹窗；`wbu` 复用 `getXqList` 与逐校区 `getZclistByXnxq`，仅在 `maxSection` 范围内 `(startDate, totalWeeks, timeSlots)` 确有差异时弹 `__ncSelect`，一致则零弹窗。
3. **API + 页面 DOM 双模式与数字教室防吞并（对比 `nyist`）**：`nyist` 仅走 API；`wbu` 在 API 返回空或非鉴权失败且当前已在课表页时回退读取可见 DOM `td.cell` / `td[id^="Cell"]` 与 `td[data-jcindex]`，并要求 DOM 周次提取必须带 `[周单双]` 锚点，防止 `1-101`/`3-204` 类教室编号被误吞。
4. **节次时间无内置校内表策略（对比 `nyist` / `dlnu`）**：`jcsjszList` 优先、其次 `domTimeSlots`（跳过 `0` 号与「午休」等非编号休息行、任一非法整表回退）；两源均缺失或非法且 `maxPeriod <= 12` 时省略 `periodTimes`（交由应用默认），`> 12` 或超出 `N` 时按内置 12 节 + H3 顺推至 `23:59` 截停并提醒。
5. **教师工号剥离与周次兼容（对比 `nyist` / `dlnu`）**：`tmc` 多 `<a>` 先以 `、` 分隔再去标签并剥离末尾 4+ 位工号（`/\s*[（(][0-9]{4,}[）)]$/`），周次优先 `zcstr` 兜底 `zc` 并兼容末尾「改」字、裸「单周/双周」及整串末尾全局单双标记。

## 5. 上游删改清单及理由

- 删去 `sleep` 轮询、`waitForScheduleData`、`toast`、`createId`、`randomColor` 及 `shiguangBridge*` 保存调用：空课由宿主统一处理持久化与进度提示，禁止脚本异步轮询阻塞。
- 删去 `askChooseSemester`、`askKeepTeacherId`、`askHandleDuplicateCourses` 弹窗：遵循移植规范不以多轮弹窗打断提取流程；教师工号自动剥离，同课不同教师严格分列不合并。
- 删去 `crypto.randomUUID` 与 `URLSearchParams`：改用严格 ES5 兼容实现，确保 Rhino 1.8.0 与旧版 WebView 稳定运行。
- 改写 `parseCourseBlock` 空课名兜底：上游在缺课名时生成 `"未知课程"`；空课严禁伪造课名，直接跳过并写入 `warnings`。
- 改写 `parseWeekText` 与 `parseTimeSlots`：补全裸前后缀「单周/双周」、整串末尾全局单双标记、混入节次、`共 N 周` 仅剥备注、超 30 周处理，以及休息行跳过与整表校验回退。

## 6. 变异测试记录

在临时目录 `C:/Users/23703/AppData/Local/Temp/wbu-port45/` 的 6 份副本上分别改坏 `parse.js` 后运行 `node D:/NullClass/.test/port-batch5/tools/check.js`，6 项全部退出码 1（`RESULT: FAIL`），随后已删除临时目录并确认清理完成（`exists: false`）：

| # | 改坏位置（`parse.js`） | 变红的用例 |
|---|---|---|
| 1 | 禁用整串末尾全局单双标记：`if (gm && ...)` 改为 `if (false && gm && ...)`（314 行） | `weeks-forms-and-gai-suffix`（`1-9,11-16(单周)` / `1-9,11-16 双周` 前段漏判为 `ALL`） |
| 2 | 禁用教师末尾 4+ 位工号剥离：`item = textOf(item.replace(...))` 改为 `item = textOf(item)`（156 行） | `dom-fallback`、`teacher-id-strip-and-multi-anchor`（教师姓名残留工号） |
| 3 | 禁用节次表非编号休息行跳过：`if (isRestRow(...)) continue;` 改为 `if (false) continue;`（211 行） | `basic-api`（`0` 号与「午休」行导致整张节次表被拒） |
| 4 | 分组键移除教师字段：`var gKey = [day, name, '', ...]`（577 行） | `teacher-id-strip-and-multi-anchor`（同课不同教师被错误合并） |
| 5 | 满 20 条溢出计数改错：`allWarnings.length - MAX_WARNINGS`（105 行） | `overflow`（第 20 条漏算自身，写成「另有 5 条」而非「另有 6 条」） |
| 6 | `maxPeriod <= 12` 不省略 `periodTimes`：`if (false && maxPeriod <= ...)`（850 行） | `no-calendar-second-term`、`timeslots-omitted`（输出了本应省略的 `periodTimes`） |

## 7. 冒烟记录（2026-12-03）

`$env:NC_PW_CHANNEL='msedge'; python -I -X utf8 D:/NullClass/.test/port-batch45/wbu/smoke.py all`，Edge 假教务站拦截 `jwxt.wbu.edu.cn` 与 `webvpn.wbu.edu.cn`，不联网；**34/34 场景全部 `OK`**：

| 场景组 | 覆盖场景 | 结果 |
|---|---|---|
| 直连与自动补抓 | `direct-kb`、`direct-kb-http`、`direct-home-autofetch`、`direct-iframe-kb`、`kb-select-first-nosel` | 全部 `OK`，首页仅补抓 `getXqList` + `queryKbForXsd`；无 `selected` 属性准确产出 `source: 'first'` |
| WebVPN 双通道 | `webvpn-hash`、`webvpn-https443-home`、`webvpn-spliced`、`webvpn-root-zero`、`webvpn-bad-spliced-zero` | 全部 `OK`，哈希与拼接前缀均打在正确路径，根路径 `/` 与错拼接主机零请求拦截 |
| 多校区策略 | `campus-same-no-ask`、`campus-diff-select`、`campus-diff-cancel`、`campus-diff-nobridge` | 全部 `OK`，`maxSection` 内一致免弹窗；不一致时选中切校区、取消或无桥均回落默认并出校区核对提醒 |
| DOM 回退与异常 | `api-empty-dom-fallback`、`api-500-dom-fallback`、`api-500-no-dom` | 全部 `OK`，课表页空/500 回退 DOM（识别锚文本、`1-101`、跳过「未知课程」、读 `td[data-jcindex]`）；非课表页 500 报代码 500 |
| 鉴权与零请求守卫 | `sched-401`、`sched-html`、`sched-opaqueredirect`、`zclist-401`、`portal-hidden-pw`、`login-path`、`admin-login-path`、`cas-path`、`authserver-path`、`sso-path`、`oauth-path`、`pass-path`、`login-hash`、`visible-pw`、`iframe-visible-pw`、`other-host`、`bad-port` | 全部 `OK`，401/HTML/`opaqueredirect` 立即报错；隐藏密码框（含 `0x0` iframe）与 `?loginFrom=portal` 放行；登录路由、可见密码框（含 iframe）、外校与 `:8443` 零请求拦截；`xhid` 与 PII 零泄漏 |

## 8. 已知风险与未验证项

- 无武汉商学院真实教务账号，页面 DOM 结构（`Cell{day}{start}`、`openKckb`/`openJskb`/`openCrkb`、`td[data-jcindex]`）与接口字段均以上游 `WBU/wbu_02.js`（提交 `17fe713`）及合成用例为准，真机页面改版时需实测核对。
- 若教务系统返回的 `jcsjszList` 或页面 `td[data-jcindex]` 存在单行格式异常或时间重叠，适配器会整表弃用并按 `maxPeriod` 回退或省略 `periodTimes`，以防局部错位误导学生。
- `teacherOf` 自动剥离末尾 4+ 位数字工号，若出现非工号的四位以上纯数字后缀括号也会被一并去除。

## 9. 关键代码位置索引

- `extract.js`（877 行）：`isElementVisible`（117 行）、`hasVisiblePasswordLive`（152 行）、`hasParsedPasswordInput`（175 行）、`jwBase`（202 行）、`checkEntryGuard`（240 行）、`fetchWithTimeout`（270 行）、`readSelectOption`（341 行）、`findLiveScheduleDoc`（416 行）、`fetchCampusInfo`（447 行）、`fetchSchedulePageSession`（474 行）、`fetchApiSchedule`（515 行）、`extractDomData`（544 行）、`extractDomTimeSlots`（612 行）、`resolveCampusAndCalendar`（722 行）、`run`（817 行）
- `parse.js`（1108 行）：`warningsOut`（102 行）、`teacherOf`（147 行）、`parseSlotList`（205 行）、`weeksOf`（267 行）、`extractWeeksFromDomLine`（470 行）、`addEntry`（576 行）、DOM/API 解析分支（595 行）、按周合并与签名归并（738 行）、节次时间与 H3 顺推（831 行）、校历开学日与总周数（884 行）、提醒整理与溢出汇总（959 行）
