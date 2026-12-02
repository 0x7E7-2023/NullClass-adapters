# 安全审计 —— 安徽中医药高等专科学校（青果教务 v2；`xkjg.wdkb.jsp` 控制页 + `wsxk.xskcb10319.jsp` 课表 HTML + 12 节固定时间表）

> **宿主策略更新（2026-11-09）**：现行策略对所有适配器一律不自动断网：不拦截网页请求或导航，也不改写页面网络接口。`allowHosts` 用于请求目标声明、桥注入和宿主图片下载。

审计对象：`jw-adapters/ahzyygz/` 下的 `extract.js`（679 行）/ `parse.js`（869 行）/ `manifest.json`，移植自上游 `shiguang_warehouse` 的 `resources/AHZYYGZ/AHZYYGZ.js`（423 行，`AHZYYGZ_01`；快照 `30a1a15`，2026-12-01；脚本提交 `1fe584c`，2026-08-23；MIT，作者 `glxgo`）。上游同目录 `adapters.yaml` 的 `import_url` 为 `https://authserver.ahzyygz.edu.cn/authserver/login?service=http://jwxt.ahzyygz.edu.cn/ahzyygzjw/caslogin`，原样作为 `manifest.json` 的 `loginUrl`，主调度确定 `scheduleUrlHint` 为 `http://jwxt.ahzyygz.edu.cn/ahzyygzjw/student/xkjg.wdkb.jsp?menucode=S20301`、`allowHosts` 为 `["jwxt.ahzyygz.edu.cn"]`。

审计方式：逐行核对上游脚本与移植件；`check.js` 自检（8 对手推期望 fixture 用 Rhino 1.8.0 实跑、载荷校验、ES5 与控制字节扫描、`allowHosts` 检查）；`extract.js` 用 Playwright 在系统 Edge 内核实跑 18 个场景（`.test/port-batch40/ahzyygz/smoke.py`，全部请求拦截在内存假站，不联网），并把输出交给 Rhino 实跑 `parse.js`；临时目录变异测试 5 处。扫描结果：

- 绝对 URL：仅 `extract.js`、`parse.js` 头部注释写有上游仓库链接（非请求目标）。`extract.js` 所有请求地址均由 `window.location.origin` 与推导的目录前缀拼出；代码里写死的教务主机名 `jwxt.ahzyygz.edu.cn` 仅用于判断当前页面主机。
- 网络调用：仅 `extract.js` 内两处同源 `fetch`（`resolveControlAndTerm` L402、`fetchSchedule` L621）。`parse.js` 无任何网络调用。
- 凭据、本地存储、动态执行、信标、WebSocket、`new Image`：全部无命中。`check.js` 提示 `extract.js` 出现 `password` 字样来自 `hasVisibleLoginInLiveDoc()`（L134）与 `looksLikeLoginDoc()`（L171）的选择器 `input[type="password"]`，以及 `decodeScheduleBuffer()`（L608）对离线登录响应的探测，仅用于判断页面或离线响应是不是登录页，不读取、不存储、不发送输入框的值。
- 内部学号（`xh`）：从控制页 HTML 或课表框架/当前页 URL 的 `params` 参数 Base64 解码读取后，仅用于拼接发往本校课表接口的 Base64 `params`（`fetchSchedule` L634），不写入返回数据、报错信息或日志。
- 上游宿主桥调用（`showAlert`、`showSingleSelection`、`showToast`、`saveCourseConfig`、`savePresetTimeSlots`、`saveImportedCourses`、`notifyTaskCompletion`）：移植件不调用任何桥。

## 1. 与模板 `fzacc` / `tsu` 的主要差异

