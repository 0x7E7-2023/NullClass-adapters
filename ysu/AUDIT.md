# 安全审计 —— 燕山大学（研究生）（ysu，研究生管理系统同源 GET 两接口）

审计对象：`jw-adapters/ysu/` 下的 `manifest.json`（59 行）、`extract.js`（425 行）、`parse.js`（960 行）与 `fixtures/`（8 对合成用例）。
上游：`shiguang_warehouse` 的 `YSU/ysu_yjs.js`（164 行，MIT，作者及 `adapters.yaml` 维护者 `Haooz`，脚本提交 `4142b75` 2026-10-07，快照 `30a1a15` 2026-12-01）。快照目录未作修改且未在其内运行任何程序。

审计方式：逐行对照上游脚本与移植件，跑 `check.js` 静态检查与 Rhino 1.8.0 实跑 8 对手推 fixtures、在系统临时目录执行 6 处变异测试并清理，再用 Playwright（Edge）假教务站实跑 `extract.js` + Rhino `parse.js`（27 个场景）。

## 0. 平台与模板

- 上游为燕山大学研究生管理系统（`https://yjsxt.ysu.edu.cn/`，统一身份认证入口 `https://cer.ysu.edu.cn/authserver/login?service=https%3A%2F%2Fyjsxt.ysu.edu.cn%2Fapi%2FcasLogin%2Fysu`）同源 GET 两接口（`setting/current`、`table/byStudent`，请求头带 `token` 即 Sa-Token）。
- 参照模板 `jw-adapters/hust/` 与 `jw-adapters/gztrc/`（零请求入口守卫、可见密码框及可见同源子框架递归检查、不扫 query 放行 `?loginFrom=portal`、8 秒 `AbortController` 超时与 `redirect: 'manual'` 拦截、多形态周次与不连续节次拆段、按周合并节次、不同教师不合并、H3 顺推、20 字 `shortName()` 截断与满 20 条提醒收口）。

## 1. 请求域与请求清单（与代码逐条对应）

`extract.js` 在发起任何请求前先执行 `checkEntryGuard()`（第 122–134 行）与 `getSatoken()`（第 136–170 行）：
- 强制 `location.hostname.toLowerCase() === 'yjsxt.ysu.edu.cn'`、标准端口（`port === '' || port === '80' || port === '443'`）、`location.protocol` 为 `http:` 或 `https:`；明确拒绝 `cer.ysu.edu.cn` 统一认证页、非标准端口及其他主机，不满足则零请求抛错。
- 调用 `isLoginRoute(loc.pathname, loc.hash)`（第 103–120 行，仅查 `pathname` 与去 `?` 后的 SPA `hash`，命中 `/login`、`/authserver`、`/cas`、`/sso`、`/oauth`、`/pass` 或对应 hash 路由时拦截，不扫 query，放行 `?loginFrom=portal`）与 `hasVisiblePassword(window.document, window, 0)`（第 80–101 行，结合 `isNodeVisible()` 第 49–78 行过滤 `hidden`/`aria-hidden="true"`/`display:none`/`visibility:hidden`/`opacity:0` 与 0 宽高子框架，递归检查可见同源 `iframe`/`frame` 内的可见密码框）；命中则零请求抛错。
- 调用 `getSatoken()`（第 136–170 行）按 `document.cookie`（`satoken=` `decodeURIComponent`）→ `localStorage.getItem('satoken')` → `sessionStorage.getItem('satoken')` 读取令牌；缺失或为空时零请求报大白话登录提示。

`allowHosts` 为 `["yjsxt.ysu.edu.cn"]`（因 `loginUrl` 为 `cer.ysu.edu.cn`，声明 `yjsxt.ysu.edu.cn` 精确主机名用于桥注入范围与目标声明，无通配）。全文件通过 `fetchRawGet()`（第 246–325 行，`credentials: 'include'`、`cache: 'no-store'`、`redirect: 'manual'`、8 秒 `AbortController` 超时及完成时 `clearTimeout`、请求头带 `Accept` 与 `token`）发起 2 个同源相对路径 GET 请求：

