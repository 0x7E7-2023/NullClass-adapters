# 安全审计 —— 信阳农林学院（青果教务 v2；控制页与课表页提取 + 春夏/秋冬两套 10 节表）

> **宿主策略更新（2026-11-09）**：现行策略对所有适配器一律不自动断网：不拦截网页请求或导航，也不改写页面网络接口。`allowHosts` 用于请求目标声明、桥注入和宿主图片下载。

审计对象：`jw-adapters/xyafu/` 下的 `extract.js`（701 行）/ `parse.js`（937 行）/ `manifest.json`（59 行），移植自上游 `shiguang_warehouse` 的 `resources/XYAFU/xyafu_01.js`（435 行，`XYAFU_01`；快照 `30a1a15`，2026-12-01；脚本提交 `1fe584c`，2026-08-23；MIT，作者 `glxgo`）。上游同目录 `resources/XYAFU/adapters.yaml` 的 `import_url` 为 `https://sso.xyafu.edu.cn/sso/login?service=https%3A%2F%2Fjwgl.xyafu.edu.cn%2Fcaslogin`，原样作为 `manifest.json` 的 `loginUrl`；`scheduleUrlHint` 为 `https://jwgl.xyafu.edu.cn/student/xkjg.wdkb.jsp?menucode=S20301`；`allowHosts` 为 `["jwgl.xyafu.edu.cn"]`。

审计方式：逐行核对上游脚本、`adapters.yaml` 与移植件；`check.js` 自检（8 对手推期望 fixture 用 Rhino 1.8.0 实跑、载荷校验、ES5 与控制字节扫描、`allowHosts` 检查）；`extract.js` 用 Playwright 在系统 Edge 内核实跑 18 个场景（`.test/port-batch40/xyafu/smoke.py`，全部请求拦截在内存假站，不联网），并把输出交给 Rhino 实跑 `parse.js`；临时目录变异测试 5 处。扫描结果：

- 绝对 URL：仅 `extract.js`（L6）、`parse.js`（L5）头部注释写有上游仓库地址（非请求目标）。`extract.js` 所有请求地址均由 `originOf()`（L36，即 `window.location.origin`）与相对路径常量 `CONTROL_PATH`（L29）、`SCHEDULE_PATH`（L30）拼出；代码里写死的教务主机名 `JW_HOST = 'jwgl.xyafu.edu.cn'`（L28）仅用于 `onJwHost()`（L190）判断当前页面主机。
- 网络调用：仅 `extract.js` 内两处同源 `GET` 请求（`loadControlState` L349、`loadScheduleCells` L657）。`parse.js` 无任何网络调用。
- 凭据、本地存储、动态执行、信标、WebSocket、`new Image`：全部无命中。`check.js` 提示 `extract.js` 出现 `password` 字样来自 `hasVisibleLoginInLiveDoc()`（L163）与 `looksLikeLoginDoc()`（L198）的选择器 `input[type="password"]`，仅用于判断当前页面或离线响应是不是登录页，不读取、不存储、不发送输入框的值。
- 内部学号（`xh`）：由 `readTermAndXh()`（L439-456）从控制页 HTML 的 `wsxk.xskcb10319.jsp?params=...` 正则或 `#mytable` frame / 当前页 `search` 的 `params` 解码读出后，**仅**用于在 `loadScheduleCells()`（L655-656）拼接发往同源 `wsxk.xskcb10319.jsp` 的 Base64 `params`，绝不写入返回 JSON、报错信息或日志。
- 上游宿主桥调用（`showAlert`、`showSingleSelection`、`saveCourseConfig`、`savePresetTimeSlots`、`saveImportedCourses`、`showToast`、`notifyTaskCompletion`）：移植件不调用任何桥。

## 1. 与模板 `fzacc` / `tsu` 的主要差异

