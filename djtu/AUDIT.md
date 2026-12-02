# 安全审计 —— 大连交通大学（清华综合教务，jw.djtu.edu.cn/academic）

审计对象：`jw-adapters/djtu/` 下的 `extract.js` / `parse.js` / `manifest.json` / `fixtures/`，
以及它们移植自的上游脚本 `shiguang_warehouse` 的 `DJTU/djtu_01.js`（401 行，MIT，上游作者 LoreHan64；快照 `30a1a15`（2026-12-01 拉取），本校脚本最后一次修改 `6f806ec`（2026-11-25））。

审计方式：逐行核对上游 `DJTU/djtu_01.js`、`DJTU/adapters.yaml` 与移植件，运行 `check.js` 静态扫描与 Rhino 实跑 9 对 fixtures，使用 Playwright（系统 Edge，不联网拦截全部请求、按 GBK 字节响应）跑通 12 项冒烟场景，并在临时副本上完成 4 处变异测试。

静态扫描结果（2026-12-02）：

- 绝对 URL：`extract.js` 代码里没有绝对地址，全部请求都是相对路径（`CURR_PATH` / `TIMETABLE_PATH` / `WEEK_PATH`），
  主机名常量 `jw.djtu.edu.cn` 只用来核对 `window.location.hostname`；文件头注释包含上游仓库地址。
  `parse.js` 零 URL。`manifest.json` 的 `loginUrl` / `scheduleUrlHint` / `homepage` 为宿主声明。
- 网络调用：`extract.js` 仅在 `getDoc`（`extract.js:183-218`）一处调用 `fetch`，最多 3 个调用点：
  `loadCourseSource`（GET `currcourse.jsdo`）、`loadSlotTexts`（GET `showTimetable.do`）、`loadWeekInfo`（POST `studentWeeklyTimetable.do`），全部启用 8 秒 `AbortController` 超时。
  无 XHR / `sendBeacon` / `WebSocket` / `new Image`；`parse.js` 零网络。
- 凭据、存储、动态执行：`localStorage` / `sessionStorage` / `document.cookie` / `eval` / `new Function` /
  `.submit` / `.innerHTML =` / `setAttribute` 全部无命中（密码框类型用 `'pass' + 'word'` 拼接）。
- ES5 与控制字节扫描：`=>`、反引号、`let ` / `const `、`class`、`async` / `await`、`Set` / `Map`、`padStart`、`Array.from`、
  `includes(` / `startsWith(`、可选链、`??`、后行断言/命名分组全部无命中（含注释）；UTF-8 BOM 为 0，控制字节为 0。
- 模板残留：检索 `imut`、`内蒙古`、`aa.bjtu`、`xnxq`，代码 / manifest / fixtures 零命中。

## 0. 平台与上游

上游 `resources/DJTU/adapters.yaml` 仅一份脚本：`adapter_id: "DJTU_01"`、maintainer `LoreHan64`、`import_url: "http://jw.djtu.edu.cn/academic/common/security/affairLogin.jsp"`。

本校为清华综合教务系统（JSP 服务端渲染，GBK 编码）：

- **课程、教师、时间地点与大节映射**均在 `/academic/student/currcourse/currcourse.jsdo`：
  - `[studentid][year][term]` 属性给出当前学年学期码与学生内部编号；
    `year` 为「年份 - 1980」（`46` = 2026 学年），**`term` 编码与 `imut` 不同：`'2'` = 秋（第一学期），`'1'` = 春（第二学期）**；
  - `table.infolist_tab[0]` 为课程表（第 3 列课名、第 4 列教师、第 10 列内嵌子表为周次/星期/节次/地点）；
  - `table.infolist_tab[1]` 为上课大节映射表（第 2 列大节名如「上午」「第1大节」、第 3 列包含小节）。