| 顺序 | 方法 | 路径与参数 | 干什么 | 取不到或失败时 |
|---|---|---|---|---|
| 1 | `GET` | `/api/schedule/class/setting/current?yearTerm=<inferredTerm>` | 读取 `yearTerm` 列表与 `lessonConfig` 节次时间（`inferredTerm` 按 9–12 月 `Y-(Y+1)-1`、1 月 `(Y-1)-Y-1`、2–8 月 `(Y-1)-Y-2` 推算），若列表含 `inferredTerm` 则选之，否则取列表首项 | `opaqueredirect`/401/403/HTML（`<` 开头）/JSON `code` 401/403 必阻断报登录失效；其它非 2xx、超时、网络错误或缺失 `yearTerm`/`lessonConfig` 时容错降级（以 `inferredTerm` 兜底并置 `settingFailed: true`） |
| 2 | `GET` | `/api/schedule/table/byStudent?page=0&size=200&t=<Date.now()>&yearTerm=<selectedTerm>` | 读取选定学期全部课表 `payload.data` | `opaqueredirect`/401/403/空响应/HTML/JSON `code` 401/403 报登录失效；其它非 2xx 或非 200/0 错误码报「教务系统返回错误（代码 N）」；非数组格式异常报错；`[]` 由 `parse.js` 拦截 |

`parse.js` 为纯函数，在 Rhino 1.8.0 中执行，不发起网络请求，不碰页面或存储。

## 2. 读了什么、交出去什么（逐字段白名单）

| 数据 | 来源 | 是否带出及去向 |
|---|---|---|
| `satoken` 令牌 | `getSatoken()`（第 136–170 行，`document.cookie` / `localStorage` / `sessionStorage`） | **仅留在内存局部变量 `token` 中**用于同源请求头 `token`，**绝不写入** `extract.js` 输出、报错文案或 fixtures（冒烟 27 场景零泄漏） |
| 推算与选定学期 | `inferYearTerm()`（第 172–178 行）与 `setting/current` 的 `data.yearTerm` | 只交 `term`、`inferredTerm`、`settingFailed` |
| 节次时间配置 | `setting/current` 的 `data.lessonConfig` 经 `pickTimeSlots()`（第 190–211 行） | 只交 `{ lessonNumber, startTime, endTime }`（兼容 `lessonTime: [t0, t1]` `.slice(11, 16)` 或直接 `HH:mm` 与 `startTime`/`endTime`） |
| 本机日期 | 浏览器 `Date`（`localTodayIso()` 第 45–47 行） | 只交 `now`（`yyyy-MM-dd`），仅在缺失/非标准/其它学期兜底推算开学日时使用 |
| 课程记录 | `table/byStudent` 的 `payload.data` 经 `pickCourseItems()`（第 213–244 行）过滤 | 只交 `{ courseName, classTimeRange, teachers: [t.name], classroomName }`，丢弃 `studentId`/`studentName`/`idCard`/`phone`/`teacherId` 等个人与学籍字段 |
| 密码框 / Cookie 其它键 / 其它模块 | 页面或接口响应夹带 | 密码框仅读可见性不读 `value`；Cookie 仅取 `satoken=`；成绩/学籍/缴费等模块不请求不读取 |

`parse.js` 实际消费字段：`term`、`inferredTerm`、`settingFailed`、`timeSlots[].{lessonNumber, startTime, endTime}`、`items[].{courseName, classTimeRange, teachers, classroomName}`、`now`。

## 3. 移植手册 §5 八条逐条结论

| # | 检查项 | 结论 |
|---|---|---|
| 1 | 不碰凭据 | **过**。不读取密码框输入值；`document.cookie` / `localStorage` / `sessionStorage` 仅按上游接口契约读取 `satoken` 用于本校同源请求头 `token` 且绝不输出 |
| 2 | 不外发 | **过**。仅向 `yjsxt.ysu.edu.cn` 同源相对路径发起 2 个课表相关 GET 请求，无 `sendBeacon`/`WebSocket`/`new Image`/第三方域 |
| 3 | 请求域可控 | **过**。发请求前强制 `hostname === 'yjsxt.ysu.edu.cn'`、标准端口（空/80/443）、`http:`/`https:`；`allowHosts` 仅声明精确主机名 `["yjsxt.ysu.edu.cn"]`，无通配 |
| 4 | 只读课表 | **过**。仅读 `setting/current` 与 `table/byStudent` 两个课表相关接口，响应夹带 PII 按白名单丢弃 |
| 5 | 不埋点 | **过**。无任何统计、上报、遥测 |
| 6 | 不 eval 远程代码 | **过**。无 `eval`/`new Function`；仅对接口响应文本做 `JSON.parse` |
| 7 | 不写页面 | **过**。仅只读检测 `window.location`、密码框可见性与令牌存储，不写 DOM、不改表单、不触发提交 |
| 8 | 不依赖用户输入之外的秘密 | **过**。无硬编码密钥、他人学号或固定令牌；fixtures 与冒烟数据全为合成数据 |