1. **入口路径与域名**：`fzacc` 带 `/fzyhjw/` 目录前缀且 `loginUrl` 同源故 `allowHosts: []`；`xyafu` 入口通过统一身份认证 `sso.xyafu.edu.cn` 跳回根路径 `/` 下的 `jwgl.xyafu.edu.cn`，无子目录前缀（`originOf()` 直接拼 `/student/...`），`manifest.json` 显式配置 `allowHosts: ["jwgl.xyafu.edu.cn"]` 与 `scheduleUrlHint`。
2. **控制页与学号 `xh` 取法**：`fzacc` 调 `showYearTerm.action` 取 `{ xn, xqM, userCode }`，`tsu` 调 `getDropLists.action` 与 `xkjg.wdkb.jsp` `#xh`；`xyafu` 按本校上游 `XYAFU/xyafu_01.js`，先递归查找当前 `window` 及同源 `frames` 是否已有 `#xnxq`，没有再 `GET /student/xkjg.wdkb.jsp?menucode=S20301`，并从控制页 HTML 里的 `wsxk.xskcb10319.jsp?params=...`（或 `#mytable` frame / 当前页 URL `params`）Base64 解码提取 `xh`。
3. **无 V14 与校历请求**：本校上游无 `showLessonScheduleInfosV14.action` 和 `SchoolCalendar.show.jsp` 接口，仅保留控制页与课表页最多 2 次 `GET`（同源 iframe 均命中时 0 请求）；开学日统一按学期锚点（`xq=0` 取 `xn-09-01` 所在周周一，`xq=1` 取 `(xn+1)-02-20` 所在周周一，其余取 `today` 所在周周一）推算并固定提醒核对。
4. **两套硬编码 10 节表**：`fzacc` 优先依赖 V14 节次表，`tsu` 只输出冬令时一套；`xyafu` 按本校上游在 `parse.js` 逐节照抄春夏、秋冬两套 10 节时间表（按 `/第二学期|春|夏/.test(name0) || termXq === '1'` 自动选用其中一套），并在固定提醒中写明所选季节表与换季下午第 5 至 8 节半小时差异；超过 10 节按 H3 规则补齐。
5. **文本兜底支持**：除 `div[style*="padding-bottom"]` 与叶子 `div` 块外，`extract.js` 对含 `[` 但无课程 `div` 的单元格输出 `rawLines`，`parse.js` 的 `processRawLinesCell()`（L499）同时支持上游单行格式（`课名 周次[起-止] 地点`）与多行索引格式。

## 2. 请求清单（与代码逐条对应）

| 谁 | 方法 | 地址 | 干什么 | 超时与失败处理 |
|---|---|---|---|---|
| `extract.js` `loadControlState`（L349） | GET | `<origin>/student/xkjg.wdkb.jsp?menucode=S20301`（`credentials: 'include'`） | 仅当当前 `window` 及同源 `frames` 均未命中 `#xnxq` 时发起；按响应头 `charset` 或 `utf-8`/`gbk` 互退解码，读取 `#xnxq` 选项与嵌套链接里的 `params`（取 `xh`） | 8 秒超时（`AbortController` + `readBufferWithTimeout`）；非 2xx 抛错误码；落入登录路径、含「凭证已失效」或无 `#xnxq` 且命中非隐藏登录表单抛登录失效 |
| `extract.js` `loadScheduleCells`（L657） | GET | `<origin>/student/wsxk.xskcb10319.jsp?params=<encodeURIComponent(b64('xn='+xn+'&xq='+xq+'&xh='+xh))>`（`credentials: 'include'`） | 仅当同源 `#mytable` frame 不存在或 URL `params` 解码不含当前 `xn`/`xq` 时发起；按响应头 `charset` 或默认 `gbk`/`utf-8` 互退解码，提取课表单元格 | 8 秒超时；非 2xx 抛错误码；含「凭证已失效」、无课表且命中登录路径或非隐藏登录表单抛登录失效；无表设 `hasTable=false` |

**`allowHosts` 与 `scheduleUrlHint`**：`loginUrl` 指向 `sso.xyafu.edu.cn`，实际教务主机为 `jwgl.xyafu.edu.cn`，因此 `allowHosts` 声明为 `["jwgl.xyafu.edu.cn"]`；`scheduleUrlHint` 设为 `https://jwgl.xyafu.edu.cn/student/xkjg.wdkb.jsp?menucode=S20301`（控制页固定地址）。所有请求均基于 `originOf()` 拼出，绝不向 `sso.xyafu.edu.cn` 或外域发请求。

**零请求保护**（`extract.js` L682-687）：
- 主机非 `jwgl.xyafu.edu.cn`（`onJwHost()` L190，拒绝 `sso.xyafu.edu.cn` 及外校）；
- 或当前 `window.location.pathname` 含登录路径片段（`isLoginPath()` L114，不扫 query，放行 `?loginFrom=portal`）；
- 或当前页及可见同源 `iframe`/`frame` 内存在可见密码框或登录表单（`hasVisibleLoginInLiveDoc()` L160，使用 `getClientRects()` 与 `getComputedStyle()` 跳过隐藏改密弹窗）：
以上情况在发出任何 `fetch` 前直接抛出大白话提示。

## 3. 读了什么与交出什么（逐字段白名单）

`extract.js`（L693-698）交出的对象仅包含以下四个顶层键：

