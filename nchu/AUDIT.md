# 南昌航空大学（nchu）移植审计

## 1. 出处（provenance）

- 上游文件：`resources/NCHU/nchu.js`（245 行，提交 `a206a73`，2026-09-03）；同目录 `adapters.yaml`：
  条目 `NCHU_01`「南昌航空大学教务系统」，`maintainer` = `Haooz`，`import_url` = `http://jwc-publish2.jwc.nchu.edu.cn/`（原样作为 `loginUrl` 与 `scheduleUrlHint`）。
- 上游快照 `30a1a15`（2026-12-01），只读引用，未在快照目录内作任何修改或执行程序。
- 平台：强智新版（`.time-table table` `.item-box` 纯 DOM 提取），教务主机 `jwc-publish2.jwc.nchu.edu.cn`。
- 上游署名：`Haooz`（MIT，文件头与 `manifest.json` 的 `author` 保留）。

## 2. 模板选择与与模板差异

**模板：`cqjtu`**（重庆交通大学）与 **`mysy`**（绵阳师范学院，批次四十一）。两套模板已具备纯 DOM 零请求提取、协议/主机/登录路径（不扫 query）/可见密码框（含同源框架）入口守卫、隐藏链路防漏防泄、`shortName` 截短、满 20 条溢出汇总与 `H3` 节次顺推；在此基础上按本校 `nchu.js` 与任务卡适配 `.time-table table` + `.item-box` 结构：

| # | 层 | 上游 `nchu.js` | 模板 `cqjtu` / `mysy` | 本件 `nchu` |
|---|---|---|---|---|
| 1 | 取数链路 | 纯 DOM 读 `.time-table table`（含 `2000ms` `setTimeout` 等待）；仅查 1 层 `iframe` | 零延时纯 DOM 递归查找 `#timetable` / `#kbtable` | **彻底去掉 `2000ms` 人工等待**；`findScheduleInFrames`（第 223 行）递归遍历可见同源 `iframe`/`frame` 中的可见 `.time-table table`；`collectTableRows`（第 339 行）同时支持 `tbody > tr` 与无 `tbody` 的 `table > tr` |
| 2 | 入口守卫 | 仅正则扫 `window.location.href` | 主机 + `pathname` 登录路径 + 可见密码框/登录表单 | 强校验协议（`http:`/`https:`）与精确主机 `jwc-publish2.jwc.nchu.edu.cn`，`isLoginPath`（第 142 行）仅查 `pathname`（及 SPA hash 路由）不扫 query（放行 `?loginFrom=portal`），`pageLooksLikeLogin`（第 165 行）查当前页及可见同源框架中的可见密码框与登录表单 |
| 3 | 学期下拉框 | 未读取学期 | 读 `#xnxq01id`（`cqjtu`/`mysy`） | `readTerm` / `readSelectOption`（第 245–307 行）可选查找 `#xnxq01id` 或含学年学期选项的 `<select>`，严格按 `defaultSelected` / `hasAttribute('selected')` 区分 `'page'` / `'selected'` / `'first'`（避免浏览器对第 0 项默认 `selected=true` 吞掉 `'first'` 提醒），无下拉框时置 `null` |
| 4 | 课程卡片提取 | 读 `.item-box` 内 `<p>`、`.tch-name` 与紧邻 `segDiv` 的 `item3.png` / `item1.png` | 读 `div.kbcontent` 白名单 HTML | `extractItemBox`（第 496 行）与 `extractSegFields`（第 455 行）过滤隐藏行/列/`.item-box`/`<p>`/`.tch-name`/`segDiv`/`<span>`/`<img>`；无 `img` 时按含「周」可见 `<span>` 与其余可见 `<span>` 兜底；支持 `colspan` 与表外列计数 |
| 5 | 节次时间 | 写死 11 节表（08:00–21:35），不扩展 | `th` 推导或 13 节兜底 + H3 | 内置上游 11 节表（第 27 行），超 11 节按 H3 补齐（`BUILTIN_SLOT_TIMES` 第 12 节 `21:15` 早于第 11 节结束 `21:35` 接不上，故顺推 `21:40-22:25`、`22:30-23:15`，第 14 节越 `23:59` 截停并提醒） |
| 6 | 教师/地点与周次 | 缺地点写 `'未指定'`；仅认 `第…周`；无合并提醒、无开学日 | 占位词转 `null`、完整周次、教师分组、必出提醒 | `PLACEHOLDERS`（第 52 行）含 `'未指定'`/`'未知'`/`'待定'`/`'暂无'`/`'无'`/`'<待定>'` 等先排除再回落，最终无值交 `null`；周次先剥离 `星期X`/`周X` 并支持全部单双写法与 `3-204`/`1-101` 防吞并；按 `(课名, 教师)` 分组，不同教师不合并 |

