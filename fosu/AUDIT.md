# 佛山大学（fosu）移植审计

## 1. 出处（provenance）

- 上游文件：`resources/FOSU/fosu_01.js`（631 行，提交 `1fe584c`，2026-08-23）；同目录 `adapters.yaml`：
  条目 `FOSU_01`「佛山大学强智教务系统」，`maintainer` = `e7g`，`import_url` = `https://100.fosu.edu.cn/`（原样作为 `loginUrl` 与 `scheduleUrlHint`）。
- 上游快照 `30a1a15`（2026-12-01），只读引用，未在快照目录内作任何修改或执行程序。
- 平台：强智教务系统 `#kbtable` 纯 DOM 课表，教务主机 `100.fosu.edu.cn`。
- 上游署名：`e7g`（MIT，文件头与 `manifest.json` 的 `author` 保留）。

## 2. 模板选择与与模板差异

**模板：`mysy`**（绵阳师范学院，批次四十一）与 **`cqjtu`**（重庆交通大学，批次四十一），同为强智 `#kbtable` / `div.kbcontent` 纯 DOM 提取。本件在此基础上按本校 `fosu_01.js` 与任务卡调整：

| # | 层 | 上游 `fosu_01.js` | 模板 `mysy` / `cqjtu` | 本件 `fosu` |
|---|---|---|---|---|
| 1 | 入口与框架 | 无主机/登录守卫；仅查主文档 `table#kbtable` 与 `select#xnxq01id` | 精确主机 + 登录路径 + 可见密码框 + 递归同源框架 | 精确匹配 `100.fosu.edu.cn`（允许 `http:`/`https:`，禁通配）；`isLoginPath`（第 131 行）只查 `pathname` 与 SPA `hash`（放行 `?loginFrom=portal`）+ 可见密码框/登录表单（含可见同源框架）；递归同源 `iframe`/`frame` 查可见 `#kbtable` 与 `#xnxq01id` |
| 2 | 下拉框读取 | `option[selected]` / `select.value` | `options[j].selected || hasAttribute('selected')` | `readSelectOption`（第 407 行）只查 `defaultSelected` 与 `hasAttribute('selected')`，不依赖兜底循环里的 `el.selected`，保留 `source: 'first'` / `'selected'` / `'page'` |
| 3 | `div.kbcontent` 过滤与表格结构 | 字符串切片匹配 `table` / `tr` / `td` 与 `class="kbcontent"` 不含 `kbcontent1` | `mysy` 不查自身隐藏；`cqjtu` 统一 `tbody`/`table > tr` 并做 `display:none` 回落 | `collectTableRows`（第 317 行）兼容 `tbody > tr` 与直属 `table > tr`；`partsOf`（第 243 行）严格排除 `kbcontent1`、过滤 `td`/祖先链/内部子节点及语义 `hidden`/`aria-hidden`，对 `div.kbcontent` 自身优先取非内联 `display:none` 块、全 `display:none` 时回落读取 |
| 4 | 节次覆盖与剥离 | `parseSectionFromText` / `removeSectionFromText` 从 `title="教室"` 提 `[01-02]节` | 仅从 `title="周次(节次)"` 提 `[01-02节]` | `roomPeriodRangesOf`（第 278 行）与 `roomOf`（第 267 行）同时支持 `title="教室"` 与 `title="周次(节次)"` 中的 `[01-02]节`、`[01-02-03]节`、`[01-02节]` 提取覆盖行默认节次（`第[一二三四五六七1-7]大节`），并从教室文本剥离 |
| 5 | `pendingCourse` 衔接 | 有课名+教师无周次暂存 `pendingCourse`，紧邻同名有周次块继承；悬空时静默丢失 | 无 `pendingCourse` 逻辑 | `candidatesOfPart`（第 794 行）保留同名衔接与教师继承逻辑；换课或块末尾仍有未衔接的悬空 `pendingCourse` 通过 `flushPending`（第 798 行）记入 `warnings` 提醒，绝不静默丢课 |
| 6 | 节次时间、开学日与总周数 | 预设 14 节表（08:00–21:30）；9 月/3 月第 2 个周一；写死 `19` 周 | 13 节 / `th` 公式推算；`09-01`/`09-08` 锚点；默认 20 周 | 采用上游 14 节表（08:00–21:30）并支持 H3 顺推（越 `23:59` 截停并提醒）；`secondWeekMonday`（第 643 行）按起始年 9 月第 2 个周一 / 结束年 3 月第 2 个周一推算（无学期回落 `now` 所在周周一）并必出提醒；默认 `20` 周，课表更晚抬高至最多 `30` 并提醒 |