| 键 | 白名单字段 | 用途 |
|---|---|---|
| `term` | `{ xn, xq, name, source, count }`（4 位学年、`'0'`/`'1'`、学期名 ≤40 字、`'page'`/`'selected'`/`'first'`、有效选项数） | 确定学年学期、季节表判断与来源提醒 |
| `today` | `'YYYY-MM-DD'`（本地日期） | 非 `0`/`1` 短学期时回退推算周一开学日 |
| `hasTable` | 布尔值（`cells !== null`，是否找到含 `#mytable` 或「星期一」与 `[` 的课表 `table`） | 区分无课表页与空课表 |
| `cells` | `[{ d, courses }]` / `[{ d, rawLines }]` / `[{ d, stray }]`（`d` 为 1..7，`courses`/`rawLines` 每行 ≤200 字，`stray` ≤20 字） | 解析课程、文本兜底与异常格子提醒 |

**不带出**：学号 `xh`（仅在 `loadScheduleCells` 拼入同源课表 `params`）、控制页与课表页页眉里的学生姓名/身份证号/手机号、非课表行、`td`/`div` 的 `onclick`/`title`/`id` 等属性、隐藏元素文本（`display:none` / `visibility:hidden` / `hidden` / `aria-hidden="true"`）及 `<script>`/`<style>` 内容。`smoke.py` 对 `SECRETS` 与 `INTERNAL_XH` 在请求和输出中逐一断言零泄漏。

## 4. 上游删改清单与移植改动（对应 `extract.js` / `parse.js` 文件头）

| # | 文件 | 改动 | 理由 |
|---|---|---|---|
| E1 | extract | 取消弹窗，自动读取 `#xnxq` | 去掉 `showSingleSelection` 与 `showAlert`；按实时切换（`'page'`）> `hasAttribute('selected')`（`'selected'`）> 首项（`'first'`）选定学期并记录 `source`/`count` |
| E2 | extract | 只取数交 `parse.js` | CI 仅能运行 `parse.js`，将周次、节次、单行文本兜底、合并与两套 10 节表全移入 `parse.js` |
| E3 | extract | 入口零请求守卫与隐藏登录过滤 | 限制主机 `jwgl.xyafu.edu.cn`；只查 `pathname` 登录路径放行 `?loginFrom=portal`，实时文档用布局/样式过滤隐藏改密弹窗 |
| E4 | extract | 编码互退、隐藏节点过滤与 `xh` 隔离 | 控制页 `utf-8`/`gbk`、课表页 `gbk`/`utf-8` 按响应头与乱码/meta 互退；检查「凭证已失效」与离线登录表单；`xh` 不出函数外 |
| E5 | extract | 8 秒超时保护 | `fetchWithTimeout`（`AbortController`）与 `readBufferWithTimeout` 防弱网挂死 |
| E6 | extract | 删除全部上游宿主桥调用 | 由空课宿主统一接管课程、学期与节次时间持久化 |
| P1 | parse | 块内拆行、文本兜底与占位词处理 | 支持 `[1-2]`/`[01-02节]`/`[5]`、多行教师、`rawLines` 单/多行兜底；`cleanField` 排除 `未知`/`待定`/`暂无`/`无` 等占位词转 `null` 并汇总提醒，保留数字教室 `1-101` |
| P2 | parse | 周次全写法解析与分组归档 | 支持前缀/后缀/裸前置粘合单双、无逗号/全角/空格、段首带「第」、「共 N 周」仅剥备注、节次混入摘除、序号/备注括号、逆序/单双同写、超 1-30 丢弃；按「课名 + 教师」分组不合并不同教师 |
| P3 | parse | 逐节照抄两套 10 节表与 H3 补齐 | 按学期名或 `xq === '1'` 选用春夏/秋冬表并提醒换季半小时差异；超过 10 节先查内置 12 节同号表，接不上按课间 5 分钟、每节 45 分钟顺推，越过 23:59 截停 |
| P4 | parse | 学期锚点推算开学日与总周数 | `xq=0` → `xn-09-01` 所在周周一，`xq=1` → `(xn+1)-02-20` 所在周周一，其余按 `today` 所在周周一；总周数默认 20，课表更晚抬高至最多 30 |
| P5 | parse | 提醒截断与溢出计数修正 | 所有动态原文先过 `shortName`（≤20 字），单条 ≤200 字，超过 20 条时第 20 条替换为 `total - 19` |

## 5. 节次表逐节对照、提醒限长与开学日推算

`parse.js`（L42-66）逐节照抄 `XYAFU/xyafu_01.js`（L9-32）：

