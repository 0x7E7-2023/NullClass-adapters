# 福建师范大学（研究生）（fjnu）移植审计

## 1. 出处（provenance）

- 上游文件：`resources/FJNU/fjnu_01.js`（191 行，提交 `fffe99b`，2026-09-23）；同目录 `adapters.yaml`：
  条目 `FJNU_01`「福建师范大学研究生教务系统」，`maintainer` = `Hui0069`，`import_url` = `https://gedu.fjnu.edu.cn/cas/login?service=https%3A%2F%2Fgedu.fjnu.edu.cn%2Findex`。
- 上游快照 `30a1a15`（2026-12-01），只读引用，未在快照目录内作任何修改或执行程序。
- 平台：福建师大研究生教务（`table#table1.timeTable` 纯 DOM 提取），教务主机 `gedu.fjnu.edu.cn`。
- 上游署名：`Hui0069`（MIT，文件头与 `manifest.json` 的 `author` 保留）。
- 主调度入口配置：`loginUrl` 为 `https://gedu.fjnu.edu.cn/cas/login?service=https%3A%2F%2Fgedu.fjnu.edu.cn%2Findex`，`scheduleUrlHint` 为 `https://gedu.fjnu.edu.cn/index#/timeTable`，`allowHosts` 为 `[]`。

## 2. 模板选择与差异

参照模板：**`nchu`**（强智新版 `.time-table` 纯 DOM 提取与多段解析，批次四十二）与 **`fafu`**（零网络提取、嵌套同源框架与 12 节固定表，批次四十一）。在此基础上按本校 `FJNU/fjnu_01.js` 与任务卡适配 `table#table1.timeTable`、`rowspan`+`.displaynone` 占位格与 `.tddiv` 键值对结构：

| # | 层 | 上游 `fjnu_01.js` | 模板 `nchu` / `fafu` | 本件 `fjnu` |
|---|---|---|---|---|
| 1 | 取数链路 | 仅在顶层 `document` 查 `table#table1.timeTable` 与 `.el-loading-mask:not([style*='display: none'])` | 递归同源 `iframe`/`frame` 查课表 | `hasVisibleLoadingMask`（第 226 行）与 `findScheduleInFrames`（第 272 行）递归同源可见 `iframe`/`frame`；若找到 `table#table1.timeTable` 但无有效行结构（`visibleTrs.length < 2`）按无课表处理 |
| 2 | 入口守卫 | 校验 `origin`、`pathname === '/index'` 与 `hash` 前缀 | 主机 + 协议 + `pathname`/hash 登录路径 + 可见密码框/登录表单 | 允许 `http:`/`https:`、主机 `gedu.fjnu.edu.cn` 与标准端口（`''`/`'80'`/`'443'`，第 440–448 行）；`isLoginPath`（第 145 行）查 `pathname` 与去 `?` 后的 SPA `hash`（`/cas`、`/login`、`/authserver`、`/sso`、`/oauth`、`/pass`，放行 `?loginFrom=portal`），`pageLooksLikeLogin`（第 168 行）查可见密码框与登录表单（含同源框架） |
| 3 | 学期读取 | 要求 `input[placeholder="学期"]` 必须非空，否则报错 | 读取 `<select>` 下拉框或 `null` 回落 | `readSemesterName`（第 286 行）读取可见 `input[placeholder="学期"]` 的 `value`，空白或缺失置 `null` 不阻断，交 `parse.js` 按 `now` 推算并提醒 |
| 4 | 表格与「自定」列 | 仅认 8 列固定表头与 12 节，遇第 8 列「自定」课程直接抛错崩溃 | `nchu` 统计 `unmappedCells` | `parse.js`（第 434–470 行）支持 7 列（`周一..周日`）或 8 列（`周一..周日,自定`）及 `1..N` 节行校验；`occupied`+`rowspan`+`.displaynone` 校验占位格；第 8 列「自定」（第 513 行）跳过并把课名（经 `shortName`）记入提醒，全表零课程才报错 |
| 5 | 块字段与周次 | 缺字段/重复键/错行直接整表抛错；直接拼接 `[校区, 教室]`；仅认基础数字列表与 `全部/单/双/单周/双周` | 占位词过滤、`weeksIn` 完整周次与计数提醒 | `readBlockFields`（第 383 行）按缺失/重复键/无表/残缺行分类计数提醒并跳过；`cleanField`（第 76 行）在拼接 `[校区, 教室]` 前先过滤占位词；`weeksIn`（第 216 行）支持 `,`/`、`/`/`/`~`/`-`、单双前后缀/裸单双/末尾单双/`共N周`/数字教室 `3-204` 防吞并，再与 `parseParityMode`（第 337 行）取交集（超 30 周丢弃，交集为空跳过并提醒） |
| 6 | 节次时间表 | 硬编码 12 节表（`08:20-22:00`），不扩展 | `nchu` 11 节 / `fafu` 12 节 + H3 顺推 | 内置上游 12 节表（`FJNU_SLOT_TIMES`，第 29 行），超出 12 节按 H3 顺推（第 743–759 行：第 13 节 `22:05-22:50`、第 14 节 `22:55-23:40`，第 15 节越 `23:59` 截停并提醒） |

