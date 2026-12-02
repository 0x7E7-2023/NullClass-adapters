# 重庆交通大学（cqjtu）移植审计

## 1. 出处（provenance）

- 上游文件：`resources/CQJTU/cqjtu.js`（410 行，最后一次修改提交 `1fe584c`，2026-08-23）；同目录 `adapters.yaml`：
  条目 `CQJTU`「重庆交通大学教务」，`maintainer` = `烛谛`，`import_url` = `https://jwgln.cqjtu.edu.cn/jsxsd/sso.jsp`（原样作为 `loginUrl`）。
- 上游快照 `30a1a15`（2026-12-01），只读引用，未在快照目录内作任何修改或执行程序。
- 平台：强智科技「综合教务管理系统」学生端（`/jsxsd/`），教务主机 `jwgln.cqjtu.edu.cn`，`scheduleUrlHint` 为 `https://jwgln.cqjtu.edu.cn/jsxsd/xskb/xskb_list.do`。
- 上游署名：`烛谛`（MIT，文件头与 `manifest.json` 的 `author` 保留）。

## 2. 模板选择与与模板差异

**模板：`ylnu`**（伊犁师范大学，批次三十九）与 **`fspt`**（佛山职业技术学院，批次三十八），同为强智 `/jsxsd/` 平台。两套模板已具备强智网格还原、周次分段单双解析、占位词清洗、`shortName` 截短、满 20 条溢出汇总与 `hiddenChain` 隐藏过滤，在此基础上按本校 `cqjtu.js` 与任务卡调整为纯 DOM 提取与公式推算节次时间：

| # | 层 | 上游 `cqjtu.js` | 模板 `ylnu` / `fspt` | 本件 `cqjtu` |
|---|---|---|---|---|
| 1 | 取数方式 | 纯 DOM 读 `#timetable`（不发网络请求） | 屏幕上无课表时 `fetch` `xskb_list.do` 与 `jxzl_query` | **纯 DOM 提取，零网络请求**：仅读当前页及可见同源 `iframe`/`frame` 里的 `#timetable` 与 `#xnxq01id` |
| 2 | 登录与隐私守卫 | `checkLogin` 读取 `.userInfo span:last-child`（`getUserName()`） | 主机 + 登录路径 + 可见密码框零请求拦截 | **彻底删除** `.userInfo` 与 `getUserName()`；改为协议（`http:`/`https:`）+ 主机（`jwgln.cqjtu.edu.cn`）+ `pathname` 登录路径（`/sso.jsp` `/login` `/LoginToXk` `/authserver`，不扫 query）+ 可见密码框/登录表单（含可见同源 frame）零请求报错 |
| 3 | 表格结构 | 分开写 `parseSchedule`（`tbody`）与 `parseRowsDirectly`（无 `tbody`） | `table.rows` | `collectTableRows`（第 272 行）统一收集 `tbody`/`thead`/`tfoot > tr` 与直接 `table > tr`，跳过隐藏 `tbody` 且不误扫嵌套表 |
| 4 | `div.kbcontent` 隐藏过滤 | 过滤 `style` 含 `display:none` 的 `div.kbcontent` | 仅查 `div.kbcontent` 父级祖先，不查自身 `display:none` | `partsOf`（第 196 行）优先取无 `display:none` 的非空 `div.kbcontent`；若该格全部 `div.kbcontent` 均带 `display:none` 则回落读取；`td` 祖先链与内部子节点严格过滤隐藏节点 |
| 5 | 课名与白名单 | `<font onmouseover="kbtc(this)">` | 裸文本优先 / 无 `title` `<font>` | `safeHtmlOf`（第 162 行）将 `kbtc` `<font>` 标为 `data-kbtc="1"`；`nameOf`（第 222 行）按 `kbtc` `<font>` > 无 `title` `<font>` > 裸文本 > `title="课程"` 顺序取课名 |
| 6 | 节次时间 | `th` 提取 `(1,2小节)` 与 `HH:mm-HH:mm`，按 `calculateTimeSlots` 公式均分 | 写死内置作息表 + H3 顺推 | `derivePeriodTimes`（第 755 行）按上游公式从 `th` 推导并逐条校验（`00:00-23:59`、`start < end`、`prevEnd <= curStart`、从第 1 节连续不重叠）；失败或缺失时省略 `periodTimes` 并提醒；超出推导长度按 H3 补齐（越 `23:59` 截停并提醒） |
| 7 | 学期与开学日 | `#xnxq01id` 值推 `year-09-08` / `(year+1)-03-02`；默认 18 周 | 周历 `jxzl_query` 对齐周一；无周历按 `now` 与 20 周 | `anchorFromTermCode`（第 621 行）按 `termType==='1'` 锚定 `year-09-08` 否则 `(year+1)-03-02` 并对齐周一，无学期值按 `now` 对齐周一（均必出提醒）；缺学期名按 `now` 推算；总周数默认 20，课表更晚抬高至最多 30 并提醒 |
| 8 | 分隔线与合并 | `</font>---------------------<br>`；不合并相邻节 | `/-{5,}/`（`ylnu`）；`NO_MERGE_AFTER = {}` | `/-{5,}/`；`NO_MERGE_AFTER = {}` 相邻/重叠节次合并，分组键带教师，不同教师不合并 |

