# 安全审计 —— 四川托普信息技术职业学院（老版正方教务；GBK 三页只读合并 + A 区 10 节固定时间表）

> **宿主策略更新（2026-11-09）**：现行策略对所有适配器一律不自动断网：不拦截网页请求或导航，也不改写页面网络接口。`allowHosts` 用于请求目标声明、桥注入和宿主图片下载。

审计对象：`jw-adapters/scetop/` 下的 `extract.js`（871 行）/ `parse.js`（1011 行）/ `manifest.json`（57 行），移植自上游 `shiguang_warehouse` 的 `resources/SCETOP/scetop_zf_legacy.js`（784 行，`SCETOP_01`；快照 `30a1a15`，2026-12-01；脚本提交 `dc5ecf1`，2026-09-30；MIT，作者 `psenY`）。上游同目录 `adapters.yaml` 的 `import_url` 为 `http://zf.scetop.com/default2.aspx`，原样作为 `manifest.json` 的 `loginUrl` 与 `scheduleUrlHint`，主调度确定 `allowHosts` 为 `[]`。

审计方式：逐行核对上游脚本、`adapters.yaml` 与移植件；`check.js` 自检（8 对人工手推期望 fixture 用 Rhino 1.8.0 实跑、载荷校验、ES5 与控制字节扫描、`allowHosts` 检查）；`extract.js` 用 Playwright 在系统 Edge 内核实跑 17 个场景（`.test/port-batch45/scetop/smoke.py`，全部请求拦截在内存假站、按 GBK 字节响应，不联网），并把输出交给 Rhino 实跑 `parse.js`；临时目录变异测试 6 处。扫描结果：

- 绝对 URL：仅 `extract.js`（L5）、`parse.js`（L5）头部注释写有上游仓库链接（非请求目标）。`extract.js` 内全部 `fetch` 请求均使用同源相对路径（保留 `(S(...))/` 无 Cookie 会话路径前缀）；写死的教务主机名 `JW_HOST = 'zf.scetop.com'`（L32）仅用于 `onJwHost()`（L176）判断当前页面主机与标准端口（`http:` `''`/`'80'`、`https:` `''`/`'443'`）。`parse.js` 为纯转换，零 URL、零网络。
- 网络调用：`extract.js` 仅在 `fetchDocument()`（L434）一处调用 `fetch`，最多触发 `xskbcx.aspx`、`tjkbcx.aspx`、`xsxkqk.aspx` 三个同源只读查询（含必要时同页 ASP.NET 只读学期回发），全部启用 `8s` `AbortController` 超时、`credentials: 'include'`、`cache: 'no-store'` 与 `redirect: 'manual'`；无 XHR、`sendBeacon`、`WebSocket`、`new Image`。
- 凭据、本地存储、动态执行：`localStorage`、`sessionStorage`、`document.cookie`、`eval`、`new Function`、`.innerHTML =`、`.submit(`、`.value =`、`setAttribute` 全部无命中。登录检测仅查路径及可见/未隐藏的密码框或登录表单（`hasVisibleLoginInLiveDoc` L132、`hasLoginInFetchedDoc` L159），不读取或发送输入框的值。
- 隐私与学号隔离：学号 `studentId`（`getStudentId` L230）仅作为内存局部变量用于拼同源查询串，**绝不写入输出或报错文本**；`xsxkqk.aspx`（`parseCourseTypes` L730）仅白名单提取 `{ name, courseType }`，绝不读取成绩、学分、学号等字段；单元格与表格提取跳过隐藏元素。
- ES5 与控制字节扫描：`=>`、反引号、`let ` / `const `、`class`、`async` / `await`、`Set` / `Map`、`padStart`、`Array.from`、`includes(` / `startsWith(`、可选链、`??`、后行断言/命名分组全部无命中（含注释）；UTF-8 BOM 为 0，NUL 及控制字节为 0。
- 上游宿主桥调用（`showAlert`、`showToast`、`savePresetTimeSlots`、`saveCourseConfig`、`saveImportedCourses`、`notifyTaskCompletion`）：移植件不调用任何桥。

## 1. 与模板 `fafu` / `djtu` / `jdzvua` 的主要差异

