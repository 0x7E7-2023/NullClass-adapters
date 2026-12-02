# 安全审计 —— 福州英华职业学院（青果教务 v2；接口取数 + 课表 HTML + V14/校历）

> **宿主策略更新（2026-11-09）**：现行策略对所有适配器一律不自动断网：不拦截网页请求或导航，也不改写页面网络接口。`allowHosts` 用于请求目标声明、桥注入和宿主图片下载。

审计对象：`jw-adapters/fzacc/` 下的 `extract.js`（611 行）/ `parse.js`（851 行）/ `manifest.json`，移植自上游 `shiguang_warehouse` 的 `resources/FZACC/fzacc_01.js`（315 行，`FZACC_01`；快照 `30a1a15`，2026-12-01；脚本提交 `d8ffd61`，2026-11-26；MIT，作者 `Panda君`）。上游同目录 `adapters.yaml` 的 `import_url` 为 `https://jwxt.fzacc.com/fzyhjw/`，原样作为 `manifest.json` 的 `loginUrl`。

审计方式：逐行核对上游脚本与移植件；`check.js` 自检（8 对手推期望 fixture 用 Rhino 1.8.0 实跑、载荷校验、ES5 与控制字节扫描、`allowHosts` 检查）；`extract.js` 用 Playwright 在系统 Edge 内核实跑 20 个场景（`.test/port-batch39/fzacc/smoke.py`，全部请求拦截在内存假站，不联网），并把输出交给 Rhino 实跑 `parse.js`；临时目录变异测试 6 处。扫描结果：

- 绝对 URL：仅 `extract.js`、`parse.js` 头部注释写有上游仓库链接（非请求目标）。`extract.js` 所有请求地址均由 `window.location.origin` 与推导的目录前缀拼出；代码里写死的教务主机名 `jwxt.fzacc.com` 仅用于判断当前页面主机。
- 网络调用：仅 `extract.js` 内四处同源 `fetch`（`fetchTerm` L299、`fetchSchedule` L462、`fetchDeskInfo` L505、`fetchCalendarInfo` L557）。`parse.js` 无任何网络调用。
- 凭据、本地存储、动态执行、信标、WebSocket、`new Image`：全部无命中。`check.js` 提示 `extract.js` 出现 `password` 字样来自 `hasVisibleLoginInLiveDoc()`（L121）与 `looksLikeLoginDoc()`（L156）的选择器 `input[type="password"]`，仅用于判断页面或离线响应是不是登录页，不读取、不存储、不发送输入框的值。
- 内部学号（`userCode`）：从 `showYearTerm.action` 响应读取后，仅用于拼接发往本校课表接口的 Base64 `params`（`fetchSchedule` L463），不写入返回数据、报错信息或日志。
- 上游宿主桥调用（`saveImportedCourses`、`saveCourseConfig`、`savePresetTimeSlots`、`showAlert`、`showToast`、`notifyTaskCompletion`）：移植件不调用任何桥。

## 1. 与模板 `tsu` 的主要差异

