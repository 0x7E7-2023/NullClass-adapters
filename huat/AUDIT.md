# 安全审计 —— 湖北汽车工业学院（huat，`neweas.huat.edu.cn` X-Token 同源 POST 两接口）

审计对象：`jw-adapters/huat/` 下的 `manifest.json`（59 行）、`extract.js`（367 行）、`parse.js`（730 行）与 `fixtures/`（8 对合成用例）。
上游：`shiguang_warehouse` 的 `HUAT/HUAT.js`（592 行，MIT，作者及 `adapters.yaml` 维护者 `老考滤一下`，脚本提交 `e7d24a3` 2026-08-23，快照 `30a1a15` 2026-12-01）。`adapters.yaml` 中 `import_url` 为 `https://cas.huat.edu.cn/authserver/login?service=http%3A%2F%2Fneweas.huat.edu.cn%2Flogin`，原样作为 `manifest.json` 的 `loginUrl`；`scheduleUrlHint` 为 `http://neweas.huat.edu.cn/`；`allowHosts` 为 `["neweas.huat.edu.cn"]`。快照未作任何修改（只读），未在快照目录运行任何程序。

审计方式：逐行对照上游脚本、`adapters.yaml` 与移植件，跑 `check.js` 静态检查与 Rhino 1.8.0 实跑 8 对手推 fixtures、在临时目录执行 5 处变异测试并清理，再用 Playwright（Edge）假教务站实跑 `extract.js` + Rhino `parse.js`（25 个场景）。

## 0. 平台与模板

- 上游为湖北汽车工业学院新版教务系统（`neweas.huat.edu.cn`）同源 `X-Token` POST 两接口：`/api/semester/list` 与 `/api/teachTask/list`。
- `extract.js` 入口守卫（标准端口、登录路径与 SPA hash、可见密码框及可见同源 iframe 递归检查、放行 `?loginFrom=portal`）、8 秒 `AbortController` 超时、`cache: 'no-store'` 与 `redirect: 'manual'` 拦截参照 `jw-adapters/hust/`。
- `parse.js` 夏/秋两套 11 节表自动切换（无弹窗）、H3 节次顺推、合并去重、占位词过滤转 `null`、20 字截断与满 20 条提醒收口参照 `jw-adapters/hust/` 与 `jw-adapters/xyafu/`。

## 1. 请求域与请求清单（与代码逐条对应）

`extract.js` 在发起任何请求前先执行 `checkEntryGuard()`（第 115–127 行）：
- 强制 `location.hostname.toLowerCase() === 'neweas.huat.edu.cn'`、标准端口（`port === '' || port === '80' || port === '443'`）、`location.protocol` 为 `http:` 或 `https:`；拒绝 `cas.huat.edu.cn` 与外校主机或非标准端口，不满足则零请求抛错。
- 调用 `isLoginRoute(loc.pathname, loc.hash)`（第 96–113 行，仅查 `pathname` 与去 `?` 后的 SPA `hash`，命中 `/login`、`/authserver`、`/cas`、`/sso`、`/oauth`、`/pass` 或 `#login`/`#/login` 等路由时拦截，不扫 query，放行 `?loginFrom=portal`）与 `hasVisiblePassword(window.document, window, 0)`（第 73–94 行，结合 `isNodeVisible()` 第 44–71 行过滤 `hidden`/`aria-hidden="true"`/`display:none`/`visibility:hidden`/`opacity:0` 与 0 宽高子框架，并递归检查可见同源 `iframe`/`frame` 内的可见密码框）；命中则零请求抛错。
- 在发请求前调用 `getAuthToken()`（第 138–162 行）；缺失令牌时在行 329–331 零请求抛出大白话登录提示，不调用任何诊断函数。

`allowHosts` 为 `["neweas.huat.edu.cn"]`。全文件仅在 `postApiJson()`（第 244–325 行）封装 1 处 `fetch()`，由入口主链发起 2 次同源相对路径 `POST` 请求（第 335–366 行）：