1. **老正方 GBK 三页只读合并**：`fafu` 与 `jdzvua` 为零请求纯 DOM 提取，`djtu` 为清华综合教务 3 接口；`scetop` 为老版正方教务（GB2312/GBK），需读取同源三页并按课程性质合并：`xskbcx.aspx`（学生个人课表）、`tjkbcx.aspx`（班级课表）与 `xsxkqk.aspx?gnmkdm=N121615`（选课性质白名单），在 `parse.js` 按上游规则合并（选修以个人课表为准、必修以班级课表为准、班级缺失必修由个人课表补齐）。
2. **双编码打分与 `(S(...))/` 会话前缀**：沿用上游 `decodeBytes()`（L400）对 `arrayBuffer` 做 GBK/UTF-8 双解码关键词打分（命中数 − 3×`\uFFFD` 数）；通过 `detectBasePrefix()`（L262）保留老正方无 Cookie 会话路径前缀 `/(S(...))/`；必要时按页内 `__VIEWSTATE` + hidden + select 执行只读学期回发（`repostWithTerm()` L493）。
3. **鉴权阻断 vs 降级与学号隔离**：`401`/`403`/`opaqueredirect` 或返回含可见密码框登录页立即中止报错；`xskbcx`/`tjkbcx` 单页非鉴权失败记 `failedPages` 降级继续（两页都失败才报错），`xsxkqk` 非鉴权失败记 `typeLoaded: false` 降级继续；学号仅作内存局部变量，绝不进输出与错误提示。
4. **格内行锚点与差时提醒**：`fafu` 按 3/4 行块解析、`jdzvua` 按分号交替对、`djtu` 拆大节子表；`scetop` 在 `parse.js` 以个人课表 `周X第1,2节{第1-17周|双周}` 与班级课表 `1-14(1,2)` 行锚点解析（星期回落 `columnDay`），内置 A 教学区 10 节表（`08:30–20:05`），并对非 A 区第 3~4 节及周五第 5~8 节输出清晰差时提醒。
5. **实践实训未排课计数**：从 `#DataGrid1`/`#Datagrid2` 统计无固定时间课程数 `untimedCount`（`countUntimedInDoc()` L712），在 `parse.js` 提醒学生手动补充。

## 2. 请求清单（与代码逐条对应）

| # | 方法 | 地址（同源相对路径，保留 `(S(...))/` 前缀） | 干什么 | 超时与失败处理 |
|---|---|---|---|---|
| 1 | GET（必要时同页 POST） | `xskbcx.aspx?xh=<enc>` | 读取学生个人课表网格、`#DataGrid1`/`#Datagrid2` 未排课数与页内学期（`loadPageWithTerm` L797） | 8 秒超时、`credentials: 'include'`、`cache: 'no-store'`、`redirect: 'manual'`；401/403/`opaqueredirect`/含可见密码框登录页立即报错；非鉴权失败记入 `failedPages` 继续（两课表页都失败报错） |
| 2 | GET（必要时同页 POST） | `tjkbcx.aspx?xh=<enc>` | 读取班级课表网格与页内学期（`loadPageWithTerm` L797） | 同上；非鉴权失败记入 `failedPages` 继续（两课表页都失败报错） |
| 3 | GET（必要时同页 POST） | `xsxkqk.aspx?gnmkdm=N121615&xh=<enc>` | **仅白名单提取 `{ name, courseType }`**，区分选修与必修（`parseCourseTypes` L730） | 同上；鉴权失效立即报错；非鉴权失败或读到 0 条设 `typeLoaded: false` 降级继续（全部按班级课表优先处理并提醒） |

**`allowHosts` 与 `scheduleUrlHint`**：全部请求打在当前已打开的 `zf.scetop.com` 同源相对路径，不跨站请求外部主机，故 `allowHosts` 为 `[]`；`loginUrl` 与 `scheduleUrlHint` 均为 `"http://zf.scetop.com/default2.aspx"`。

**零请求保护**（`extract.js` L775-780）：
- `onJwHost()`（L176）：仅放行 `http:`/`https:` 协议下 `zf.scetop.com` 标准端口（`''`/`'80'`/`'443'`），拒绝外校及非标准端口；
- `onLoginPage()`（L186）：仅查 `pathname`（去 `(S(...))/` 前缀后）及去 `?` 后 `hash` 的 `/login`/`/authserver`/`/cas`/`/sso`/`/oauth`/`/pass`（不扫 query，放行 `?loginFrom=portal`），并检查当前页及可见同源 `iframe`/`frame` 内的可见密码框/登录表单（过滤隐藏改密弹窗，放行已登录 `default2.aspx`/`xs_main.aspx`/`xskbcx.aspx`/`tjkbcx.aspx`）；
- `getStudentId()`（L230）：URL `xh=` → `[window, top, parent]` 及同源子帧的 `a[href*="xh="]` 与 `/学号[：:]\s*([0-9A-Za-z]+)/`，拿不到零请求报错且不带出任何敏感信息。

## 3. 读了什么与交出什么（逐字段白名单）

`extract.js`（L859-869）交出的对象仅包含以下九个顶层白名单键：

