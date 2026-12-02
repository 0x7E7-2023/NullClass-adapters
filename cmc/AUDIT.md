# 安全审计 —— 成都医学院（乘方教务，jwweb.cmc.edu.cn）

审计对象：`jw-adapters/cmc/` 下的 `extract.js`（509 行）、`parse.js`（1096 行）、`manifest.json`（57 行）及 `fixtures/`（8 对合成用例），以及它们移植自的上游脚本 `shiguang_warehouse` 的 `CMC/cmc_01.js`（392 行，快照提交 `30a1a15`，2026-12-01；脚本最后修改 `5bd3e09`，2026-10-08；MIT，作者 `linlinli000`，同目录 `adapters.yaml` 一致）。

审计方式：逐行阅读上游脚本（392 行）与移植件，执行静态扫描、自检 `check.js`、5 处变异测试与 23 场景 Playwright 浏览器冒烟：

- 绝对 URL：`extract.js` 与 `parse.js` 仅文件头注释中各含一处仓库地址 `https://github.com/XingHeYuZhuan/shiguang_warehouse`，代码里无任何绝对 URL；所有网络请求均为 `/` 开头的同源相对路径。`manifest.json` 的 `loginUrl`、`scheduleUrlHint`、`homepage` 为宿主声明，不触发请求。
- 网络调用：`extract.js` 仅通过 `fetchWithTimeout`（L251–288）向同源路径发起最多 4 种请求（`fetchPage` L302、`fetchRows` L357、`fetchDates` L399、`fetchTasks` L425），单请求统一设置 8 秒 `AbortController` 超时并在 `finish`（L275）内清理定时器。`parse.js` 为纯转换函数，无任何网络、DOM 或桥调用。
- 凭据、本地存储、动态执行、写页面：`localStorage` / `sessionStorage` / `document.cookie` / `eval` / `new Function` / `sendBeacon` / `WebSocket` / `new Image` / `innerHTML` / `appendChild` / `.submit` / `setAttribute` / `.click(` 均无命中。密码框检测使用 `'pass' + 'word'`（`hasVisiblePasswordInDoc` L112–126），仅检查元素及其可见性（窗口挂载文档用 `isElementVisible` L78–96 查 `getClientRects()` 与祖先隐藏态；离线 `DOMParser` 文档用 `isVisibleOffline` L98–110 查 `hidden`/`aria-hidden`/内联样式），不读取输入框 `value`。`check.js` 对函数名中出现的 `password` 字样给出常规提示，已核实无凭据读取行为。
- ES5 扫描（含注释）：`=>`、反引号、`let `、`const `、`class `、`async`/`await`、展开符、解构、可选链、`??`、`padStart`、`Array.from`、`new Set` / `new Map`、`includes`、`startsWith`、`for..of`、后行断言与命名分组均无命中。
- 模板残留：检索 `lit.edu.cn`、`lljw`、`洛阳理工`、`bkjx`、`东北师大`、`东北师范` 均无命中；`extract.js` L7 与 `parse.js` L7 注释中说明「模板：同平台已审计的 lit / nenu」。
- 个人信息：`fixtures/` 全部为合成数据（占位课名、教师与教室），不含真实学号、姓名或其它 PII。

## 1. 入口守卫与请求清单（与代码逐条对应）

入口守卫（`extract.js` L472–481）在发起任何请求前执行：

- 协议、主机与端口：仅允许 `http:` / `https:`、`jwweb.cmc.edu.cn` 且标准端口（`''` / `'80'` / `'443'`），否则直接抛错（零请求）。
- 登录路由与可见密码框：`isLoginRoute`（L128–134）只扫描 `pathname` 与去 `?` 后的 SPA `hash` 是否包含 `/login`、`/authserver`、`/cas`、`/sso`、`/oauth`、`/pass` 片段（不扫 query，放行 `?loginFrom=portal`）；`hasLoginFrameOrBox`（L136–161）检测当前页与可见同源 `iframe`/`frame` 是否存在可见密码框或登录路由，命中即抛错（零请求）。`allowHosts` 为 `[]`。

