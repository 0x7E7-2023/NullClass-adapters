# 安全审计 —— 重庆电力高等专科学校（正方教务，jwglxt）

审计对象：`jw-adapters/cqepc-edu/` 下的 `extract.js`（338 行）/ `parse.js`（957 行）/ `manifest.json`（104 行），以及它们移植自的上游脚本
`shiguang_warehouse` 的 `CQEPC/cqepc.js`（上游快照 `63a6482`，MIT，作者 16Mu；本地只读快照 `resources/CQEPC/`，快照提交 `6e802a4`，2026-12-28）。

审计方式：逐行读上游脚本 + 逐行读移植件，跑移植手册 §5 的静态扫描（check.js 同口径），再用浏览器冒烟（Edge，全部请求 route 拦截，不联网）验证取数行为与隐私字段不外带。

## 0. 出处与移植范围

- 上游 `cqepc.js` 是拾光课程表的脚本：弹窗选学年学期、取课表、取学期校历、取作息、写入课表与配置，末尾自执行 `runImportFlow()`。
- 本移植只保留**取课表**：课表接口、学期周次校历、节次作息；弹窗、保存、跳转、提示、学分、考试全部去掉（任务卡要点 2）。
- 与 `cqepc`（重庆航天职业技术学院，`jw.cqepc.cn`）**不是同一所学校**，本 key 不复用它的任何主机名（任务卡要点 1）。
- 入口 `loginUrl` 用 `adapters.yaml` 的 `import_url` 原值（CAS 登录页，`service` 为 http 的课表页）。

## 1. 请求域与请求清单（与代码逐条对应）

| 谁 | 方法 | 地址（同源，由当前页面拼出） | 干什么 | 取不到时 |
|---|---|---|---|---|
| extract.js `currentTerm` | GET | `/jwglxt/kbcx/xskbcx_cxXskbcxIndex.html?gnmkdm=N2151&layout=default` | 读学年学期下拉框；**本页或同源可见 iframe 里已有就跳过** | 报错，提示重新登录 |
| extract.js `fetchTimetable` | POST | `/jwglxt/kbcx/xskbcx_cxXsgrkb.html?gnmkdm=N2151` | 取课表 JSON（请求体与上游一致：`xnm / xqm / kzlx=ck / xsdm= / kclbdm=`） | 报错 |
| extract.js `optionalJson` | POST | `/jwglxt/jzgl/skxxMobile_cxRsdjc.html?gnmkdm=N2154`，体含 `xqh_id=1` | 取节次作息 | 交空数组，parse 回落并在提醒里说明 |
| extract.js `optionalJson` | POST | `/jwglxt/kbcx/xskbcxZccx_cxZcByXnxq.html?gnmkdm=N2154` | 取学期周次校历（定开学日、总周数） | 交空数组，parse 推算并说明 |

- **主机只有一个**：`jwxt.cqepc.edu.cn`，由 `window.location` 同源拼出。入口守卫 `onOwnHost()` 只放行这台主机（协议 http/https 都认）；其它主机直接报错、不发请求。
- **`allowHosts` 为 `["jwxt.cqepc.edu.cn"]`**（任务卡指定，与 `loginUrl` 主机一致，即本校教务主机）。不写通配。
- 全部 `fetch` 只在 `extract.js` 的 `request()` 里出现；`parse.js` 无网络调用。
- 单请求 8 秒超时，计时器在正文读完（或失败）后才清；没有 `AbortController` 时靠计时器放弃等待。节次时间与校历并行，另限 6 秒且不超过整段 19 秒的余量（前两个请求各最多 8 秒）。

## 2. 读了什么、交出什么（逐字段白名单）

**读页面**：本页或同源可见 iframe 的 `#xnm` / `#xqm`（浏览器当前选中项；看不出时取第一项并标 `guessed`），以及登录判断用的可见性。不读 localStorage / sessionStorage / cookie。

| 字段 | 来源 | 白名单 |
|---|---|---|
| `term` | 下拉框 | `xnm` / `xqm` / `xnmText` / `xqmText` / `guessed` |
| `today` | 本地日期 | 一个日期串 |
| `raw.kbList` | 课表 JSON | `kcmc` / `xm` / `cdmc` / `xqj` / `jcs` / `zcd` |
| `raw.sjkList` | 课表 JSON（集中实践课） | `kcmc` |
| `total` | 课表 JSON 的记录总数 | 数字，取不到为 `null` |
| `periodTimes` | 节次时间请求 | `jcmc` / `qssj` / `jssj`；取不到为空数组 |
| `calendar` | 周次校历请求 | `zs` / `zsmc` / `zrq` / `zcrq` / `rq` / `ksrq`；取不到为空数组 |

学号、姓名、身份证号、手机号、`xsxx` 等不带出（冒烟 `SECRETS` 检查）。parse.js 只交标准载荷，`warnings` ≤20 条、每条 ≤200 字。