1. **目录前缀与入口**：`tsu` 教务挂在根路径 `/`（`http://jwxt.tsu.edu.cn/`）；`fzacc` 入口为 `https://jwxt.fzacc.com/fzyhjw/`，`webRoot()`（L51）从 `pathname.match(/^(\/[^\/]+\/)/)` 推导目录前缀，兜底 `/fzyhjw/`。
2. **学期与内部学号来源**：`tsu` 需先后请求 `getDropLists.action` 与 `xkjg.wdkb.jsp` 取学期列表与 `#xh`；`fzacc` 改按本校上游只请求 `jw/common/showYearTerm.action` 一次同时取得 `{ xn, xqM, userCode }`，并允许当前页 `params` 或页面/同源框架 `#xnxq`/`select[name="xnxq"]` 选中值覆盖学期（`userCode` 仍取接口值）。
3. **课表定位与隐藏过滤**：`tsu` 遍历 `tr td.td` 与 `div[style*="padding-bottom:5px"]`；`fzacc` 定位首个含「星期一」的可见 `table`（`findScheduleTable` L393），遍历 `cells.length >= 8` 的非表头行取末尾 7 格，递归遍历课程 `div` 的 `<br>` 分行可见文本并跳过隐藏祖先与隐藏子节点（`walkVisibleLines` L337）。
4. **编码与校历兜底**：`extract.js` 按响应头 `charset` 解码（课表页与校历默认 `gbk`、V14 默认 `utf-8`，无头标识时按需互退）；V14 未取到日期时追加可选 `POST <root>public/SchoolCalendar.show.jsp` 取「月份」与第 1 周行原文，交 `parse.js` 回退至周一（`startFromCalendar` L193）。
5. **节次时间策略**：`tsu` 有硬编码冬令时 10 节表；`fzacc` 上游无硬编码节次表，`parse.js` 优先校验并使用 V14 节次表（超长按 H3 补），V14 缺失或不合法时若 `maxPeriod <= 12` 则省略 `periodTimes` 让应用用默认 12 节并提醒，若 `maxPeriod > 12` 则以内置 12 节（`DEFAULT_PERIOD_TIMES` L59）为底按 H3 顺推并输出 `periodTimes`。

## 2. 请求清单（与代码逐条对应）

| 谁 | 方法 | 地址 | 干什么 | 超时与失败处理 |
|---|---|---|---|---|
| `extract.js` `fetchTerm`（L299） | GET | `<root>jw/common/showYearTerm.action` | 读取当前学年学期 `xn`、`xqM` 与内部学号 `userCode`；若页面 `params` 或 `#xnxq` 有明确选中 `YYYY-[01]` 则覆盖 `xn`/`xq` | 8 秒超时（`AbortController`）；非 2xx、跳转登录路径、非 JSON 或缺字段直接抛提示要求先登录 |
| `extract.js` `fetchSchedule`（L462） | GET | `<root>student/wsxk.xskcb10319.jsp?params=<encodeURIComponent(b64('xn=...&xq=...&xh=...'))>` | 取课表 HTML（按响应头 `charset` 或默认 `gbk` 解码），提取含「星期一」表格各行末尾 7 格课程逐行可见文本 | 8 秒超时；非 2xx 抛错误码；含「凭证已失效」、跳转登录或离线 HTML 含非隐藏登录表单抛登录失效；无表设 `hasTable=false` |
| `extract.js` `fetchDeskInfo`（L505） | POST | `<root>frame/desk/showLessonScheduleInfosV14.action?xn=...&xq=...&jxz=1`（空体，`Content-Type: application/x-www-form-urlencoded; charset=UTF-8`） | 可选请求，提取节次时间原始项 `{ n, s, e }` 与「一 `<br>` MM-DD」日期文本 | 8 秒超时；失败或非 2xx 返回空 `{ slots: [], dates: [] }`，不阻断导入 |
| `extract.js` `fetchCalendarInfo`（L557） | POST | `<root>public/SchoolCalendar.show.jsp`（体 `menucode=&xn=...&xq_m=...&rad=1&sel_xn_xq=...-...&btnQry=%E6%A3%80%E7%B4%A2`） | 仅当 `v14.dates` 为空时发起，提取「月份」与第 1 周行原始日期文本 | 8 秒超时；失败或非 2xx 返回 `null`，`parse.js` 改按学期锚点推算并提醒 |

**`allowHosts` 与 `scheduleUrlHint`**：所有请求均以当前教务同源 `<root>` 拼出，与 `loginUrl`（`https://jwxt.fzacc.com/fzyhjw/`）同源，故 `allowHosts` 为 `[]`。`scheduleUrlHint` 省略，原因与 `tsu` 相同（课表地址依赖动态 `params`）。