静态检查：`extract.js` 与 `parse.js` 全文（含注释）严格符合 ES5，无控制字节、无 UTF-8 BOM，用户可见报错与提醒遵守 `docs/ux-writing.md`。

## 4. 与模板 `hust` / `gztrc` 的差异

1. **取数与认证**：`hust` 无存储读写走单 GET，`gztrc` 读 `user` Cookie 走三接口（含 POST），且两校 `allowHosts` 均为 `[]`；本件 `loginUrl` 为统一认证主机 `cer.ysu.edu.cn`，故 `allowHosts` 声明精确主机 `["yjsxt.ysu.edu.cn"]`，按 cookie → localStorage → sessionStorage 读取 `satoken` 放入同源 GET 请求头 `token`，且 `setting/current` 在 401/403/HTML 必阻断前提下支持非 2xx/缺结构容错降级。
2. **开学日与学期名**：本件系统无校历日期接口，将 `YYYY-YYYY-N` 格式化为 `"YYYY-YYYY学年 第N学期"`（兼容非标准串），必定按学期锚点（第 1 学期 `Y-09-01`、第 2 学期 `Y2-02-20`，其它或无学期按 `now`）推算周一 `firstDay` 并写入 `warnings`。
3. **去重键与文本拆段**：`parse.js` 按 `courseName + teacher + classroomName + classTimeRange` 去重，对每段 `classTimeRange`（`[；;]` 拆段）解析 `周X`/`星期X`、节次（支持 `a-b节`/`a节`/`1,2,5,6节` 连续拆段）与完整周次形态（含裸单双 `周?`、整串末尾单双全局生效、防 `3-204` 数字教室误吞、超 30 周截断/全超跳过），无法解析的单段计入提醒而不静默丢弃。
4. **节次时间校验与 H3**：`validateTimeSlots()`（第 757–776 行）校验 `lessonNumber` 从 `1` 连续、`HH:mm`、`start < end`、`prevEnd <= curStart`；合法时输出 `periodTimes`（超出部分按 H3 顺推至 `23:59` 截停），降级/空/非法时 `maxPeriod <= 12` 省略 `periodTimes`、`> 12` 按内置 12 节表（`08:00-22:00`）H3 顺推。

## 5. 上游删改清单及理由

- 删去 `promptUserToStart`、`selectYearTerm`（`showSingleSelection` 弹窗）、`saveCourses`、`savePresetTimeSlots`、`showToast`、`notifyTaskCompletion` 与控制台日志：空课由宿主统一预览保存且要求无弹窗自动选定学期。
- 删去 ES6+ 语法（`const`/`let`/`for..of`/箭头函数/模板串/`async`/`await`/`Set`/扩展运算符），全量改为 ES5 与 Promise 链以适配 Rhino 1.8.0 与旧版 WebView。
- 补全零请求入口守卫（严格放行 `yjsxt.ysu.edu.cn` 标准端口、拦截 `cer.ysu.edu.cn` 与登录路径及可见密码框/可见同源子框架、缺 `satoken` 零请求报错）、8 秒 `AbortController` 超时、`redirect: 'manual'` 拦截、`setting/current` 分级阻断/降级与白名单裁剪。
- 修复上游去重键 `item.courseName + "|" + item.classTimeRange` 未含教师与教室的隐患，改为 `courseName + teacher + classroomName + classTimeRange`；将上游仅支持 `^([\d,\-]+)周` 与静默 `continue` 升级为完整周次/节次/星期解析与分原因汇总提醒。
- 补充同课同师同地同星期同周次合并、不同教师独立保留、占位词转 `null`、H3 节次时间补齐、超 30 周截断/跳过、20 字 `shortName()` 截短与满 20 条提醒汇总。

