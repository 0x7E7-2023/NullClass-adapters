# 伊犁师范大学（ylnu）移植审计

## 1. 出处（provenance）

- 上游文件：`resources/YLNU/ylnu_01.js`（317 行，最后一次修改提交 `eccf4e5`，2026-12-01）；同目录 `adapters.yaml`：
  条目 `YLNU_01`「伊犁师范大学强智教务」，`maintainer` = `RunRunxka`，`import_url` = `https://authserver.ylnu.edu.cn/authserver/login?service=https%3A%2F%2Fjwgl.ylnu.edu.cn%2Fjsxsd%2F`（原样作为 `loginUrl`）。
- 上游快照 `30a1a15`（2026-12-01），只读引用，未在快照目录内作任何修改或执行程序。
- 平台：强智科技「综合教务管理系统」学生端（`/jsxsd/`），教务主机 `jwgl.ylnu.edu.cn`，统一认证主机 `authserver.ylnu.edu.cn`。
- 上游署名：`RunRunxka`（MIT，文件头与 `manifest.json` 的 `author` 保留）。

## 2. 模板选择与不同构之处

**模板：`fspt`**（佛山职业技术学院，批次三十八复审通过）与 **`wit`**（武汉工程大学，批次三十七复审通过），同为强智 `/jsxsd/` 平台。`fspt` 已具备双层 `kbcontent1` / `kbcontent` 隐藏祖先防误杀（不查 `div.kbcontent` 自身 `display:none`）、占位词清洗、重叠吸收与 `shortName` 截短，因此以 `fspt` 为主骨架并按本校 `ylnu_01.js` 调整细节。

不同构之处（上游 `ylnu_01.js` vs 模板 `fspt` / 本件）：

| # | 层 | 上游 `ylnu_01.js` | 模板 `fspt` | 本件 `ylnu` |
|---|---|---|---|---|
| 1 | 课表容器 | `table#timetable` | `#kbtable` 优先 | 优先 `table#timetable`，再兜底 `.kbcontent` 所在表与 `#kbtable` |
| 2 | 学期来源 | `GET jxzl_query` 读 `#xnxq01id` 并弹窗单选 | 读课表页 `#xnxq01id` 选中项（无时 `GET xskb_list.do`） | 当前页为 `xskb_list.do` 且有 `#xnxq01id` 时优先读之；否则 `GET jxzl_query` 读 `#xnxq01id`（兜底首项），`GET xskb_list.do` 作二级兜底；不弹窗 |
| 3 | 周历复用 | 另发 `POST jxzl_query` | 只发 `POST jxzl_query` | 若刚 `GET jxzl_query` 时选中学期一致且 `#kbtable` ≥3 行直接复用，否则 `POST jxzl_query` |
| 4 | 缺教师处理 | 缺少 `[title="教师"]` 直接跳过丢课 | 照常导入（`teacher: null`）并汇总提醒 | **修正上游 bug**：优先取含「周次(节次)」或「教师」的 `div.kbcontent`，绝不因缺教师丢课 |
| 5 | 课名 `<font>` | 未带 `title` 的 `<font>` | 裸文本优先，单段 `plainFont` 兜底 | 无 `title` 的可见 `<font>` 就地保留为 `<font>…</font>`，避免多段 `-----` 丢失后续课名 |
| 6 | 分隔线 | `/-{5,}/` | `/-{18,}/` | `/-{5,}/`（按上游与任务卡） |
| 7 | 作息与合并 | 10:00 起 10 节新疆作息；无饭点合并阻断 | 08:40 起 12 节；第 4/8 节后不并 | 照抄上游 10 节新疆作息；`NO_MERGE_AFTER = {}` 无饭点阻断；第 11 节按 H3 顺推 `22:45-23:30`，第 12 节起越过 `23:59` 停止 |
| 8 | 主机与登录拦截 | 无主机或登录页检查 | 同源放行，仅查 `/login` 与密码框 | 严格检查主机须为 `jwgl.ylnu.edu.cn`、路径不含 `/authserver` `/login` `/LoginToXk` 且无可见密码框，命中零请求报错；请求设 `redirect: 'manual'` 拦重定向 |

