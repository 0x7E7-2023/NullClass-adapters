# 安全审计 —— 济宁医学院（乘方教务，210.44.16.13）

审计对象：`jw-adapters/jnmc/` 下的 `extract.js`（622 行）、`parse.js`（1052 行）、`manifest.json`（57 行）及 `fixtures/`（8 对合成用例），以及它们移植自的上游脚本 `shiguang_warehouse` 的 `JNMC/jnmc.js`（376 行，快照提交 `30a1a15`，2026-12-01；脚本最后修改 `2fd7de0`，2026-10-02；MIT，作者 `yukoimi`，同目录 `adapters.yaml` 一致）。

审计方式：逐行阅读上游脚本（376 行）与移植件，执行静态扫描、自检 `check.js`、6 处变异测试与 22 场景 Playwright 浏览器冒烟：

- 绝对 URL：`extract.js` 与 `parse.js` 仅文件头注释中各含一处仓库地址 `https://github.com/XingHeYuZhuan/shiguang_warehouse`，代码里无任何绝对 URL；所有网络请求均为 `/` 开头的同源相对路径。`manifest.json` 的 `loginUrl`、`scheduleUrlHint`、`homepage` 为宿主声明，不触发请求。
- 网络调用：`extract.js` 仅通过 `fetchWithTimeout`（L184–221）向同源相对路径发起 3 类 GET 请求（`fetchSchedulePage` L341、`fetchAllKb` L385、`fetchWeekOnce` L472），全部携带 `credentials: 'include'`、`cache: 'no-store'`、`redirect: 'manual'` 并启用 8 秒 `AbortController` 超时（在 `finish` L207 内清理定时器）。`parse.js` 为纯转换函数，无任何网络、DOM 或桥调用。
- 凭据、本地存储、动态执行、写页面：`localStorage` / `sessionStorage` / `document.cookie` / `eval` / `new Function` / `sendBeacon` / `WebSocket` / `new Image` / `innerHTML` / `appendChild` / `.submit` / `setAttribute` / `.click(` 均无命中。密码框检测使用 `'pass' + 'word'`（`hasVisiblePasswordInDoc` L113–127），仅检查元素可见性（窗口挂载文档用 `isElementVisible` L73–97 查 `getClientRects()` 与祖先隐藏态；离线 `DOMParser` 文档用 `isVisibleOffline` L99–111 查 `hidden`/`aria-hidden`/内联样式），不读取输入框 `value`。`check.js` 对函数名中出现的 `password` 字样给出常规提示，已核实无凭据读取行为。
- ES5 扫描（含注释）：`=>`、反引号、`let `、`const `、`class `、`async`/`await`、展开符、解构、可选链、`??`、`padStart`、`Array.from`、`new Set` / `new Map`、`includes`、`startsWith`、`for..of`、后行断言、命名分组与字面量控制字节均无命中。
- 模板残留：检索 `cmc`、`cqut`、`sicnu`、`成都医学院`、`重庆理工大学`、`四川师范大学` 均无命中；`extract.js` L7 与 `parse.js` L7 注释中说明「模板：同平台已审计的 cmc / cqut / sicnu」。
- 个人信息：`fixtures/` 全部为合成数据，不含真实学号、姓名、证件号、手机号或其它 PII。

## 1. 入口守卫与请求清单（与代码逐条对应）

入口守卫 `checkEntryGuard`（`extract.js` L164–175）在发起任何请求前执行：

- 协议、主机与端口：仅允许 `http:` / `https:`、`210.44.16.13` 且标准端口（`''` / `'80'` / `'443'`），否则直接抛错（零请求）。
- 登录路由与可见密码框：`isLoginRoute`（L129–135）只扫描 `pathname` 与去 `?` 后的 SPA `hash` 是否包含 `/login`、`/authserver`、`/cas`、`/sso`、`/oauth`、`/pass` 片段（不扫 query，放行 `?loginFrom=portal`）；`hasLoginFrameOrBox`（L137–162）检测当前页与可见同源 `iframe`/`frame` 是否存在可见密码框或登录路由，命中即抛错（零请求）。`allowHosts` 为 `[]`。

