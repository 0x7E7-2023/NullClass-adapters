# 安全审计 —— 青海师范大学（研究生）（qhnu，Bearer 分页 GET 双接口）

审计对象：`jw-adapters/qhnu/` 下的 `manifest.json`（59 行）、`extract.js`（471 行）、`parse.js`（1032 行）与 `fixtures/`（8 对合成用例）。
上游：`shiguang_warehouse` 的 `QHNU/qhnu_01.js`（686 行，MIT，作者及 `adapters.yaml` 维护者 `shixiaogaoya`，脚本提交 `a214870` 2026-09-02，快照 `30a1a15` 2026-12-01）；上游 `adapters.yaml` 的 `import_url` 为 `http://one.qhnu.edu.cn/default/portal/index.jsp`（作为 `manifest.json` 的 `loginUrl`），`scheduleUrlHint` 为 `https://yjsxt.qhnu.edu.cn/`，`allowHosts` 为 `["yjsxt.qhnu.edu.cn"]`。快照目录未作修改且未在其内运行任何程序。

审计方式：逐行核对上游脚本、`adapters.yaml` 与移植件；运行 `check.js`（8 对人工手推期望 fixtures 经 Rhino 1.8.0 实跑、载荷校验、ES5 与控制字节扫描、`allowHosts` 校验）、在系统临时目录完成 7 处变异测试并清理、再用 Playwright（Edge）假教务站实跑 `extract.js` + Rhino `parse.js`（29 个场景，不联网）。

## 0. 平台与模板

- 上游为青海师范大学研究生教务系统（`https://yjsxt.qhnu.edu.cn/`）Bearer 分页 GET 双接口（`/adminApi/kernel/config/xqgl/NoAuth` 与 `/adminApi/cloud-jx/api/xs/stuxkjg/NotAuth`）。
- 参照模板 `jw-adapters/gztrc/`（零请求入口守卫、可见密码框及可见同源子框架递归检查、不扫 query 放行 `?loginFrom=portal`、8 秒 `AbortController` 超时、`redirect: 'manual'` 拦截、多形态周次与防 `3-204` 数字教室误吞、按周合并节次与 H3 顺推）与 `jw-adapters/jdzvua/`（双作息组按多数课程决定主表、混入另一组课程给出差时提醒）。

## 1. 请求域与请求清单（与代码逐条对应）

`extract.js` 在发起任何请求前先执行 `checkEntryGuard()`（第 136–147 行）与 `readToken()`（第 149–164 行）：
- 强制 `location.hostname.toLowerCase() === 'yjsxt.qhnu.edu.cn'`、`location.protocol` 为 `http:` 或 `https:`、端口为标准端口（`''`、`'80'` 或 `'443'`）；明确拒绝 `one.qhnu.edu.cn` 统一身份认证门户、非标准端口及其他主机，不满足则零请求抛错。
- 调用 `isLoginRoute(loc.pathname, loc.hash)`（第 117–134 行，仅查 `pathname` 与去 `?` 后的 SPA `hash`，命中 `/login`、`/authserver`、`/cas`、`/sso`、`/oauth`、`/pass` 或对应 hash 路由时拦截，不扫 query，放行 `?loginFrom=portal`）与 `hasVisiblePassword(window.document, window, 0)`（第 94–115 行，结合 `isNodeVisible()` 第 63–92 行过滤 `hidden`/`aria-hidden="true"`/`display:none`/`visibility:hidden`/`opacity:0` 与 0 宽高子框架，递归检查可见同源 `iframe`/`frame` 内的可见密码框）；命中则零请求抛错。
- 仅通过 `window.localStorage.getItem('sys-auth-token')`（`readToken()` 第 149–164 行）读取令牌（不枚举 `localStorage`）；缺失或空白时零请求报大白话登录提示，绝不写入输出、报错或测试样例。

`allowHosts` 为 `["yjsxt.qhnu.edu.cn"]`（因 `loginUrl` 为门户 `http://one.qhnu.edu.cn/...`，教务数据主机为 `https://yjsxt.qhnu.edu.cn/`）。全文件通过 `requestJson()`（第 166–228 行，`credentials: 'include'`、`cache: 'no-store'`、`redirect: 'manual'`、8 秒 `AbortController` 超时及完成时 `clearTimeout`、请求头携带 `Authorization: Bearer <token>`）与 `fetchAllPages()`（第 247–299 行，严格上限 `MAX_PAGES = 20` 页防死循环，校验 `content` 数组、`totalElements` 一致性、空页、重复与溢出）发起 2 组同源相对路径分页 GET 请求：