## 3. 请求清单（与代码一致）

本件为**纯 DOM 提取适配器**，与上游 `nchu.js` 一致，**`extract.js` 与 `parse.js` 均不发起任何网络请求**（无 `fetch`、`XMLHttpRequest`、`sendBeacon`、`WebSocket`、`new Image`）。

- 入口命中非 `jwc-publish2.jwc.nchu.edu.cn` 主机、非 `http:`/`https:` 协议、`pathname`/hash 登录路径（`/sso`、`/login`、`/LoginToXk`、`/authserver`、`/cas`）或当前页/可见同源框架含可见密码框/登录表单时，立即零请求抛错。
- 不请求成绩、学籍、缴费、个人信息、选课、评教或教学周历等任何接口。

## 4. 读了什么、交出去什么（逐字段白名单）

**读：** `window.location.protocol` / `hostname` / `pathname` / `hash`（不扫 query）；当前页与可见同源 `iframe`/`frame` 内可见 `input[type=password]` 与登录表单是否存在（不读任何输入值）；可见 `.time-table table`（表头星期、`cells[0]` 节次标签、可见单元格内可见 `.item-box` 的首可见 `<p>`、可见 `.tch-name` 内可见 `<span>` 与文本、紧邻可见 `segDiv` 的 `item3.png`/`item1.png` 父级或 `<span>` 文本、非课程备注行）；可选学期 `<select>`（`#xnxq01id` 或含学年学期选项的下拉框）选中项及可选 `#zc` 单周筛选状态。
**不读：** `.userInfo`、学号、姓名、身份证号、手机号、`document.cookie`、`localStorage`、`sessionStorage`、任何隐藏元素（`hidden`、`aria-hidden="true"`、内联或计算样式 `display:none`/`visibility:hidden`）。

**`extract.js` 交出去的 JSON 字段白名单：**

| 字段 | 内容 | 过滤掉的 |
|---|---|---|
| `now` | 本地日期 `yyyy-MM-dd`（`todayIso`，不用 `toISOString`） | — |
| `term` | `{ code, name, source, count }` 或 `null`（`code`/`name` 截 40 字） | 非学年学期下拉框、占位选项、未选中选项 |
| `filtered` | 布尔：`#zc` 是否选定了具体周次 | — |
| `headerLabels` | 表头识别到的星期一到星期日列数（`0..7`） | 含 `.item-box` 的非表头行、隐藏格 |
| `mergedCells` / `unmappedCells` | 跨天合并课程格数 / 超出第 7 天列范围的课程格数 | 无课程卡片格、隐藏格 |
| `remarks` | 课表备注行可见前 60 字 | 隐藏备注格、含 `.item-box` 格 |
| `items[]` | `{ day, rowLabel, name, tchSpans, tchText, weekText, roomText }`（各文本截 100 字，`rowLabel` 截 20 字） | 隐藏行/格/卡片/`<p>`/`.tch-name`/`segDiv`/`<span>`/`<img>` 与 `<script>`/`<style>` |

## 5. allowHosts

`[]`（空数组，无任何额外请求域，无通配符 `*.`）。`loginUrl` 与 `scheduleUrlHint` 均为 `http://jwc-publish2.jwc.nchu.edu.cn/`；`extract.js` 入口允许 `http:` 与 `https:` 且精确校验 `hostname === 'jwc-publish2.jwc.nchu.edu.cn'`。

## 6. 手册 §5 安全八条

| # | 检查项 | 结论 | 依据 |
|---|---|---|---|
| 1 | 不碰凭据 | 通过 | 不读取密码框 `.value`、cookie、`localStorage`、`sessionStorage`；`hasPasswordInput`（第 147 行）仅判断当前页及可见同源框架是否存在可见密码框用于拦停登录页。 |
| 2 | 不外发 | 通过 | 无 `fetch`、`XMLHttpRequest`、`sendBeacon`、`WebSocket`、`new Image`，全程零网络请求。 |
| 3 | 请求域可控 | 通过 | `allowHosts` 为 `[]`；入口（第 612–618 行）强校验协议与精确主机名 `jwc-publish2.jwc.nchu.edu.cn`。 |
| 4 | 只读课表 | 通过 | 仅读可见 `.time-table table`、`#zc` 与可选学期 `<select>`，不碰成绩、学籍、选课、评教等其它页面数据。 |
| 5 | 不埋点 | 通过 | 无统计、上报或遥测逻辑。 |
| 6 | 不 eval 远程代码 | 通过 | 无 `eval` 与 `new Function`，`check.js` 严格 ES5 与词法检查通过。 |
| 7 | 不写页面 | 通过 | `extract.js` 仅只读遍历 DOM 构造返回值，无 `innerHTML=`、`appendChild`、`insertBefore`、`submit`、`setAttribute`。 |
| 8 | 不依赖秘密 | 通过 | 无硬编码密钥、令牌或学号；学期名来自页面下拉框或按本地日期推算。 |