| # | 方法 | 路径 | 请求体 | 用途与超时 | 失败 / 异常降级策略 |
|---|---|---|---|---|---|
| 1 | GET | `/new/student/xsgrkb/week.page` | 无 | `fetchPage`（L302–321）：补读 `#xnxqdm` 与 `businessHours`（8s 超时） | 当前页或同源 frame（`findContext` L323–348）已有 `#xnxqdm` 与 `window.businessHours` 时**跳过不发**；302 重定向或离线 HTML 含可见密码框抛「登录已失效」；非 2xx / 超时返回 `null`（若无学期则抛「没读到当前学期」） |
| 2 | POST | `/new/student/xsgrkb/getCalendarWeekDatas` | `xnxqdm=<学期>&zc=&d1=<year>-08-01 00:00:00&d2=<year+1>-08-31 23:59:59`（URL 编码，`courseBody` L350–355） | `fetchRows`（L357–397）：必选主接口，取整学期课程行（8s 超时） | `opaqueredirect` / 401 / 403 / 非 2xx / 超时 / 非 JSON / 登录 HTML / `code !== 0` / `!Array.isArray(data)` / 空数组一律报错并给出大白话指引 |
| 3 | POST | `/new/xlxx/getDatesOfWeek` | `xnxqdm=<学期>&zc=1` | `fetchDates`（L399–423）：可选，取第 1 周日期（8s 超时） | 非 2xx / 超时 / 重定向 / 非数组均不阻断，交 `dates: null, startDateFailed: true` |
| 4 | POST | `/new/student/xskcrw/skrwDatas` | `xnxqdm=<学期>&kcdldm=&kcfldm=&kcmc=&page=1..5&rows=100&sort=kcrwdm,xdfsdm&order=asc` | `fetchTasks`（L425–470）：可选，分页取任选课分类（每页 8s 超时，最多 5 页） | 任一页非 2xx / 超时 / 重定向 / 异常 JSON 均不阻断，置 `tasksFailed: true` 并交出已取部分 |

## 2. 读了什么、交出去什么（逐字段白名单）

**读了什么**

- 页面与源码：`#xnxqdm` 下拉框 `option`（`readTermSelect` L209–249，严格按 `defaultSelected` / `hasAttribute('selected')` 与显式切换规则读取，不被浏览器第 0 项默认 `selected` 吞掉 `source: 'first'`）、`window.businessHours` 或 `var businessHours = $.parseJSON('...')` / `[...]`（`hoursFromSource` L196–202）。
- 课表响应：`code`、`data[]`；第 1 周日期响应：数组或 `data[]`；上课任务响应：`total`、`rows[]`。

**交出去什么**（`extract.js` L497–507 JSON 白名单，其余学号、姓名、证件号、手机号、学分 `xf` 等一律丢弃）

| 字段 | 来源 | 白名单内容 |
|---|---|---|
| `term` | `#xnxqdm` | `{ code（^[A-Za-z0-9_-]{1,20}$）, label（≤60 字）, source（'page'/'selected'/'default'/'first'） }` |
| `today` | 本地日期 | `yyyy-MM-dd`（`todayIso` L54–57） |
| `rows[]` | `getCalendarWeekDatas` | 仅留 12 个字段：`kcmc`, `teaxms`, `jxcdmc`, `jxcdmc2`, `bapjxcd`, `xq`, `ps`, `pe`, `zc`, `qssj`, `jssj`, `kcrwdm` |
| `hours[]` | `businessHours` | 每项仅留 `jcdm`（≤10 字）、`qssj`（≤20 字）、`jssj`（≤20 字），最多 60 行，取不到交 `null` |
| `dates[]` / `startDateFailed` | `getDatesOfWeek` | 仅留 `xqmc`（≤10 字）、`rq`（≤30 字），最多 20 行；失败置 `startDateFailed: true` |
| `tasks[]` / `tasksFailed` | `skrwDatas` | 仅留 `kcrwdm`, `xdfsmc`, `kcflmc`, `kcdlmc`（**严禁带出学分 `xf` 及 PII**）；失败置 `tasksFailed: true` |

## 3. 移植手册 §5 八条逐条结论