## 3. 移植手册 §5 八条逐条结论

| # | 检查项 | 结论 |
|---|---|---|
| 1 | 不碰凭据 | 通过。不读密码框的值、不读令牌、不存储；登录由用户在页面完成。`extract.js` 里 `password` 只出现在 `input[type="password"]` 选择器，用来判断是否还在登录页。 |
| 2 | 不外发 | 通过。`extract.js` 无 `sendBeacon` / `WebSocket` / `new Image` / XHR；`fetch` 只打本校主机；冒烟 `external` 场景验证跨站不发请求。 |
| 3 | 请求域可控 | 通过。`allowHosts` = `["jwxt.cqepc.edu.cn"]`，无通配；静态扫描确认代码里的绝对主机仅 `jwxt.cqepc.edu.cn`（check.js 的 `extract.js 代码里出现了未在 allowHosts 声明的主机` 检查通过）。 |
| 4 | 只读课表 | 通过。只请求 §1 的四个地址（课表首页按需、课表、节次时间、周次校历）；成绩、学籍、个人信息**不请求**；学分、考试不取。 |
| 5 | 不埋点 | 通过。无统计、上报、遥测。 |
| 6 | 不 eval 远程代码 | 通过。无 `eval` / `new Function`；check.js 静态扫描通过。 |
| 7 | 不写页面 | 通过。不写 DOM、不改表单、不触发提交；只读 `querySelector` / `getClientRects` / `getComputedStyle`。 |
| 8 | 不依赖输入之外的秘密 | 通过。无硬编码密钥、学号、令牌；`XQH_ID = '1'` 是校区号，不是秘密（见 §8 第 2 条）。 |

## 4. 与模板的主要差异

- 模板 `hueb` 用当前页面 origin（写死 WebVPN 主机的是它的上游）；本件同样用同源地址，另加本校主机的入口守卫。
- 模板 `hueb` 的 `extract.js` 在 `request()` 里统一带 `Content-Type / X-Requested-With / Accept` 头，本件沿用此写法。
- 模板 `hueb` 不设请求超时；本件单请求 8 秒，节次时间与校历另限 6 秒且不超过整段 19 秒的余量。
- 模板 `hueb` 的节次作息优先取 `cxRjc`（菜单号 N2151）；本件按上游实际写法取 `skxxMobile_cxRsdjc`（菜单号 N2154），并在无数据时回落上游 12 节表。
- 模板 `hueb` 的周次解析有较多分支；本件逐字符解析周次，「单/双」按归属规则处理。

## 5. 上游删改清单及理由

- 去掉开场弹窗、学年学期选择、`save*` / `showToast` / `notifyTaskCompletion`、学分、考试（任务卡要点 2）。
- 开学日：周序号认 `zs` / `zsmc` / `zcrq` 里的阿拉伯数字和一到三十的中文数字；没有第 1 周那一行时按最小周序号反推；完全没有周序号时要求各行正好差 7 天。周日排起取次日（星期一），其余往前回退到星期一并提醒。没有周序号时提醒写明第 1 周是按最早一行猜的。第 1 周须落在第一学期 8-10 月、第二学期次年 1-4 月、夏季学期次年 6-8 月，否则开学日与周数都不用。
- 节次时间：坏行（午休、第 0 节、缺时间、起止颠倒）跳过、重复去重（上游同样跳过与去重，但收第 0 节）；同一节两个时间或先后重叠算「有误」整表不用。缺节依次用本校 12 节表、空课内置表、顺推。
- 周次：末尾单双只向前作用到写了「周」或已带标记的段为止，单独一个周数与单双对不上时保留（`6,9-15周(单)`、`8周(单)`）。空格后紧贴数字的标记归后一段（`1-8周 单9-16周`），同一段前后重复写同一个标记只算一次。括号备注里写明的单双周照用；「共 N 周/次/学时」和「3,4节」先摘掉。第 0 周、首大于尾、认不出的段单独丢掉并点名，其余段照常（节次同样按段判断）；写明「除第几周、停课、无课」一类的整条不导入。
- 节次：认连写、「第1节-第4节」与带「节」「,」的写法，不连续拆段（上游取首尾两个数）。
- 缺教师或教室的课保留（上游整行丢）；集中实践课只在提醒里点名（上游不读）。
- 全部没导入时先列全部原因和条数，剩余长度放课名（放不下写「等」），末尾处理办法保留，200 字内。

### 与上游函数随机对跑（node 抽出上游原函数，固定种子）