| 节次 | 春夏表（`/第二学期\|春\|夏/.test(name0) \|\| xq==='1'`） | 秋冬表（其余学期） | 上游一致性 |
|---|---|---|---|
| 第 1 节 | 08:00 - 08:45 | 08:00 - 08:45 | 完全一致 |
| 第 2 节 | 08:50 - 09:35 | 08:50 - 09:35 | 完全一致 |
| 第 3 节 | 10:00 - 10:45 | 10:00 - 10:45 | 完全一致 |
| 第 4 节 | 10:50 - 11:35 | 10:50 - 11:35 | 完全一致 |
| 第 5 节 | **14:30 - 15:15** | **14:00 - 14:45** | 完全一致 |
| 第 6 节 | **15:20 - 16:05** | **14:50 - 15:35** | 完全一致 |
| 第 7 节 | **16:30 - 17:15** | **16:00 - 16:45** | 完全一致 |
| 第 8 节 | **17:20 - 18:05** | **16:50 - 17:35** | 完全一致 |
| 第 9 节 | 19:00 - 19:45 | 19:00 - 19:45 | 完全一致 |
| 第 10 节 | 19:50 - 20:35 | 19:50 - 20:35 | 完全一致 |

- **超 10 节 H3 补齐**：因第 10 节下课时间为 `20:35`，内置 `DEFAULT_PERIOD_TIMES`（L69-82）第 11 节开始时间 `20:20 < 20:35` 接不上，故从第 11 节起按课间 5 分钟、每节 45 分钟顺推（11 节 `20:40-21:25`、12 节 `21:30-22:15`、13 节 `22:20-23:05`、14 节 `23:10-23:55`），第 15 节起顺推结束时间超过 `23:59` 即停止并生成提醒（`h3-extend`）。
- **提醒限长**：课名、学期名、备注原文、后缀原文、异常格子原文在拼接进 `warn()` 前全部过 `shortName()`（`NAME_TEXT_LIMIT = 20`），`warn()` 再做 `MAX_WARNING_TEXT = 200` 兜底；总条数超过 `MAX_WARNINGS = 20` 时保留前 19 条，第 20 条替换为「另有 N 条核对提示超出上限未显示…」（`N = warnings.length - 19`）。
- **开学日推算**：上游 `semesterStartDate: null` 不提供开学日；`estimateStart()`（L186）按 `xq='0'` 推 `xn-09-01` 所在周周一、`xq='1'` 推 `(xn+1)-02-20` 所在周周一、其余取 `today` 所在周周一，且每条导入必然输出开学日核对提醒。

## 6. 移植手册 §5 八条逐条结论

| # | 检查项 | 结论 |
|---|---|---|
| 1 | 不碰凭据 | 通过。不读密码框值、`localStorage` 或 `Cookie`，仅用 `credentials: 'include'`。`hasVisibleLoginInLiveDoc()`（L163）与 `looksLikeLoginDoc()`（L198）仅检查是否存在可见或非内联隐藏的登录元素，不读取输入值。`xh` 仅拼入同源课表请求 `params`，绝不外泄。 |
| 2 | 不外发 | 通过。全脚本仅第 2 节两处同源 `GET`；`parse.js` 为纯转换；无信标、WebSocket、`new Image`。 |
| 3 | 请求域可控 | 通过。所有请求基于 `originOf()` 拼出，`allowHosts: ["jwgl.xyafu.edu.cn"]`；未登录停留在 `sso.xyafu.edu.cn` 或外校时零请求报错。 |
| 4 | 只读课表 | 通过。仅读取控制页 `#xnxq`、参数里的 `xh` 与课表页 `#mytable`；不访问成绩、学籍、缴费或个人信息接口。 |
| 5 | 不埋点 | 通过。无统计、上报、遥测代码。 |
| 6 | 不 eval 远程代码 | 通过。无 `eval`、`new Function`；`DOMParser` 离线解析不执行脚本。 |
| 7 | 不写页面 | 通过。不修改页面 DOM、表单或属性；仅只读访问 `#xnxq`、`#mytable` 与 `window.frames`。 |
| 8 | 不依赖秘密 | 通过。无硬编码学号、口令、密钥。 |

## 7. fixtures 清单（8 对，全部人工手推期望）

