# 江西师范大学（jxnu）移植审计

## 1. 出处（provenance）

- 上游文件：`resources/JXNU/JXNU.js`（500 行，提交 `1fe584c`，2026-08-23）；同目录 `adapters.yaml`：
  条目 `JXNU`「江西师大教务系统」，`maintainer` = `glxgo`，`import_url` = `https://jwc.jxnu.edu.cn/`。
- 上游快照 `30a1a15`（2026-12-01），只读引用，未在快照目录内作任何修改或执行程序。
- 平台：江西师范大学教务系统（`table.rows` 零请求纯 DOM 提取），教务主机 `jwc.jxnu.edu.cn`。
- 上游署名：`glxgo`（MIT，文件头与 `manifest.json` 的 `author` 保留）。
- 主调度入口配置：`loginUrl` 为 `https://jwc.jxnu.edu.cn/`，`scheduleUrlHint` 为 `https://jwc.jxnu.edu.cn/`，`allowHosts` 为 `[]`。

## 2. 模板选择与差异

参照模板：**`fjnu`**（纯 DOM 表格遍历、嵌套同源 `iframe`/`frame` 递归与 12 节+H3 顺推，批次四十三）与 **`fafu`**（零网络提取、可见下拉框 `readSelectOption` 学期线索与纯文本兜底，批次四十一）。在此基础上按本校 `JXNU/JXNU.js` 与任务卡适配 `table.rows`、`rowspanActive`（同时处理 `colSpan`）、`.title`+`p font` 与 `parseCellText` 双分支：

| # | 层 | 上游 `JXNU.js` | 模板 `fjnu` / `fafu` | 本件 `jxnu` |
|---|---|---|---|---|
| 1 | 取数链路 | 仅查 `win.document.querySelectorAll('table')` 与 `win.frames`，直接读 `t.rows[0]`；导出 `document.documentElement.outerHTML` | 递归同源可见 `iframe`/`frame` 查课表 | `findScheduleInFrames` 递归当前文档与可见同源 `iframe`/`frame`，定位前 3 行中存在含「星期一」且 `>= 7` 列表头行的可见 `<table>`（排除嵌套外层布局表），彻底移除 `outerHTML` 导出 |
| 2 | 入口守卫 | 无域名/登录页守卫，通过 `showAlert`/`showPrompt` 交互弹窗 | 主机 + 协议 + 端口 + `pathname`/hash 登录路径 + 可见密码框/登录表单 | 仅放行 `jwc.jxnu.edu.cn` 标准端口（`''`/`'80'`/`'443'`，`http:`/`https:`）；`isLoginPath` 查 `pathname` 与去 `?` 后 SPA `hash`（放行 `?loginFrom=portal`），`pageLooksLikeLogin` 查当前页与可见同源框架可见密码框/登录表单（忽略隐藏改密框）；彻底去掉 `showAlert`/`showPrompt` |
| 3 | `rowspan` 与节次提取 | `column-pass` 仅按 `col` 步进 1 列，忽略 `colSpan`；`periodLabelCol` 用 `textContent.trim()`（会丢失部分 DOM 换行） | `occupied` + `rowspan` + `colSpan` 追踪 | `extractTable` 使用完整 `column-pass` `rowspanActive` 并同时处理 `colSpan` 与跳过隐藏行/隐藏格；`visibleTextPreserveLines` 保留 `periodLabelCol` 换行（支持 `"1\n2"`），并提取 `fallbackTexts` 供方案 C 回落 |
| 4 | 格内解析与双分支 | 直接取 `.title font, .title` 与 `p font`（含隐藏节点），`parseCellText` 失败只打 `console.log`；未区分占位词 | 过滤隐藏子节点、`cleanField` 占位词转 `null` 并计数提醒 | `readCellCourseData` 仅读可见 `.title font`/`.title`、可见 `p font` 与可见 `rawText`（跳过隐藏子节点）；`parse.js` 先过滤占位词再做 `pFonts[0]` 楼栋教室回落，超 50 字课名截 50 并提醒，解析失败非空格与缺节次行计数提醒 |
| 5 | 节次标签与合并 | `[1..13]`；`"1,3"` 被误当连续区间、`[1, 3]` 被 `periods[0]..periods[length-1]` 跨合并；去重键含地点但不合并相邻节 | `periodRangesFromNumbers` 拆非连续段；按 `(name, teacher)` 分组合并连续节 | `isPeriodLabel`/`parsePeriodText` 复刻单节/区间/空格换行/`"晚上"`/`"晚自习"` -> `[10,11,12]` 及方案 C，`periodRangesFromNumbers` 拆分非连续段；按 `(name, teacher)` 分组去重并合并连续/重叠节次（不同教师绝不合并） |
| 6 | 周次、开学日与节次时间 | 弹窗要求手填总周数，默认按 `1..totalWeeks`；硬编码 12 节表（`08:00-21:20`）不扩展 | 自动推算开学日与总周数，超出 12 节按 H3 顺推 | 统一按 `1~20` 周导入并必出清晰提醒指向「编辑课程」与「学期管理」；可选读取可见学期下拉框（`#ddlXN`/`#ddlXQ`/`#xnxq` 等，仅用 `readSelectOption`）推算学期与开学日并必出提醒；内置 12 节表（`08:00-21:20`）+ H3 顺推至第 15 节（`23:05-23:50`），第 16 节越 `23:59` 截停并提醒 |