| # | 方法 | 路径 | 参数 | 用途与超时 | 失败 / 异常降级策略 |
|---|---|---|---|---|---|
| 1 | GET | `/xsgrkbcx!getXsgrbkList.action` | 无 | `fetchSchedulePage`（L341–372）：必选，取课表页 HTML 并解析 `#xnxqdm`（8s 超时） | `opaqueredirect` / 登录路由 / 401 / 403 / 离线含可见密码框 / 非 2xx / 超时 / 无 `#xnxqdm` 一律报错 |
| 2 | GET | `/xsgrkbcx!xsAllKbList.action` | `xnxqdm=<enc>` | `fetchAllKb`（L385–425）：必选，正则提取 `var kbxx=[...]` 并 `JSON.parse`（8s 超时） | `opaqueredirect` / 登录路由 / 401 / 403 / 离线含可见密码框 / 非 2xx / 超时 / 缺 `var kbxx` / JSON 非法 / 非数组 / 空课表一律报错 |
| 3 | GET | `/xsgrkbcx!getKbRq.action` | `xnxqdm=<enc>&zc=<week>` | `fetchAllWeeks`（L512–592）：按 `kbxx` 最大周次（封顶 30）分批并发拉取 `week = 1..maxWeek`（每批 3 并发、8s 单超时、20s 总截止，429/5xx 余量 >5s 重试 1 次） | 401 / 403 / HTML / `opaqueredirect` / 登录路由立即中止并报登录失效；其余非鉴权失败记入 `failedWeeks`，哪怕全失败仍可用 `kbxx` 完整兜底，不阻断导入 |

## 2. 读了什么、交出去什么（逐字段白名单）

**读了什么**

- 课表页与实时页面：`#xnxqdm` 下拉框 `option`（`readSelectOption` L232–282，严格按 `defaultSelected` / `hasAttribute('selected')` 与显式切换规则读取，不被浏览器第 0 项默认 `selected` 吞掉 `source: 'first'`；`readLivePageSwitch` L284–305 保留页面显式切换）。
- 整学期接口 HTML：仅正则 `/var\s+kbxx\s*=\s*(\[[\s\S]*?\]);/` 提取内嵌课程数组并 `JSON.parse`。
- 按周接口 JSON：`[rowsArr, dateArr]`。

**交出去什么**（`extract.js` L607–617 JSON 白名单，其余学号、姓名、证件号、手机号等 PII 一律丢弃）

| 字段 | 来源 | 白名单内容 |
|---|---|---|
| `selectedTerm` | `#xnxqdm` | `{ value（^[A-Za-z0-9_-]{1,30}$）, label（≤60 字）, source（'page'/'default'/'first'） }` |
| `otherTermCount` | `#xnxqdm` | 其余可选学期数量（`items.length - 1`） |
| `kbxx[]` | `xsAllKbList.action` | 每行仅留 7 个字段：`kcmc`, `teaxms`, `jxcdmc`, `jxcdmcs`, `xq`, `jcdm2`, `zcs` |
| `weeklyRows[]` | `getKbRq.action` (`payload[0]`) | 每行仅留 7 个字段：`kcmc`, `teaxms`, `jxcdmc`, `jxcdmcs`, `xq`, `jcdm2`, `week` |
| `weekDates[]` | `getKbRq.action` (`payload[1]`) | 仅保留含有效日期的周次：`{ week, dates: [{ xqmc（≤10 字）, rq（≤30 字） }] }`（每周最多 20 条） |
| `successfulWeeks[]` / `failedWeeks[]` | `fetchAllWeeks` | 升序周次整数数组（1..30） |
| `now` | 本地日期 | `yyyy-MM-dd`（`localTodayIso` L58–61） |

## 3. 移植手册 §5 八条逐条结论