| 顺序 | 方法 | 路径与参数 | 干什么 | 取不到或失败时 |
|---|---|---|---|---|
| 1 | `GET` | `/adminApi/kernel/config/xqgl/NoAuth?page=<p>&size=999&sort=xqdm,desc` | 分页拉取学期选项（白名单 `{ id, xqmc, sfdq }`），优先选 `String(sfdq) === '0'`，否则按 `YYYY年(秋\|夏\|春)季学期` 倒序取最新项 | 全空、重复编号、总数变化、空页、超 20 页或 401/403/`opaqueredirect`/HTML/非 2xx 均报错 |
| 2 | `GET` | `/adminApi/cloud-jx/api/xs/stuxkjg/NotAuth?page=<p>&size=999&sort=createTime,desc&xqcode=<encodeURIComponent(id)>` | 分页拉取选定学期课表记录，经 `pickScheduleItem()`（第 392–426 行）按白名单裁剪 | `totalElements === 0 && content.length === 0` 交由 `parse.js` 报空课表；分页异常、401/403/`opaqueredirect`/HTML/非 2xx（报「教务系统返回错误（代码 N）」）均立即中止报错 |

`parse.js` 为纯函数，在 Rhino 1.8.0 中执行，不发起网络请求，不碰页面或存储。

## 2. 读了什么、交出去什么（逐字段白名单）

| 数据 | 来源 | 是否带出及去向 |
|---|---|---|
| `localStorage['sys-auth-token']` | `readToken()`（`extract.js` 第 149–164 行） | **仅留在内存局部变量 `token` 中**作 `Authorization: Bearer` 请求头，**绝不写入** `extract.js` 输出、报错或测试样例 |
| 选定学期 | `fetchAllSemesters()` + `chooseSemester()`（第 312–390 行） | 只交 `selectedSemester: { id, xqmc }`（`sfdq` 仅用于选学期，不带出） |
| 本机日期 | 浏览器 `Date`（`localTodayIso()` 第 59–61 行） | 只交 `now`（`yyyy-MM-dd`），仅在缺失学期名或日期兜底时使用 |
| 课表与授课安排 | `fetchAllScheduleRecords()` + `pickScheduleItem()`（第 392–455 行） | 仅交 `items: [{ kcmc, kcMc, xqEntity: { ksrq, jsrq, xqmc }, jss: [{ js_Xm, jsmc, lxfs, kszc, jszc, skzc_Dm, sjms }] }]` |
| 密码框 / 夹带个人信息 | 响应里的 `xh`/`xm`/`sfzh`/`studentId`/`phone` 或页面隐藏文本 | **一律不读或不交**：密码框只读可见性不读 `value`；白名单外字段全部丢弃（冒烟 29 场景 `SECRETS` 零泄漏） |
| 成绩 / 学籍 / 缴费 / 其它模块 | — | 不请求、不读取 |

`parse.js` 实际消费字段：`selectedSemester.{id, xqmc}`、`now`、`items[].{kcmc, kcMc, xqEntity.{ksrq, jsrq, xqmc}, jss[].{js_Xm, jsmc, lxfs, kszc, jszc, skzc_Dm, sjms}}`。

## 3. 移植手册 §5 八条逐条结论

| # | 检查项 | 结论 |
|---|---|---|
| 1 | 不碰凭据 | **过**。不读取密码框输入值、Cookie 或枚举存储；按上游契约仅调用 `localStorage.getItem('sys-auth-token')` 用于本校同源 Bearer 请求头且绝不输出 |
| 2 | 不外发 | **过**。仅向 `yjsxt.qhnu.edu.cn` 同源相对路径发 2 组课表相关请求，无 `sendBeacon`/`WebSocket`/`new Image`/第三方域 |
| 3 | 请求域可控 | **过**。发请求前强制 `hostname === 'yjsxt.qhnu.edu.cn'`、标准端口与 `http:`/`https:`；`allowHosts` 精确声明 `["yjsxt.qhnu.edu.cn"]`，无通配 |
| 4 | 只读课表 | **过**。仅读学期与个人选课课表接口，响应夹带学籍与个人字段按白名单丢弃 |
| 5 | 不埋点 | **过**。无任何统计、上报、遥测 |
| 6 | 不 eval 远程代码 | **过**。无 `eval`/`new Function`；仅对接口响应文本做 `JSON.parse` |
| 7 | 不写页面 | **过**。仅只读检测 `window.location`、密码框可见性与单键 `localStorage`，不写 DOM、不改表单、不触发提交 |
| 8 | 不依赖用户输入之外的秘密 | **过**。无硬编码密钥、他人学号或固定令牌；fixtures 与冒烟数据全为合成数据 |

