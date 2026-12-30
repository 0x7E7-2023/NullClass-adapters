# 江西水利电力大学（juwp）移植审计

本文件记录移植件的来源、模板选择与不同构之处、请求与读写面、手册 §5 八条的逐条结论、与模板件的差异、删掉的上游逻辑、fixtures、浏览器冒烟、变异测试与未验证项。
这里的声明按函数名引用（文件总行数：`extract.js` 607 行，`parse.js` 1377 行，`manifest.json` 391 行）；没有核对的地方写在 §12。

## 1. 来源（provenance）

- 上游仓库：https://github.com/XingHeYuZhuan/shiguang_warehouse （MIT）
- 上游文件：`resources/JUWP/juwp.js`，上游作者（adapters.yaml 的 maintainer）江西水利电力大学校学生会。
- 上游同目录 `resources/JUWP/adapters.yaml` 有两条适配器指向同一份脚本：
  - `JUWP_01`「江西水利电力大学教务系统」，`import_url = https://jiaowu.juwp.edu.cn:81/sso.jsp`（统一身份认证入口）；
  - `JUWP_02`「江西水利电力大学教务系统(直连登录)」，`import_url = http://jiaowu.juwp.edu.cn:8080/jsxsd/`（教务独立账号直连）。
- 上游快照：`6e802a4`（2026-12-28，公共说明给定）。`juwp.js` 最后一次修改 `d871ad1`。
- 平台：强智科技「教务管理系统」新版界面，学生端 `/jsxsd/`，课表是 `table.qz-weeklyTable`，课程详情放在格子里的 tooltip（`.qz-tooltip li.qz-toolitiplists`）。
- 移植者：0x7E7-2023（批次四十六移植，2026-12-30）。

## 2. 模板选择与不同构之处（分析）

任务卡要求先找同界面的件（`qz-weeklyTable`），`extract.js` 里 grep 到的同界面件有 `btbu` / `csuft` / `gdipu` / `gdkm` / `gxstnu` / `hnu` / `hzu` / `nefu` / `ouc` 等。其中课程详情也是 tooltip 结构（`.qz-tooltip li.qz-toolitiplists`，老师 / 地点 / 时间三个独立 `.qz-tooltipContent-detailitem`）的，只有 `hnu` 与 `gxstnu`；`hnu` 已审计、且周历（`#dataTable`）与网格还原与本校上游同构，因此**以 `hnu` 为模板**。

| 层 | hnu（模板） | 本件 juwp |
|---|---|---|
| 课程详情 | `.qz-tooltip li.qz-toolitiplists`，三个 detailitem 以「老师：」「地点：」「时间：」开头 | 同 hnu（上游 `parseCellAtomic` 同判据） |
| 课表请求 | GET `xskb_list.do?viweType=0&xnxq01id=<学期>` | 同 hnu（上游 `requestCoursePage`，`viweType` 拼写照抄） |
| 学期来源 | 用户在课表 / 周历页时取页面下拉框；否则取周历页下拉框 | 用户在课表 / 周历页时取页面下拉框；否则**先取课表页不带学期的那次**（上游 `fetchSemesterList` 的首选），取不到再取周历页 |
| 节次时间 | 写死 11 节（hnu 的数值） | 写死 11 节，**数值换成本校上游 `saveAppTimeSlots()`**：08:30–09:10、09:15–09:55、10:15–10:55、11:00–11:40、14:00–14:40、14:45–15:25、15:45–16:25、16:30–17:10、19:00–19:40、19:45–20:25、20:30–21:10 |
| 占位词 | 只有「未知教师」这类兜底，hnu 原样留空 | 新增 `PLACEHOLDER` 过滤（`<待定>`、未知 / 暂无 / 待定 / 未指定 / 未安排 / 空 等），上游 `|| "未知教师"` 的兜底也不写 |
| 上课安排跳过的提醒 | 按类型汇总一条，最多点名 5 个 | 按原因归组，每种原因一条提醒，写处数、最多举 3 门课名（`noteDropped` / `dropText`，课名截 20 字）；只丢一段时写明是哪门课的哪一段 |
| 入口守卫 | 只认 `hdjw.hnu.edu.cn` | 只认 `jiaowu.juwp.edu.cn`，端口只认 `81` / `8080` / 默认（`allowedHost`） |
| 请求超时 | 无 | 单请求 8 秒、整段 20 秒预算（`request`，`DEADLINE`，计时到正文读完） |
| 登录判断 | 页面标题 ≤12 字含「登录」 + 登录表单元素存在 | 同，但表单元素要**看得见**（`shownIn`：实时页面用 `getClientRects`，离线页面查 `hidden` / `aria-hidden` / 内联 `display:none` / `visibility:hidden`）；登录路径只查 `pathname` 或 SPA `hash`（`LOGIN_PATH` / `LOGIN_HASH`）；实时页面还查同源可见 iframe（`loginInFrames`） |