1. **目录前缀推导与入口**：`tsu` 无子目录前缀；`fzacc` 兜底 `/fzyhjw/`；`ahzyygz` 按任务卡要求由 `pathPrefix()`（L46）匹配 `pathname` 首段 `/^(\/[^\/]+)\//` 且排除 `/student`，默认兜底 `/ahzyygzjw`（同时允许 `http:` 与 `https:` 协议）。`loginUrl` 为统一认证 CAS 地址，`allowHosts` 声明 `["jwxt.ahzyygz.edu.cn"]`。
2. **学期与内部学号来源**：`fzacc` 调 `showYearTerm.action`；`tsu` 调 `getDropLists.action` 与 `xkjg.wdkb.jsp` 取 `#xh`；`ahzyygz` 照本校上游递归查找页面/同源框架的 `#xnxq`（找不到再 GET `student/xkjg.wdkb.jsp?menucode=S20301`），**不弹窗**，按 `page` > `selected` > `first` 自动选定学期；`xh` 从控制页 HTML 中的 `wsxk.xskcb10319.jsp?params=` 链接或框架/当前页 `params` 解码获取，并支持直接复用同源 `#mytable` 框架。
3. **行筛选与 `rawLines` 文本回落**：`fzacc` 要求 `cells.length >= 8` 且只交出 `courses`/`stray`；`ahzyygz` 按上游规则允许 `cells.length >= 7`（兼容左列跨行的课表），无课程 `div` 但格内含 `[` 时额外提取 `rawLines` 交给 `parse.js` 做多行 `timeIndices` 扫描与单行格式兜底，且缺课名时必须跳过并计数提醒（绝不生成「未知课程」）。
4. **节次时间表与零课间校验**：`ahzyygz` 无 V14 与校历接口，`parse.js` 逐节照抄本校上游 12 节固定表（第 10 节 `19:00-20:00`、第 11 节 `20:00-21:00`，零课间），使用 `prevEnd <= curStart` 校验，超过 12 节按 H3 顺推到第 13 节（`22:35-23:20`）、第 14 节越 `23:59` 截停并提醒。
5. **开学日决策**：无 V14 与校历请求，`parse.js` 的 `estimateStart()`（L155）直接按学期锚点推算（`xq=0` 取 `xn-09-01` 所在周周一，`xq=1` 取 `(xn+1)-02-20` 所在周周一，其余取当前日期所在周周一）并必定提醒。

## 2. 请求清单（与代码逐条对应）

| 谁 | 方法 | 地址 | 干什么 | 超时与失败处理 |
|---|---|---|---|---|
| `extract.js` `resolveControlAndTerm`（L402） | GET | `<root>/student/xkjg.wdkb.jsp?menucode=S20301`（若页面或同源框架已有 `#xnxq` 则零请求跳过） | 读取 `#xnxq` 学期选择器及页面内 `wsxk.xskcb10319.jsp?params=...` 中的内部学号 `xh`；按响应头 `charset` 解码（无头时优先 `utf-8` 严格解码失败再退 `gbk`） | 8 秒超时（`AbortController` + 读取超时）；非 2xx、跳转登录路径、含「凭证已失效」或离线登录表单直接抛错；无 `#xnxq` 或无 `xh` 抛提示 |
| `extract.js` `fetchSchedule`（L621） | GET | `<root>/student/wsxk.xskcb10319.jsp?params=<encodeURIComponent(b64('xn=...&xq=...&xh=...'))>`（若同源框架已有对应学期的 `#mytable` 则零请求跳过） | 取课表 HTML（按响应头 `charset` 或默认 `gbk`、必要时互退 `utf-8` 解码），定位 `#mytable` 或最内层含「星期一」可见表格，提取末尾 7 格课程块、`rawLines` 或 `stray` | 8 秒超时；非 2xx 抛错误码；含「凭证已失效」、跳转登录或离线 HTML 含非隐藏登录表单抛登录失效；无表设 `hasTable=false` |

**`allowHosts` 与 `scheduleUrlHint`**：`loginUrl` 位于 `authserver.ahzyygz.edu.cn`，教务请求发往当前页面同源 `jwxt.ahzyygz.edu.cn`，故 `allowHosts` 为 `["jwxt.ahzyygz.edu.cn"]`；`scheduleUrlHint` 为 `http://jwxt.ahzyygz.edu.cn/ahzyygzjw/student/xkjg.wdkb.jsp?menucode=S20301`。

**零请求保护**（`extract.js` L659-664）：仅检查 `pathname` 是否含登录路径片段（`isLoginPath` L86，不扫 `search`/`href`，放行 `?loginFrom=portal`）、当前页（含可见同源 `iframe`/`frame`）是否存在**可见**密码框或登录表单（`hasVisibleLoginInLiveDoc` L134，过滤隐藏弹窗），以及协议/主机是否为 `http:`/`https:` 且主机名等于 `jwxt.ahzyygz.edu.cn`；任一不满足时在发出任何请求前直接抛出大白话提示。