## 3. 请求清单（与代码一致）

所有请求均在确认当前页面主机为 `jwgl.ylnu.edu.cn` 且非登录页后发出，使用同源地址与 8 秒单请求超时（`AbortController`），并设 `redirect: 'manual'` 拦截跨站或同站登录跳转。

| # | 方法 + 路径 | 请求体 | 用途 | 失败 / 重定向 / 不匹配时 |
|---|---|---|---|---|
| R1 | `GET /jsxsd/jxzl/jxzl_query` | 无 | 当前页不是 `xskb_list.do` 或缺少 `#xnxq01id` 时读取 `#xnxq01id` 选中项（兜底首项）；若选中学期一致且 `#kbtable` ≥3 行则直接复用周历（`fetchTermAndMaybeCalendar`，第 597 行） | 401/403、`opaqueredirect`、响应含登录表单或跳往 `authserver` → 报「登录状态已失效」；其它失败或无 `#xnxq01id` → 进 R2 |
| R2 | `GET /jsxsd/xskb/xskb_list.do` | 无 | R1 未拿到学期代码时的二级兜底读 `#xnxq01id`（`fetchTermAndMaybeCalendar`，第 611 行） | 同上登录失效判断；仍拿不到学期 → 报「没找到学年学期选项」 |
| R3 | `POST /jsxsd/xskb/xskb_list.do` | `jx0404id=&cj0701id=&zc=&demo=&xnxq01id=<学期>` | 取整学期理论课表（`fetchSchedule`，第 622 行）；当前页已在 `xskb_list.do` 且未筛选周次、屏幕上已有课程明细时跳过 | 401/403、`opaqueredirect`、跳往 `authserver` 或返回登录表单 → 立即报「登录状态已失效」（不退回）；返回学期不符 → 报「不是所选学期」；其它失败或空表 → 进 R4 |
| R4 | `GET /jsxsd/xskb/xskb_list.do?xnxq01id=<学期>` | 无 | R3 失败或空表时的退路（`fetchSchedule`，第 643 行） | 同 R3 判错；仍无课程 → 优先抛出 R3 错误，否则报「教务返回的课表是空的」 |
| R5 | `POST /jsxsd/jxzl/jxzl_query` | `xnxq01id=<学期>` | R1 未能直接复用周历时获取教学周历（`fetchCalendar`，第 585 行） | 任何错误、登录重定向、学期不符或 `#kbtable` <3 行 → 返回空网格，由 `parse.js` 按本地日期推算并提醒（不阻断导入） |

- 不请求成绩、学籍、缴费、个人信息、选课、评教等任何无关页面。

## 4. 读了什么、交出去什么（逐字段白名单）

**读：** `select#xnxq01id`（或 `name` 含 `xnxq`）选中项；`select#zc` 选中值（仅判断是否按单周筛选）；`table#timetable`（兜底 `.kbcontent` 所在表或 `#kbtable`）的行与单元格及表头/备注行；`div.kbcontent`（仅查父级祖先及内部子节点隐藏，绝不查自身 `display:none`）；周历 `#kbtable`（跳过第 0 行表头日期与末尾「周历编制」页脚行）；登录检测仅检查可见 `input[type=password]` 与登录表单是否存在，不读取任何密码值。
**不读：** `document.cookie`、`localStorage`、`sessionStorage`、学号、姓名、身份证号、手机号、悬浮详情 `.item-box`、隐藏元素或非白名单 `<font title="...">`。

**`extract.js` 交出去的 JSON 字段白名单：**