## 3. 请求清单（与代码一致）

本件为**纯 DOM 提取适配器**，与上游 `JXNU.js` 一致，**`extract.js` 与 `parse.js` 均不发起任何网络请求**（无 `fetch`、`XMLHttpRequest`、`sendBeacon`、`WebSocket`、`new Image`）。

- 入口命中非 `jwc.jxnu.edu.cn` 主机、非 `http:`/`https:` 协议、非标准端口（`''`/`'80'`/`'443'` 之外）、`pathname`/去 `?` 后 SPA `hash` 登录路径（`/cas`、`/login`、`/authserver`、`/sso`、`/oauth`、`/pass`）或当前页/可见同源框架含可见密码框/登录表单时，立即零请求抛错。
- 不请求成绩、学籍、缴费、个人信息、选课、评教或教学周历等任何接口。

## 4. 读了什么、交出去什么（逐字段白名单）

**读：** `window.location.protocol` / `hostname` / `port` / `pathname` / `hash`（不扫 query）；当前页与可见同源 `iframe`/`frame` 内可见 `input[type=password]` 与登录表单是否存在（不读任何输入值）；可见课表 `<table>`（前 3 行含「星期一」且 `>= 7` 列表头、`periodLabelCol` 保留换行的节次文本、同行短节次候选 `fallbackTexts`、星期格内可见 `.title font`/`.title`、可见 `p font` 列表与格内可见文本 `rawText`）；可选可见学期下拉框（`#ddlXN`/`#ddlXQ`/`#xnxq` 等）选中项。
**不读：** 学号、姓名、身份证号、手机号、照片、隐藏节点（`hidden`、`aria-hidden="true"`、内联或计算样式 `display:none`/`visibility:hidden`）、隐藏行、隐藏单元格、密码框 `.value`、`document.cookie`、`localStorage`、`sessionStorage` 及整页 `outerHTML`。

**`extract.js` 交出去的 JSON 字段白名单：**

| 字段 | 内容 | 过滤掉的 |
|---|---|---|
| `now` | 本地日期 `yyyy-MM-dd`（`todayIso`） | — |
| `term` | `{ xn, xq, name, source }` 或 `null` | 隐藏下拉框、空白选项 |
| `headers` | 定位到的表头行可见单元格文本数组（各截 40 字） | 隐藏表头格 |
| `rows[]` | `{ periodText, fallbackTexts[], cells[] }`；每格 `{ day, title, pFonts[], rawText }`（`title`/`pFonts` 截 100 字，`rawText` 截 150 字） | 隐藏行、隐藏格、空格及 `上午`/`下午`/`晚上`/`中午`/`午休`/`节次`、单元格内隐藏子节点与 `<script>`/`<style>`/`<noscript>` |

## 5. allowHosts

`[]`（空数组，无任何额外请求域，无通配符 `*.`）。`loginUrl` 为 `https://jwc.jxnu.edu.cn/`，`scheduleUrlHint` 为 `https://jwc.jxnu.edu.cn/`；`extract.js` 入口允许 `http:` 与 `https:`、精确主机 `jwc.jxnu.edu.cn` 与标准端口 `''`/`'80'`/`'443'`。

## 6. 手册 §5 安全八条