## 3. 请求清单（与代码一致）

本件为**纯 DOM 提取适配器**，与上游 `cqjtu.js` 一致，**`extract.js` 与 `parse.js` 均不发起任何网络请求**（无 `fetch`、`XMLHttpRequest`、`sendBeacon`、`WebSocket`、`new Image`）。

- 入口命中非 `jwgln.cqjtu.edu.cn` 主机、非 `http:`/`https:` 协议、登录路径（`/sso.jsp`、`/login`、`/LoginToXk`、`/authserver`）或当前页/可见同源 frame 含可见密码框/可见登录表单时，立即零请求抛错。
- 不请求成绩、学籍、缴费、个人信息、选课、评教或教学周历等任何接口。

## 4. 读了什么、交出去什么（逐字段白名单）

**读：** `window.location.protocol` / `hostname` / `pathname` / `hash`（仅判断主机与登录路由，不扫 query）；可见 `input[type=password]` 与登录表单是否存在（不读取任何输入值）；`document` 及可见同源 `iframe`/`frame` 内的 `table#timetable`（表头星期、`th` 的 `(1,2小节)` 与 `HH:mm-HH:mm`、`td` 的 `div.kbcontent` 及备注行）；`select#xnxq01id`（或 `id`/`name` 含 `xnxq`）选中项；`select#zc` 选中值（仅判断是否按单周筛选）。
**不读：** `.userInfo`（学生姓名/学号）、`document.cookie`、`localStorage`、`sessionStorage`、学号、身份证号、手机号、悬浮详情 `.item-box`、隐藏元素或非白名单 `<font title="...">`。

**`extract.js` 交出去的 JSON 字段白名单：**

| 字段 | 内容 | 过滤掉的 |
|---|---|---|
| `now` | 本地日期 `yyyy-mm-dd`（`todayIso`，不用 `toISOString`） | — |
| `term.code` / `term.name` | `#xnxq01id` 选中项代码与名称（截 40 字） | 其它未选中选项 |
| `filtered` | 布尔：`#zc` 是否选定了具体周次 | — |
| `cols` | 课表总网格列数 | — |
| `remarks` | 课表备注行可见前 60 字 | 隐藏文字、课程格内文字 |
| `rows[][].col` / `span` / `th` / `text` / `parts` | `text` 仅在无 `parts` 时保留星期标签、`(1,2小节)`/`1-2节` 与 `HH:mm-HH:mm`；`parts` 仅保留顶层可见文本（含 `-----`）、`<br/>`、`kbtc` `<font data-kbtc="1">`、无 `title` `<font>` 及标题含 `周次/节次/教师/老师/教室/地点/课程` 的 `<font>` 可见文本 | `.userInfo`、`.item-box`、`span`/`div`/`input`/`script`/`style`、隐藏祖先与隐藏子节点、标题不在白名单内的 `<font>` |