| 字段 | 内容 | 过滤掉的 |
|---|---|---|
| `now` | 本地日期 `yyyy-mm-dd`（`todayIso`，不用 `toISOString`） | — |
| `term.code` / `term.name` | 选中项代码与名称（截 40 字） | 其它未选中选项 |
| `screenTermMissing` | 布尔：屏幕课表缺少学期下拉框 | — |
| `cols` | 课表总网格列数 | — |
| `remarks` | 课表备注行可见前 60 字 | 隐藏文字、课程格内文字 |
| `calendar.found` / `calendar.rows` | 每格仅 `col`、`text`（周号/星期/日期）及第 1 行之后的日期 `title`（不含第 0 行残留日期与「周历编制」页脚） | 其它备注、隐藏节点 |
| `rows[][].col` / `span` / `th` / `text` / `parts` | `text` 仅在无 `parts` 时保留星期/节次/周号标签；`parts` 仅保留顶层可见文本、`<br/>`、无 `title` 的 `<font>` 及标题含 `周次/节次/教师/老师/教室/地点/课程` 的 `<font>` 可见文本 | `.item-box`、`span`/`div`/`input`/`script`/`style`、隐藏祖先与隐藏子节点、标题不在白名单内的 `<font>` |

## 5. allowHosts

`["jwgl.ylnu.edu.cn"]`（无通配符 `*.`）。`loginUrl` 指向统一身份认证 `authserver.ylnu.edu.cn`，登录后跳转至 `jwgl.ylnu.edu.cn` 提取课表；所有 `extract.js` 网络请求均为当前页同源，且仅允许在 `jwgl.ylnu.edu.cn` 执行。

## 6. 手册 §5 安全八条

| # | 检查项 | 结论 | 依据 |
|---|---|---|---|
| 1 | 不碰凭据 | 通过 | 不读取密码输入框 `.value`，不读 cookie、`localStorage`、`sessionStorage`。`hasPasswordInput`（第 474 行）仅用于判断当前页/响应是否为登录页。`check.js` 对 `password` 字样给出常规提示，确认仅用于拦截登录页。 |
| 2 | 不外发 | 通过 | 仅 `requestText`（第 535 行）一处 `fetch`，仅在 `host === 'jwgl.ylnu.edu.cn'` 时发同源请求；无 `XMLHttpRequest`、`sendBeacon`、`WebSocket`、`new Image`。 |
| 3 | 请求域可控 | 通过 | `allowHosts` 仅含 `["jwgl.ylnu.edu.cn"]`，无通配；`extract.js` 入口第 669 行强校验 `hostname`。 |
| 4 | 只读课表 | 通过 | 仅请求 `/jsxsd/jxzl/jxzl_query` 与 `/jsxsd/xskb/xskb_list.do`；请求体参数除 `xnxq01id` 外全部为空串。 |
| 5 | 不埋点 | 通过 | 无统计、上报或遥测逻辑。 |
| 6 | 不 eval 远程代码 | 通过 | 无 `eval` 与 `new Function`，`check.js` 词法检查通过。 |
| 7 | 不写页面 | 通过 | `safeHtmlOf` 只遍历读取文本与白名单标签，不修改页面 DOM，不使用 `innerHTML=`、`appendChild`、`submit`。 |
| 8 | 不依赖秘密 | 通过 | 无硬编码密钥、令牌或学号；学期代码均来自教务下拉框。 |

## 7. 节次时间与 H3 顺推（逐节对照上游 `ylnu_01.js`）

| 节 | 上游 `ylnu_01.js` | `parse.js` | 一致 |
|---|---|---|---|
| 1 | 10:00–10:45 | 10:00-10:45 | ✓ |
| 2 | 10:55–11:40 | 10:55-11:40 | ✓ |
| 3 | 12:20–13:05 | 12:20-13:05 | ✓ |
| 4 | 13:15–14:00 | 13:15-14:00 | ✓ |
| 5 | 16:00–16:45 | 16:00-16:45 | ✓ |
| 6 | 16:55–17:40 | 16:55-17:40 | ✓ |
| 7 | 18:10–18:55 | 18:10-18:55 | ✓ |
| 8 | 19:05–19:50 | 19:05-19:50 | ✓ |
| 9 | 21:00–21:45 | 21:00-21:45 | ✓ |
| 10 | 21:55–22:40 | 21:55-22:40 | ✓ |