## 3. 读了什么与交出什么（逐字段白名单）

`extract.js`（L672-676）交出的对象仅包含以下三个顶层键：

| 键 | 白名单字段 | 用途 |
|---|---|---|
| `term` | `{ xn, xq, name, source, count }`（4 位学年、`'0'`/`'1'`、≤40 字学期名、`'page'`/`'selected'`/`'first'`、选项数） | 确定学年学期、学期名称与来源提醒 |
| `hasTable` | 布尔值（是否找到 `#mytable` 或含「星期一」的可见课表 `table`） | 区分无课表页与空课表 |
| `cells` | `[{ d, courses?, rawLines?, stray? }]`（`d` 为 1..7，`courses`/`rawLines` 每行 ≤200 字，`stray` ≤20 字） | 解析课程、文本回落与异常格子提醒 |

**不带出**：`xh`（仅在 `fetchSchedule` 拼入 `params`）、页眉/表格内学生姓名、学号、身份证号、手机号、非课表行、单元格 `onclick`/`title`/`id` 等属性、隐藏祖先或隐藏子节点文本。`smoke.py` 对 `SECRETS` 与 `INTERNAL_ID` 在请求和输出中逐一断言零泄漏。

## 4. 移植改动清单（对应 `extract.js` / `parse.js` 文件头）

| # | 文件 | 改动 | 理由 |
|---|---|---|---|
| E1 | extract | 学期自动选择与 `xh` 隐私隔离 | 去掉弹窗交互，按 `page` > `selected` > `first` 自动选择；`xh` 只拼入课表请求，绝不写入输出或报错 |
| E2 | extract | 只取数交 `parse.js` | CI 仅能运行 `parse.js`，将周次/节次/文本回落/合并/12 节表/开学日推算全部移入 `parse.js` |
| E3 | extract | 前缀推导与零请求守卫 | 按任务卡匹配 `/^(\/[^\/]+)\//` 且非 `/student` 兜底 `/ahzyygzjw`；只认 `pathname` 登录路径与可见密码框/表单，放行 `?loginFrom=portal` 与隐藏改密弹窗 |
| E4 | extract | 编码互退与隐藏元素过滤 | 控制页 `utf-8`/`gbk`、课表页 `gbk`/`utf-8` 互退解码；跳过隐藏节点并限制文本长度 |
| E5 | extract | 8 秒超时 | 为 `fetch` 与 `arrayBuffer` 增加 8 秒超时，防止宿主长时间卡死 |
| E6 | extract | 删除上游宿主桥调用 | 由空课宿主统一接管课程、学期与节次时间持久化 |
| P1 | parse | 课程块与 `rawLines` 文本回落 | 兼容 `[1-2]`、`[01-02节]`、`[5]`；按 `timeIndices` 扫描多行（不吃下一条课名）与单行格式；缺课名跳过并计数提醒，严禁产出「未知课程」 |
| P2 | parse | 占位词清洗与数字教室保留 | `未知`/`待定`/`暂无`/`无` 等占位词转 `null` 并提醒，多行教师过滤占位词并用「、」合并，`1-101` 等数字教室原样保留 |
| P3 | parse | 周次全写法解析与逗号组隔离 | 完整支持单双前后缀、裸单双（逗号组内就近绑定不跨逗号误粘）、`(单双)` 保留在同一组、`共 N 周` 仅剥备注、节次混入摘除、逆序与超 30 周处理 |
| P4 | parse | 12 节固定表与 H3 补齐 | 逐节照抄本校 12 节表（第 10-11 节零课间，`prevEnd <= curStart`），超 12 节按 H3 顺推到第 13 节，第 14 节越 23:59 截停并提醒 |
| P5 | parse | 开学日推算与提醒收口 | 按学期锚点推算开学日并必定提醒；总周数默认 20 最高抬至 30；动态原文过 `shortName`（≤20 字），超 20 条时第 20 条准确汇总剩余条数 |

## 5. 移植手册 §5 八条逐条结论