同课合并沿用 hnu；表头与网格按本校页面显示规则重写；周次用批次统一实现；节次连写、开学日、空行处理、跳过提醒、超时与学期判断按本校上游和批次四十六返工要求改过（见 §8）。

## 3. 请求表

extract.js 里有一处 `fetch(` 字面量（在 `request` 里，经 `getPage` 与 `postCalendar` 发出），一次提取最多发出下面四个请求。路径都是页面同源的相对路径，`credentials: 'same-origin'`，不写 `Authorization` 或 Cookie；请求体 / 查询串里只有学期代码。

| # | 方法 | 路径 | 请求体 | 何时发 | 作用 | 取不到时怎么办 |
|---|---|---|---|---|---|---|
| R1 | GET | `/jsxsd/xskb/xskb_list.do?viweType=0` | 无 | **仅当** `pageTerm` 取不到（当前页和同源可见 iframe 都没有课表页 / 周历页的合法下拉框） | 读课表页的学年学期下拉框 `#xnxq01id`（上游 `fetchSemesterList` 的首选） | 非 2xx / 跳到别的主机 / 连不上 / 超时 / 登录页 → 报错；下拉框取不到合法学期 → 再发 R1b |
| R1b | GET | `/jsxsd/jxzl/jxzl_query` | 无 | 仅当 R1 没取到合法学期 | 读教学周历页的学年学期下拉框（上游 `requestSemesterPage` 的兜底） | 同上；仍取不到 → 报「找不到学年学期的选项」 |
| R2 | GET | `/jsxsd/xskb/xskb_list.do?viweType=0&xnxq01id=<学期>` | 无 | 每次提取（`run`） | 取该学期的课表页 | 同上报错；返回登录页 → 报「登录已失效」；没有课表表格 → parse.js 报「没有找到课表」 |
| R3 | POST | `/jsxsd/jxzl/jxzl_query` | `xnxq01id=<学期>`（`encodeURIComponent`） | R2 之后 | 教学周历：开学日期与总周数（上游 `fetchSemesterInfo`） | 取不到、超时、状态码错、解析失败 → 交 null，parse.js 用兜底口径并提醒，**不致命** |