## 3. 请求清单（与代码一致）

本件为**纯 DOM 提取适配器**，与上游 `fosu_01.js` 一致，**`extract.js` 与 `parse.js` 均不发起任何网络请求**（无 `fetch`、`XMLHttpRequest`、`sendBeacon`、`WebSocket`、`new Image`）。

- 入口命中非 `100.fosu.edu.cn` 主机、非 `http:`/`https:` 协议、登录路径（`/sso.jsp`、`/login`、`/logintoxk`、`/authserver`、`/cas`）或当前页/可见同源框架含可见密码框/可见登录表单时，立即零请求抛错。
- 绝不请求成绩、学籍、缴费、个人信息、选课、评教或教学周历接口。

## 4. 读了什么、交出去什么（逐字段白名单）

**读：** `window.location.protocol` / `hostname` / `pathname` / `hash`（不扫 query，放行 `?loginFrom=portal`）；可见 `input[type=password]` 与登录表单是否存在（不读取任何输入值）；`document` 及可见同源 `iframe`/`frame` 内的 `table#kbtable`（表头星期、`th` 的 `第X大节`/`X-Y节`、各列 `td` 内不含 `kbcontent1` 的 `div.kbcontent` 及可见备注行）；`select#xnxq01id`（或 `id`/`name` 含 `xnxq`）选中项（仅查 `defaultSelected` 与 `hasAttribute('selected')`）。
**不读：** `document.cookie`、`localStorage`、`sessionStorage`、学号、姓名、身份证号、手机号、悬浮详情 `.item-box`、`div.kbcontent1`、隐藏元素（含隐藏备注相邻格）或非白名单 `<font title="...">`。

**`extract.js` 交出去的 JSON 字段白名单：**

| 字段 | 内容 | 过滤掉的 |
|---|---|---|
| `now` | 本地日期 `yyyy-MM-dd`（`todayIso`，不用 `toISOString`） | — |
| `term.code` / `term.name` / `term.source` / `term.count` | `#xnxq01id` 选中项代码、名称（截 40 字）、来源（`page`/`selected`/`first`）及有效选项数 | 其它未选中选项 |
| `cols` | 课表总网格列数 | — |
| `remarks` | 课表备注行可见前 60 字 | 隐藏文字、课程格内文字、隐藏备注相邻格 |
| `rows[][].col` / `span` / `th` / `text` / `parts` | `text` 仅在无 `parts` 时保留星期标签、`第X大节` 与 `X-Y节`；`parts` 仅保留顶层可见文本（含 `-----`）、`<br/>`、无 `title` `<font>` 与 `title` 含 `周次/节次/教师/老师/教室/地点/课程` 的 `<font>` 可见文本 | `div.kbcontent1`、`.item-box`、`span`/`div`/`input`/`script`/`style`、隐藏祖先与隐藏子节点、语义 `hidden`/`aria-hidden` `div.kbcontent`、标题不在白名单内的 `<font>` |

## 5. allowHosts

`[]`（空数组）。所有提取操作仅在当前已打开的 `100.fosu.edu.cn` 页面及其同源可见框架 DOM 内完成，不发起任何跨域或同源网络请求，无通配符 `*.`。

