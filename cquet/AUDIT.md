# 重庆电子科技职业大学（cquet）移植审计

## 1. 出处（provenance）

- 上游文件：`resources/CQUET/cquet_01.js`（629 行，最后一次修改提交 `1fe584c`，2026-08-23）；同目录 `adapters.yaml`：
  条目 `CQUET_01`「强智」，`maintainer` = `Mutx666`，`import_url` = `https://cquet.edu.cn/`（原样作为 `loginUrl`）。
- 上游快照 `30a1a15`（2026-12-01），只读引用，未在快照目录内作任何修改或执行程序。
- 平台：强智科技「综合教务管理系统」`#kbtable` 纯 DOM 提取，教务入口主域 `cquet.edu.cn` 及其子域（`*.cquet.edu.cn`），`scheduleUrlHint` 设为主入口 `https://cquet.edu.cn/`。
- 上游署名：`Mutx666`（MIT，文件头与 `manifest.json` 的 `author` 保留）。

## 2. 模板选择与与模板差异

参照模板：`cqjtu`、`fosu`、`fjnu`（批次四十一，同为纯 DOM 表格移植件），并按本校上游 `cquet_01.js` 与任务卡调整：

| # | 层 | 上游 `cquet_01.js` | 模板 `cqjtu` / `fosu` / `fjnu` | 本件 `cquet` |
|---|---|---|---|---|
| 1 | 入口与域名守卫 | 无域名校验；20s 轮询 `waitFor`/`sleep` | 精确单主机校验 + 零请求守卫 | 去掉 20s 轮询；`isAllowedHost`（第 150 行）校验 `cquet.edu.cn` 与严格 `.cquet.edu.cn` 后缀（防 `evilcquet.edu.cn`）及标准端口（`''`/`'80'`/`'443'`）；`onLoginPage`（第 205 行）拦截登录路径（仅查 `pathname` 与去 `?` 后的 `hash`，放行 `?loginFrom=portal`）及当前页/可见同源 `iframe`/`frame` 内的可见密码框与可见登录表单 |
| 2 | 文档评分与表格定位 | `getAccessibleDocuments` 仅查 1 层 `iframe` 并按权重打分；`getCourseTable` 盲查 `table` | `findInFrames` 取首个匹配表 | `collectDocs`（第 460 行）递归收集可见同源 `iframe`/`frame`，`scoreDoc`（第 480 行）按上游权重打分择优；`getCourseTable`（第 441 行）按 `#kbtable -> #tab1 -> table.kb_table -> table.kbtable -> 含星期表头的 table` 定位可见表格（支持 `tbody > tr` 与直接 `table > tr`） |
| 3 | 下拉框 `#xnxq01id` 与 `#zc` | 直接读 `selectedIndex` 与 `#zc` 最大正整数 | `readSelectOption`（`fosu`） | `readSelectOption`（第 501 行）仅查 `defaultSelected`、`hasAttribute('selected')` 与显式切换，绝不盲查 `el.selected`；`readZcInfo`（第 555 行）提取 `#zc` 最大正整数周次 `zcMaxWeek`（`parse.js` 超 30 截 30 并提醒）与单周筛选标记 `filtered` |
| 4 | 单元格提取与隐藏过滤 | 直接 `innerText` / `querySelectorAll('p')` | `safeHtmlOf` + `partsOf` | `extractCellContent`（第 296 行）收集 `<p>` 块 `pBlocks` 与按 `<br>` 拆分的可见文本行 `lines`；强智 `div.kbcontent` 优先非隐藏块、全 `display:none` 时回落读取（内部 `hiddenChainTo(p, box, true)` 排除 `box` 自身 `display:none` 同时跳过真正隐藏的 `<p>`），对其余普通节点、`.item-box`、隐藏行/祖先与非白名单 `title` 的 `<font>`（如 `title="学号"`）严格跳过 |
| 5 | 周次解析（修 bug #1） | 全局测 `/单/` 与 `/双/`，致 `1-8(单),9-16(双)(周)` 全空 | 分段单双解析 | `weeksIn`（第 240 行）完整分段周次解析：修复分段单双全空 bug，支持整串末尾单双、裸单双带可选 `周` 字、`共 N 周` 剥离、数字教室防吞并、序号/备注括号与超 30 周截断/跳过 |
| 6 | 非连续节次（修 bug #2） | `parseSectionText` 取 `min..max` 吞并中间节次 | `periodRangesIn` | `expandSectionNumbers`（第 341 行）与 `periodRangesIn`（第 388 行）将 `[01-02-05-06节]` 拆分为连续整数段 `1-2` 与 `5-6` |
| 7 | 节次时间与 H3 | `parseTimeSlots` 仅认 `,` 节号且无整表校验 | `derivePeriodTimes` / 内置表 | `derivePeriodTimes`（第 555 行）按上游均分公式 `step = (endMin - startMin) / nums.length` 推算并整表重校验（跳过非编号休息行，任一行非法或冲突整表回退）；缺失/非法在 `maxPeriod <= 12` 省略 `periodTimes`，`> 12` 按内置 12 节表（`08:00-22:00`）+ H3 顺推至 `23:59` 截停并提醒 |
| 8 | 占位词、备注与合并 | 教师/地点无值留空串；无占位词过滤 | 占位词转 `null`；教师入分组键 | 教师与地点占位词（含 `<待定>`/`未知`/`暂无`/`无`/`未指定`/`未安排`/`空` 等）统一转 `null` 并提醒指向「编辑课程」；保留 `[N]班` 与纯数字转 `note` 且教师置 `null`；不同教师绝不合并 |