- **两校区作息差异**：沙河口校区与旅顺口校区第 1-11 节时刻不同，需通过宿主提问桥 `__ncSelect` 询问校区。
  - 沙河口校区（或未选校区）可选请求 `showTimetable.do` 读取 `#timetable tr > th` 节次表头，不合法或失败时回落沙河口 11 节兜底表；
  - 旅顺口校区不发 `showTimetable.do` 请求，直接使用旅顺口 11 节兜底表。
- **周次与开学日**：可选 POST `studentWeeklyTimetable.do` 读取 `select[name="whichWeek"]` 选项、选中周 `currentWeek` 与 `td[name="td0"]` 日期，校验真实日历日期并按 `currentWeek` 用 UTC 倒推第 1 周周一。

两校区 11 节兜底表（`parse.js:43-70`，逐分照抄 `DJTU/djtu_01.js:21-48`）：

- 沙河口校区：1 `08:00-08:45` / 2 `08:50-09:35` / 3 `10:00-10:45` / 4 `10:50-11:35` / 5 `13:30-14:15` / 6 `14:20-15:05` / 7 `15:25-16:10` / 8 `16:15-17:00` / 9 `18:00-18:45` / 10 `18:46-19:30` / 11 `19:35-20:20`。
- 旅顺口校区：1 `08:25-09:10` / 2 `09:15-10:00` / 3 `10:25-11:10` / 4 `11:15-12:00` / 5 `13:35-14:20` / 6 `14:25-15:10` / 7 `15:25-16:10` / 8 `16:15-17:00` / 9 `18:00-18:45` / 10 `18:45-19:30` / 11 `19:35-20:20`。

入口按主调度配置：`loginUrl` = `http://jw.djtu.edu.cn/academic/common/security/affairLogin.jsp`，`scheduleUrlHint` = `http://jw.djtu.edu.cn/academic/student/currcourse/currcourse.jsdo`，`allowHosts` = `[]`。

## 1. 请求清单（与代码逐条对应）

| # | 方法 / 能力 | 地址 / 接口 | 请求体 / 参数 | 用途 | 失败或跳过条件 |
|---|---|---|---|---|---|
| 1 | GET | `/academic/student/currcourse/currcourse.jsdo`（同源，`credentials: include`，8 秒超时） | 无 | 读取 `[studentid][year][term]` 与 `table.infolist_tab[0..1]`（`loadCourseSource`，`extract.js:332-353`） | 若当前页已是 `currcourse.jsdo` 且含 `[studentid][year][term]` 与 `table.infolist_tab` 则**不发此请求**，直接读当前页 DOM；401/403 或含 `j_username`/非隐藏密码框 → 报错提示重新登录；缺 `table.infolist_tab` → 报错「没有找到课表…」 |
| 2 | 宿主提问桥 | `__ncSelect`（`askCampus`，`extract.js:355-373`） | `items: ['沙河口校区', '旅顺口校区']`，`defaultIndex: 0` | 两校区节次时间不同，询问一次 | `__ncCapabilities.ask` 不可用、用户取消或拒接时交 `null`（不阻断导入，按沙河口校区并提醒） |
| 3 | GET | `/academic/manager/coursearrange/showTimetable.do?id=<studentid>&yearid=<year>&termid=<term>&timetableType=STUDENT&sectionType=BASE` | 无 | 读取 `#timetable tr > th` 节次表头（`loadSlotTexts`，`extract.js:375-398`） | **旅顺口校区（`campusChoice === 1`）不发此请求**；参数不全、非 2xx、超时或返回登录页时交 `null`，由 `parse.js` 回落沙河口 11 节兜底表并提醒 |
| 4 | POST | `/academic/manager/coursearrange/studentWeeklyTimetable.do` | `yearid=<year>&termid=<term>`（`application/x-www-form-urlencoded`） | 读取 `select[name="whichWeek"]` 选项、选中周与 `td[name="td0"]` 日期文本（`loadWeekInfo`，`extract.js:400-440`） | 参数不全、非 2xx、超时或返回登录页时交 `null`，由 `parse.js` 按学期锚点推算开学日、按 20 周导入并提醒 |