## 5. allowHosts

`[]`（空数组）。所有提取操作仅在当前已打开的 `jwgln.cqjtu.edu.cn` 页面及其同源可见框架的 DOM 内完成，不发起任何跨域或同源网络请求。

## 6. 手册 §5 安全八条

| # | 检查项 | 结论 | 依据 |
|---|---|---|---|
| 1 | 不碰凭据 | 通过 | 彻底删除 `.userInfo` 与 `getUserName()`；不读取密码框 `.value`、cookie、`localStorage`、`sessionStorage`。`hasPasswordInput`（第 465 行）仅判断当前页及可见同源 frame 是否为登录页。`check.js` 对 `password` 字样给出常规提示，确认仅用于拦截登录页。 |
| 2 | 不外发 | 通过 | 无 `fetch`、`XMLHttpRequest`、`sendBeacon`、`WebSocket`、`new Image`，零网络请求。 |
| 3 | 请求域可控 | 通过 | `allowHosts` 为 `[]`，无通配；`extract.js` 入口（第 513–520 行）强校验协议与 `hostname === 'jwgln.cqjtu.edu.cn'`。 |
| 4 | 只读课表 | 通过 | 仅读取 `#timetable` 网格、`#xnxq01id` 与 `#zc` 状态，不碰成绩、学籍、选课、评教等任何其它页面数据。 |
| 5 | 不埋点 | 通过 | 无统计、上报或遥测逻辑。 |
| 6 | 不 eval 远程代码 | 通过 | 无 `eval` 与 `new Function`，`check.js` ES5 与词法检查通过。 |
| 7 | 不写页面 | 通过 | `safeHtmlOf` 仅遍历读取节点生成输出字符串，不修改页面 DOM，不使用 `innerHTML=`、`appendChild`、`submit`。 |
| 8 | 不依赖秘密 | 通过 | 无硬编码密钥、令牌或学号；学期代码均来自页面下拉框或按本地日期推算。 |

## 7. 节次时间公式与 H3 顺推

- 公式（与上游 `cqjtu.js` 第 60–77 行一致）：对每行 `th` 提取 `(1,2小节)` 节号列表（长度 `n`）与 `HH:mm-HH:mm`（起止分钟 `startTotal`、`endTotal`），计算 `totalMin = endTotal - startTotal`、`z = Math.floor(Math.floor(totalMin / n) / 5) * 5`、`interval = n > 1 ? Math.floor((totalMin - z * n) / (n - 1)) : 0`，第 `idx` 节为 `[startTotal + idx * (z + interval), startTotal + idx * (z + interval) + z]`。
- 校验：`derivePeriodTimes`（第 755 行）要求至少 1 节、无非法时段、从第 1 节起连续不缺号、每节 `00:00 <= start < end <= 23:59`、相邻 `prevEnd <= curStart`。任一不满足则省略 `periodTimes`（由应用补默认节次表）并出提醒（`period-missing` 用例覆盖）。
- H3 补齐：当课程超出推导节次长度时，先检查空课内置 12 节表（`BUILTIN_SLOT_TIMES`，第 26 行）同号节次是否 `builtinStart >= prevEnd`，能接上则复用（`period-h3` 第 9–10 节）；接不上则按课间 5 分钟、每节 45 分钟顺推（`period-h3` 第 11–12 节），越过 `23:59` 立即停止并出提醒（`period-cutoff` 第 12 节）。

## 8. 上游删改清单及理由