| 键 | 白名单字段 | 用途 |
|---|---|---|
| `now` | `yyyy-MM-dd` 本地日期串 | 无学期线索时推算开学日 |
| `term` | `{ xn, xq, name, source }` 或 `null` | 确定学年学期、学期名称与来源提醒 |
| `hasTable` | `boolean` | 区分未找到课表表格与空课表 |
| `personalCells` | `[{ columnDay, lines }]` | 个人课表每格可见文本行（每行 ≤200 字，保留空行分隔） |
| `classCells` | `[{ columnDay, lines }]` | 班级课表每格可见文本行（每行 ≤200 字，保留空行分隔） |
| `courseTypes` | `[{ name, courseType }]` | 选课性质白名单（仅课程名称与课程性质，绝无成绩/学分/学号） |
| `typeLoaded` | `boolean` | 是否成功读取选课性质 |
| `failedPages` | `string[]` | 读取失败的课表页名称列表（如 `['学生个人课表']`） |
| `untimedCount` | `number` | `#DataGrid1`/`#Datagrid2` 无固定上课时间课程数 |

**不带出**：学号（`studentId` 仅作局部变量）、姓名、身份证号、手机号、成绩、学分、密码框值及隐藏节点文本。

## 4. 移植改动清单（对应 `extract.js` / `parse.js` 文件头）

| # | 文件 | 改动 | 理由 |
|---|---|---|---|
| E1 | extract | 只取数交 `parse.js` | CI 仅能执行 `parse.js`，`extract.js` 只交原始网格行、白名单课程性质与状态标志 |
| E2 | extract | 入口零请求守卫 | 限定 `zf.scetop.com` 标准端口、`pathname`/`hash` 登录路径（放行 `?loginFrom=portal`）与可见密码框/表单（忽略隐藏改密弹窗），放行已登录 `default2.aspx` |
| E3 | extract | 学号与隐私严格隔离 | 学号仅作内存局部变量拼同源查询串（绝不进输出或错误文本）；`xsxkqk` 仅白名单取 `{ name, courseType }`；跳过隐藏节点 |
| E4 | extract | 会话前缀、超时与鉴权阻断 | 保留 `(S(...))/` 前缀，8 秒超时 + `redirect: 'manual'` 拦 `opaqueredirect`；鉴权失效立刻中止，单页/选课页非鉴权失败降级继续 |
| E5 | extract | 删除上游弹窗与宿主桥 | 取消 `showAlert`/`saveImportedCourses`/`savePresetTimeSlots` 等桥调用，由空课宿主接管保存 |
| P1 | parse | 行锚点与双格式解析 | 支持个人课表 `周X第1,2节{...}` 与班级课表 `1-14(1,2)`/`2-14双(1,2)`/`1-8,10-16(1,2)`，支持非连续节次拆段与无法识别非空格计数提醒 |
| P2 | parse | 完整周次语法解析 | 兼容全角、单双周前后缀/裸前后缀粘合、末尾全局单双、`共 N 周` 仅剥备注、混入节次摘除、序号/备注括号、逆序、单双同现与超 30 周丢弃 |
| P3 | parse | 精确执行三页合并规则 | 规范化课名查 `courseTypes`（`/选修/` 判选修）：选修取个人课表、必修优先班级课表、班级缺失必修用个人课表兜底；分别对 `!typeLoaded`、`failedPages`、`untimedCount` 出清晰提醒 |
| P4 | parse | A 区 10 节表、差时提醒与 H3 补齐 | 照抄上游 A 区 10 节表（`08:30–20:05`）；非 A 区第 3~4 节与周五第 5~8 节输出差时提醒；超 10 节按 H3 先试内置 12 节默认表（11~12 节 `20:20–22:00`）再按 5/45 分钟顺推（13~14 节至 `23:40`），第 15 节越 `23:59` 截停提醒 |
| P5 | parse | 占位词清洗、不同教师分开与提醒收口 | 占位词转 `null` 指向「编辑课程」，保留数字教室 `3-204`；不同教师不合并；动态原文过 `shortName`（≤20 字），满 20 条准确汇总 `total - 19` |

## 5. 移植手册 §5 八条逐条结论

| # | 检查项 | 结论 |
|---|---|---|
| 1 | 不碰凭据 | 通过。不读密码框值、`localStorage`、`sessionStorage` 或 `Cookie`；登录检查仅判断可见密码框/登录表单是否存在。 |
| 2 | 不外发 | 通过。仅请求同源 3 个教务页面，无 `sendBeacon`、`WebSocket`、`new Image`。 |
| 3 | 请求域可控 | 通过。`allowHosts` 为 `[]`，`fetch` 全部为同源相对路径，主域名严格限制为 `zf.scetop.com` 标准端口。 |
| 4 | 只读课表 | 通过。仅读取个人课表、班级课表与选课性质 `{ name, courseType }`，且回发仅用于切换查询学期；不读取成绩、学籍、缴费。 |
| 5 | 不埋点 | 通过。无统计、上报、遥测与调试日志代码。 |
| 6 | 不 eval 远程代码 | 通过。无 `eval`、`new Function`。 |
| 7 | 不写页面 | 通过。不修改页面 DOM、表单或属性。 |
| 8 | 不依赖秘密 | 通过。无硬编码学号、口令、密钥；学号从用户当前已登录页面读取且绝不外泄。 |