| fixture | 覆盖场景 |
|---|---|
| `basic-autumn` | 第一学期秋冬 10 节表（14:00 起）、`08-31` 开学日推算、`[01-02节]` 与 `[5]` 单节、单双周、分段周次及同课连堂合并 |
| `spring-summer` | 第二学期（`xq=1`）春夏 10 节表（14:30 起）、`page` 实时切换来源、`2027-02-15` 开学日推算 |
| `text-fallback` | 无课程 `div` 格子的 `rawLines` 兜底（单行有地点/无地点、多行索引、两门无地点连续多行）与 `source=first` |
| `weeks-forms` | 21 门课覆盖单双前后缀、裸前置与粘合（`单1-8周(双) 9-22周`）、全角与空格、段首带第、`共 N 周`、节次混入、序号/备注括号、单双同写、逆序区间、超范围丢弃及总周数抬高到 22 |
| `h3-extend` | 排到第 15 节时以校内 10 节为底按 H3 顺推至第 14 节（`23:10-23:55`）、第 15 节越过 `23:59` 截停提醒、周次超 30 截顶 |
| `missing-and-dirty` | 缺项与占位词（`未知教师`/`暂无教室`/`待定`/`暂无`）转 `null` 并提醒、同课不同教师不合并、数字教室 `1-101` 保留、无时间行/无周次/无节次/超星期格/异常格提醒、非 `0`/`1` 学期按 `today` 推算 `2026-07-06` |
| `long-warnings` | 长课名、长括号备注、长后缀文字、长异常格、长学期名全部经 `shortName` 截到 20 字且每条提醒 ≤200 字 |
| `overflow` | 触发 21 条提醒，前 19 条正常展示、第 20 条替换为「另有 2 条核对提示超出上限未显示，请以教务系统为准核对」 |

## 8. 变异测试记录

在临时目录 `C:/Users/23703/AppData/Local/Temp/xyafu-port40/` 副本对 `parse.js` 逐项注入 5 处故障，跑 `check.js` 全部变红，测试后已清理删除临时目录：

| 编号 | 改坏的位置 | 变红的 fixture |
|---|---|---|
| m1 | 春夏表第 5 节时间改为秋冬表 `14:00-14:45` | `spring-summer` DIFF、`missing-and-dirty` DIFF（`RESULT: FAIL (2)`） |
| m2 | 去掉 `weeksOf` 中 `第N-M节` 节次剥离 | `weeks-forms` DIFF（`RESULT: FAIL (1)`） |
| m3 | 禁用 `weeksOf` 后缀单/双跨段分拆 | `weeks-forms` DIFF（`RESULT: FAIL (1)`） |
| m4 | `cleanField` 去掉 `PLACEHOLDER_RE` 占位词过滤 | `missing-and-dirty` DIFF（`RESULT: FAIL (1)`） |
| m5 | 溢出计数改为 `warnings.length - MAX_WARNINGS`（漏算第 20 条） | `overflow` DIFF（`RESULT: FAIL (1)`） |

## 9. 冒烟记录

运行 `$env:NC_PW_CHANNEL='msedge'; python -I -X utf8 D:/NullClass/.test/port-batch40/xyafu/smoke.py all`，**18/18 OK**：
- 同源 iframe 与控制页取数：`iframe-hit`（零请求）、`iframe-live-switch`（实时切换 `2026-1` 触发 `source=page` 与春夏 14:30 表）、`no-frame-gbk`、`xnxq-first-fallback`
- 编码混解：`gbk-no-header`（无 charset 头按 GBK 解码）、`utf8-sched-header`（响应头指定 UTF-8）
- 文本兜底与隐藏过滤：`text-fallback`、`hidden-password`（含 `?loginFrom=portal` 与隐藏改密弹窗放行）
- 零请求与越界守卫：`sso-page`、`other-host`、`visible-password`、`login-path`
- 登录失效与异常：`empty-schedule`、`no-table`、`expired-text`、`expired-form`、`control-expired`、`status-500`

## 10. 已知风险与未验证项

- **无本校真实账号与真实页面样本**：全部 8 对 fixture 与 18 个冒烟场景均依据上游 `XYAFU/xyafu_01.js` 合成，若真实教务页面的 `#xnxq`、`wsxk.xskcb10319.jsp` 参数位置、`#mytable` 嵌套结构或错误提示文案有变化，可能触发「没有找到学期选择器」「没能读取到学号信息」或按 `rawLines`/`stray` 降级处理。
- **开学日与换季时间均依赖学生核对**：青果该接口无校历，第 1 周日期由学期锚点推算；春夏/秋冬两套表下午第 5 至 8 节相差 30 分钟，学期中换季需用户在「学期管理」手动调整。
- **文本行截断与编码依赖**：单行可见文本超过 200 字、`stray` 超过 20 字会被截断；无 `charset` 头时依赖页面 `<meta charset>` 或浏览器 `TextDecoder('gbk')` 支持（Android System WebView 支持）。

## 11. 签名

0x7E7-2023（批次四十移植，2026-12-02）