不发请求的前置拦截（`extract.js:443-444`）：
- 当前主机不是 `jw.djtu.edu.cn` → 零请求报错「当前页面不是大连交通大学的教务系统…」；
- 当前 `pathname` 匹配 `affairlogin.jsp` 或 `/login|/cas|/sso|/authserver`，或当前页面有**可见**密码框（过滤隐藏弹窗）→ 零请求报错「还没登录教务系统…」。

## 2. 读了什么、交出什么（逐字段白名单）

`extract.js` 交给 `parse.js` 的 JSON 对象（`extract.js:455-464`）：

| 字段 | 内容 | 来源 |
|---|---|---|
| `year` | 学年码（如 `"46"`） | `[studentid][year][term]` 的 `year` 属性 |
| `term` | 学期码（`"2"` 秋 / `"1"` 春） | `[studentid][year][term]` 的 `term` 属性 |
| `today` | 提取当天本地日期 `yyyy-MM-dd` | 本机时钟 |
| `campusChoice` | `0`（沙河口）/ `1`（旅顺口）/ `null` | `__ncSelect` 返回下标 |
| `bigSections[]` | `{ name, sectionText }` | `table.infolist_tab[1]` 第 2、3 列可见文本 |
| `courses[]` | `{ name, teachers, blocks: [{ weekText, dayText, sectionText, location }] }` | `table.infolist_tab[0]` 第 3、4、10 列可见文本（不带课程号与学分；无时间块也保留 `name`） |
| `slotTexts` | `string[] \| null` | `showTimetable.do` 中 `#timetable tr > th` 可见文本 |
| `weekInfo` | `{ weekOptions, currentWeek, td0Text } \| null` | `studentWeeklyTimetable.do` 周次选项、选中周与 `td[name="td0"]` |

`studentid` 仅在 `extract.js` 内部拼进 `showTimetable.do` 查询串，**不进输出、不进报错、不写存储**。
全部文本读取经 `hiddenElement` / `hasHiddenAncestor` 跳过隐藏节点（在挂在窗口上的文档检查 `getClientRects`，`DOMParser` 离线文档不调 `getClientRects`），每行上限 120 字。

## 3. 移植手册 §5 八条逐条结论

| # | 检查项 | 结论 |
|---|---|---|
| 1 | 不碰凭据 | 通过。不读登录表单、密码、Cookie、本地存储；不提交表单；登录检查仅看路径与可见密码框。 |
| 2 | 不外发 | 通过。仅 3 个同源接口；无 `sendBeacon` / `WebSocket` / `new Image`。 |
| 3 | 请求域可控 | 通过。仅同源 `jw.djtu.edu.cn`，`allowHosts` 为 `[]`；`parse.js` 零网络。 |
| 4 | 只读课表 | 通过。不请求 `currcourse.jsdo?year=&term=`（上游切换学期写操作），不读成绩、学籍、缴费。 |
| 5 | 不埋点 | 通过。无统计、遥测与控制台日志，上游 `showToast` 等全部移除。 |
| 6 | 不 eval 远程代码 | 通过。无 `eval` / `new Function`；只做纯文本与 DOM 解析。 |
| 7 | 不写页面 | 通过。不修改页面 DOM、不改表单、不点击。 |
| 8 | 不依赖用户输入之外的秘密 | 通过。无硬编码学号、密钥或令牌；常量仅选择器、路径与两校区兜底节次时间。 |

## 4. 与模板（`imut`）的差异

