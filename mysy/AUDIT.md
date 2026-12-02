# 绵阳师范学院（mysy）移植审计

## 1. 出处（provenance）

- 上游文件：`resources/MYSY/mysy.js`（353 行，提交 `65cb4b1`，2026-09-08）；同目录 `adapters.yaml`：
  条目 `MYSY`「绵阳师范学院教务系统」，`maintainer` = `Guzheng3`，`import_url` = `http://jw.mtc.edu.cn/`（原样作为 `loginUrl` 与 `scheduleUrlHint`）。
- 上游快照 `30a1a15`（2026-12-01），只读引用，未在快照目录内作任何修改或执行程序。
- 平台：强智科技「综合教务管理系统」`#kbtable` 纯 DOM 课表（常嵌入在 `Frame1` `iframe`/`frame` 中），教务主机 `jw.mtc.edu.cn`。
- 上游署名：`Guzheng3`（MIT，文件头与 `manifest.json` 的 `author` 保留）。

## 2. 模板选择与不同构之处

**模板：`ylnu`**（伊犁师范大学，批次三十九）与 **`fspt`**（佛山职业技术学院，批次三十八），同为强智 `div.kbcontent` 结构。本件以 `ylnu` / `fspt` 的隐藏链路防误杀、白名单 HTML 重组与周次/合并解析为基础，并按本校 `mysy.js` 与任务卡改为纯 DOM 提取及动态节次时间推导。

| # | 层 | 上游 `mysy.js` | 模板 `ylnu` / `fspt` | 本件 `mysy` |
|---|---|---|---|---|
| 1 | 取数方式 | 纯 DOM 查找 `#kbtable`（含 `15s` 轮询 + `800ms` 延迟） | `fetch` 请求 `xskb_list.do` 与 `jxzl_query` | 纯 DOM 即时提取（零网络请求、无人工等待）：`document` → `iframe[name="Frame1"]` → `frame[name="Frame1"]` → `window.frames['Frame1']` → 递归同源 `iframe`/`frame` |
| 2 | 入口守卫 | `/mtc\.edu\.cn$/i` 后缀通配（无登录检测） | 精确主机校验 + 登录路径 + 可见密码框 | 精确匹配主机 `jw.mtc.edu.cn`（允许 `http:`/`https:`，禁通配），检查 `pathname`（不扫 query，放行 `?loginFrom=portal`）与可见密码框/登录表单（含可见同源框架） |
| 3 | 节次时间 | 读 `tr th[rowspan]` 动态生成（每节 45 分钟、块内课间 5 分钟），否则回落 13 节表 | 固定写死 10 / 12 节 | 提取 `thBlocks` `{ rowspan, text }` 在 `parse.js` 按上游逻辑生成并逐条校验，空或非法时回落 13 节兜底表并提醒，超长按 H3 补齐 |
| 4 | 星期与节次来源 | `div.kbcontent` `id.split('_')[1]` 取星期，`[start-end节]` 取节次（缺失则丢/0） | 表格列映射星期，方括号与行标签取节次 | `day` 优先取 `id.split('_')[1]`（`1..7`），缺失或跨列时回落表格列；节次优先 `[start-end节]`，缺失回落行标签 |
| 5 | 占位词与缺项 | 缺教师/教室写 `'待定'` | 占位词转 `null` 并汇总提醒 | 先清洗并排除 `待定`/`未知`/`暂无`/`无`/`未指定` 等占位词再回落备用字段，无值交 `null` 并汇总提醒 |
| 6 | 开学日与总周数 | 无开学日字段，写死 `semesterTotalWeeks: 20` | 从 `jxzl_query` 周历读 | 有 `#xnxq01id` 按常规锚点推算（第 1 学期 `year-09-01` 周一、第 2 学期 `(year+1)-02-20` 周一），无则按提取日周一推算，必定提醒；默认 `20` 周，课表更晚抬高至最多 `30` |

## 3. 请求清单（与代码一致）

本适配器为**纯 DOM 提取**，`extract.js` 与 `parse.js` 均**不发起任何网络请求**（0 次 `fetch` / `XMLHttpRequest` / `sendBeacon` / `WebSocket`）。