## 7. 上游删改清单及理由

| # | 上游做法 | 本件处理 | 理由 |
|---|---|---|---|
| 1 | `isOnSchedulePage` 正则扫 `window.location.href` | 精确主机校验 + `pathname`/hash 登录路径（不扫 query）+ 可见密码框/登录表单守卫 | 放行 `?loginFrom=portal`，同时零请求拦停登录页与外部站点 |
| 2 | `setTimeout(..., 2000)` 人工等待；仅查单层 `iframe` 且只认 `tbody tr` | 彻底去掉人工延时；递归遍历可见同源 `iframe`/`frame`；`collectTableRows` 统一处理 `tbody > tr` 与 `table > tr` | 避免无谓阻塞，兼容无 `tbody` 与多层嵌套框架页面 |
| 3 | 未过滤隐藏节点；缺地点填 `'未指定'`；仅认 `第…周` 与 `01~02(小)节` | 全链路隐藏过滤；占位词（含 `'未指定'`）先排除再回落并交 `null`；完整周次单双/防 `3-204` 吞并；兼容 `01-02节`/`1~2`/`第3节`；脏块按原因计数提醒 | 防止隐藏信息泄漏与「未指定」当真教室，覆盖更多强智排版写法且不静默丢课 |
| 4 | 未读取学期下拉框、无开学日、无 H3 顺推、未合并相邻节 | 可选读学期下拉框（遵循 `defaultSelected`）；按学期或 `now` 推算周一开学日并必出提醒；默认 20 周、最晚抬高至 30；超 11 节按 H3 顺推/越 23:59 截停；同师相邻/重叠合并、不同师分开 | 满足空课载荷规范与完整用户核对提醒要求 |
| 5 | 使用 `const`/`let`/箭头函数/`Set`/`Array.from`/`async`/`await`、Bridge 调用 | 全部 ES5 重写，零控制字节，移除全部拾光 Bridge 调用 | 满足宿主 Rhino 1.8.0 与旧版 WebView 严格 ES5 要求 |

## 8. 自检、冒烟与变异测试记录

- **自检（`node D:/NullClass/.test/port-batch5/tools/check.js D:/NullClass/jw-adapters/nchu`）**：10 对独立手推期望 fixtures 全部 `MATCH`，`RESULT: PASS`：
  1. `basic`：11 节节次表（`08:00-21:35`）、`01~02小节`+`03~04节` 相邻合并 `1-4`、连续与间隔周次、`ODD`/`EVEN`/`ALL` 与第 1 学期 `2026-09-07`。
  2. `iframe-and-multi-seg`：同 `.item-box` 多 `.tch-name` 段、顿号周次、`(单)1-8周,(双)9-16周`、`01~02小节`/`03-04节`/`1~2`/`第5节` 混写、无 `img` 兜底与缺地点交 `null`。
  3. `weeks-forms`：剥离 `星期X`/`周X`、`第4-6,8-19周`、整串末尾单双 `1-9,11-16(单周)`/`2-8,10-14(双周)`、裸前置 `单1-8周(双) 9-16周`、后置/嵌套/全角逗号/带「第」单双、`(单)1-8周,9-16周`、`1-8周(共8周),9-16周`、`1~8,10~16周`、`第3周` 与 `3-204`/`1-101` 防吞并。
  4. `period-h3`：内置 11 节（`21:35` 结束），第 12–13 节顺推（`21:40-22:25` / `22:30-23:15`），第 14 节越 `23:59` 截停并提醒（课程照常导入）。
  5. `placeholders-messy`：`未指定`/`未知`/`待定`/`暂无`/`无`/`<待定>`/`暂无教师`/`未知地点` 转 `null` 且先排除再回落备用段、缺课名/缺周次（含 `3-204` 与孤立 `单`）/缺节次/超 50 节跳过点名、`(1)`/`(实验)`/超 30 周丢弃/孤立标记/歧义单双隔周/备注提醒。
  6. `term-and-merge`：`2026-2027-2` 锚定 `2027-03-01` 周一、第 22 周抬高总周数至 22、同课不同教师不合并、重叠 `1-4`+`3-6` 合并 `1-6`、重复去重与周次并集 `1-22`。
  7. `long-warnings`：缺师/缺地点长课名、跳过安排长课名、长备注、长括号备注、长歧义周次段与 `source: 'first'` 长学期名均过 `shortName` 截到 20 字，每条提醒 ≤200 字。
  8. `overflow`：真实触发 21 条不同提醒，前 19 条正常展示，第 20 条替换为「另有 2 条提醒未列出」。
  9. `select-first`：含 3 项且无默认 `selected` 属性下拉框以 `source: 'first'` 取第 1 项（`2026-2027 学年第一学期`、`2026-09-07`）并提醒。
  10. `no-term-now`：`term` 为 `null` 时按提取日 `2026-10-14` 推算学期名（`2026-2027 学年第一学期`）与最近周一开学日（`2026-10-12`）并提醒。