| # | 上游做法 | 本件处理 | 理由 |
|---|---|---|---|
| 1 | `checkLogin` 读取 `.userInfo span:last-child` 与 `getUserName()` | 彻底删除；改为主机、登录路径（不扫 query）与可见登录控件/同源 frame 守卫 | 严禁读取学生姓名等个人隐私；支持无 `.userInfo` 时的合法页并拦停登录页 |
| 2 | 拆两份重复逻辑 `parseSchedule` / `parseRowsDirectly`；仅找 1 层 `window.frames` | 递归遍历多层可见同源 `iframe`/`frame`；`collectTableRows` 统一处理 `tbody > tr` 与 `table > tr` | 消除重复代码，兼容多层强智框架页与无 `tbody` 结构 |
| 3 | `getSemesterConfig` 写死 `semesterTotalWeeks: 18`；`save*`/`showToast`/`notifyTaskCompletion` | 全部删除拾光调用；总周数遵循全库口径默认 20（课表更晚抬高至最多 30）；`firstDay` 对齐到周一并必出提醒 | 空课由宿主保存与弹窗提醒；全库统一 20 周兜底且保证周一对齐可核对 |
| 4 | 周次只认 `^...`、无单双分段；缺 `[title="周次(节次)"]` 或无时间槽行为不稳定 | 逐段判单双（含裸前置与括号粘合）、防 `1-101` 教室吞并、占位词交 `null`、按教师分组、`NO_MERGE_AFTER = {}` | 防止单双误归属、保留缺师课程、防止不同教师课被误合并 |
| 5 | 使用 ES6+ 语法（`const`/`let`/箭头函数/模板串/`Array.from`） | 全部 ES5 重写 | 满足宿主 Rhino 1.8.0 与旧设备 WebView 运行要求 |

## 9. 自检、冒烟与变异测试记录

- **自检（`check.js`）**：10 对手推期望 fixtures 全部 `MATCH`，`RESULT: PASS`：
  1. `basic`：`tbody` 结构、`kbtc` `<font>`、`th` 公式推算 10 节作息（`08:20-20:40`）、相邻合并（1-6 与 5-8）与第 1 学期 `09-08` 周一锚点 `2026-09-07`。
  2. `no-tbody-and-hidden-kb`：无 `tbody` 与全隐藏 `div.kbcontent` 回落、`-----` 多课拆分、单节 `[04节]`、无括号回落行默认节次、缺教师交 `null`。
  3. `weeks-forms`：`1-16(周)`、`1,3,5(周)`、整串末尾单双 `1-9,11-16(单周)` / `2-8,10-14(双周)`、裸前置 `单1-8周(双) 9-16周`、后置/嵌套/全角逗号/带「第」单双、`(单)1-8周,9-16周`、`1-8周(共8周),9-16周`、`1~8,10~16`、`第3周` 与裸文本教室 `1-101` 防吞并。
  4. `period-missing`：`th` 无起止时刻时省略 `periodTimes` 并出提醒。
  5. `period-h3`：推导 8 节（17:40 下课），第 9–10 节衔接内置表（`19:00-20:40`），第 11–12 节顺推（`20:45-21:30` / `21:35-22:20`）。
  6. `period-cutoff`：推导 10 节（22:40 下课），第 11 节顺推 `22:45-23:30`，第 12 节越 `23:59` 截停；缺学期代码时按 `now` 推算学期名与周一开学日。
  7. `placeholders-messy`：11 种占位词交 `null`、4 类脏块计数点名、`[01-02节,05-06节]` 拆条、`(1)`/`(实验)`/超 30 周丢弃、课表备注提醒。
  8. `long-warnings`：缺师/缺地点长课名、未认出长课名、长备注、长歧义周次段全部截到 20 字，每条提醒 ≤200 字。
  9. `overflow`：真实触发 21 条不同提醒，前 19 条正常展示，第 20 条替换为「另有 2 条提醒未列出」。
  10. `dedupe-and-spring`：同课不同师拆分、同格重复去重、重叠 `1-4`+`4-6` 合并 `1-6`、单节 `7`+`8-9` 合并 `7-9`、`2025-2026-2` 锚定 `2026-03-02` 周一、第 22 周抬高总周数至 22。