| # | 检查项 | 结论 |
|---|---|---|
| 1 | 不碰凭据 | **过**。不读密码值、不读 Cookie、不读写存储；`hasVisiblePasswordInDoc`（L113–127）仅判别可见密码框以拦截登录页。 |
| 2 | 不外发 | **过**。全部请求为相对路径同源请求，无 `sendBeacon` / `WebSocket` / `new Image` / 第三方域名。 |
| 3 | 请求域可控 | **过**。`allowHosts` 为 `[]`，入口守卫锁定 `210.44.16.13` 与标准端口（`''` / `'80'` / `'443'`）。 |
| 4 | 只读课表 | **过**。仅访问 `getXsgrbkList.action`、`xsAllKbList.action`、`getKbRq.action`，不请求成绩、考试或个人档案接口，白名单外 PII 全部丢弃。 |
| 5 | 不埋点 | **过**。无统计、遥测或外发上报。 |
| 6 | 不 eval 远程代码 | **过**。无 `eval` / `new Function`；仅对 `var kbxx` 与周课表响应做 `JSON.parse` 及 `DOMParser` 离线解析（L332–339）。 |
| 7 | 不写页面 | **过**。仅只读查询 DOM，不修改节点、不提交表单、不触发点击。 |
| 8 | 不依赖用户输入之外的秘密 | **过**。无硬编码密钥、令牌或学号；常量仅主机名、三个相对路径与内置 14 节默认表。 |

## 4. 与模板（cmc / cqut / sicnu）的差异

1. **取数链路改为乘方 `.action` 整学期 + 分批周课表双轨**（`extract.js` L341–592）：必选 `GET /xsgrkbcx!getXsgrbkList.action` 与 `GET /xsgrkbcx!xsAllKbList.action`（正则 + `JSON.parse`），再按 `kbxx` 最大周次（上限 30）分批（3 并发、8s 单超时、20s 总截止、429/5xx 余量 >5s 重试 1 次）拉取 `GET /xsgrkbcx!getKbRq.action`，非鉴权失败全记 `failedWeeks` 且全失败也不阻断导入。
2. **`jcdm2` 连续段拆分与内置 14 节 + H3 顺推**（`parse.js` L45–60、L555–601、L882–902）：不同于 `cmc` 的 `ps/pe`、`cqut` 的 `sessionList`，本校 `jcdm2` 按正整数拆分连续段，不再 `min..max` 吞掉中间空节；内置济宁医学院 14 节表（`08:00-08:40` 至 `21:40-22:20`），超过 14 节按 H3 顺推至第 15 节（`22:25-23:10`），第 16 节起越 `23:59` 截停并提醒。
3. **周课表优先与整学期 `kbxx` 补齐合并**（`parse.js` L688–751）：周课表成功周次保留按周换教室差异，仅对未成功周次由 `kbxx` 补齐；周课表全空或全失败时由 `kbxx` 完整兜底并提醒。
4. **反斜杠教室规范化与占位词过滤回落**（`parse.js` L519–553）：将教室中的 `\` 转为 `/`，主字段 `jxcdmc` 先滤占位词再回落 `jxcdmcs`；教师按 `[,，、]` 拆分、滤占位词、保序去重以 `、` 拼接；无有效值置 `null` 并提醒指向「编辑课程」，不同教师绝不合并。
5. **跨周倒推开学日与周次解析加固**（`parse.js` L320–376、L389–486）：从最早有效 `weekDates` 取 `xqmc == 1`（或首条）用纯 UTC 倒推 `-7 * (week - 1)` 天并对齐周一、校验合理范围；周次解析先做裸单双周前后缀（兼容 `周?`）规整再做整串末尾全局单双识别；全异常跳过课程按课名单独提示，确保 `warn()` 满 20 条溢出计数精确。

## 5. 上游里删改的东西及理由

| 上游（`JNMC/jnmc.js`） | 处理 | 理由 |
|---|---|---|
| `promptUserToStart` / `selectSemester`（`showAlert` / `showSingleSelection`） | 去掉弹窗，自动读取 `#xnxqdm` 默认项/首项/页面切换项 | 空课由页面本身选定或自动取当前学期，避免多余弹窗阻断 |
| `resolvePosition` 空则返回 `"待定"`、`cleanTeacher` 空则返回 `"未知"` | 过滤占位词后无有效值置 `null` 并提醒指向「编辑课程」 | 严禁把占位文字当作真实教师或教室写入课表 |
| `addCourse` 对 `sections` 取 `Math.min..Math.max` | `periodSpansOf`（L555–601）拆分为连续整数段 | 避免 `"01,02,05,06"` 吞掉中间第 3~4 节空节 |
| `parseWeeks` 仅按逗号切分且无上限 | 通用 `weeksOf`（L389–486），>30 周丢弃并提醒 | 兼容多种教务周次写法并满足 1..30 周校验约束 |
| `shiftDate` 使用本地 `new Date(y, m-1, d)` | 改为纯 UTC `shiftIsoDays`（L147–158）并对齐周一 `weekStartOf` | 避免时区/夏令时偏移并校验学期合理性 |
| `Promise.all` 全量并发且无超时控制 | 改为每批 3 并发、8s 单超时、20s 总截止、429/5xx 重试 1 次 | 避免大课表瞬时并发压垮教务或弱网无限挂起 |
| `ES6` 语法与 `savePresetTimeSlots` 桥调用 | 降为严格 ES5 纯函数并输出 `periodTimes`（含 H3 顺推） | 满足宿主 Rhino 1.8.0 与 ES5 硬检查 |