| # | 检查项 | 结论 |
|---|---|---|
| 1 | 不碰凭据 | **过**。不读密码值、不读 Cookie、不读写存储；`hasVisiblePasswordInDoc`（L112–126）仅判别可见密码框以拦截登录页。 |
| 2 | 不外发 | **过**。全部请求为相对路径同源请求，无 `sendBeacon` / `WebSocket` / `new Image` / 第三方域名。 |
| 3 | 请求域可控 | **过**。`allowHosts` 为 `[]`，入口守卫锁定 `jwweb.cmc.edu.cn` 与标准端口。 |
| 4 | 只读课表 | **过**。仅访问 `week.page`、`getCalendarWeekDatas`、`getDatesOfWeek`、`skrwDatas`，不请求考试 `paginateXsksrw`、成绩或个人档案接口，不带出 `xf` 与 PII。 |
| 5 | 不埋点 | **过**。无统计、遥测或外发上报。 |
| 6 | 不 eval 远程代码 | **过**。无 `eval` / `new Function`；仅对响应正文做 `JSON.parse`（`jsonOrNull` L59–66）及 `DOMParser` 离线解析（L312）。 |
| 7 | 不写页面 | **过**。仅只读查询 DOM，不修改节点、不提交表单、不触发点击。 |
| 8 | 不依赖用户输入之外的秘密 | **过**。无硬编码密钥、令牌或学号；常量仅主机名、四个相对路径与内置 12 节默认表。 |

## 4. 与模板（lit / nenu）的差异

1. **取数链路补全可选开学日与任选课任务**（`extract.js` L399–470）：在 `lit` 仅取 `week.page` + `getCalendarWeekDatas` 基础上，按本校上游并行补充可选 `getDatesOfWeek` 与分页 `skrwDatas`（1..5 页），单请求均带 8s `AbortController` 超时，失败仅降级标记而不阻断。
2. **入口守卫与下拉框语义加固**（`extract.js` L72–161, L204–249）：增加端口限制、SPA `hash`（去 `?`）与同源可见 `iframe` 密码框检测、隐藏修改密码弹窗放行、`?loginFrom=portal` 放行，以及 `readTermSelect` 严格区分 `defaultSelected`/`hasAttribute('selected')` 与显式切换，保留 `source: 'first'`。
3. **任选课后缀与 `jxcdmc2` 空教室名语义**（`parse.js` L297–324, L501–536）：按任务映射 `kcrwdm` 识别 `任选` 的 `(艺术)` / `(通识)` / `(专业)` 后缀（已有对应括号后缀不重复拼）；`jxcdmc2` 中空教室名如 `-3` 按上游归 `'不用场地'`（区别于 `lit` 沿用上一间），畸形项单独计数提醒。
4. **节次表校验、rest 行过滤与 `<=12` 省略 `periodTimes`**（`parse.js` L834–915）：`periodTablesOf` 跳过 `0` 号或非数字休息行（如 `午休`），严格校验 `00:00~23:59`、`start < end`、`prevEnd <= curStart`、无冲突且从 1 连续；有效时输出并按 H3 补齐；失效/缺失时若 `maxPeriod <= 12` 则省略 `periodTimes`（`>12` 时以内置 12 节表为底 H3 顺推至 ≤23:59 截停）。
5. **周次解析与 `warn()` 溢出计数精确化**（`parse.js` L191–200, L345–439）：支持整串末尾 `(单周)`/`(双周)` 全局生效、裸前置 `单1-8周(双) 9-16周` 归属；`warn()` 满 20 条在第 21 条出现时于第 20 条准确输出 `N = total - 19`。

## 5. 上游里删改的东西及理由

| 上游（`CMC/cmc_01.js`） | 处理 | 理由 |
|---|---|---|
| `promptUserToStart` / `showSingleSelection` / `askImportExams` | 不移植 | 空课入口守卫与页面 `#xnxqdm` 读取已覆盖；无前端弹窗桥 |
| `paginateXsksrw` 与 `withLunchSlot`（第 6 节起平移 +1） | 彻底去掉 | 本适配器只导入课程表，不导入考试、不篡改节次号 |
| `parseTaskList` 读取学分 `item.xf` | 仅保留 `kcrwdm`/`xdfsmc`/`kcflmc`/`kcdlmc` | 不需要学分字段，遵循最小字段白名单 |
| `cleanTeacherName` 空则 `"未知"`、`resolvePosition` 空则 `"待定"` | 过滤占位词后置 `null` 并汇总提醒 | 防止占位词被课表当作真实教师或地点显示 |
| `parseWeeks` 仅按 `,` 切分且无上限 | 通用 `weeksOf`（L345–439），>30 周丢弃并提醒 | 兼容多种教务周次写法并满足 1..30 校验约束 |
| `parseVenueWeeks` 静默丢弃 `zc` 中未提及周次 | 用主地点 `primaryLocation` 补齐并提醒 | 不静默丢课 |
| `isCustomTime` 自定义时间 | 仅核对 `qssj`/`jssj` 与节次时间是否一致并提醒 | 空课课表按节次排版，不一致时提示核对 |
| `fetch` 无超时控制与 `ES6` 语法 | 全量改写 ES5 + 单请求 8s `AbortController` 超时 | 满足宿主 Rhino / ES5 与弱网不卡死要求 |