- `readPage` 对响应做三件事：状态码（401/403 报「拒绝访问」，其它非 2xx 报「教务系统返回错误（代码 N）」）、`response.url` 的主机与端口必须仍在 `allowedHost` 内（被重定向走了就报「登录已失效」）、再解析成离线文档。
- `request`：单请求 8 秒（`REQUEST_MS`），且不超过整段 20 秒预算（`BUDGET_MS`）；计时覆盖到正文读完，超时用 `AbortController`（支持时）加 `Promise.race`。状态码与登录失效的专门报错原样透出，只有网络失败和正文读断才写成「连不上」。
- 学期（`termOfSelect`）：先滤掉值不是学期写法的项（如「请选择」）；取带 `selected` 属性的项，不用下拉框当前值覆盖；没有标记时取浏览器当前项，当前项不是学期就取第一个学期，并交 `term.guessed` 由 parse.js 提醒。
- 登录页判断（`loginLike`）：实时页面先看路径是否像登录路由（`/login`、`/cas` 段）或 hash 是否是 `#login`；然后看**可见的**登录表单元素（`#userAccount` / `#userPassword`）、标题很短且含「登录」、同源可见 iframe 里的可见登录框。
- 没有任何请求指向 `jiaowu.juwp.edu.cn` 之外的主机（`allowedHost` 只认该主机名与三个端口）。
- 上游的以下请求**全部不移植**：`requestSemesterDetailPage` 的 POST 改由 R3 承担（同一路径，同一请求体，只是不再弹窗）；上游的 `saveAppConfig` / `saveAppTimeSlots` / `saveImportedCourses` 是本地保存桥，不是网络请求，全部去掉。

## 4. 端口与入口

- `manifest.json`：`loginUrl` = `https://jiaowu.juwp.edu.cn:81/sso.jsp`（主调度定的入口，即上游 `JUWP_01` 的 `import_url`）；`scheduleUrlHint` **不写**（主调度决定：两个入口端口不同，写了会把直连用户带到没有登录态的端口）；`allowHosts` = `[]`（所有请求都是同源相对路径，不需要额外声明）。
- 上游 `juwp.js` 的 `BASE_URL` 规则：页面主机是 `jiaowu.juwp.edu.cn` 时用 `window.location.origin`，否则写死 `http://jiaowu.juwp.edu.cn:8080`。本件不写死任何端口，请求跟着**当前页面**走；允许的端口只有 81、8080 与默认端口（`ALLOWED_PORTS`）。
- 直连（8080，http）与统一认证（81，https）两条路径在本件里是同一份代码，冒烟 `juwp-home-8080` 与 `juwp-schedule-page` 分别覆盖两个端口。
- 静态扫描（手册 §5 的两条命令）：`extract.js` 代码里只有 `jiaowu.juwp.edu.cn` 一个主机名；没有 `XMLHttpRequest`、`sendBeacon`、`WebSocket`，也没有图片 src 赋值；`fetch(` 只在 `request` 内。

## 5. 读取面与输出面

### 5.1 extract.js 读了什么

- 页面地址：`window.location` 的协议、主机、路径（不交查询串，路径里 `;jsessionid=…` 一并去掉）。
- 登录判断：`#userAccount`、`#userPassword` 是否存在且可见（**只看存在与可见，不读它们的值**）、`<title>` 文字、路径与 hash。
- 课表：`table.qz-weeklyTable` 的表头（按行，每格交还原跨行跨列后的列号、跨列数、认出的「周X」和「这格有没有字」；认法见 §8）、每个 tbody 行的每个格子：是否节次标签、`rowspan`（在本 tbody 末尾截断）/ `colspan`、是否有可见文字（只交有无）、课程卡片。`display:none` / `hidden` 的行和格子不占位置、不交。
- 课程卡片：只读 `.qz-tooltip li.qz-toolitiplists` 里的 `.qz-tooltipContent-title`（课名）与三个 `.qz-tooltipContent-detailitem` 里以「老师：」「地点：」「时间：」开头的文字。**学号、班级、备注等其它详情文字一律不交**。
  课名与这三项都经批次统一实现 `fieldText`（`.test/port-batch46/final/field-text-270b1658.js`）取字：`<br>` 在「时间」里按逗号（紧挨标点、方括号、「周」「节」时直接接上）、别处按空格，字段内部隐藏元素不取；课名或时间的可见文字为空时退回取全部文字（不比上游少读）。整个 tooltip 平时就是隐藏的，不查它。靠样式表类名隐藏的认不出。