| 项 | 样本 / 结果 | 剩余差异 |
|---|---|---|
| 周次，规范写法（含「共 8 周」后缀） | 20000 / 零差异 | 无 |
| 周次，脏写法 | 20000 条，整条取不到而上游取到 1345 条 | 读不出 / 超 30 周 / 第 0 周；上游不认前缀单双与「至」、把「3组」当周。分类按正则粗分、每类抽看几例。此行数字是收尾改动之前测的；改后 `8周(单周上机)` 保留第 8 周 |
| 校历开学日（真值已知） | 5000 条，与上游一致 2076；本件对而上游错或取不到 2739 | 185 条两边都错：没有周序号且从第 3 周列起。上游对而本件错 0 条 |
| 节次 | 5000 / 一致 1696，上游取到而本件丢 0 | 上游丢本件认 2764（逗号、空格、带「节」、带「上午」的段单独丢）；本件拆不连续段 540 |
| 节次时间 | 3000 / 一致 2736 | 上游收第 0 节 131；同节两个时间本件整表不用 133（上游取先到的） |

收尾改动（区间节次、空格后读不出的段、坏段前后的标记）另以生成真值核对 6000 条，周次、节次、星期全部相符；复审用正常课表 1000 份、规范周次 20000 条与上游对跑零差异。

最后一次改动（空格后的标记、重复标记、单独周数）在上述复审之后，没有再复审：19 对 fixture 与 19 个冒烟场景重跑通过，并与批次四十六的统一周次解析（`.test/port-batch46/weeks.js`）用 60000 条脏写法对比，抽看的差异都是本件丢段并点名。

## 6. 变异测试记录（副本 `%TEMP%/cqepc-edu-port46/mut/cqepc-edu`，跑完已删）

| 变异（parse.js） | 变红的用例 |
|---|---|
| 不认中文周序号 | calendar-chinese |
| 不按周序号反推 | calendar-week3 |
| 不核对相邻 7 天 | calendar-unreadable |
| 周日排起往前回退 | week-ranges、calendar-chinese |
| 括号单双整组丢掉 | week-notes |
| 共 N 次不剥 | week-notes |
| 逗号节次不摘 | week-notes |
| 单独周数也过滤 | week-notes |
| 坏周次段整条丢 | week-notes |
| 坏时间段整条丢 | week-notes |
| 末尾标记不看「周」 | week-ranges |
| 不用本校表补缺 | 11 对变红 |
| 不取实践课 | overflow、sections-partial-periods |
| 猜学期不提醒 | sections-partial-periods |
| 单双判反 | basic、week-markers、week-ranges、week-notes |
| 「节-」不还原成区间 | partial-segments |
| 周三排起往后取周一 | partial-segments、calendar-weekday |
| 空格后读不出的字连前段一起丢 | partial-segments |
| 坏段前的标记落到前一段 | partial-segments |
| 空格后的标记归前一段 | week-markers |
| 重复标记推给后一段 | week-markers |
| 坏段不隔开后面的标记 | partial-segments |
| 不看学期月份 | calendar-month |
| 排除说明照常导入 | partial-segments |
| 猜的第 1 周不说明 | calendar-unnumbered |

extract.js 的变异由复审在副本上做过 14 处（超时、学期取法、iframe、白名单、守卫等），全部被冒烟发现。

## 7. 冒烟记录（`.test/port-batch46/cqepc-edu/smoke.py`，Edge，不联网）

19/19 OK（分两批跑：12 + 7）。
- route 拦截：main、index-fetch、calendar-missing、periods-fail、hidden-pwd、login-path、visible-pwd、external、net-fail、iframe、switched（改下拉框后提取）、guessed。
- 真实本地慢站：slow-index / slow-kb / half-kb（8.0 秒报错）、cut-kb（连接断开）、hang-calendar 与 half-calendar-old（无 AbortController；6.0 秒后照常导入）、slow-worst（首页、课表各 7 秒 + 校历不回，19.0 秒导入）。

## 8. 已知风险与未验证项

1. **没有周序号的校历**：各行正好差 7 天就把最早一行当第 1 周（上游取首行）；校历若不是从第 1 周列起，开学日会偏晚，提醒里写明这一点并请用户核对。
2. **`XQH_ID = '1'` 写死**：上游同样写死；多校区时节次时间可能取错（extract.js 里有 `shortcut:` 注释）。
3. **未用真实抓取数据**：fixture 是合成的，课程、教师、教室均为虚构；expected 由规则手推，不是 parse.js 输出存档。真实教务的字段形状与分隔符（如周次写法）未验证。
4. **节次时间请求菜单号**：沿用上游 `N2154`，未在真实教务验证；取不到回落本校 12 节并提醒。
5. **CAS 登录与 http service**：入口守卫同时接受 http 与 https；真实登录流程未在真机验证。
6. **不在移植件内改上游的 `cqepc` key**：未触碰 `jw-adapters/cqepc/`，符合任务卡硬约束。

签名：`0x7E7-2023`（批次四十六移植，2026-12-30）