- 绝不请求成绩、学籍、缴费、个人信息、选课、评教或教学周历接口。

## 4. 读了什么、交出去什么（逐字段白名单）

**读：** `select#xnxq01id`（或 `name` 含 `xnxq`）选中项（可选）；`#kbtable` 内可见 `tr th[rowspan]` 的时间串、表头星期标签、行节次标签、非课程备注行与单元格内 `div.kbcontent`（仅查 `td`/祖先链与内部子节点隐藏，绝不对 `div.kbcontent` 自身判隐藏）；登录检测仅检查可见 `input[type=password]` 与登录表单是否存在，不读取任何密码值。
**不读：** `document.cookie`、`localStorage`、`sessionStorage`、学号、姓名、身份证号、手机号、悬浮详情 `.item-box`、隐藏元素或非白名单 `<font title="...">`。

**`extract.js` 交出去的 JSON 字段白名单：**

| 字段 | 内容 | 过滤掉的 |
|---|---|---|
| `now` | 本地日期 `yyyy-MM-dd`（`todayIso`，不用 `toISOString`） | — |
| `term.code` / `term.name` | 可选 `#xnxq01id` 选中项代码与名称（截 40 字） | 其它未选中选项 |
| `thBlocks[]` | 可见 `tr th[rowspan]` 的 `{ rowspan, text }`（仅保留时间段串） | 隐藏 `th`、无关文本 |
| `cols` | 课表总网格列数 | — |
| `remarks` | 课表备注行可见前 60 字 | 隐藏文字、课程格内文字 |
| `rows[][].col` / `span` / `th` / `text` / `parts` | `text` 仅在无 `parts` 时保留星期/节次标签；`parts` 为 `{ id, html }`（`id` 仅保留合规短标识，`html` 仅含顶层文本、`<br/>`、无 `title` `<font>` 与白名单 `title` `<font>`） | `.item-box`、`span`/`div`/`input`/`script`/`style`、隐藏祖先与隐藏子节点、非白名单 `<font>` |

## 5. allowHosts

`[]`（空数组，无任何额外请求域，无通配符 `*.`）。`loginUrl` 与 `scheduleUrlHint` 均指向 `http://jw.mtc.edu.cn/`；`extract.js` 入口严格校验主机须为 `jw.mtc.edu.cn`（允许 `http:` 与 `https:`），拒绝其它 `*.mtc.edu.cn` 子域或外站。

## 6. 手册 §5 安全八条

| # | 检查项 | 结论 | 依据 |
|---|---|---|---|
| 1 | 不碰凭据 | 通过 | 不读取密码输入框 `.value`，不读 cookie、`localStorage`、`sessionStorage`。`hasPasswordInput`（第 108 行）仅用于零请求拦截登录页。 |
| 2 | 不外发 | 通过 | 无 `fetch`、`XMLHttpRequest`、`sendBeacon`、`WebSocket`、`new Image`。 |
| 3 | 请求域可控 | 通过 | `allowHosts` 为 `[]`，入口第 467 行强校验 `hostname === 'jw.mtc.edu.cn'`（不放行 `*.mtc.edu.cn`）。 |
| 4 | 只读课表 | 通过 | 零网络请求，仅在当前已打开的 `#kbtable`（含 `Frame1` 同源框架）内读取课表网格与可选 `#xnxq01id`。 |
| 5 | 不埋点 | 通过 | 无统计、上报或遥测逻辑。 |
| 6 | 不 eval 远程代码 | 通过 | 无 `eval` 与 `new Function`，`check.js` 词法检查通过。 |
| 7 | 不写页面 | 通过 | `safeHtmlOf`（第 182 行）仅遍历读取文本与白名单标签，不修改页面 DOM，不使用 `innerHTML=`、`appendChild`、`submit`。 |
| 8 | 不依赖秘密 | 通过 | 无硬编码密钥、令牌或学号；学期代码仅从页面 `#xnxq01id` 读取。 |

## 7. 节次时间与 H3 顺推（逐节对照上游 `mysy.js`）