- 下拉框：`#xnxq01id` 的选中项值与文字（值必须是 `yyyy-yyyy-n`，文字截 40 字）。
- 教学周历（R3）：`<title>`、`h1`–`h6`、`caption`，以及 `center` / `font` / `div` / `th` 里直接写的带「周历」「校历」的文字中写明的学期（「2025-2026-2」或「…学年第N学期」，长横线也认；「当前学年学期 / 当前学期 / 本学期 / 当前」后面的不算），只交学期代码；不读周历页的学期下拉框（固定显示当前学期）；`#dataTable` 每行只交「第N周」字样（数字或中文数字），`qz-weeklyTable-normalDay` 格只交认出的日期或日号，别的文字交空串。

### 5.2 extract.js 交出什么（逐字段白名单）

`payloadOf` 只交下列键：`source`（固定 `qz-jsxsd-juwp`）、`pageUrl`、`now`（提取时刻的本地日期）、`loginTitle`、`loginForm`、`term`（`code` / `label` / `guessed`）、`tables`（`head` / `body`，每格 `label` / `rowSpan` / `colSpan` / `hasText` / `cards`，每卡 `title` / `details`）、`calendar`（`term`、`rows`，每行 `label` / `cells`，每格 `text` / `title`）。

没有 cookie、没有 token、没有学号、姓名、身份证、手机号、查询串。冒烟把学号和姓名也放进了表头角格、节次标签和周历行内部，`SECRETS` 在请求、提取结果和解析结果里都未出现。课名 / 老师 / 地点 / 时间四项按教务原文交出。

### 5.3 parse.js 的输出

只输出 `specVersion` / `kind` / `ocrAssisted` / `warnings` / `terms`（一个学期：`name` / `firstDay` / `totalWeeks` / `periodTimes` / `courses`）。`warnings` 每条 ≤200 字、整体 ≤20 条（超出时第 20 条写成「另有 N 条提醒未列出」，N = 总数 − 19）。

## 6. 手册 §5 八条的逐条结论

| # | 检查项 | 结论 | 依据 |
|---|---|---|---|
| 1 | 不碰凭据 | 通过 | 只判断登录表单元素是否存在且可见，不读 `value`；不读 localStorage / sessionStorage / cookie；请求里没有 Authorization 或 Cookie 头 |
| 2 | 不外发 | 通过 | 所有 `fetch` 都是同源相对路径（R1 / R1b / R2 / R3），`allowedHost` 拦截跳到别的主机的响应；没有 XHR、sendBeacon、WebSocket、Image |
| 3 | 请求域可控 | 通过 | 唯一主机 `jiaowu.juwp.edu.cn`，端口 81 / 8080 / 默认；`allowHosts` 为空、无通配 |
| 4 | 只读课表 | 通过 | 只请求 `xskb_list.do`（课表）与 `jxzl_query`（周历）；不碰成绩、学籍、学分、考试（上游的学分与考试逻辑不移植，见 §7） |
| 5 | 不埋点 | 通过 | 无统计、上报、遥测；静态扫描无第三方域 |
| 6 | 不 eval 远程代码 | 通过 | 无 `eval`、无 `new Function`；`parse.js` 是纯函数 |
| 7 | 不写页面 | 通过 | 只读 DOM；没有 `innerHTML =`、`submit`、`value =`、`setAttribute` 写页面操作；不提交表单 |
| 8 | 不依赖输入之外的秘密 | 通过 | 没有硬编码密钥、学号、令牌；只依赖页面当前学期与当前登录态 |

## 7. 上游删改清单与理由