## 6. 变异测试记录

在 `C:/Users/23703/AppData/Local/Temp/jnmc-port45/jnmc/` 副本上对 `parse.js` 实施 6 处变异后跑 `check.js`，确认全部捕获变红，完成后已删除该临时目录并核实不存在：

| # | 变异点 | 变红的用例 | 结果 |
|---|---|---|---|
| M1 | `normalizeRoom` 取消 `\` → `/` 替换 | `placeholders-and-backslash-room` | `DIFF` / `FAIL (1)` |
| M2 | `periodSpansOf` 改为 `min..max` 吞并空节 | `weeks-and-noncontiguous-jcdm2` | `DIFF` / `FAIL (1)` |
| M3 | `warningsOut` 溢出计数改为 `allWarnings.length - MAX_WARNINGS` | `overflow` | `DIFF` / `FAIL (1)` |
| M4 | `clipText` 关闭长度截断 | `long-warnings` | `DIFF` / `FAIL (1)` |
| M5 | H3 顺推取消 `DAY_END_MINUTES`（23:59）截停 | `period-h3-and-over-2359` | `DIFF` / `FAIL (1)` |
| M6 | 整学期 `kbxx` 补齐时不再跳过 `successfulWeeks` | `basic-weekly-room-change` | `DIFF` / `FAIL (1)` |

## 7. 自检与冒烟记录

- **自检**：`node D:/NullClass/.test/port-batch5/tools/check.js D:/NullClass/jw-adapters/jnmc` → 8 对手推 fixtures（`basic-weekly-room-change`、`weekly-partial-fallback-kbxx`、`weekly-all-failed-fallback`、`weeks-and-noncontiguous-jcdm2`、`placeholders-and-backslash-room`、`period-h3-and-over-2359`、`long-warnings`、`overflow`）全部 `MATCH`，输出 `RESULT: PASS`。
- **浏览器冒烟**：`$env:NC_PW_CHANNEL='msedge'; python -I -X utf8 D:/NullClass/.test/port-batch45/jnmc/smoke.py all` → **22/22 OK**，覆盖 `http`/`https` 正常流程（含第 2 周倒推开学日与换教室）、无 `selected` 属性走首项 `source: 'first'`、页面显式切换 `source: 'page'`、周接口 500 重试 1 次成功、部分周 500 降级补齐、全周 500 整学期兜底、隐藏改密框与 `?loginFrom=portal` 放行、课表页/整学期/周接口 401/HTML/`opaqueredirect`/缺 `var kbxx` 报错、登录页/可见密码框（含 iframe）/外校/非标准端口零请求拦截及 PII 零泄漏。

## 8. 已知风险与未验证项

- 本批未持有济宁医学院真实教务账号与校园网环境，未在真机 WebView 中实测；页面 `#xnxqdm` 结构、`var kbxx` 正则形态、`getKbRq.action` 返回数组格式 `[rowsArr, dateArr]` 及内置 14 节作息时间均依据上游脚本 `JNMC/jnmc.js` 推演。
- 当所有周次 `getKbRq.action` 均请求失败且 `kbxx` 为空或所有周均超 30 周时，将阻断并提示没有可导入课程；若教务系统学期代码或日历日期跨学期偏移超过 60 天，开学日将被判定为不合理并回退为按学期锚点或当前日期推算的周一（附带提醒指向「学期管理」）。

## 9. 签名

`0x7E7-2023（批次四十五移植，2026-12-03）`