1. **课程数据源不同**：`imut` 从 `showTimetable.do` 的单元格按 `<br>` 行文本解析课程；本校课程与大节映射来自 `currcourse.jsdo` 的 `table.infolist_tab[0..1]`，`extract.js` 交出白名单对象列表，由 `parse.js` 查大节表并处理未排课教学环节提醒。
2. **学期编码不同**：`imut` 是 `1=春, 2=夏, 3=秋`；本校是 **`2=秋（第一学期）、1=春（第二学期）`**。
3. **两校区与提问桥**：本校新增 `__ncSelect` 询问沙河口/旅顺口；沙河口才请求 `showTimetable.do` 取作息，旅顺口直接跳过该请求并用旅顺口 11 节兜底表（沙河口第 10 节 `18:46-19:30`，旅顺口第 10 节 `18:45-19:30`）。
4. **周课表 POST 与日期校验**：`imut` POST `whichWeek=1` 取首周日期；本校按上游 POST `yearid`+`termid` 取当前选中周与 `td0`，在 `parse.js` 用 `Date.UTC` 校验真实日历日期（拒绝 `2026-02-30`）、按 `currentWeek` 倒推第 1 周周一并做学期月份合理性检查。
5. **当前页直接取数与请求超时**：当前页为 `currcourse.jsdo` 且含 `[studentid][year][term]` 与 `table.infolist_tab` 时直接读当前页 DOM；全部 `fetch` 加 8 秒 `AbortController` 超时。
6. **批次三十八共性加固**：`warn()` 先收后裁（满 20 条时保留前 19 条、第 20 条准确显示 `另有 N 条`）；所有动态原文进提醒先过 `shortName` 截到 20 字；当前页密码框仅检查可见元素；登录路径仅查 `pathname`。

## 5. 上游删改清单及理由

| 上游 | 处理 | 理由 |
|---|---|---|
| `shiguangBridge*` 弹窗/保存/Toast/学期选择弹窗 | 删去 | 空课由宿主保存，学期以教务当前页或已选学期为准，只读不请求 `currcourse.jsdo?year=&term=` |
| `setStartDate` 弹窗确认开学日 | 删去 | 倒推失败或不合理时自动按学期锚点推算并写进 `warnings` |
| `djtuParseWeeks`（仅认段首数字） | 换成 `weeksOf`（支持前置/后置/无逗号/全角/第字/`共N周`/节次剥离） | 修复单双周标记被切丢导致的静默退化 |
| `djtuParseSections`（数字优先于 `bigSections`） | 改为先查 `bigSectionMap` 再提取数字 | 修复「第1大节」误被当作第 1 节而不是 1-2 节 |
| 无时间块直接 `skipped.push` 仅 Toast | 保留课程名交给 `parse.js` 汇总提醒 | 教学环节不静默丢失 |
| 缺教师/占位词当真名或空串 | 识别 `未知`/`待定`/`暂无`/`无` 等占位词交 `null` 并汇总提醒 | 符合载荷规范与 `ux-writing.md` |
| `studentid` 暴露于全局对象 | 仅内部拼同源 `showTimetable.do` 查询串，绝不进输出 | 隐私最小化 |
| ES6+ (`const`/`let`/`=>`/`async`/`padStart`/`Set`) | 全部改写为 ES5 + `Promise` 链 | 兼容旧版 WebView 与 Rhino |

## 6. 变异测试记录（2026-12-02）

在临时目录 `C:/Users/23703/AppData/Local/Temp/djtu-port39/djtu/` 副本上逐项改坏再验证，原件未动，测完已删除临时目录：

| # | 改坏位置 | 变红结果 |
|---|---|---|
| 1 | `extract.js`：`hiddenElement` 直接 `return false` | 冒烟 `shahekou-live` FAIL：隐藏的 `2026000001`/`学生某`/`13800000000` 带出且连堂失败 |
| 2 | `parse.js`：破坏 `weeksOf` 无逗号前置标记拆分（`digit + ',' + mark` → `digit + mark`） | `check.js` FAIL：`weeks-forms` `单1-8周(双)9-16周` 退化成 `1-16 ALL` |
| 3 | `parse.js`：`parseSection` 改为数字匹配优先于 `bigSectionMap` | `check.js` FAIL：`big-sections`「第1大节」错成 `1-1` 而非 `1-2` |
| 4 | `parse.js`：`warningsOut` 溢出计数减 `MAX_WARNINGS` 而非 `MAX_WARNINGS - 1` | `check.js` FAIL：`overflow` `warnings[19]` 错成「另有 1 条」（应为 2 条） |
| 5 | `parse.js`：回退 `weeksOf` B1 修复（第 236 行恢复为 `/^\([单双]/` 且去掉第 249 行后置粘合） | `check.js` FAIL：`weeks-forms` `周次O-裸单加空格双`（「单1-8周(双) 9-16周」）退化成 `1-16 ALL` 且误报单双同现 |