| 上游 | 本件 | 理由 |
|---|---|---|
| `showAlert`（开始确认、非本校页面提示） | 去掉，改为 `Promise.reject` 报错 | 宿主 UI 由应用负责；用户点提取即表示同意，不弹窗 |
| `showSingleSelection`（选学期） | 去掉，取页面当前选中学期（`termOfSelect`） | 公共说明与任务卡要求不弹窗；用户看得见的学期就是导入的学期 |
| `showToast`（进度提示） | 去掉 | 宿主 UI |
| `saveAppConfig` / `saveAppTimeSlots` / `saveImportedCourses` / `notifyTaskCompletion` | 去掉 | 脚本对页面只读；保存由应用负责；节次与开学日改交 parse.js 输出 |
| `fetchCourses`、`parseTimetableToModel` 等解析 | 搬到 `parse.js`（hnu 的同构实现） | 手册 §3 第 1 步：解析放在 CI 能真跑的 parse.js |
| 学分、考试相关的页面与请求 | **不移植**（上游 `juwp.js` 本身也没有这两块；任务卡「学分、考试不移植」指的是不要在本件里新增） | 只取课表（手册 §5 第 4 条） |
| `BASE_URL` 按页面主机 / 写死 `:8080` | 改为页面同源相对路径，端口白名单 | 任务卡 §1：合成一件，守卫只认主机，端口接受 81 / 8080 / 默认 |
| 上游 `semesterTotalWeeks: totalWeeks \|\| 20` 与 `defaultClassDuration` 等配置 | 不写配置；总周数由 parse.js 按周历与课表推算 | 应用负责保存配置（同 `saveAppConfig` 的去掉） |
| 上游「地点 `()` 当没有」「未知教师 / 未知地点」兜底 | `()` 仍当没有；占位词统一当没有，**不写「未知」** | 手册 §4.7 与公共说明：拿不到就留 null |

## 8. 与模板（hnu）及上游的差异

- `extract.js`：`hnu` 的 `HOST` 单主机改成 `HOST_NAME` + `ALLOWED_PORTS`；新增 `request` 超时、`shownIn` / `loginInFrames` / `loginLike`；`pageTerm` 读当前页或同源 iframe 的下拉框；`currentTerm` 多一层「先取课表页不带学期」；`statedTerms` 读周历页写明的学期。
- `parse.js`：本校 11 节；`PLACEHOLDER` 过滤；周次用批次统一实现 `weeksOf`（`.test/port-batch46/weeks.js`，`tailLast=true`）；一条时间里几段各自判断，提醒引用页面原文；连写与空格分隔的节次拆开。
- 表头（`dayText`）：一格里认出一个「星期X / 周X / 礼拜X」（可带任意附加字）就算那一天；「周日程」「周日期」「周次」「周数」不算，两个不同星期不算，跨 5 列以上的标题格不算。整行只写「日 一 二…」且从第一个单字起后面都是单字时也认。thead 里没有星期、正文第一行没有课且至少三个星期名时，那一行当表头。表头有字却一个星期都没认出：按从左到右周一到周日导入并提醒。
- 列与星期（`headerOf`）：按列号记星期，每天可占多列。表头没带左上角格时整体右移一列；比正文节次列少时右移，并提醒「格子数和表头不一致」。开头没写的星期按「周一起」往左推，左侧一列有课且没写星期日时按「周日起」。写明的星期逐列连续时补足 7 天、空表头列按顺序推断并提醒；不连续时只到最后一个写了星期的列，空列里的课点名。
- 网格：按浏览器排版规则还原列号（`rowspan=0` 到本 tbody 末行，`colspan=0` 当 1），课在星期几以它排出来所在的表头列为准。格子数与表头不一致（多格、缺格、缺行头、重叠）的行照页面位置导入并提醒、点名；表头写满而各行整齐停在周五或周六时不提醒。节次列里、或不在星期列里的课点名不导入。
- 节次后紧跟「(单)」「(双)」「单周」「双周」按这一段单双周读（`timeOf`）；段与段之间的逗号、顿号、分号随周次文字一起交给周次解析（统一实现自己处理）；节次后多出的字里没有数字、单双、停课类词的（「线上」「(不限)」）只记为没采用的说明，有的才算丢了一段。
- 开学日：第 1 周第一个带「MM月DD日」的格子减去下标；周历从周日排起时取行里的周一；其余非周一的起点往前回退并提醒。
- 周历学期核对：只认「整段文字就是学期加教学周历 / 校历（可带校名）」的标题（`title`、`h1`–`h6`、`caption`、`center`、`font`、`div`、`th`、`td`、`span`、`p`、`b`、`strong`），链接、列表、下拉框、隐藏元素里的不算，学期写法认「-1」「第1学期」「上 / 下学期」「2024/2025」；写明的学期里没有本学期就不采用。不论有没有写明，开学那个周一须落在第一学期学年前一年 8–10 月、第二学期后一年 1–4 月、第三学期后一年 6–8 月。
- 与上游不一致：找不到「第1周」那一行时，上游用第一行顶替，本件推算并提醒；第 3 学期 8 月的日期上游算学年前一年，本件算后一年；周次见 §10。