| 谁 | 方法 | 地址与参数 | 干什么 | 取不到或失败时 |
|---|---|---|---|---|
| `extract.js`（第 335–343 行） | `POST` | `/api/semester/list`（无请求体，头 `Accept: application/json, text/plain, */*`、`X-Token`，`credentials: 'include'`，`cache: 'no-store'`，`redirect: 'manual'`，8 秒 `AbortController` 超时） | 读取可选学期列表 `payload.data`；`pickSemester()`（第 202–221 行）自动选定 `currYearTerm === 1` 的学期，否则取首项 | `opaqueredirect`/401/403/空响应/`<` 开头 HTML/`code` 401/403 报登录失效；非 2xx 或其他 `code !== 200` 报「教务系统返回错误（代码 N）」；空列表或格式异常报大白话错，且绝不含令牌或学号 |
| `extract.js`（第 346–365 行） | `POST` | `/api/teachTask/list`（头 `Content-Type: application/json`、`X-Token`、`X-Requested-With: XMLHttpRequest`，体 `{ weekNum: '', yearTermId, studId }`，同上超时与重定向拦截） | 按选定学期 `yearTermID` 与 JWT `sub` 解码得到的 `studId`（非 JWT 回落 `''`）拉取教学任务列表 `payload.data` | 同上；空列表 `[]` 交 `parse.js` 在第 452–454 行拦截并报「这个学期没有查询到有效课程…」 |

`parse.js` 为纯函数，在 Rhino 1.8.0 中执行，不发起网络请求，不碰 `window`/`document`/存储/桥。

## 2. 读了什么、交出去什么（逐字段白名单）

| 数据 | 来源 | 是否带出及去向 |
|---|---|---|
| 认证令牌 `X-Token` | 按上游优先级读 `localStorage`/`sessionStorage`（6 个常见键名）→ `Admin-Token` Cookie → `window.token`/`window.userToken`（`getAuthToken()` 第 138–162 行） | **仅作局部变量入 `X-Token` 请求头**，绝不写入返回输出或报错信息（彻底删除上游 `getTokenDiagnostic()`） |
| 学生编号 `studId` | 本地 ES5 `atob` + `decodeURIComponent` 解码 JWT payload `sub`（`decodeJwtPayload()` 第 164–182 行、`getStudentId()` 第 184–189 行） | **仅作局部变量入 `/api/teachTask/list` 请求体**，绝不写入返回输出或报错信息 |
| 学期对象 `semester` | `/api/semester/list` 的选中项经 `pickSemester()`（第 202–221 行）过滤 | 仅交 `{ yearTermID, yearTermName, beginDate, beginWeek, endWeek, currYearTerm }` 共 6 个白名单字段 |
| 教学任务 `items` | `/api/teachTask/list` 的 `payload.data` 经 `pickItems()`（第 223–242 行）过滤 | 仅交 `{ courName, teachers: [t.teacherName], roomId, weekDay, startSection, endSection, weekBegin, weekEnd, lessType }` 共 9 个白名单字段 |
| 本机日期 `now` | 浏览器 `Date`（`localTodayIso()` 第 40–42 行） | 只交 `now`（`yyyy-MM-dd`），仅在缺失学期名或合法开学日时供 `parse.js` 兜底推算 |
| 密码框 / 夹带个人信息 | 响应里的 `studentName`/`idCard`/`phone`/`studId` 等或页面隐藏文本 | **一律不读或不交**：密码框只读可见性不读 `value`；白名单外字段全部丢弃（冒烟 25 场景 `SECRETS` 零泄漏） |

`parse.js` 实际消费字段：`semester.{yearTermID, yearTermName, beginDate, beginWeek, endWeek}`、`items[].{courName, teachers, roomId, weekDay, startSection, endSection, weekBegin, weekEnd, lessType}`、`now`。

## 3. 移植手册 §5 八条逐条结论