**零请求保护**（`extract.js` L585-590）：路径包含登录路径片段（`isLoginPath` L75，仅检查 `pathname`，不扫 `search`/`href`，防止 `?loginFrom=portal` 误判）或当前页（含可见同源 `iframe`/`frame`）存在**可见**密码框或登录表单（`hasVisibleLoginInLiveDoc` L121，跳过 `display:none` / `visibility:hidden` 隐藏改密弹窗），或主机非 `jwxt.fzacc.com` 时，在发出任何请求前直接抛出大白话提示。

## 3. 读了什么与交出什么（逐字段白名单）

`extract.js`（L600-606）交出的对象仅包含以下五个顶层键：

| 键 | 白名单字段 | 用途 |
|---|---|---|
| `term` | `{ xn, xq, source }`（4 位学年、`'0'`/`'1'`、`'api'`/`'page'`） | 确定学年学期与来源提醒 |
| `hasTable` | 布尔值（是否找到含「星期一」的课表 `table`） | 区分无课表页与空课表 |
| `cells` | `[{ d, courses }]` 或 `[{ d, stray }]`（`d` 为 1..7，`courses` 为每门课可见文本行，每行 ≤200 字；`stray` ≤20 字） | 解析课程与异常格子提醒 |
| `v14` | `{ slots: [{ n, s, e }], dates: ['MM-DD'] }`（最多 30 条节次、14 条日期） | 校验节次时间与周一开学日 |
| `calendar` | `null` 或 `{ month, days }`（`month` ≤20 字，`days` 最多 7 项各 ≤10 字） | V14 无日期时的校历开学日兜底 |

**不带出**：`userCode`（仅在 `fetchSchedule` 拼入 `params`）、`showYearTerm.action` 里的姓名等附加字段、页眉个人信息、非课表行、单元格 `onclick`/`title`/`id` 等属性、隐藏元素文本、V14 与校历正文其它内容。`smoke.py` 对 `SECRETS` 与 `INTERNAL_ID` 在请求和输出中逐一断言零泄漏。

## 4. 移植改动清单（对应 `extract.js` / `parse.js` 文件头）

| # | 文件 | 改动 | 理由 |
|---|---|---|---|
| E1 | extract | 学期自动读取与页面覆盖 | 去掉弹窗交互；支持 URL `params` 或页面/同源框架 `#xnxq` 覆盖，并标明 `source` |
| E2 | extract | 只取数交 `parse.js` | CI 仅能运行 `parse.js`，将周次/节次/合并/H3/开学日推算全部移入 `parse.js` |
| E3 | extract | 前缀推导与可见登录判断 | 按任务卡兜底 `/fzyhjw/`；只认 `pathname` 登录路径与可见密码框/表单，防隐藏改密弹窗与 query 误杀 |
| E4 | extract | 编码与隐藏元素过滤 | 按头 `charset` 与平台默认编码互退解码；遍历课程 `div` 可见节点并限制长度，不带出隐私 |
| E5 | extract | 8 秒超时与可选请求降级 | 防止宿主 30 秒超时；V14 与校历失败时降级不阻断导入 |
| E6 | extract | 删除上游桥调用 | 由空课宿主统一接管课程、学期与节次时间持久化 |
| P1 | parse | 课程块拆行与占位词处理 | 兼容 `[01-02节]` 与多行教师；占位词转 `null` 并照常导入、按类提醒 |
| P2 | parse | 周次全写法解析与合并 | 修复无逗号连写加空格（`(单)1-8周(双) 9-16周`）与段首带「第」（`(单)第1-8周`）归属，去重切极大段 |
| P3 | parse | 节次时间校验、省略与 H3 补齐 | V14 合法输出并按 H3 补；V14 缺失/非法时 `maxPeriod <= 12` 省略 `periodTimes`，`> 12` 以默认 12 节为底顺推 |
| P4 | parse | 开学日三级决策与总周数 | V14 周一 -> 校历第 1 周回退周一 -> 学期锚点推算；总周数默认 20 最高抬至 30 |
| P5 | parse | 提醒截断与溢出计数修正 | 动态原文一律先过 `shortName`（≤20 字），超 20 条时第 20 条展示准确的 `total - 19` |

## 5. 移植手册 §5 八条逐条结论