## 3. 请求清单（与代码一致）

本件为**纯 DOM 提取适配器**，与上游 `fjnu_01.js` 一致，**`extract.js` 与 `parse.js` 均不发起任何网络请求**（无 `fetch`、`XMLHttpRequest`、`sendBeacon`、`WebSocket`、`new Image`）。

- 入口命中非 `gedu.fjnu.edu.cn` 主机、非 `http:`/`https:` 协议、非标准端口（`''`/`'80'`/`'443'` 之外）、`pathname`/去 `?` 后 SPA `hash` 登录路径（`/cas`、`/login`、`/authserver`、`/sso`、`/oauth`、`/pass`）或当前页/可见同源框架含可见密码框/登录表单时，立即零请求抛错。
- 不请求成绩、学籍、缴费、个人信息、选课、评教或教学周历等任何接口。

## 4. 读了什么、交出去什么（逐字段白名单）

**读：** `window.location.protocol` / `hostname` / `port` / `pathname` / `hash`（不扫 query）；当前页与可见同源 `iframe`/`frame` 内可见 `input[type=password]` 与登录表单是否存在（不读任何输入值）、可见 `.el-loading-mask` 是否存在；可见 `table#table1.timeTable`（表头星期、`第N节` 节次标签、`.cellStyle` 单元格的 `.displaynone` 类名、`rowspan` 属性、可见 `.tddiv` 内 `table` 的双列键值对文本、无块格子的可见 `rawText` 以及表格可见 `.tddiv` 总数）；可选可见 `input[placeholder="学期"]` 的 `value`。
**不读：** `.userInfo`、学号、姓名、身份证号、手机号、`document.cookie`、`localStorage`、`sessionStorage`、任何隐藏元素（`hidden`、`aria-hidden="true"`、内联或计算样式 `display:none`/`visibility:hidden`）及 `.displaynone` 格内的文本内容。

**`extract.js` 交出去的 JSON 字段白名单（第 471–477 行）：**

| 字段 | 内容 | 过滤掉的 |
|---|---|---|
| `now` | 本地日期 `yyyy-MM-dd`（`todayIso`，不用 `toISOString`） | — |
| `semesterName` | 可见 `input[placeholder="学期"]` 的文本（截 40 字）或 `null` | 隐藏输入框、空白值 |
| `headers` | 表头第 2 列起的可见单元格文本数组（各截 40 字） | 隐藏表头格 |
| `totalTddivCount` | `table#table1.timeTable` 内可见 `.tddiv` 块总数 | 隐藏 `.tddiv` 节点 |
| `rows[]` | `{ sectionLabel, cells[] }`，每格为 `{ isDisplayNone, rowspan, rawText, blocks[] }`；每块为 `{ hasTable, badRowCount, pairs: [[k, v]] }`（`k` 截 40 字，`v`/`rawText` 截 100 字） | 隐藏行、隐藏格、隐藏 `.tddiv`、单元格内隐藏节点与 `<script>`/`<style>`/`<noscript>`，`.displaynone` 格文本强制置空 |

## 5. allowHosts

`[]`（空数组，无任何额外请求域，无通配符 `*.`）。`loginUrl` 为 `https://gedu.fjnu.edu.cn/cas/login?service=https%3A%2F%2Fgedu.fjnu.edu.cn%2Findex`，`scheduleUrlHint` 为 `https://gedu.fjnu.edu.cn/index#/timeTable`；`extract.js` 入口允许 `http:` 与 `https:`、精确主机 `gedu.fjnu.edu.cn` 与标准端口 `''`/`'80'`/`'443'`。

## 6. 手册 §5 安全八条