静态检查：`extract.js` 与 `parse.js` 全文（含注释）严格符合 ES5，无控制字节、无 UTF-8 BOM，用户可见报错与提醒遵守 `docs/ux-writing.md`。

## 4. 与模板 `gztrc` / `jdzvua` 的差异

1. **取数与认证**：`gztrc` 读 `user=` Cookie 走 17232 端口 3 接口，`jdzvua` 为纯 DOM 提取；本件放行 `yjsxt.qhnu.edu.cn` 标准端口（拒绝 `one.qhnu.edu.cn`），读 `sys-auth-token` 作 Bearer 头，分页（`MAX_PAGES = 20`）请求 `xqgl/NoAuth` 与 `stuxkjg/NotAuth`，优先 `sfdq === '0'` 或按 `YYYY年(秋|夏|春)季学期` 倒序自动选定学期。
2. **学期日期与总周数计算**：本件从 `items[].xqEntity` 收集 `ksrq`/`jsrq`/`xqmc`（多值冲突提醒并取首项），`ksrq` 回退对齐周一并支持按学期名称推算，当 `ksrq` 与 `jsrq` 均合法且 `jsrq >= ksrq` 时按 `(end - start + 1天) / 7` 向上取整（超 30 周截断提醒），否则默认 20 周、课表更晚抬高至最多 30 周。
3. **周次与 `sjms` 解析**：本件兼容 `lxfs` `'0'`/`'1'`/`'2'`（`kszc..jszc`）与 `'3'`/`'4'`（`skzc_Dm` 显式串解析，单条畸形跳过提醒而不抛死整张课表）；`parseSjmsFragments()`（第 429–459 行）解析 `星期X...节`，支持 `"1,2,5,6节"` 拆段，出现「星期X」却未全部匹配时整条跳过并汇总提醒。
4. **双校区节次时间与 H3**：类似 `jdzvua` 双楼栋策略，本件内置城北 10 节（`08:30–21:10`）与城西 9 节（`08:30–19:55`）两套节次时间，按第 5 节及以后安排所属校区计数决定主表（平票或全未知默认城北）；混校区、第 5 节后未标明校区或双校区地点均出差时/核对提醒；城西第 10 节及超末节按 H3 顺推（越 `23:59` 截停）并给出学校未确认提醒。

## 5. 上游删改清单及理由

- 删去 `showSingleSelection` 选学期弹窗、`shiguangBridge` 保存回调（`saveCourseConfig`/`savePresetTimeSlots`/`saveImportedCourses`）、`showToast`、`notifyTaskCompletion` 与控制台日志：空课由宿主统一预览保存且要求无弹窗自动选定学期。
- 删去 ES6+ 语法（`const`/`let`/`for..of`/箭头函数/`async`/`await`/`Array.from`/`Set`/`URL`），全量改为 ES5 与 Promise 链以适配 Rhino 1.8.0 与旧版 WebView。
- 补全零请求入口守卫（限定 `yjsxt.qhnu.edu.cn` 标准端口、拒绝 `one.qhnu.edu.cn`、检查 `pathname` 与 SPA `hash` 登录路由并放行 `?loginFrom=portal`、递归检查可见密码框并过滤隐藏改密弹窗）、缺令牌零请求拦截、8 秒 `AbortController` 超时、`redirect: 'manual'` 拦截、分页 `MAX_PAGES = 20` 上限与白名单裁剪。
- 将上游对缺失/畸形 `js_Xm`、`jsmc`、`skzc_Dm`、`sjms`、冲突 `xqEntity` 及城西第 10 节/第 5 节后未知校区直接 `throw` 阻断整张课表的逻辑，改造为：单条异常跳过或占位词转 `null` 并汇总提醒、双校区按第 5 节后多数自动选主表、不同教师独立保留不合并、全部动态文本经 `shortName()` 截到 20 字与满 20 条精准溢出计数。

## 6. 变异测试记录