| # | 检查项 | 结论 |
|---|---|---|
| 1 | 不碰凭据 | 通过。不读密码框值、`localStorage` 或 `Cookie`；只用 `credentials: 'include'`。`userCode` 仅拼入本校课表请求 `params`，绝不输出。 |
| 2 | 不外发 | 通过。仅第 2 节四处同源请求；`parse.js` 纯转换；无信标、WebSocket、`new Image`。 |
| 3 | 请求域可控 | 通过。所有请求基于 `window.location.origin` 拼出，`allowHosts: []`，仅与 `loginUrl` 同源。 |
| 4 | 只读课表 | 通过。仅访问当前学期、课表页、V14 周课表与校历第 1 周；不访问成绩、学籍、缴费。 |
| 5 | 不埋点 | 通过。无统计、上报、遥测代码。 |
| 6 | 不 eval 远程代码 | 通过。无 `eval`、`new Function`；`DOMParser` 解析离线片段不执行脚本。 |
| 7 | 不写页面 | 通过。不修改页面 DOM、表单或属性；只读控件 `value` 与内存 `DOMParser`。 |
| 8 | 不依赖秘密 | 通过。无硬编码学号、口令、密钥。 |

## 6. 变异测试记录

在临时目录 `C:/Users/23703/AppData/Local/Temp/fzacc-port39/` 副本对 `parse.js` 逐项注入 6 处故障，跑 `check.js` 全部变红（`RESULT: FAIL (1)`），测试后已清理删除临时目录：

| 编号 | 改坏的位置 | 变红的 fixture |
|---|---|---|
| m1 | 去掉周次内混入节次 `第5-8节,1-4周` 的剥离 | `weeks-forms` DIFF |
| m2 | 禁用无逗号连写双标记归属拆分（`(单)1-8周(双) 9-16周`） | `weeks-forms` DIFF |
| m3 | 校历第 1 周日期不再回退到周一 | `school-calendar` DIFF |
| m4 | V14 缺失且 `maxPeriod <= 12` 时仍强行输出 `periodTimes` | `no-v14` DIFF |
| m5 | 溢出计数漏算第 20 条（`warnings.length - MAX_WARNINGS`） | `overflow` DIFF |
| m6 | `cleanField` 不再过滤占位词 | `missing-fields` DIFF |

## 7. 冒烟记录

运行 `$env:NC_PW_CHANNEL='msedge'; python -I -X utf8 D:/NullClass/.test/port-batch39/fzacc/smoke.py all`，**20/20 OK**：
- 正常与子目录：`desk`、`desk-iframe-term`、`url-params`、`desk-subdir`
- V14 / 校历 / 推算降级：`v14-500-calendar`、`v14-cal-500`
- 编码混解：`gbk-utf8-mix`、`cal-gbk-no-header`、`utf8-sched-header`
- 登录与越界保护：`hidden-password`（含 `?loginFrom=portal` 与隐藏改密弹窗放行）、`login-root-form`、`login-page`、`login-page-root`、`portal`
- 异常与空表：`desk-empty`、`desk-no-table`、`expired-text`、`expired-login-form`、`term-not-login`、`status-500`

## 8. 已知风险与未验证项

- **无本校真实账号与真实页面样本**：当前所有 fixture（8 对）与冒烟页面均为按上游代码合成，真实教务页面若存在未预见的表结构变化（如课程写在非 `div` 标签、嵌套特殊结构或返回其它错误提示文案），可能出现少课或提示格式变更。
- **V14 与校历年份跨年边界**：假定第一学期月份在 7–10 月、第二学期次年 1–4 月；若存在特殊短学期或提前/延后开学的年份边界，将被拒绝并回退至按锚点推算且在提醒中说明。
- **单行 200 字截断与 `TextDecoder('gbk')`**：依赖浏览器支持 GBK 解码（Android System WebView 支持）；极端长文本行超过 200 字会被截断。

## 9. 签名

0x7E7-2023（批次三十九移植，2026-12-02）