| # | 检查项 | 结论 |
|---|---|---|
| 1 | 不碰凭据 | **过**。不读密码输入框值或账号表单；令牌与 JWT `sub` 仅作为同源接口局部变量使用，彻底删除诊断信息，不在输出或报错中回显令牌、长度、来源或学号 |
| 2 | 不外发 | **过**。仅 `postApiJson()`（第 244–325 行）向同源相对路径 `/api/semester/list` 与 `/api/teachTask/list` 发起 2 次 `POST`，无 `sendBeacon`/`WebSocket`/`new Image`/第三方域 |
| 3 | 请求域可控 | **过**。发请求前强制 `hostname === 'neweas.huat.edu.cn'`、标准端口、`http:`/`https:`；`allowHosts` 为 `["neweas.huat.edu.cn"]`，无通配 |
| 4 | 只读课表 | **过**。仅读学期列表与教学任务接口，夹带 PII 按白名单丢弃 |
| 5 | 不埋点 | **过**。无任何统计、上报、遥测 |
| 6 | 不 eval 远程代码 | **过**。无 `eval`/`new Function`；仅对接口响应文本与 JWT payload 做 `JSON.parse` |
| 7 | 不写页面 | **过**。仅只读检测 `window.location`、密码框可见性与存储/Cookie 令牌，不写 DOM、不改表单、不触发提交 |
| 8 | 不依赖用户输入之外的秘密 | **过**。无硬编码密钥、他人学号或固定令牌；fixtures 与冒烟数据全为合成数据 |

静态检查：`extract.js` 与 `parse.js` 全文（含注释）严格符合 ES5，无控制字节、无 UTF-8 BOM，用户可见报错与提醒遵守 `docs/ux-writing.md`。

## 4. 与模板 `hust` / `xyafu` 的差异

1. **认证与参数**：`hust` 靠浏览器 Cookie 无参数请求单次 `GET`，`xyafu` 走青果 HTML 表单提取；`huat` 按本校上游读存储/Cookie/全局中的 `X-Token` 并本地解码 JWT `sub` 作为 `studId`，走 2 次同源 `POST`（`/api/semester/list` 与 `/api/teachTask/list`），无任何弹窗交互。
2. **入口与 `allowHosts`**：`loginUrl` 指向统一身份认证 `cas.huat.edu.cn`，实际教务主机为 `neweas.huat.edu.cn`，因此 `allowHosts` 显式声明 `["neweas.huat.edu.cn"]`，入口守卫允许 `''`/`'80'`/`'443'` 标准端口并拦截 `cas.huat.edu.cn` 与 `/sso`/`/oauth` 等登录路径。
3. **学期与开学日**：`hust`/`xyafu` 无接口开学日，固定靠锚点推算；`huat` 优先读取并校验接口 `beginDate` 后回退对齐周一（彻底删除上游硬编码 `'2026-09-07'`），仅在缺失/非法时按 `yearTermID`/学期名/`now` 推算周一并提醒；总周数由 `beginWeek..endWeek` 计算（非法默认 20 周、超 30 截顶、课表更晚抬高至最多 30）。
4. **夏/秋 11 节表自动切换**：`hust` 在 `<=12` 节省略 `periodTimes`，`xyafu` 照抄两套 10 节表；`huat` 逐节照抄上游夏季（下午 14:30 起）与秋季（下午 14:00 起）两套 11 节时间表，按学期名/`yearTermID` 末位/开学月份自动切换并附提醒，超出 11 节按 H3 补齐（第 12 节沿用空课内置 `21:15-22:00`，第 13–14 节按课间 5 分钟、每节 45 分钟顺推，第 15 节越 23:59 截停）。

## 5. 上游删改清单及理由

- **彻底删除 `getTokenDiagnostic()`**：防止任何报错或输出中暴露令牌预览、令牌长度、存储来源或学生学号。
- 删去 `demoAlert`、`demoPrompt`、`pickSemester`、`importPresetTimeSlots`、`importSchedule`、`showFinalResult`、`runAllDemosSequentially` 及拾光桥调用与控制台日志：空课由宿主预览保存且要求无弹窗自动选定当前学期与季节节次表。
- 彻底删除硬编码 `'2026-09-07'`，改为校验 `beginDate` 后对齐周一，缺失/非法时按学期信息或 `now` 推算周一并提醒。
- 将 `ES6+`（`const`/`let`/箭头函数/模板字符串/`async`/`await`/`.findIndex`/`.map`）全部降级为严格 ES5 与 Promise 链，补充 8 秒 `AbortController` 超时、`cache: 'no-store'`、`redirect: 'manual'` 及零请求入口守卫。
- 将上游的 `'未知教师'`/`'未知课程'`/`'未知教室'` 兜底全部改成：缺课名跳过并计数，教师与 `roomId` 过滤占位词后转 `null` 并汇总提醒指向「编辑课程」；支持 `'全周'`/`'单周'`/`'双周'`/`'单'`/`'双'` 与未知 `lessType` 提醒、第 30 周截断/全超跳过、同课同师同地同星期连堂/重叠合并、不同教师不合并、20 字 `shortName` 与 20 条提醒精确溢出计数。