**已定口径（主调度确认，复审不按错天计）**：
- 表头只写到周五、后面的空表头列有课：按列序推断为周六、周日，并提醒核对。
- 没有星期表头且每行只有 5 列：按周一到周五导入；行的列数与默认的 7 天不一致，一并提醒核对。
- 星期中间空出的那一列里的课：点名不导入。
- 节次列有两列、表头只写一格：第一门课按周一导入，并提醒「格子数和表头不一致」。
- 周历标题只认整段就是学期加教学周历 / 校历的文字；「周三 [1-2节] 1-16周」这类节次在周次前面的写法读不出，点名不导入（上游同样读不到）。

## 9. fixtures（28 对随包，全套 75 对留在 `.test/port-batch46/juwp/fixtures-extra/`）

期望按规则手推。自检里暴露过的手推错误只有课程排列顺序。第三轮换用统一周次实现后，`week-edge`、`long-name`、`overflow` 的周次类提醒按新口径改过：第 0 周归「周次读不出来」，括号里的序号不再单独提醒。

| 用例 | 覆盖 |
|---|---|
| `basic` / `merge-partial` / `no-calendar` | 基本课表、合并、周历取不到 |
| `term2-calendar` / `period-extend` / `summer-term` | 开学日反推、周日排起、顺推、第三学期 8 月 |
| `week-forms` / `week-edge` / `upstream-forms` / `week-notes` / `week-shared` | 周次写法、边界、说明文字、不上课的周 |
| `long-name` / `overflow` | 课名截短、提醒超 20 条 |
| `odd-rows` / `broken-rowspan` / `plain-row-head` / `remark-column` | 特殊行、跨行占位、普通行头、备注列 |
| `no-header*` / `partial-*` / `double-header` / `shifted-header` / `rotated-header` / `short-corner` / `two-cols-per-day` / `gap-column` / `unknown-head` / `head-from-tuesday` / `sunday-after-friday` / `title-*` / `two-label-*` / `no-corner*` / `saturday-first` / `sunday-blank` / `head-from-wednesday` | 各种表头 |
| `rows-to-friday` / `short-*` / `tie-width` / `extra-empty-cell` / `empty-row-head` / `head-cell-card` / `label-in-days` / `unlisted-label-col` / `rowspan-zero` / `remark-missing` / `overlap` / `label-col-card` | 行的列数与行头（按页面位置导入） |
| `piece-separators` / `after-section` / `trailing-weeks` | 分段分隔符、节次后的单双与说明 |
| `hole-row` / `single-short-row` | 空洞与单行短表 |
| `time-extras` | 「每周三」、节次后的说明与单双 |
| `calendar-other-term` / `calendar-other-date` / `stated-term-bad-date` / `stated-two-terms` | 周历学期核对 |
| `season1-*` / `season2-*` / `season3-*` | 三个学期月份范围的两端与界外 |

## 10. 变异测试与对跑（周次解析正式版 `final/weeks-6e9f87e1.js`，取字函数 270b1658）