| # | 检查项 | 结论 | 依据 |
|---|---|---|---|
| 1 | 不碰凭据 | 通过 | 不读取密码框 `.value`、`document.cookie`、`localStorage`、`sessionStorage`；`hasPasswordInput` 仅判断当前页及可见同源框架是否存在可见密码框用于拦停登录页。 |
| 2 | 不外发 | 通过 | 无 `fetch`、`XMLHttpRequest`、`sendBeacon`、`WebSocket`、`new Image`，全程零网络请求。 |
| 3 | 请求域可控 | 通过 | `allowHosts` 为 `[]`；入口强校验协议、精确主机名 `jwc.jxnu.edu.cn` 与标准端口 `''`/`'80'`/`'443'`。 |
| 4 | 只读课表 | 通过 | 仅读可见课表 `<table>` 与可选可见学期下拉框，不碰成绩、学籍、选课、评教等其它页面数据。 |
| 5 | 不埋点 | 通过 | 无统计、上报或遥测逻辑。 |
| 6 | 不 eval 远程代码 | 通过 | 无 `eval` 与 `new Function`，`check.js` 严格 ES5 与词法检查通过。 |
| 7 | 不写页面 | 通过 | `extract.js` 仅只读遍历 DOM 构造返回值，无 `innerHTML=`、`outerHTML=`、`appendChild`、`insertBefore`、`submit`、`setAttribute`。 |
| 8 | 不依赖秘密 | 通过 | 无硬编码密钥、令牌或学号；学期名来自页面可见下拉框或按本地日期推算。 |

## 7. 上游删改清单及理由

| # | 上游做法 | 本件处理 | 理由 |
|---|---|---|---|
| 1 | 无入口主机/登录页校验；导出 `document.documentElement.outerHTML` | 强校验主机 `jwc.jxnu.edu.cn`、标准端口、登录路径与可见密码框（含同源框架）；移除 `outerHTML` 导出 | 零请求拦停登录页与外部站点，避免整页 HTML 隐私外泄 |
| 2 | 使用 `showAlert`/`showPrompt` 弹窗与 `shiguangBridge*` 保存 | 全部移除，统一由空课宿主接管并按 `1~20` 周导入兼出清晰提醒 | 空课适配器纯取数/纯转换架构要求，禁止前端弹窗 |
| 3 | 仅按 `col` 步进 1 列忽略 `colSpan`；不跳过隐藏行/隐藏子节点；`[1, 3]` 合并成 `1..3`；不合并连续节 | 完整 `rowspanActive`+`colSpan`；全链路跳过隐藏节点；拆分非连续节次并按 `(name, teacher)` 分组合并连续/重叠节；加占位词过滤与 H3 补齐 | 防止隐藏信息泄漏、跨列/跨行错位与非连续节次误吞并，满足空课载荷规范 |
| 4 | 使用 ES6+ 语法（`const`/`let`/箭头函数/模板串/`Set`/`Array.from`/`includes`/`async`/`await`） | 全部严格 ES5 重写，零控制字节 | 满足 Rhino 1.8.0 与宿主 WebView 要求 |

## 8. 自检、冒烟与变异测试记录

- **自检（`node D:/NullClass/.test/port-batch5/tools/check.js D:/NullClass/jw-adapters/jxnu`）**：8 对手推期望 fixtures 全部 `MATCH`，`RESULT: PASS`：
  1. `basic-title-and-text`：12 节节次表（`08:00-21:20`）、`.title`+`p font` 与纯文本格（`教工...#` / `合班....2班`）、连续与重叠节次合并（`1-4`、`3-4`）及第一学期锚定 `2026-09-07`。
  2. `iframe-rowspan-and-evening`：跨行布局、`"晚上"`/`"晚自习"` 映射 `10-12` 节、同课不同教师（`陈老师`/`周老师`）不合并及第二学期锚定 `2027-03-01`。
  3. `period-label-forms-and-h3`：单节（`"1"`/`"第2节"`/`"13"`）、区间（`"3至4"`/`"第6-7节"`）、空格换行（`"8 9"`/`"10\n11"`）、方案 C 回落（`"上午"` 所在行识别 `"第5节"`）、非连续拆段（`"1,3"` 拆成 `1` 与 `3`）、H3 顺推至第 13–15 节（`21:25-22:10` / `22:15-23:00` / `23:05-23:50`）与第 16 节越 `23:59` 截停并提醒（课程照常导入）。
  4. `cell-text-patterns`：`合班`、`教工`、纯班级后缀（`3班` 过滤为 `null`）、无括号纯文本、单个 `p font` 含 `[楼馆教栋区斋轩堂室]` 回落作教室、`暂无教室` 转 `null` 及超 50 字课名截 50 并提醒。
  5. `placeholders-and-unparsed`：`<待定>`/`未知教师`/`待定教室`/`未安排`/`暂无教师`/`空`/`待定老师` 转 `null` 并提醒指向「编辑课程」，`pFonts[1]` 占位词时回落 `pFonts[0]`（`先骕楼102`），无法解析单元格（`12345`、`体育`）与缺节次行（`午休`）计数提醒。
  6. `term-hint-and-now-fallback`：无学期线索时按 `now`（`2026-10-14`）推算学期（`2026-2027 学年第一学期`）与周一开学日（`2026-10-12`）。
  7. `long-warnings`：缺师/缺地/超 50 字截短/未识别格/缺节次行长原文与长学期名经 `shortName` 截到 20 字且单条提醒不超过 200 字。
  8. `overflow`：真实触发 23 条不同提醒，前 19 条正常展示，第 20 条替换为「另有 4 条提醒未列出」。