| # | 检查项 | 结论 | 依据 |
|---|---|---|---|
| 1 | 不碰凭据 | 通过 | 不读取密码框 `.value`、`document.cookie`、`localStorage`、`sessionStorage`；`hasPasswordInput`（第 150 行）仅判断当前页及可见同源框架是否存在可见密码框用于拦停登录页。 |
| 2 | 不外发 | 通过 | 无 `fetch`、`XMLHttpRequest`、`sendBeacon`、`WebSocket`、`new Image`，全程零网络请求。 |
| 3 | 请求域可控 | 通过 | `allowHosts` 为 `[]`；入口（第 440–448 行）强校验协议、精确主机名 `gedu.fjnu.edu.cn` 与标准端口 `''`/`'80'`/`'443'`。 |
| 4 | 只读课表 | 通过 | 仅读可见 `table#table1.timeTable` 与可选 `input[placeholder="学期"]`，不碰成绩、学籍、选课、评教等其它页面数据。 |
| 5 | 不埋点 | 通过 | 无统计、上报或遥测逻辑。 |
| 6 | 不 eval 远程代码 | 通过 | 无 `eval` 与 `new Function`，`check.js` 严格 ES5 与词法检查通过。 |
| 7 | 不写页面 | 通过 | `extract.js` 仅只读遍历 DOM 构造返回值，无 `innerHTML=`、`outerHTML=`、`appendChild`、`insertBefore`、`submit`、`setAttribute`。 |
| 8 | 不依赖秘密 | 通过 | 无硬编码密钥、令牌或学号；学期名来自页面输入框或按本地日期推算。 |

## 7. 上游删改清单及理由

| # | 上游做法 | 本件处理 | 理由 |
|---|---|---|---|
| 1 | 仅认 `origin === 'https://gedu.fjnu.edu.cn'`、`pathname === '/index'` 与 `hash` 前缀 | 允许 `http:`/`https:`、标准端口 `''`/`'80'`/`'443'`、`isLoginPath`（仅查 `pathname` 与去 `?` 后 `hash`）及 `pageLooksLikeLogin` | 放行 `?loginFrom=portal` 与隐藏改密弹窗，同时零请求拦停登录页与非法端口/外部站点 |
| 2 | 仅查顶层 `document` 且要求 `input[placeholder="学期"]` 必有值；缺项或第 8 列「自定」直接整表抛错 | 递归同源可见 `iframe`/`frame` 查 `.el-loading-mask` 与 `table#table1.timeTable`；空学期置 `null` 推算；「自定」列与残缺块跳过并计数提醒 | 兼容内嵌框架与未填学期状态，避免单个残缺块或「自定」讲座导致整张课表无法导入 |
| 3 | 直接拼接 `[校区, 教室]`；仅基础周次解析；固定 12 节不扩展；无开学日/总周数推算 | 校区/教室/教师先过滤占位词再拼接并交 `null`；完整周次（含 `/` 与前后缀粘合）与单双交集过滤；超 12 节按 H3 顺推并越 `23:59` 截停；按学期锚点或 `now` 推算开学日、默认 20 周最高抬至 30 | 防止「旗山 暂无教室」污染地点，覆盖复杂周次并满足空课载荷规范与完整提醒要求 |
| 4 | 使用 `const`/`let`/箭头函数/`Set`/`Map`/`Array.from`/`includes`/`startsWith`/`async`/`await`、拾光 `showAlert`/`shiguangBridge*` | 全部 ES5 重写，零控制字节，彻底移除所有弹窗与 Bridge 调用 | 满足宿主 Rhino 1.8.0 与旧版 WebView 严格 ES5 要求，由空课宿主统一接管保存 |

## 8. 自检、冒烟与变异测试记录

- **自检（`node D:/NullClass/.test/port-batch5/tools/check.js D:/NullClass/jw-adapters/fjnu`）**：8 对手推期望 fixtures 全部 `MATCH`，`RESULT: PASS`：
  1. `basic`：12 节节次表（`08:20-22:00`）、`rowspan`+`.displaynone` 占位格、同格多 `.tddiv` 块、校区教室拼接（`旗山 知明楼1-201`）、连续节合并（`5-8`）与 `ODD`/`EVEN`/`ALL`。
  2. `custom-col-and-missing-term`：第 8 列「自定」（含 `rowspan`+`.displaynone` 与超长课名截短）跳过并明确提醒「有未固定上课时间的课程未导入」，`semesterName: null` 按 `now`（`2026-10-14`）推算学期名与 `2026-10-12` 周一开学日。
  3. `weeks-forms`：`全部`/`单`/`双`/`单周`/`双周` 与 `/`、`、`、`-`、`~` 区间、`(单)1-8周,(双)9-16周`、末尾 `(单周)`、裸单双、`共N周` 剥离、单双交集为空跳过提醒、异常单双周跳过提醒与超 30 周丢弃提醒。
  4. `period-h3`：7 列表头（`周一..周日`）、内置 12 节（`22:00` 结束）、第 13–14 节按 H3 顺推（`22:05-22:50` / `22:55-23:40`）与第 15 节越 `23:59` 截停并提醒（课程照常导入）。
  5. `placeholders-and-malformed`：校区/教室占位词（`暂无教室`、`<待定>`、`未知`、`无教室`）在拼接前先过滤再拼接（避免 `旗山 暂无教室`）、缺师缺地交 `null`、数字教室 `3-204` 保留、无表/残缺行/重复键/缺信息/缺课名/格内杂文/漏在 `.cellStyle` 外的 `.tddiv` 计数提醒。
  6. `term-raise-and-merge`：第二学期锚定 `2027-03-01`、第 22 周抬高总周数至 22、同课不同师（`陈教授`/`周教授`）不合并、相邻节合并（`1-4`）、周次并集（`1-22`）与重复块去重。
  7. `long-warnings`：缺师/缺地/无周次/交集为空/自定列长课名、长括号备注与长歧义周次均经 `shortName` 截到 20 字，每条提醒不超过 200 字。
  8. `overflow`：真实触发 21 条不同提醒，前 19 条正常展示，第 20 条替换为「另有 2 条提醒未列出」。