## 6. 手册 §5 安全八条

| # | 检查项 | 结论 | 依据 |
|---|---|---|---|
| 1 | 不碰凭据 | 通过 | 不读取密码输入框 `.value`、cookie、`localStorage`、`sessionStorage`。`hasPasswordInput`（第 136 行）仅用于零请求拦截登录页。`check.js` 对 `password` 字样给出常规提示，确认仅用于拦截登录页。 |
| 2 | 不外发 | 通过 | 无 `fetch`、`XMLHttpRequest`、`sendBeacon`、`WebSocket`、`new Image`，零网络请求。 |
| 3 | 请求域可控 | 通过 | `allowHosts` 为 `[]`，`extract.js` 入口（第 500–504 行）强校验协议与 `hostname === '100.fosu.edu.cn'`（不放行其它 `*.fosu.edu.cn` 子域）。 |
| 4 | 只读课表 | 通过 | 零网络请求，仅在当前已打开的 `#kbtable`（含可见同源框架）内读取课表网格与可选 `#xnxq01id`。 |
| 5 | 不埋点 | 通过 | 无统计、上报或遥测逻辑。 |
| 6 | 不 eval 远程代码 | 通过 | 无 `eval` 与 `new Function`，`check.js` ES5 与词法检查通过。 |
| 7 | 不写页面 | 通过 | `safeHtmlOf`（第 213 行）仅遍历读取文本与白名单标签，不修改页面 DOM，不使用 `innerHTML=`、`appendChild`、`submit`。 |
| 8 | 不依赖秘密 | 通过 | 无硬编码密钥、令牌或学号；学期代码仅从页面 `#xnxq01id` 读取或按本地日期推算。 |

## 7. 节次时间与 H3 顺推（逐节对照上游 `fosu_01.js`）

内置上游 `fosu_01.js`（lines 468–483）14 节预设表 `PRESET_SLOT_TIMES`（第 25 行），并由 `presetPeriodSlots`（第 1134 行）生成：

| 节 | 上游 `fosu_01.js` | `parse.js` | 一致 |
|---|---|---|---|
| 1 | 08:00-08:40 | 08:00-08:40 | ✓ |
| 2 | 08:45-09:25 | 08:45-09:25 | ✓ |
| 3 | 09:40-10:20 | 09:40-10:20 | ✓ |
| 4 | 10:25-11:05 | 10:25-11:05 | ✓ |
| 5 | 11:10-11:50 | 11:10-11:50 | ✓ |
| 6 | 13:30-14:10 | 13:30-14:10 | ✓ |
| 7 | 14:15-14:55 | 14:15-14:55 | ✓ |
| 8 | 15:10-15:50 | 15:10-15:50 | ✓ |
| 9 | 15:55-16:35 | 15:55-16:35 | ✓ |
| 10 | 16:40-17:20 | 16:40-17:20 | ✓ |
| 11 | 18:30-19:10 | 18:30-19:10 | ✓ |
| 12 | 19:15-19:55 | 19:15-19:55 | ✓ |
| 13 | 20:05-20:45 | 20:05-20:45 | ✓ |
| 14 | 20:50-21:30 | 20:50-21:30 | ✓ |

- 超过 14 节时按 H3 补齐（因 `BUILTIN_SLOT_TIMES` 为 12 节，第 15 节起从上一节下课时刻 `21:30` 按课间 5 分钟、每节 45 分钟顺推：第 15 节 `21:35-22:20`、第 16 节 `22:25-23:10`）；第 17 节 `23:15-24:00` 越过 `23:59` 截停并提醒（`period-h3` 用例覆盖）。
- `NO_MERGE_AFTER = {}`（第 38 行），相邻与重叠节次直接合并。

## 8. 上游删改清单及理由