## 6. 变异测试记录

在系统临时目录 `C:/Users/23703/AppData/Local/Temp/huat-port44/mut/<case>/huat` 复制本目录修改 `parse.js` 并跑 `check.js`，5 处全部变红（exit 1），跑完已删除临时目录 `huat-port44`：

| # | 变异点 | 变红用例 |
|---|---|---|
| 1 | `parse.js` 第 40 行夏季表第 5 节 `14:30-15:15` 改为 `14:00-14:45` | `summer-season-and-merge`、`placeholders-messy` `DIFF`（`RESULT: FAIL (2)`） |
| 2 | `parse.js` 第 472 行 `ckey` 去掉 `slotItem.teacher`（错误合并不同教师） | `summer-season-and-merge` `DIFF`（`RESULT: FAIL (1)`） |
| 3 | `parse.js` 第 321 行禁用 `endWeek > MAX_WEEK` 第 30 周截断 | `weeks-types-and-over30`、`overflow` `DIFF`（`RESULT: FAIL (2)`） |
| 4 | `parse.js` 第 105 行 `isPlaceholder` 改为直接返回 `false` | `placeholders-messy`、`long-warnings` `DIFF`（`RESULT: FAIL (2)`） |
| 5 | `parse.js` 第 234 行 `warningsOut` 溢出计数 `allWarnings.length - (MAX_WARNINGS - 1)` 改为 `- MAX_WARNINGS` | `overflow` `DIFF`（`RESULT: FAIL (1)`） |

## 7. 自检与冒烟记录

- 自检：`node D:/NullClass/.test/port-batch5/tools/check.js D:/NullClass/jw-adapters/huat` → 8 对合成 fixtures 全部 `MATCH`，`RESULT: PASS`。
- 浏览器冒烟：`$env:NC_PW_CHANNEL='msedge'; python -I -X utf8 D:/NullClass/.test/port-batch44/huat/smoke.py all` → **25/25 OK**（`normal-localstorage`、`cookie-first-term`、`window-token-non-jwt`、`std-port-443`、`portal-hidden-pw`、`no-token`、`cas-host`、`other-host`、`bad-port`、`login-path`、`authserver-path`、`cas-path`、`sso-path`、`oauth-path`、`pass-path`、`login-hash`、`visible-pw`、`iframe-visible-pw`、`sem-http-401`、`sem-redirect`、`sem-html-body`、`sem-code-500`、`task-http-401`、`task-code-500`、`empty-courses`），全程拦截假站不联网，令牌/学号/PII `SECRETS` 零泄漏。

## 8. 已知风险与未验证项

- **未在真实教务系统验证**：手头无湖北汽车工业学院账号，未在真实校园网/统一身份认证/真机 WebView 环境实测，接口路径、请求头与返回字段均依据上游 `HUAT/HUAT.js` 推演。
- **自动选学期与季节切换限制**：遵循无弹窗规则自动选定 `currYearTerm === 1`（否则首项）并按学期信息/开学月份自动切换夏/秋季 11 节表；若与实际学期或换季时间有偏差，需导入后在「学期管理」手动调整。
- **30 周与 20 节硬上限**：超出第 30 周部分截断（全超跳过），超出第 20 节时段跳过；第 15 节及以后因 H3 顺推越过 `23:59` 不生成 `periodTimes` 项（课程照常导入并提醒）。

签名：0x7E7-2023（批次四十四移植，2026-12-02）