- **浏览器冒烟（`D:/NullClass/.test/port-batch42/nchu/smoke.py`，`NC_PW_CHANNEL=msedge`）**：**13/13 OK**（`main-tbody`、`main-no-tbody`、`iframe-multi-seg`、`select-no-default`、`no-term`、`sso-login`、`login-path`、`visible-pwd`、`iframe-visible-pwd`、`hidden-iframe-pwd`、`external`、`no-timetable`、`empty-timetable`），覆盖 `http:`/`https:`、`tbody`/无 `tbody`、嵌套 `iframe`、多 `.item-box`/多 `.tch-name`、CSS 类/内联/`hidden`/`aria-hidden` 隐藏不漏不泄、隐藏密码框与 `?loginFrom=portal` 放行、无默认 `selected` 下拉框，全程零网络请求、零假隐私数据泄漏。
- **变异测试（于 `C:/Users/23703/AppData/Local/Temp/nchu-port42/` 临时副本执行，已清理 `TEMP_EXISTS=False`）**：
  - `M1`（`parse.js` `PLACEHOLDERS` 删去 `'未指定'`）→ `placeholders-messy` DIFF，FAIL（exit 1）；
  - `M2`（`parse.js` `weeksIn` 禁用 `trailingAll` 整串末尾单双）→ `weeks-forms` DIFF，FAIL（exit 1）；
  - `M3`（`parse.js` `finalWarnings` 溢出计数减 1）→ `overflow` DIFF，FAIL（exit 1）；
  - `M4`（`parse.js` 禁用 H3 越 `23:59` 截停）→ `period-h3`、`overflow` DIFF，FAIL（exit 1）；
  - `M5`（`extract.js` `isContainerVisible` 禁用 `getComputedStyle` 隐藏判别）→ `smoke.py iframe-multi-seg` 泄漏 `隐藏行课` FAIL（0/1 OK）；
  - `M6`（`extract.js` `readSelectOption` 将 `defaultSelected` 误改为 `opt.selected`）→ `smoke.py select-no-default` 吞掉「没有默认选中项」提醒 FAIL（0/1 OK）；
  - `M7`（`parse.js` 无学期时 `firstDay` 跳过 `mondayOf(data.now)` 直接取 `clean(data.now)`）→ `no-term-now`、`overflow` DIFF，FAIL（exit 1）。

## 9. 已知风险与未验证项

1. **无真机教务账号验证**：`.time-table table`、`.item-box`、`.tch-name`、`segDiv`（`item3.png`/`item1.png`）与学期下拉框结构均基于上游 `NCHU/nchu.js` 与任务卡推断，未在真实 `jwc-publish2.jwc.nchu.edu.cn` 校园网页面实测。
2. **开学日与总周数推算**：学校页面无教学周历时按学期常规周一锚点或当前日期周一推算，总周数默认 20 周（最晚周超 20 时抬高至最多 30），学生需在「学期管理」内核对修改。
3. **行号校准**：`extract.js`（641 行：`JW_HOST` 31、`isHidden` 73、`isContainerVisible` 90、`isVisibleLive` 108、`isLoginPath` 142、`hasPasswordInput` 147、`pageLooksLikeLogin` 165、`onLoginPage` 191、`findScheduleInFrames` 223、`readSelectOption` 245、`readTerm` 284、`collectTableRows` 339、`remarksOf` 407、`extractSegFields` 455、`extractItemBox` 496、`extractTable` 541、入口守卫 612–618）；`parse.js`（782 行：`NCHU_SLOT_TIMES` 27、`BUILTIN_SLOT_TIMES` 34、`NO_MERGE_AFTER` 40、`PLACEHOLDERS` 52、`finalWarnings` 119、`weeksIn` 192、`parseSectionText` 307、`parseSectionsFromItem` 327、`parseTeacherFromItem` 343、`parseRoomFromItem` 366、`runsOf` 372、`mergeAdjacent` 475、`unionWeeks` 512、`termNameFromCode` 611、`inferTermFromDate` 619、`anchorFromTerm` 629）。

## 10. 签名

0x7E7-2023（批次四十二移植，2026-12-02）