| # | 上游做法 | 本件处理 | 理由 |
|---|---|---|---|
| 1 | 无域名、登录路径或密码框拦截 | 精确匹配 `100.fosu.edu.cn`，增加 `isLoginPath` 与可见密码框/表单（含可见同源框架）拦截 | 防止在无关子域或登录页误触发 |
| 2 | 仅读主文档；`option[selected]` 回落 `select.value`；`divContent.includes('&nbsp;')` 直接弃块 | 递归可见同源框架；`readSelectOption` 仅查 `defaultSelected`/`hasAttribute('selected')`；保留含 `&nbsp;` 的课程内容并剔除纯空白 | 兼容嵌套框架、避免无 `selected` 属性时吞掉首项标记、防止误丢含 `&nbsp;` 单元格 |
| 3 | `parseSectionFromText` 仅认 `[01-02]节`；`dashCount >= 10`；`pendingCourse` 悬空静默丢课 | 支持 `[01-02]节`、`[01-02-03]节`、`[01-02节]` 与 `第[一-七1-7]大节`；`/-{5,}/` 分段；悬空 `pendingCourse` 记入提醒；占位词转 `null` | 覆盖全部强智写法与多节次实验课，防止静默丢课或占位词当真名 |
| 4 | 周次只拆 `,`/`-` 且无单双判断；总周数写死 `19`；`showAlert`/`showToast`/`save*` | 完整逐段与整串末尾单双解析（防 `3-204`/`1-101` 误吞、超 30 周丢弃）；总周数默认 20、更晚抬高至最多 30；删除拾光调用 | 遵守空课两段式契约与全库 20 周口径，防止单双周串段及数字教室误吞 |
| 5 | 使用 `const`/`let`/箭头函数/模板串/`Map`/`Array.from`/`padStart` | 全部严格 ES5 重写，零控制字节 | 满足 Rhino 1.8.0 与旧设备 WebView 运行要求 |

## 9. 自检、冒烟与变异测试记录

- **自检（`check.js`）**：9 对手推期望 fixtures 全部 `MATCH`，`RESULT: PASS`：
  1. `basic`：`第X大节`、教室内 `[01-02]节`/`[01-02-03]节` 剥离、周次内 `[03-04节]`、14 节默认节次时间（`08:00-21:30`）、第 1 学期 9 月第二个周一 `2026-09-14`。
  2. `pending-and-hidden-kb`：`pendingCourse` 同名衔接继承教师、换课与末尾悬空记入提醒、无 `title` `<font>` 与 `第七大节`。
  3. `weeks-forms`：整串末尾 `1-9,11-16(单周)` / `2-8,10-14周(双)`、裸前置 `单1-8周(双) 9-16周`、括号前置与后置混写、全角逗号、`(单)第1-8周,9-16周`、`1~8周(共8周),10~16周`、`第3周` 与数字教室 `3-204`/`1-101` 防吞并。
  4. `period-h3`：14 节后第 15–16 节顺推 `21:35-23:10`，第 17 节越过 `23:59` 截停并提醒。
  5. `placeholders-messy`：`待定`/`<待定>`/`未知教师`/`暂无教室`/`未指定地点` 等先清洗再回落备用字段并转 `null`，四类脏块计数点名、`(1)`/`(实验)`/超 30 周丢弃、`[01-02节,05-06节]` 拆条、孤立单/单双歧义与备注。
  6. `spring-and-merge`：`2025-2026-2` 锚定 3 月第二个周一 `2026-03-09`、第 22 周抬高总周数至 `22`、同课不同教师不合并、同师相邻（1-2 + 3-4）与重叠（5-6 + 6-7）合并、同格重复去重与周次并集。
  7. `long-warnings`：缺师/缺地点/跳过/悬空长课名、长备注与长歧义周次段全部截到 20 字，每条提醒 ≤200 字。
  8. `overflow`：真实触发 21 条不同提醒，前 19 条正常展示，第 20 条替换为「另有 2 条提醒未列出」。
  9. `no-term-now`：缺 `#xnxq01id` 按提取日 `2026-10-14` 推算学期名与所在周周一 `2026-10-12`。