- **浏览器冒烟（`D:/NullClass/.test/port-batch45/jxnu/smoke.py`，`NC_PW_CHANNEL=msedge`）**：**12/12 OK**（`main-timetable`、`iframe-timetable`、`select-first-fallback`、`hidden-iframe-pwd`、`cas-login`、`hash-login`、`visible-pwd`、`iframe-visible-pwd`、`external`、`bad-port`、`no-timetable`、`empty-timetable`），覆盖主文档与嵌套同源 `iframe`、`rowspan`+`colspan` 跨行对齐、`.title`+`p font` 与纯文本混合格式、`select` 无 `selected` 属性回落 `source: 'first'`、隐藏改密弹窗/隐藏 `iframe`/隐藏子节点/隐藏行过滤、`?loginFrom=portal` 放行、登录路径/可见密码框（含 `iframe`）/外校/非标端口拦截、无表与空表报错、零隐私泄漏与零网络请求。
- **变异测试（于 `C:/Users/23703/AppData/Local/Temp/jxnu-port45/` 临时副本执行，已清理 `TEMP_EXISTS=False`）**：
  - `M1_placeholder`（`parse.js` `PLACEHOLDERS` 删去 `'暂无教室'`）→ `cell-text-patterns`、`long-warnings` DIFF，FAIL（exit 1）；
  - `M2_teacher_merge`（`parse.js` `courseKey` 去掉教师字段致不同教师合并）→ `iframe-rowspan-and-evening` DIFF，FAIL（exit 1）；
  - `M3_noncontiguous`（`parse.js` `periodRangesFromNumbers` 停止拆分非连续节次）→ `period-label-forms-and-h3`、`overflow` DIFF，FAIL（exit 1）；
  - `M4_h3_cutoff`（`parse.js` 禁用 H3 越 `23:59` 截停）→ `period-label-forms-and-h3`、`overflow` DIFF，FAIL（exit 1）；
  - `M5_overflow_count`（`parse.js` `finalWarnings` 溢出计数少算第 20 条）→ `overflow` DIFF，FAIL（exit 1）；
  - `M6_es5_const`（`parse.js` `var SCHOOL_NAME` 改为 `const SCHOOL_NAME`）→ ES5 检查 FAIL（exit 1）。

## 9. 已知风险与未验证项

1. **无本校真实账号与校园网页面样本**：`table.rows` 表头结构、`.title font`/`.title`、`p font` 排列及 `#ddlXN`/`#ddlXQ`/`#xnxq` 下拉框均依据上游 `JXNU/JXNU.js` 与任务卡推断验证，未在真实 `jwc.jxnu.edu.cn` 页面实测。
2. **周次与开学日推算**：由于教务系统课表页本身未提供每门课周次与教学周历，统一按 `1~20` 周与推算周一导入，学生需在「编辑课程」与「学期管理」内核对修改。
3. **行号校准**：`extract.js`（650 行：`JW_HOST` 30、`isHidden` 95、`hiddenChain` 101、`isContainerVisible` 112、`isVisibleLive` 130、`visibleText` 147、`visibleTextPreserveLines` 166、`isLoginPath` 188、`hasPasswordInput` 193、`pageLooksLikeLogin` 211、`onLoginPage` 237、`findInFrames` 247、`collectTableRows` 269、`findHeaderInfo` 302、`findScheduleInFrames` 355、`readCellCourseData` 378、`extractTable` 420、`findVisibleSelect` 511、`readSelectOption` 522、`readTermFromDoc` 561、入口守卫与输出 618–650）；`parse.js`（760 行：`JXNU_SLOT_TIMES` 28、`BUILTIN_SLOT_TIMES` 35、`PLACEHOLDERS` 57、`isPlaceholder` 90、`shortName` 110、`finalWarnings` 132、`isPeriodLabel` 199、`parsePeriodText` 233、`periodRangesFromNumbers` 290、`parseCellText` 306、校验与逐行取课 342–514、`mergeAdjacent` 518、H3 补齐 585–612、`termNameFromCode` 616、`inferTermFromDate` 624、`anchorFromSemester` 634、提醒生成 692–741）。

## 10. 签名

0x7E7-2023（批次四十五移植，2026-12-03）