## 6. 变异测试记录

在系统临时目录 `C:/Users/23703/AppData/Local/Temp/ysu-port44/mut/<case>/ysu` 复制本目录修改 `parse.js` 并跑 `check.js`，6 处全部变红（exit 1），跑完已清理删除临时目录 `ysu-port44`：

| # | 变异点 | 变红用例 |
|---|---|---|
| 1 | `parse.js` 第 429 行 `dedupKey` 去掉 `teacher` 与 `location`（退回仅按 `courseName + classTimeRange` 去重） | `multi-segments-and-noncontiguous` `DIFF`（`RESULT: FAIL (1)`） |
| 2 | `parse.js` 第 279 行 `toContiguousSegments()` 连续判断 `sorted[i] === end + 1` 改为 `true`（取消 `1,2,5,6` 拆段） | `multi-segments-and-noncontiguous` `DIFF`（`RESULT: FAIL (1)`） |
| 3 | `parse.js` 第 318 行禁用 `trailingAll` 整串末尾单双全局标记 | `weeks-forms-and-over30` `DIFF`（`RESULT: FAIL (1)`） |
| 4 | `parse.js` 第 314 行裸单双周后缀去掉可选 `周?`（退回仅匹配无 `周` 字的裸单双） | `basic`、`weeks-forms-and-over30` `DIFF`（`RESULT: FAIL (2)`） |
| 5 | `parse.js` 第 28 行 H3 顺推 `EXTEND_CLASS_MINUTES` 从 `45` 改为 `40` | `timeslots-fallback-and-h3`、`overflow` `DIFF`（`RESULT: FAIL (2)`） |
| 6 | `parse.js` 第 230 行 `warningsOut()` 溢出计数 `allWarnings.length - (MAX_WARNINGS - 1)` 改为 `- MAX_WARNINGS` | `overflow` `DIFF`（`RESULT: FAIL (1)`） |

## 7. 自检与冒烟记录

- 自检：`node D:/NullClass/.test/port-batch5/tools/check.js D:/NullClass/jw-adapters/ysu` → 8 对手推合成 fixtures（`basic`、`multi-segments-and-noncontiguous`、`weeks-forms-and-over30`、`timeslots-fallback-and-h3`、`spring-term-and-january`、`placeholders-messy`、`long-warnings`、`overflow`）全部 `MATCH`，`RESULT: PASS`。
- 浏览器冒烟：`$env:NC_PW_CHANNEL='msedge'; python -I -X utf8 D:/NullClass/.test/port-batch44/ysu/smoke.py all` → **27/27 OK**（`cookie-satoken-https`、`cookie-satoken-http`、`localstorage-satoken`、`sessionstorage-satoken`、`term-jan`、`term-spring`、`setting-500-degrade`、`setting-bad-shape-degrade`、`setting-401-block`、`setting-html-block`、`portal-hidden-pw`、`no-token`、`cas-host`、`other-host`、`bad-port`、`login-path`、`authserver-path`、`cas-path`、`sso-path`、`oauth-path`、`pass-path`、`login-hash`、`visible-pw`、`iframe-visible-pw`、`sched-http-500`、`sched-html-body`、`sched-empty-courses`），全程拦截假站不联网，隐私字段 `SECRETS`（含 `satoken`）零泄漏。

## 8. 已知风险与未验证项

- **未在真实教务系统验证**：手头无燕山大学研究生账号，未在真实校园网/统一身份认证/真机 WebView 环境实测，接口路径、Sa-Token 存储键及返回结构均依据上游 `YSU/ysu_yjs.js` 推演。
- **自动选学期与无校历限制**：按无弹窗原则自动选择匹配 `inferredTerm` 的学期或列表首项；因系统无校历接口，`firstDay` 必定按锚点（`09-01`/`02-20`）或当前日期推算周一，用户如切到历史学期或校历有偏差需在「学期管理」核对。
- **30 周与 20 节硬上限**：超出第 30 周部分截断（全超跳过），超出第 20 节时段跳过；超过现有节次表且 H3 顺推越过 `23:59` 的节次不生成 `periodTimes` 项（课程照常导入并提醒）。

签名：0x7E7-2023（批次四十四移植，2026-12-02）