优先按 `mysy.js` `generateTimeSlots`（lines 215-253）从 `thBlocks` 连续生成每节 45 分钟、块内课间 5 分钟的 `periodTimes` 并逐条校验；若 `thBlocks` 为空或非法（如时间重叠、越过 `23:59`），则回落到上游 `mysy.js` lines 196-210 的 13 节兜底表并提醒：

| 节 | 上游兜底表 | `parse.js` | 一致 |
|---|---|---|---|
| 1 | 08:00-08:45 | 08:00-08:45 | ✓ |
| 2 | 08:50-09:35 | 08:50-09:35 | ✓ |
| 3 | 09:55-10:40 | 09:55-10:40 | ✓ |
| 4 | 10:45-11:30 | 10:45-11:30 | ✓ |
| 5 | 11:35-12:20 | 11:35-12:20 | ✓ |
| 6 | 14:00-14:45 | 14:00-14:45 | ✓ |
| 7 | 14:50-15:35 | 14:50-15:35 | ✓ |
| 8 | 15:55-16:40 | 15:55-16:40 | ✓ |
| 9 | 16:45-17:30 | 16:45-17:30 | ✓ |
| 10 | 17:35-18:20 | 17:35-18:20 | ✓ |
| 11 | 19:00-19:45 | 19:00-19:45 | ✓ |
| 12 | 19:50-20:35 | 19:50-20:35 | ✓ |
| 13 | 20:40-21:25 | 20:40-21:25 | ✓ |

- 超过节次表长度时，先查内置 12 节默认表 `BUILTIN_SLOT_TIMES`（第 33 行）同号节次是否衔接（`builtinStart >= prevEnd`），接不上或超出 12 节则按课间 5 分钟、每节 45 分钟顺推（如兜底 13 节后第 14 节为 `21:30-22:15`），越过 `23:59` 停止并提醒。
- `NO_MERGE_AFTER = {}`（第 41 行），相邻与重叠节次直接合并。

## 8. 上游删改清单及理由

| # | 上游做法 | 本件处理 | 理由 |
|---|---|---|---|
| 1 | `/mtc\.edu\.cn$/i` 通配主机、无登录页拦截 | 精确匹配 `jw.mtc.edu.cn`，增加登录路径与可见密码框/表单拦截 | 防止在学校官网等无关子域或登录页误触发 |
| 2 | `waitForScheduleTable(15000)` 与 `setTimeout(..., 800)` | 去掉人工等待，改为即时同步查找 `#kbtable` | 空课在用户打开课表后手动触发，避免无谓阻塞 |
| 3 | 缺教师/教室写 `'待定'`、仅单串 `parseWeeks`、`/-{5,}/` 前提下缺节次留 0 | 占位词转 `null` 并提醒；完整逐段单双周与防数字教室吞并；多课切分、行标签回落与不可解析计数点名 | 防止「待定」当真名显示、单双周串段及静默丢课 |
| 4 | `showAlert`/`showToast`/`save*`/`notifyTaskCompletion` | 全部删除；转由载荷与 `warnings` 交付宿主 | 遵守空课两段式纯提取/纯解析契约 |
| 5 | 使用 `const`/`let`/箭头函数/模板串/`Set`/`Array.from`/`padStart` | 全部 ES5 重写，零控制字节 | 满足 Rhino 1.8.0 与旧版 WebView 严格 ES5 要求 |

## 9. 自检、冒烟与变异测试记录