### 6.1 复审修正（2026-12-02）

| # | 问题 | 改法 | 钉住的用例 |
|---|---|---|---|
| B1 | 输入 `"单1-8周(双) 9-16周"`（裸前置单/双标记后接带空格的括号单/双标记）时，第 236 行仅检查 `/^\([单双]/` 未命中，保留了 `(双)` 后的空格，导致孤立 `"双"` 向前误并成 `1-16 ALL` | `parse.js:236` 放宽为 `/^(?:\([单双]|[单双])/`，并在 `parse.js:250` 后置规则之后再执行一次 `/(^|[,\s])([单双])\s+(?:第\s*)?(?=[0-9])/g` 粘合；同时验证后置写法 `"1-8周(单) 9-16周(双)"` 与 `"1-8(单) 9-16(双)"` 不受影响 | `weeks-forms`（`周次O` `1-7 ODD` + `10-16 EVEN`，`周次P`/`Q` `1-7 ODD` + `10-16 EVEN`） |

## 7. 冒烟测试记录（2026-12-02）

执行 `$env:NC_PW_CHANNEL='msedge'; python -I -X utf8 D:/NullClass/.test/port-batch39/djtu/smoke.py all`，结果 **12/12 OK**（全部页面按 GBK 字节响应，route 拦截不联网）：
- `shahekou-live`（当前页 `currcourse.jsdo` 直接读 DOM + `__ncSelect=0` → 2 请求 + 沙河口作息 + 隐藏学号不外泄 + 大节映射 + 未排课提醒 + 占位词交 `null`）
- `shahekou-from-other`（非课表页起跑 → 3 请求且 `showTimetable.do` 带 `id/yearid/termid`）
- `lushunkou`（`__ncSelect=1` → 仅 1 请求，**不请求** `showTimetable.do`，旅顺口 11 节时间）
- `no-bridge` / `ask-cancel`（无提问桥或取消提问 → 照常按沙河口导入并提醒）
- `hidden-password`（含隐藏修改密码弹窗的正常页不被误判登录页）
- `opt-fail`（`showTimetable.do` 与 `studentWeeklyTimetable.do` 均 500 → 回落沙河口 11 节表、锚点开学日与 20 周并提醒）
- `login` / `login-secret` / `other-host`（零请求直接报错）
- `expired-j-username`（请求 `currcourse.jsdo` 返回含 `j_username` 登录页 → 报错提醒重新登录）
- `empty`（空课表 → `parse.js` 报错「没有解析到任何课程…」）

## 8. 已知风险与未验证项

1. **未在真机教务账号验证**：`table.infolist_tab[0..1]` 列顺序、`[studentid][year][term]` 属性名、`#timetable tr > th`、`select[name="whichWeek"]` 与 `td[name="td0"]` 均依据上游 `DJTU/djtu_01.js` 移植，学校改版时将落入「没有找到课表」或跳过计数并提醒。
2. **夏学期未覆盖**：上游 `DJTU_TERMS` 仅定义 `'2'`（秋）和 `'1'`（春），若教务出现其它学期码将按 `today` 推算并在提醒中说明。
3. **跨主机统一身份认证**：`allowHosts` 为空，若登录跳往学校其它主机，用户在外部认证页点击提取会被拦截提示先回到 `jw.djtu.edu.cn` 课表页。
4. **`studentWeeklyTimetable.do` 仅返回当前周日期**：若教务 `whichWeek` 未标 `selected` 或 `td0` 非法/超范围，将退回学期锚点推算并提醒用户在「学期管理」核对。

签名：0x7E7-2023（批次三十九移植，2026-12-02）