## 6. 变异测试记录

在临时目录 `C:/Users/23703/AppData/Local/Temp/scetop-port45/scetop/` 副本对 `parse.js` 逐项注入 6 处故障，跑 `check.js` 全部变红（exit=1），测试后已清理删除临时目录并确认目录不存在：

| 编号 | 改坏的位置 | 变红的 fixture |
|---|---|---|
| m1 | 禁用三页合并中个人选修课保留（`isElective(pEntry.name)` 支路） | `basic-three-page-merge` DIFF |
| m2 | 破坏 `isAreaA` 判断（固定返回 `false`） | `basic-three-page-merge`、`type-failed-and-single-page-fallback`、`area-outside-a-and-friday-pm`、`weeks-forms-and-noncontiguous` DIFF |
| m3 | 禁用 `weeksOf` 末尾全局单双周识别 | `weeks-forms-and-noncontiguous` DIFF |
| m4 | 禁用 `cleanField` 中 `PLACEHOLDER_RE` 占位词过滤 | `untimed-and-unrecognized`、`long-warnings`、`overflow` DIFF |
| m5 | 去掉 H3 顺推 `23:59` 越界截停判断 | `period-h3-and-over-2359`、`overflow` DIFF |
| m6 | 溢出计数漏算第 20 条（`warnings.length - MAX_WARNINGS`） | `overflow` DIFF |

## 7. 冒烟记录

运行 `$env:NC_PW_CHANNEL='msedge'; python -I -X utf8 D:/NullClass/.test/port-batch45/scetop/smoke.py all`，**17/17 OK**（全部页面按 GBK 字节响应，route 拦截不联网）：
- GBK 解码与三页合并：`gbk-three-page-merge`（3 请求 GBK 解码、必修取班表、选修取个表、缺失必修个表补齐、同课不同师分开、`#DataGrid1` 未排课计数、非 A 区与周五下午差时提醒、学号与隐藏 PII 零泄漏）
- 学期回发与会话前缀：`term-switch-postback`（页面切换第 2 学期触发 3 页 ASP.NET `__VIEWSTATE` POST 回发，推算 `2027-02-15`）、`cookieless-session-prefix`（保留 `/(S(abc123xyz))/` 会话路径前缀）
- 登录后放行与降级：`postlogin-default2-hidden-pwd`（`https`、`default2.aspx?loginFrom=portal` + 隐藏改密弹窗放行 + 同源 `iframe` 提取学号且零泄漏）、`single-page-and-type-fallback`（个人课表与选课页均 500 时降级继续并出双提醒）
- 鉴权失效阻断与两页全败：`both-pages-fail`、`auth-401-abort`（1 请求即中止）、`auth-opaqueredirect-abort`（`redirect: 'manual'` 拦 302 `opaqueredirect` 立即中止）、`auth-login-html-abort`（返回含可见密码框登录页立即中止）
- 零请求守卫与空表：`no-student-id-zero-req`、`default2-login-visible-pwd`、`visible-pwd-in-iframe`、`login-path`、`hash-login-path`、`other-host`、`non-standard-port`、`empty-schedule`

## 8. 已知风险与未验证项

- **无本校真实账号与真实页面样本**：全部 8 对 fixture 与 17 个冒烟场景均依据上游脚本推演合成；若真实页面使用不同的表格 ID、学号/学期控件名或选课性质列格式，将触发降级或提示未识别。
- **单学期一套节次时间限制与 H3 第 11~12 节**：空课单学期仅支持一套 `periodTimes`，非 A 区第 3~4 节晚 20 分钟及周五第 5~8 节提前 30 分钟均通过 `warnings` 明确告知学生核对；超 10 节按批次公共规范 H3 先试内置 12 节默认表（第 11 节 `20:20-21:05`、第 12 节 `21:15-22:00`），再按 5/45 分钟顺推第 13~14 节至 `23:40`，第 15 节越过 `23:59` 截停（若跳过内置默认表直接顺推则为第 14 节 `23:25`、同样第 15 节截停）。
- **开学日按学期锚点/当前周推算**：上游不提供校历，开学日按第 1 学期 9 月 1 日、第 2 学期 2 月 20 日、第 3 学期 7 月 1 日或 `now` 所在周周一推算，需学生在「学期管理」核对。

## 9. 签名

0x7E7-2023（批次四十五移植，2026-12-03）