- **自检（`check.js`）**：9 对手推期望 fixtures 全部 `MATCH`，`RESULT: PASS`：
  1. `basic`：`thBlocks` 动态推导 13 节（跳过「午休」）、`id` 解码星期、`待定` 转 `null`、第 1 学期锚点 `2026-08-31`。
  2. `fallback-periods`：`thBlocks` 重叠非法回落 13 节表并提醒，第 14 节 H3 顺推 `21:30-22:15`。
  3. `multi-dash-and-col`：`/-{5,}/` 多课切分、`id` 缺省回落表格列、缺方括号回落行标题（含「第二大节」）、`[01-02节,05节]` 拆条。
  4. `weeks-forms`：裸前置 `单1-8周(双) 9-16周`、后置、无逗号、全角逗号、带「第」、「共 8 周」、波浪线、`第3周`、`1,3,5(周)`，以及自由文本教室号 `1-101` 不被吞并。
  5. `placeholders-messy`：`待定`/`未知`/`暂无`/`无`/`未指定` 等占位词先排除再回落备用标题、缺项跳过计数点名、`(1)`/`(实验)`/`1-32(周)`/孤立 `单`/`隔周` 与备注提醒。
  6. `long-warnings`：4 门长课名缺师/缺地点、3 门长课名跳过、长备注、长歧义周次段全部过 `shortName` 截到 20 字且每条 ≤200 字。
  7. `overflow`：真实触发 21 条不同提醒，前 19 条正常展示，第 20 条替换为「另有 2 条提醒未列出」。
  8. `dedupe-and-term`：同格重复去重、相邻 `1-4` 与重叠 `6-8` 合并、周次并集 `1-22`、不同教师分开、第 2 学期推算 `2027-02-15` 与 22 周抬高。
  9. `no-term-now`：缺 `#xnxq01id` 按提取日 `2026-10-14` 推算 `2026-10-12`、学期名占位，第 9-10 节由通用 12 节表衔接。
- **浏览器冒烟（`D:/NullClass/.test/port-batch41/mysy/smoke.py`，`NC_PW_CHANNEL=msedge`）**：**12/12 OK**。覆盖 `main-doc`（含 `?loginFrom=portal` 与隐藏修改密码弹窗）、`iframe-frame1`（`https:` + `iframe[name="Frame1"]`）、`frameset-frame1`（`<frameset><frame name="Frame1">`）、`nested-iframe`、`login-path`、`authserver-path`、`visible-pwd`、`frame-visible-pwd`、`other-mtc-host`（拒 `news.mtc.edu.cn`）、`external-host`、`no-table`、`empty-table`，全程零网络请求、无隐藏 PII 泄漏。
- **变异测试（在 `%TEMP%/mysy-port41/mysy/` 临时副本执行，已验证清理删除）**：
  - `M1`（`parse.js` 关闭 `buildBasePeriodTimes` 重叠时间校验）→ `fallback-periods` DIFF，FAIL；
  - `M2`（`parse.js` `DASHES` 改为 `/-{18,}/`）→ `multi-dash-and-col` DIFF，FAIL；
  - `M3`（`parse.js` `PLACEHOLDERS` 删去 `'待定'`）→ `basic`、`placeholders-messy` DIFF，FAIL；
  - `M4`（`parse.js` `finalWarnings` 溢出计数减 1）→ `overflow` DIFF，FAIL；
  - `M5`（`extract.js` `partsOf` 对 `div.kbcontent` 自身调用 `hiddenChain`）→ 冒烟 `main-doc` 报空表 FAIL（0/1 OK）。

## 10. 已知风险与未验证项

1. **无真机教务账号验证**：`#kbtable`、`Frame1` 框架结构、`tr th[rowspan]` 文本格式及 `div.kbcontent` `id` 均基于上游 `mysy.js` 源码推断，未在真实 `jw.mtc.edu.cn` 页面实测。
2. **开学日与总周数推算**：因学校未请求教学周历页面，开学日按 `#xnxq01id` 常规锚点（9 月 1 日 / 2 月 20 日所在周周一）或提取日周一推算，总周数默认 20 周，学校若有调整需用户在「学期管理」内核对。
3. **行号校准**：`extract.js`（495 行：`JW_HOST` 24、`hiddenChain` 72、`isVisibleLive` 84、`isLoginPath` 101、`pageLooksLikeLogin` 126、`safeHtmlOf` 182、`partsOf` 215、`extractThBlocks` 305、`readTerm` 362、`findScheduleContext` 438、主入口守卫 467）；`parse.js`（1279 行：`FALLBACK_SLOT_TIMES` 26、`BUILTIN_SLOT_TIMES` 33、`NO_MERGE_AFTER` 41、`DASHES` 53、`PLACEHOLDERS` 63、`finalWarnings` 125、`weeksIn` 402、`candidatesOfBlock` 734、`dayFromId` 883、`mergeAdjacent` 944、`buildBasePeriodTimes` 1058）。

## 11. 签名

0x7E7-2023（批次四十一移植，2026-12-02）