## 3. 请求清单（与代码一致）

本件为**纯 DOM 提取适配器**，与上游 `cquet_01.js` 一致，**`extract.js` 与 `parse.js` 均不发起任何网络请求**（无 `fetch`、`XMLHttpRequest`、`sendBeacon`、`WebSocket`、`new Image`）。
- 入口命中非 `cquet.edu.cn`（含伪后缀 `evilcquet.edu.cn`）、非 `http:`/`https:` 协议、非标准端口、登录路径（`/sso`、`/login`、`/LoginToXk`、`/authserver`、`/cas`）或当前页/可见同源框架含可见密码框/可见登录表单时，立即零请求报错。
- 不请求成绩、学籍、缴费、个人信息、选课、评教或教学周历等任何接口。

## 4. 读了什么、交出去什么（逐字段白名单）

- **读：** `window.location.protocol` / `hostname` / `pathname` / `hash`（不扫 query）；可见 `input[type=password]` 与登录表单是否存在（不读值）；可见课表表格（星期表头、数据行 `sectionHeader`、`td` 内可见文本及强智 `div.kbcontent` / `<p>` 白名单节点）；`#xnxq01id` 选中项与 `#zc` 选项。
- **不读：** `document.cookie`、`localStorage`、`sessionStorage`、学号、姓名、身份证号、手机号、`.userInfo`、`.item-box`、隐藏节点、隐藏表格行、非白名单 `<font title="...">`（如 `title="学号"`）。

**`extract.js` 交出去的 JSON 字段白名单：**

| 字段 | 内容 | 过滤掉的 |
|---|---|---|
| `now` | 本地日期 `yyyy-mm-dd`（`todayIso`，不用 `toISOString`） | — |
| `term.code` / `name` / `source` / `count` | `#xnxq01id` 选中项（`source` 区分 `page`/`selected`/`first`） | 其它未选中选项 |
| `zcMaxWeek` / `filtered` | `#zc` 最大正整数周次与是否选定了单周筛选 | 非正整数周选项 |
| `cols` | 课表总网格列数 | — |
| `remarks` | 课表非隐藏备注单元格前 60 字 | 隐藏单元格、课程详情格 |
| `headers[][col,span,text]` | 表头列坐标与星期名称白名单 | 非星期无关表头 |
| `rows[][sectionHeader,cells[][col,span,pBlocks,lines]]` | `sectionHeader` 仅保留大节/节次/`HH:mm-HH:mm`；格内 `pBlocks` 与 `lines` 保留 `<p>` 与按 `<br>` 拆分的白名单文本 | `.item-box`、隐藏节点、`input`/`script`/`style`、非白名单 `title` 的 `<font>` |

## 5. allowHosts

`[]`（空数组）。所有提取操作仅在当前已打开的 `cquet.edu.cn` / `*.cquet.edu.cn` 页面及其同源可见框架 DOM 内完成，零网络请求。

## 6. 手册 §5 安全八条