- **浏览器冒烟（`D:/NullClass/.test/port-batch42/fosu/smoke.py`，`NC_PW_CHANNEL=msedge`）**：**15/15 OK**（`main-tbody`、`main-no-tbody`、`iframe-mixed-kb`、`iframe-hidden-kb`、`frameset-kb`、`no-selected-first`、`hidden-iframe-pwd`、`login-path`、`authserver-path`、`visible-pwd`、`frame-visible-pwd`、`other-fosu-host`、`external-host`、`no-table`、`empty-table`），全部零网络请求且无 `kbcontent1` / 隐藏备注 / 假隐私数据泄漏。
- **变异测试（在 `%TEMP%/fosu-port42/` 临时副本执行，已清理 `TEMP_EXISTS=False`）**：
  - `M1`（`parse.js` 禁用 `ROOM_SECTION_TAG` 剥离）→ `basic` / `pending-and-hidden-kb` / `period-h3` DIFF，FAIL（exit 1）；
  - `M2`（`parse.js` 禁用 `pendingCourse` 暂存）→ `pending-and-hidden-kb` / `long-warnings` / `overflow` DIFF，FAIL（exit 1）；
  - `M3`（`parse.js` 禁用整串末尾单双 `trailingAll`）→ `weeks-forms` DIFF，FAIL（exit 1）；
  - `M4`（`parse.js` `finalWarnings` 溢出计数少算 1）→ `overflow` DIFF，FAIL（exit 1）；
  - `M5`（`extract.js` `partsOf` 放行 `kbcontent1`）→ `smoke.py main-tbody` 捕获 `KBCONTENT1-IGNORED` 泄漏 FAIL（0/1 OK）；
  - `M6`（`extract.js` `readSelectOption` 第二循环改查 `el.selected`）→ `smoke.py no-selected-first` 吞掉 `source: 'first'` 提醒 FAIL（0/1 OK）。

## 10. 已知风险与未验证项

1. **无真机教务账号验证**：`table#kbtable`、`div.kbcontent` / `div.kbcontent1` 结构、`[01-02]节` 写法、`pendingCourse` 实页表现与 `#xnxq01id` 下拉框均依据上游 `fosu_01.js` 推演，未在真实 `100.fosu.edu.cn` 校园网页面实测。
2. **固定 14 节时间与推算开学日**：因课表无每节起止时刻与教学周历，节次时间固定按上游 14 节表、开学日按 9 月/3 月第 2 个周一（无学期按提取日周一）推算、总周数默认 20 周，学校若有调整需学生在「学期管理」内核对修改。
3. **行号校准**：`extract.js`（524 行：`JW_HOST` 27、`isAttrHidden` 71、`isStyleHidden` 76、`hiddenChain` 85、`isVisibleLive` 97、`isContainerVisible` 114、`isLoginPath` 131、`hasPasswordInput` 136、`pageLooksLikeLogin` 154、`safeHtmlOf` 213、`partsOf` 243、`labelOf` 260、`collectTableRows` 317、`remarksOf` 380、`readSelectOption` 407、`readTerm` 444、`findInFrames` 461、主入口守卫 497–504）；`parse.js`（1323 行：`PRESET_SLOT_TIMES` 25、`BUILTIN_SLOT_TIMES` 32、`NO_MERGE_AFTER` 38、`DASHES` 50、`ROOM_SECTION_TAG` 55、`PLACEHOLDERS` 61、`finalWarnings` 127、`roomOf` 267、`roomPeriodRangesOf` 278、`weeksIn` 422、`secondWeekMonday` 643、`anchorFromTermCode` 651、`rowSectionsOf` 738、`candidatesOfPart` 794、`flushPending` 798、`registerCandidate` 952、`mergeAdjacent` 1029、`presetPeriodSlots` 1134）。

## 11. 签名

0x7E7-2023（批次四十二移植，2026-12-02）