| # | 检查项 | 结论 |
|---|---|---|
| 1 | 不碰凭据 | 通过。不读密码框值、`localStorage`、`sessionStorage` 或 `Cookie`；仅用 `credentials: 'include'`。`xh` 仅拼入本校课表请求 `params`，绝不输出。 |
| 2 | 不外发 | 通过。仅第 2 节两处同源请求；`parse.js` 纯转换；无信标、WebSocket、`new Image`。 |
| 3 | 请求域可控 | 通过。所有请求基于 `window.location.origin` 拼出，仅访问 `jwxt.ahzyygz.edu.cn`（已在 `allowHosts` 声明）。 |
| 4 | 只读课表 | 通过。仅访问控制页 `xkjg.wdkb.jsp` 与课表页 `wsxk.xskcb10319.jsp`；不访问成绩、学籍、缴费。 |
| 5 | 不埋点 | 通过。无统计、上报、遥测代码。 |
| 6 | 不 eval 远程代码 | 通过。无 `eval`、`new Function`；`DOMParser` 解析离线片段不执行脚本。 |
| 7 | 不写页面 | 通过。不修改页面 DOM、表单或属性；只读控件 `value` 与内存 `DOMParser`。 |
| 8 | 不依赖秘密 | 通过。无硬编码学号、口令、密钥。 |

## 6. 变异测试记录

在临时目录 `C:/Users/23703/AppData/Local/Temp/ahzyygz-port40/` 副本对 `parse.js` 逐项注入 5 处故障，跑 `check.js` 全部变红（`RESULT: FAIL`），测试后已清理删除临时目录：

| 编号 | 改坏的位置 | 变红的 fixture |
|---|---|---|
| m1 | 禁用 `missingNameCount` 缺课名拦截（`if (false)`） | `text-fallback` DIFF、`overflow` DIFF |
| m2 | `cleanField` 不再过滤占位词 | `missing-and-dirty` DIFF |
| m3 | 去掉 H3 顺推 `23:59` 越界截停判断 | `h3-extend` DIFF、`overflow` DIFF |
| m4 | 溢出计数漏算第 20 条（`warnings.length - MAX_WARNINGS`） | `overflow` DIFF |
| m5 | 去掉逗号组切分直接整串绑定裸单/双 | `weeks-forms` DIFF |

## 7. 冒烟记录

运行 `$env:NC_PW_CHANNEL='msedge'; python -I -X utf8 D:/NullClass/.test/port-batch40/ahzyygz/smoke.py all`，**18/18 OK**：
- HTTP / HTTPS 与同源 iframe：`http-iframe`（零网络请求）、`https-remote`、`iframe-page-switch`（`source: 'page'`）、`no-selected-first`（`source: 'first'`）
- 前缀推导与编码回落：`custom-prefix`（`/customjw`）、`student-prefix-fallback`（`/student` 退回 `/ahzyygzjw`）、`gbk-control-utf8-sched`（含跨行 7 格与 `rawLines` 多行/单行回落、缺课名跳过）
- 登录与越界保护：`hidden-password-portal`（`?loginFrom=portal` 与隐藏改密弹窗放行）、`login-root-form`、`login-cas`、`login-path`、`external-host`（后四者零请求直接报错）
- 异常与空表：`empty-schedule`、`no-table`、`expired-text`、`expired-form`、`control-login-redirect`、`status-500`

## 8. 已知风险与未验证项

- **无本校真实账号与真实页面样本**：当前所有 fixture（8 对）与冒烟页面均为按上游代码合成，真实教务页面若存在未预见的表结构变化（如非标准 `rowspan`/`colspan`、不同学号链接格式或其它登录失效提示文案），可能出现少课或无法自动提取学号。
- **开学日固定推算**：上游未提供校历或周课表日期接口，开学日均按第一学期 9 月 1 日所在周周一、第二学期 2 月 20 日所在周周一推算，若当年校历提前或延后需由学生在「学期管理」核对修改。
- **单行 200 字截断与 `TextDecoder('gbk')`**：依赖浏览器支持 GBK 解码（Android System WebView 支持）；极端长文本行超过 200 字会被截断。

## 9. 签名

0x7E7-2023（批次四十移植，2026-12-02）