| # | 检查项 | 结论 | 依据 |
|---|---|---|---|
| 1 | 不碰凭据 | 通过 | 不读密码框 `.value`、`cookie`、`localStorage`、`sessionStorage`；`hasPasswordInput`（`extract.js` 第 161 行）仅判断可见登录控件是否存在。`check.js` 对 `password` 字样给出常规提示，确认仅用于拦截登录页。 |
| 2 | 不外发 | 通过 | 无 `fetch`、`XMLHttpRequest`、`sendBeacon`、`WebSocket`、`new Image`，零网络请求。 |
| 3 | 请求域可控 | 通过 | `allowHosts` 为 `[]`，无通配；`isAllowedHost`（`extract.js` 第 150 行）严格校验 `cquet.edu.cn` 与 `.cquet.edu.cn` 后缀及标准端口。 |
| 4 | 只读课表 | 通过 | 仅读取课表表格、`#xnxq01id` 与 `#zc`，不碰成绩、学籍、选课、评教或表外学生信息。 |
| 5 | 不埋点 | 通过 | 无任何统计、上报或遥测逻辑。 |
| 6 | 不 eval 远程代码 | 通过 | 无 `eval` 与 `new Function`，`check.js` ES5 与控制字节检查通过。 |
| 7 | 不写页面 | 通过 | `extract.js` 全程只读遍历节点，不修改页面 DOM，不使用 `innerHTML=`、`appendChild`、`submit`。 |
| 8 | 不依赖秘密 | 通过 | 无硬编码密钥、令牌或学号；学期与周次均来自页面下拉框或按本地日期推算。 |

## 7. 上游删改清单及理由

| # | 上游做法 | 本件处理 | 理由 |
|---|---|---|---|
| 1 | 20s 轮询 `waitFor`/`sleep`、无域名守卫、调用 `shiguangBridge*` 与 `toast`/`fail` 弹窗 | 全部删除；新增零请求主机/端口/登录路径/可见登录控件守卫 | 空课由宿主把控页面就绪与交付，严禁静默轮询及放行外域/登录页 |
| 2 | 仅扫 1 层 `iframe`，`getCourseTable` 兜底盲取首个 `table`，直接读 `innerText` | 递归收集可见同源 `iframe`/`frame` 评分择优；表格定位与节点白名单过滤隐藏项与隐私节点 | 兼容多层框架，防伪装表与隐藏节点/学号属性泄漏隐私 |
| 3 | `parseWeekText` 全局测 `/单/`/`/双/` 致混合单双全空；`parseSectionText` 取 `min..max` 吞并中间节次 | 改为分段周次解析 `weeksIn` 与连续整数段拆分 `periodRangesIn` | 修复上游两处真实解析缺陷 |
| 4 | `parseTimeSlots` 无校验、缺省行为不稳定、`semesterTotalWeeks` 混用且缺开学日提醒 | `derivePeriodTimes` 均分推算并整表重校验（`<=12` 省略、`>12` 内置 12 节+H3 至 `23:59` 截停）；`firstDay` 对齐周一必出提醒 | 防止局部非法时段残留，保障无校历与超节课表可用且提示清晰 |
| 5 | 使用 `async/await`、`Array.from` 等 ES6+ 语法 | 全部严格 ES5 重写，零控制字节 | 满足 Rhino 1.8.0 与旧设备 WebView 运行要求 |

## 8. 自检、冒烟与变异测试记录

- **自检（`node D:/NullClass/.test/port-batch5/tools/check.js D:/NullClass/jw-adapters/cquet`）**：8 对手推期望 fixtures 全部 `MATCH`，`RESULT: PASS`：
  1. `basic`：标准 8 列表格、剥离 `[必修]`/`[选修]`/`[1]`、均分推导 10 节（含半分钟四舍五入）、相邻合并、同课不同教师不合并与第 1 学期 `2026-09-07` 锚点。
  2. `iframe-and-p-blocks`：`<p>` 块与紧凑单行切分、工具行剥离、无 `[节]` 回落行默认节次、`#xnxq01id source=first` 提醒、第 2 学期 `2026-03-02` 锚点与 `#zc=18` 抬高至 20 周。
  3. `weeks-mixed-odd-even-and-over30`：`1-8(单),9-16(双)(周)` 分段单双、整串末尾与裸单双带可选周字、前置后置粘合、`共 8 周` 剥离、数字教室 `1-101`/`3-204`、`#zc=35` 截 30 与超 30 周截断/跳过。
  4. `noncontiguous-sections-and-notes`：`[01-02-05-06节]` 与 `[01-02,05-06节]` 拆分为 `1-2` 与 `5-6`、单节 `[03节]`、`[1]班` 与纯数字转备注且教师置 `null`、休息空行跳过与重叠合并/跨周并集。
  5. `timeslots-invalid-and-h3`：`sectionHeader` 合法与非法时段混排整表回退、超 12 节按内置 12 节表（`08:00-22:00`）+ H3 顺推第 13–14 节（`22:05-23:40`）与第 15 节越 `23:59` 截停。
  6. `placeholders-and-no-meta`：无学期与无 `#zc` 按提取日（`2026-10-14`）推算 `2026-10-12` 周一与 20 周、无时段且 `<=12` 节省略 `periodTimes`、8 类占位词转 `null`、三类跳过计数与备注提醒。
  7. `long-warnings`：超 20 字缺师/缺地/跳过课名、超 20 字备注、括号备注与隔周说明全经 `shortName` 截到 20 字且每条提醒 `<= 200` 字。
  8. `overflow`：真实触发 21 条不同提醒，前 19 条正常展示，第 20 条替换为「另有 2 条提醒未列出」。