## 6. 变异测试记录

在 `C:/Users/23703/AppData/Local/Temp/cmc-port43/cmc/` 副本上对 `parse.js` 实施 5 处变异后跑 `check.js`，确认全部捕获变红，完成后已删除该临时目录：

| # | 变异点 | 变红的用例 | 结果 |
|---|---|---|---|
| M1 | `resolveElectiveTag` 关闭 `kcflmc` 含「艺术」判断 | `venue-weeks-and-elective` | `DIFF` / `FAIL (1)` |
| M2 | `venueWeeksOf` 空教室名（`-3`）改为 `null` 而非 `'不用场地'` | `venue-weeks-and-elective` | `DIFF` / `FAIL (1)` |
| M3 | `warningsOut` 溢出计数改为 `allWarnings.length - MAX_WARNINGS` | `overflow` | `DIFF` / `FAIL (1)` |
| M4 | `shortName` 不再截短超长文本 | `long-warnings` | `DIFF` / `FAIL (1)` |
| M5 | 失效且 `maxPeriod <= 12` 时仍强行输出 `periodTimes` | `placeholders-and-custom-time` | `DIFF` / `FAIL (1)` |

## 7. 自检与冒烟记录

- **自检**：`node D:/NullClass/.test/port-batch5/tools/check.js D:/NullClass/jw-adapters/cmc` → 8 对手推 fixtures（`basic`、`venue-weeks-and-elective`、`weeks-forms`、`hours-conflict-and-h3`、`start-date-checks`、`placeholders-and-custom-time`、`long-warnings`、`overflow`）全部 `MATCH`，输出 `RESULT: PASS`。
- **浏览器冒烟**：`$env:NC_PW_CHANNEL='msedge'; python -I -X utf8 D:/NullClass/.test/port-batch43/cmc/smoke.py all` → **23/23 OK**，覆盖页面直读免请求 `week.page`、首页补请求 `week.page`、`<select>` 无 `selected` 属性保留 `source: 'first'` 与显式切换 `source: 'page'`、`skrwDatas` 多页分页、可选 `getDatesOfWeek`/`skrwDatas` 500 降级、隐藏修改密码框与 `?loginFrom=portal` 放行、节次省略/行时间核对、主接口 500/HTML/`code!=0`/空数据报错、登录页/可见密码框/同源 `iframe` 密码框/非教务主机/非标准端口零请求拦截及 PII 零泄漏。

## 8. 已知风险与未验证项

- 本批未持有成都医学院真实教务账号与校园网环境，未在真机 WebView 中实测；页面元素 `#xnxqdm`、`var businessHours` 格式、4 个接口返回键名与分页参数均依据上游脚本 `CMC/cmc_01.js` 与同平台脚本推演。
- `skrwDatas` 分页上限设为 5 页（最多 500 条上课任务），若极端情况下个人选修任务超过 500 条，后续页的任选课后缀可能未标出。
- 若教务系统对 `getCalendarWeekDatas` 要求非标准学年起止日期（非 `year-08-01` 至 `(year+1)-08-31`）或学期代码非 4 位年份开头且下拉文本不含年份，可能导致日期范围与真实学年偏差。
- 节次时间完全依赖教务返回的 `businessHours`，当 `businessHours` 缺失且课程不超过 12 节时省略 `periodTimes` 由应用按默认 12 节展示，若学校实际作息与默认表不同，需学生在「学期管理」里调整。

## 9. 签名

`0x7E7-2023（批次四十三移植，2026-12-02）`