在系统临时目录 `C:/Users/23703/AppData/Local/Temp/qhnu-port44/mut/<case>` 复制本目录修改 `parse.js` 并跑 `check.js`，7 处全部变红（exit 1），跑完已清理删除临时目录 `qhnu-port44`：

| # | 变异点 | 变红用例 |
|---|---|---|
| 1 | `parse.js` 第 417 行 `expandSections()` 连续判断 `nums[j] === end + 1` 改为 `true`（取消 `"1,2,5,6"` 拆段） | `sjms-noncontiguous-and-dirty` `DIFF`（`RESULT: FAIL (2)`） |
| 2 | `parse.js` 第 759 行 `ckey` 去掉 `slotItem.teacher \|\| ''`（错误合并不同教师） | `basic-chengbei` `DIFF`（`RESULT: FAIL (2)`） |
| 3 | `parse.js` 第 293 行禁用 `trailingAll` 整串末尾单双全局标记 | `weeks-modes-and-over30` `DIFF`（`RESULT: FAIL (2)`） |
| 4 | `parse.js` 第 877 行 `useChengxi` 强行改为 `false`（取消城西多数选表） | `chengxi-mixed-campus`、`period-h3-and-chengxi10`、`overflow` `DIFF`（`RESULT: FAIL (4)`） |
| 5 | `parse.js` 第 34 行 H3 顺推 `EXTEND_CLASS_MINUTES` 从 `45` 改为 `40` | `period-h3-and-chengxi10`、`overflow` `DIFF`（`RESULT: FAIL (3)`） |
| 6 | `parse.js` 第 256 行 `warningsOut()` 溢出计数 `allWarnings.length - (MAX_WARNINGS - 1)` 改为 `- MAX_WARNINGS` | `overflow` `DIFF`（`RESULT: FAIL (2)`） |
| 7 | `parse.js` 第 368 行 `parseWeeksOfSchedule()` 禁用 `mode === '1'` 单周过滤 | `basic-chengbei`、`weeks-modes-and-over30` `DIFF`（`RESULT: FAIL (3)`） |

## 7. 自检与冒烟记录

- 自检：`node D:/NullClass/.test/port-batch5/tools/check.js D:/NullClass/jw-adapters/qhnu` → 8 对手推合成 fixtures（`basic-chengbei`、`chengxi-mixed-campus`、`weeks-modes-and-over30`、`sjms-noncontiguous-and-dirty`、`period-h3-and-chengxi10`、`start-date-fallbacks`、`long-warnings`、`overflow`）全部 `MATCH`，`RESULT: PASS`。
- 浏览器冒烟：`$env:NC_PW_CHANNEL='msedge'; python -I -X utf8 D:/NullClass/.test/port-batch44/qhnu/smoke.py all` → **29/29 OK**（`normal-https-paging`、`normal-http`、`semester-sort-fallback`、`portal-hidden-pw`、`no-token`、`empty-token`、`portal-host-one`、`other-host`、`nonstandard-port`、`login-path`、`authserver-path`、`cas-path`、`sso-path`、`oauth-path`、`pass-path`、`login-hash`、`visible-pw`、`iframe-visible-pw`、`sched-http-401`、`sched-http-500`、`sched-html-body`、`sched-opaqueredirect`、`sem-total-changed`、`sem-empty-page`、`sem-duplicate-id`、`sched-total-changed`、`sched-empty-page`、`sched-duplicate`、`empty-courses`），全程拦截假站不联网，令牌与隐私字段 `SECRETS` 零泄漏。

## 8. 已知风险与未验证项

- **未在真实教务系统验证**：手头无青海师范大学研究生教务账号，未在真实校园网/统一身份认证/真机 WebView 环境下实测，接口路径、`sys-auth-token` 存储形态与返回字段均依据上游 `QHNU/qhnu_01.js` 推演。
- **自动选学期限制**：按要求去掉选学期弹窗，优先取 `sfdq === '0'`，否则按 `YYYY年(秋|夏|春)季学期` 倒序取最新；若需导入历史学期，可在导入后到「学期管理」核对。
- **双校区与超末节时间**：空课单学期只支持一套 `periodTimes`，混校区课表的少数校区第 5 节及以后课程存在时间差（已在提醒标明）；城西第 10 节及以上或城北第 11 节及以上按 H3 顺推至 `23:59` 截停，第 14 节及以后不生成 `periodTimes` 项并在提醒中说明。

签名：0x7E7-2023（批次四十四移植，2026-12-02）