- **浏览器冒烟（`D:/NullClass/.test/port-batch45/cquet/smoke.py`，`NC_PW_CHANNEL=msedge`）**：**17/17 OK**（`main-root-domain`、`sub-jw-no-tbody`、`iframe-scoring`、`fallback-table`、`select-no-attr-first`、`no-term`、`sso-login-path`、`login-path`、`hash-login-path`、`visible-pwd`、`iframe-visible-pwd`、`hidden-iframe-pwd`、`external-other`、`external-evil-suffix`、`nonstandard-port`、`no-timetable`、`empty-timetable`），全部零网络请求且零假隐私数据（含 `HIDDEN-REMARK-SECRET`、`HIDDEN-P-SECRET`、`TITLE-SECRET-1`、`ITEM-BOX-SECRET`）泄漏；其中 `sub-jw-no-tbody` 专门回归验证回落 `display:none` `div.kbcontent` 内双 `<p>` 块独立解析且隐藏 `<p style="display:none">` 不泄漏。
- **变异测试（在 `C:/Users/23703/AppData/Local/Temp/cquet-port45/` 临时副本执行，已清理 `TEMP_EXISTS=False`）**：
  - `M1-global-odd-even`（`parse.js` `weeksIn` 退化为全局单双判断）→ `weeks-mixed-odd-even-and-over30` DIFF，`RESULT: FAIL (1)`；
  - `M2-minmax-periods`（`parse.js` `periodRangesIn` 退化为 `[min, max]`）→ `noncontiguous-sections-and-notes` DIFF，`RESULT: FAIL (1)`；
  - `M3-partial-timeslots`（`parse.js` `derivePeriodTimes` 去掉 `hadInvalid || hadMissingTime` 检查）→ `timeslots-invalid-and-h3` DIFF，`RESULT: FAIL (1)`；
  - `M4-placeholder-drop`（`parse.js` `PLACEHOLDERS` 删去 `'未安排'`）→ `placeholders-and-no-meta` DIFF，`RESULT: FAIL (1)`；
  - `M5-overflow-count`（`parse.js` `finalWarnings` 溢出计数减 1）→ `overflow` DIFF，`RESULT: FAIL (1)`；
  - `M6-evil-suffix`（`extract.js` `isAllowedHost` 退化为 `indexOf(BASE_DOMAIN)`）→ `smoke.py external-evil-suffix` 放行伪域名，`0/1 OK`；
  - `M7-kbcontent-fallback`（`extract.js` `extractCellContent` 去掉 `display:none` `div.kbcontent` 回落）→ `smoke.py sub-jw-no-tbody` 误报空课表，`0/1 OK`；
  - `M8-hidden-kb-pblocks`（`extract.js` `hiddenChainTo(p, box, true)` 去掉 `excludeStop`）→ `smoke.py sub-jw-no-tbody` `pBlocks` 退化为空 `[]`，`0/1 OK`。

## 9. 已知风险与未验证项

1. **无真机教务账号验证**：`cquet.edu.cn` 下课表页面真实 HTML、`#kbtable` 与 `#xnxq01id`/`#zc` 结构均依据上游 `cquet_01.js` 推演，未在真实校园网环境实测。
2. **锚点日期与节次时间**：均分公式与 `09-08`/`03-02` 周一锚点为启发式推算，若学校调整校历或作息，学生需在「学期管理」内核对修改。
3. **行号校准**：`extract.js`（811 行：`isHidden` 86、`hiddenChainTo` 101、`isVisibleLive` 133、`isAllowedHost` 150、`isLoginPath` 156、`hasPasswordInput` 161、`onLoginPage` 205、`extractLines` 281、`extractCellContent` 296、`getCourseTable` 441、`collectDocs` 460、`scoreDoc` 480、`readSelectOption` 501、`readZcInfo` 555、`remarksOf` 610、`extractTableGrid` 652）；`parse.js`（1332 行：`isPlaceholder` 87、`finalWarnings` 124、`weeksIn` 240、`expandSectionNumbers` 341、`periodRangesIn` 388、`derivePeriodTimes` 555、`expandCompactLines` 648、`splitCellIntoBlocks` 763、`parseBlock` 787、`registerCandidate` 902、`mergeAdjacent` 981、`anchorFromTermCode` 1110）。

## 10. 签名

0x7E7-2023（批次四十五移植，2026-12-03）