- **浏览器冒烟（`D:/NullClass/.test/port-batch43/fjnu/smoke.py`，`NC_PW_CHANNEL=msedge`）**：**12/12 OK**（`main-timetable`、`iframe-timetable`、`loading-mask-visible`、`hidden-iframe-pwd`、`cas-login`、`hash-login`、`visible-pwd`、`iframe-visible-pwd`、`external`、`bad-port`、`no-timetable`、`empty-timetable`），覆盖主文档与嵌套同源 `iframe`、`.el-loading-mask` 可见拦截与隐藏放行、隐藏密码框与 `?loginFrom=portal` 放行、`/cas/login` 与 `#/login` 与可见密码框/框架密码框/外校/非标端口零请求、无表与空表报错、零隐私泄漏与零网络请求。
- **变异测试（于 `C:/Users/23703/AppData/Local/Temp/fjnu-port43/` 临时副本执行，已清理 `TEMP_EXISTS=False`）**：
  - `M1_placeholder`（`parse.js` `PLACEHOLDERS` 删去 `'暂无教室'`）→ `placeholders-and-malformed` DIFF，FAIL（exit 1）；
  - `M2_parity_intersection`（`parse.js` 禁用 `parityMode === 'ODD'` 交集过滤）→ `basic`、`weeks-forms`、`long-warnings`、`overflow` DIFF，FAIL（exit 1）；
  - `M3_overflow_count`（`parse.js` `finalWarnings` 溢出计数少算第 20 条 `warnings.length - MAX_WARNINGS`）→ `overflow` DIFF，FAIL（exit 1）；
  - `M4_h3_cutoff`（`parse.js` 禁用 H3 越 `23:59` 截停）→ `period-h3`、`overflow` DIFF，FAIL（exit 1）；
  - `M5_custom_col_crash`（`parse.js` 第 8 列「自定」改为直接抛错）→ `custom-col-and-missing-term`、`long-warnings`、`overflow` Rhino 报错，FAIL（exit 1）。

## 9. 已知风险与未验证项

1. **无本校真实账号与校园网页面样本**：`table#table1.timeTable`、`.cellStyle`、`.displaynone`、`.tddiv` 双列 `table`、`.el-loading-mask` 与 `input[placeholder="学期"]` 均依据上游 `FJNU/fjnu_01.js` 与任务卡推断验证，未在真实 `gedu.fjnu.edu.cn` 页面实测。
2. **开学日与总周数推算**：页面无教学周历时按学期常规周一锚点或当前日期周一推算，总周数默认 20 周（最晚周超 20 时抬高至最多 30），学生需在「学期管理」内核对修改。
3. **行号校准**：`extract.js`（478 行：`JW_HOST` 32、`isHidden` 74、`hiddenChain` 80、`isContainerVisible` 91、`isVisibleLive` 109、`visibleText` 126、`isLoginPath` 145、`hasPasswordInput` 150、`pageLooksLikeLogin` 168、`onLoginPage` 194、`findInFrames` 204、`hasVisibleLoadingMask` 226、`collectTableRows` 239、`findScheduleInFrames` 272、`readSemesterName` 286、`readDetailsBlock` 297、`extractTable` 327、入口守卫与输出 440–477）；`parse.js`（936 行：`FJNU_SLOT_TIMES` 29、`BUILTIN_SLOT_TIMES` 36、`PLACEHOLDERS` 57、`isPlaceholder` 71、`shortName` 91、`finalWarnings` 113、`weeksIn` 216、`parseParityMode` 337、`runsOf` 345、`readBlockFields` 383、表头与节次行校验 434–470、`occupied`+`rowspan`+`.displaynone` 校验与第 8 列「自定」处理 473–606、`mergeAdjacent` 628、`unionWeeks` 665、H3 补齐 733–759、`termNameFromCode` 762、`inferTermFromDate` 770、`anchorFromSemester` 780）。

## 10. 签名

0x7E7-2023（批次四十三移植，2026-12-02）