- 第 10 节于 `22:40` 下课，空课内置 12 节默认表（`BUILTIN_SLOT_TIMES`，第 38 行）第 11 节 `20:20-21:05` 早于 `22:40` 无法衔接，故第 11 节按 H3 课间 5 分钟、每节 45 分钟顺推为 `22:45-23:30`；第 12 节顺推为 `23:35-24:20` 越过 `23:59` 立即停止并出提醒（`period-overflow` 用例已覆盖）。
- `NO_MERGE_AFTER = {}`（第 45 行），与上游一致无午/晚饭合并阻断，相邻与重叠节次直接合并。

## 8. 上游删改清单及理由

| # | 上游做法 | 本件处理 | 理由 |
|---|---|---|---|
| 1 | `seg.querySelector('[title="教师"]')` 缺失即 `continue` 丢课 | 照常导入（`teacher: null`）并汇总提醒 | 防止缺教师课程被静默丢弃 |
| 2 | `showAlert`/`showToast`/`showSingleSelection`/`save*`/`notifyTaskCompletion` | 全部删除；学期取页面/周历选中项 | 空课由宿主完成界面提示与数据保存，脚本仅负责提取与解析 |
| 3 | 周次仅认 `^([\d,\-]+)\(周\)`、无单双解析、周历或课表异常抛错 | 逐段判单双，兼容全部单双/「共 N 周」/`~`/「第」/序号/备注括号，异常块计数点名跳过 | 避免单双误归属、保留正常课程并给出可核对提醒 |
| 4 | 周历取不到直接 return null / 无校历推算 | 第 1 周行空日期按周号倒推并必出提醒；无周历按提取日周一与 20 周兜底并提醒 | 保证开学日与总周数始终合法且可核对 |
| 5 | 无 `redirect`/`authserver`/主机/可见密码框检查，使用 ES6+ 语法 | 全部 ES5 重写，加主机/路径/可见密码框零请求拦截、8 秒超时与 `redirect: 'manual'` | 满足宿主 Rhino ES5 要求与安全防误发规范 |

## 9. 自检、冒烟与变异测试记录

- **自检（`check.js`）**：10 对手推期望 fixtures 全部 `MATCH`，`RESULT: PASS`：
  1. `basic`：新疆 10 节作息、`1-18(周)` 与 `1,3,5(周)`、单节 `[05节]`、无饭点阻断合并（1-4、3-6、8-10）、周历 18 周 `2026-09-07`。
  2. `relay-noteacher`：多老师 `-----` 接力切分、缺 `[title="教师"]` 不丢课（`teacher: null`）、重叠节次 1-4 与 4-6 合并为 1-6。
  3. `weeks-forms`：`1-18(周)`、`1,3,5(周)`、前置/无逗号/后置/空格/全角逗号/带「第」单双、`(单)1-8周,9-16周`、`1-8周(共8周),9-16周`、`1~8,10~16`、`第3周`。
  4. `cal-week1-empty`：第 1 周行无日期，按第 2 周 `2026-09-14` 倒推 `2026-09-07` 并提醒。
  5. `cal-none`：无周历时按提取日 `2026-09-16` 推算 `2026-09-14`、总周数 20 并各出提醒。
  6. `period-overflow`：第 11 节 H3 顺推 `22:45-23:30`，第 12 节起越过 `23:59` 停止并提醒。
  7. `placeholders-messy`：7 种占位词交 `null`、4 类脏块计数点名、`[01-02节,05-06节]` 拆条、`(1)`/`(实验)`/`1-32周` 超限丢弃、课表备注提醒。
  8. `long-names`：4 门长课名缺师/缺地点、3 门长课名丢弃、长备注、长歧义周次全部过 `shortName` 截到 20 字且每条提醒 ≤200 字。
  9. `overflow`：真实触发 21 条不同提醒，前 19 条正常展示，第 20 条替换为「另有 2 条提醒未列出」。
  10. `dedupe`：同格重复去重、同节不同周合并、`[05节]+[06-07节]` 合并 `5-7`、同名不同师拆分、`screenTermMissing` 长学期名截到 20 字。