变异 104 处全部变红：parse.js 71 处跑 `check.js`（周次与节次文字、表头与列映射、网格、周历与三个学期月份范围每个端点），extract.js 33 处跑对应冒烟场景（超时、学期、iframe、取字、表头认法、隐藏行列、tbody、周历标题）。

与上游同输入对跑：复审的常规 400 张（15024 门次）0 差异、0「不是常见格式」、0 格数提醒；单条周次 20000 组 0 差异（不含「单个周数与单双对不上」：本件保留该周，上游丢掉）。

复审的网格 34 类各 200 张，真值取 Edge 排版后的列：静默错天、有星期却漏导、未点名漏导、整表报错、上游对而本件错全部为 0；只有落在没有星期的列里的课点名不导入。

## 11. 冒烟记录

`.test/port-batch46/juwp/smoke.py all`（Edge）：**59/59 OK**（2 组并行）。

- 正常：81 与 8080 端口、隐藏改密框、下拉框改了没查询、无 selected、首项「请选择」、同源 iframe 里的上学期课表、周历 500、周历标题或正文标题是别的学期、标题行里写着「本周日程表」、表头跨两行、松散标签里的周历标题、正文标题是本学期、标题带「当前学期」、周历下拉框停在别的学期但日期正确（照常采用）、路径带 `;jsessionid`。
- 拦截：登录页、CAS 主机、外校主机、8443 端口。
- 失败：请求中断、跨域 302、401、403、500、返回登录页。
- 真实本地慢站：课表不回响应头 / 半截正文 → 约 8 秒报错；周历两种 → 约 8 秒后放弃周历。

## 12. 已知风险与未验证项

- **统一认证登录后实际落在哪个端口，未核实。** 任务卡要求如此写明。本件不写死端口、跟页面走，因此两种落点都能用；但若统一认证回跳的是 81 以外的未知端口，`allowedHost` 会报「请在江西水利电力大学教务系统中执行导入」。需要真实账号才能确认。
- **没有真实教务页面 dump。** `fixtures` 是合成的；周次写法与真实页面的排版差异（字段顺序、空白、`<br>`）只按上游判据与 hnu 件的真实 dump 推断。换成真实 dump 才算数。
- **跨域 302**：`juwp-302-cas` 用本地真实站点跳到认证主机并带 CORS 头，覆盖「落到别的主机 → 登录已失效」。真实认证页若不带 CORS 头，浏览器直接拦下，走「连不上教务系统」分支。
- **`check.js` 的 `[提示]`**：extract.js 含 `password` 字样，是 `userPassword` 元素 id（只判断存在与可见，不读值），已确认不外发。
- **20 秒预算的边界**：超时走 `Promise.race`，若浏览器不支持 `AbortController` 则底层请求仍会在后台跑完，只是结果被丢弃；不影响数据安全（不写、不外发）。
- **`minAppVersionCode` 写 11**，与 `hnu` 一致（手册 §5.1：只多写 warnings，可降级）。
- **`initial` 写 `J`**（江西）。多音字风险：「江西」读 jiāng xī，首字母 J 正确。

## 13. 已知限制（复审查出，只在构造页面里出现，按手册 §3.1 不改）

- 别学期的周历标题写在 a、li、label、legend 里认不出；月份碰巧合得上时照常采用，上游相同。
- 用 `<p>` 分段的周次会粘在一起（`1,3｜5周` 只剩第 1 周，有提醒），上游相同。
- 靠样式表类名隐藏的文字认不出，会混进课名、老师，上游相同。
- 页面有两张课表、第一张为空时报没有课程，上游也导不出。
- `1-16周(1-2节)`、`共16周 1-16周`、`1-16周(共16周)`、`(1-8周),(10-16周)` 会提醒「不是常见格式」，周次读得对。

第六轮复审后改了一行：表头左上角写「星期 日期」（中间有空格）不再认成星期日，由主调度改并用复审脚本复跑。

## 签名

0x7E7-2023（批次四十六移植，2026-12-30）