- **浏览器冒烟（`D:/NullClass/.test/port-batch41/cqjtu/smoke.py`，`NC_PW_CHANNEL=msedge`）**：**13/13 OK**（`main-tbody`、`main-no-tbody`、`iframe-mixed-kb`、`iframe-hidden-kb`、`no-term`、`sso-login`、`login-path`、`visible-pwd`、`iframe-visible-pwd`、`hidden-iframe-pwd`、`external`、`no-timetable`、`empty-timetable`），含隐藏备注格 `HIDDEN-REMARK-SECRET` 不泄漏检查，全部零网络请求且零假隐私数据泄漏。
- **变异测试（在 `%TEMP%/cqjtu-port41/` 临时副本执行，已清理 `TEMP_EXISTS=False`）**：
  - `M1`（`parse.js` 改 `NO_MERGE_AFTER = { 4: true, 8: true }`）→ `basic` DIFF，FAIL（exit 1）；
  - `M2`（`parse.js` `derivePeriodTimes` 将 `interval` 置 0）→ 6 对 fixtures DIFF，FAIL（exit 1）；
  - `M3`（`parse.js` `finalWarnings` 溢出计数少算第 20 条）→ `overflow` DIFF，FAIL（exit 1）；
  - `M4`（`parse.js` `PLACEHOLDERS` 删去 `'未指定'`）→ `placeholders-messy` DIFF，FAIL（exit 1）；
  - `M5`（`extract.js` `partsOf` 删去 `display:none` `div.kbcontent` 回落逻辑）→ `smoke.py` `main-no-tbody`、`iframe-hidden-kb` 均报空课表 FAIL（0/2 OK）；
  - `M6`（`parse.js` `weeksIn` 禁用末尾整串单双 `trailingAll` 规则）→ `weeks-forms` DIFF（`1-9,11-16(单周)` 与 `2-8,10-14(双周)` 前段退化为 `ALL`），FAIL（exit 1）；
  - `M7`（`extract.js` `remarksOf` 删去下一格 `hiddenChain`/`hasCourseDetail` 校验）→ `smoke.py main-tbody` 捕获 `HIDDEN-REMARK-SECRET` 泄漏 FAIL（0/1 OK）。

## 10. 已知风险与未验证项

1. **无真机教务账号验证**：`table#timetable`、`th` 的 `(1,2小节) HH:mm-HH:mm` 写法、`div.kbcontent` 结构与 `#xnxq01id` 下拉框均依据上游 `cqjtu.js` 推演，未在真实 `jwgln.cqjtu.edu.cn` 页面实测。
2. **均分公式误差与锚点日期**：每大节时长由公式均分推算、开学日按 `09-08`/`03-02` 锚点推算且总周数默认 20，若学校调整作息或校历，学生需在「学期管理」内核对修改。
3. **行号校准**：`extract.js`（541 行：`JW_HOST` 30、`isHidden` 73、`hiddenChain` 79、`isVisibleLive` 91、`safeHtmlOf` 162、`partsOf` 196、`labelOf` 211、`collectTableRows` 272、`readTerm` 357、`remarksOf` 404、`findInFrames` 426、`isLoginPath` 460、`hasPasswordInput` 465、`pageLooksLikeLogin` 483、`onLoginPage` 503、主入口守卫 513–520）；`parse.js`（1320 行：`BUILTIN_SLOT_TIMES` 26、`NO_MERGE_AFTER` 33、`DASHES` 45、`PLACEHOLDERS` 47、`finalWarnings` 114、`nameOf` 222、`weeksIn` 401、`inferTermFromDate` 617、`anchorFromTermCode` 627、`derivePeriodTimes` 761、`candidatesOfBlock` 848、`registerCandidate` 964、`mergeAdjacent` 1037）。

## 11. 签名

0x7E7-2023（批次四十一移植，2026-12-02）