- **浏览器冒烟（`D:/NullClass/.test/port-batch39/ylnu/smoke.py`，`NC_PW_CHANNEL=msedge`）**：**17/17 OK**。覆盖 `fetch`（含隐藏密码弹窗与 `?loginFrom=portal`）、`fetch-reuse-cal`（`GET jxzl_query` 直接复用周历）、`onscreen`、`onscreen-noterm`、`week-filtered`、`remarks`、`authserver`、`login`、`root-login`、`external`、`redirect-authserver`（302 跳转 `authserver` 拦停）、`kicked`、`post-500`、`empty`、`post-wrong-term`、`cal-500`、`cal-wrong-term`，且验证无任何假隐私数据泄漏。
- **变异测试（在 `%TEMP%/ylnu-port39/` 临时副本执行，已验证清理删除）**：
  - `M1`（`parse.js` 恢复 `NO_MERGE_AFTER = { 4: true, 8: true }`）→ `basic` DIFF，FAIL；
  - `M2`（`parse.js` `DASHES` 改为 `/-{18,}/`）→ `relay-noteacher`、`dedupe` DIFF，FAIL；
  - `M3`（`parse.js` 第 11 节忽略内置表起点直接接 `20:20-21:05`）→ `period-overflow`、`overflow` DIFF，FAIL；
  - `M4`（`parse.js` `finalWarnings` 溢出计数减 1 漏算被替换的第 20 条）→ `overflow` DIFF，FAIL；
  - `M5`（`parse.js` `PLACEHOLDERS` 删去 `'待定'`）→ `placeholders-messy` DIFF，FAIL；
  - `M6`（`extract.js` `partsOf` 对 `div.kbcontent` 自身调用 `hiddenChain`）→ 冒烟 `fetch` 报课表为空 FAIL（0/1 OK）。

## 10. 已知风险与未验证项

1. **无真机教务账号验证**：`table#timetable`、`div.kbcontent`、`#kbtable` 周历表头与「周历编制」页脚行均基于上游 `ylnu_01.js` 与强智共性推断，未在真实 `jwgl.ylnu.edu.cn` 页面实测。
2. **作息时间**：10 节新疆作息完全照抄上游写死数据，若学校调整作息，学生需在「学期管理」内手动核对。
3. **跨站 302 行为**：采用 `redirect: 'manual'` 拦截所有 3xx 跳转；若学校反向代理在 `xskb_list.do` 或 `jxzl_query` 上存在正常 302 跳转（非常见强智行为），会触发登录失效提示。
4. **行号校准**：`extract.js`（722 行：`JW_HOST` 34、`hiddenChain` 96、`isVisibleLive` 108、`safeHtmlOf` 158、`partsOf` 198、`findScheduleTable` 278、`calendarGrid` 333、`requestText` 535、`fetchTermAndMaybeCalendar` 597、`fetchSchedule` 622、主入口校验 669）；`parse.js`（1325 行：`SLOT_TIMES` 30、`BUILTIN_SLOT_TIMES` 38、`NO_MERGE_AFTER` 45、`DASHES` 58、`PLACEHOLDERS` 60、`finalWarnings` 123、`nameOf` 236、`weeksIn` 411、`candidatesOfBlock` 730、`mergeAdjacent` 919、H3 补齐 1141）。

## 11. 签名

0x7E7-2023（批次三十九移植，2026-12-02）
