# 安全审计 —— 哈尔滨工程大学（hrbeu，金智 EMAP jwapp / 我的课表 wdkb）

审计对象：`jw-adapters/hrbeu/` 下的 `manifest.json`、`extract.js`、`parse.js` 与 `fixtures/`。
上游：`shiguang_warehouse` 的 `HRBEU/hrbeu.js`（MIT，作者及 `adapters.yaml` 维护者 `penguinway`）。
上游快照 `30a1a15`（2026-12-01），本校脚本最后修改 `45fa0de`（2026-09-02）。未修改快照，未在快照目录运行任何程序。不移植研究生系统 `hrbeu_yjs.js`。

## 0. 通读结论与模板选择

上游 `HRBEU/hrbeu.js` 使用金智 EMAP `jwapp/sys/wdkb` 模块的 7 个同源 POST 接口。本件以 `jw-adapters/tjut/` 作为 `wdkb` 主体骨架，融合 `jw-adapters/qjnu/` 的「放行 `/jwapp/` 下门户与非登录页」入口策略，以及 `jw-adapters/wynu/` 的「可见密码框（`getClientRects` 且祖先无隐藏）」「不扫 query」「8 秒单请求超时」「先校验新时间再删原周次」「先判占位词再回落」「H3 节次补齐」等复审防错规范。

## 1. 请求清单（与 `extract.js` 的 `post()` 调用一致）

所有请求均在 `inspectLocation()` 通过校验后发出，基址由当前页面同源推导（`origin + pathname` 中 `/jwapp/` 之前前缀），全部为 `POST`，请求头仅 `content-type: application/x-www-form-urlencoded; charset=UTF-8` 与 `x-requested-with: XMLHttpRequest`，`credentials: 'include'`、`redirect: 'manual'`，单请求 8 秒超时（`AbortController` + 定时器）。

### 入口零请求拦截（`inspectLocation()`）
- 页面存在可见密码框（`hasVisiblePassword()` / `isElementVisible()` 检查 `getClientRects().length > 0` 且自身与祖先无 `hidden`、`aria-hidden="true"`、`display: none`、`visibility: hidden`）或 `pathname` / `hash` 路由匹配 `/authserver` 或 `login`（不扫 query，放行 `?loginFrom=portal`）→ 零请求报登录页提示。
- 主机名不是 `jwgl.hrbeu.edu.cn` → 零请求报非本校教务提示。
- `pathname` 不含 `/jwapp/` → 零请求提示登录并进入教务系统页面（门户 `/jwapp/sys/emaphome/portal/index.do` 与 `/jwapp/sys/wdkb/*` 均放行）。

### 7 个同源 POST 请求
| 顺序 | 路径 | 请求体 | 干什么 | 取不到时 |
|---|---|---|---|---|
| 1 | `/jwapp/sys/wdkb/modules/jshkcb/xnxqcx.do` | `*order=-DM` | 读学期列表，取前 10 项 | 网络/HTTP/格式错误或空列表：整次报错 |
| 2 | `/jwapp/sys/wdkb/modules/jshkcb/dqxnxq.do` | 空 | 读教务标记当前学期，按 `DM` 匹配 | 可选；失败或未命中按列表第 1 项并标 `selection: 'first'` |
| 3 | `/jwapp/sys/wdkb/modules/jshkcb/jc.do` | 空 | 读节次时间 `DM`、`KSSJ`、`JSSJ` | 可选；失败传 `null`，`parse.js` 用 13 节表并提醒 |
| 4 | `/jwapp/sys/wdkb/modules/xskcb/cxxszhxqkb.do` | `XNXQDM=<DM>` | 读理论课课表 | 失败或缺 `rows`：整次报错；空列表交 `parse.js` |
| 5 | `/jwapp/sys/wdkb/modules/syjxkcb/cxsyjxxskb.do` | `XNXQDM=<DM>` | 读实验课课表 | 可选；失败传 `null`，`parse.js` 提醒只导入理论课 |
| 6 | `/jwapp/sys/wdkb/modules/xskcb/xsdkkc.do` | `XNXQDM=<DM>&*order=-SQSJ` | 读调课 / 停课记录 | 可选；失败传 `null`，`parse.js` 提醒未扣除调课变动 |
| 7 | `/jwapp/sys/wdkb/modules/jshkcb/cxjcs.do` | `XN=<XNDM>&XQ=<XQDM>` | 读校历 `XQKSRQ` 与 `ZZC` | 可选（缺 `XN`/`XQ` 不发）；失败则 `parse.js` 推算开学日与 20 周并提醒 |

## 2. 读了什么、交出去什么（逐字段白名单）

`extract.js` 只输出下列字段；`parse.js` 为纯函数，无网络、无 DOM、无存储、无本地时钟（`today` 由 `extract.js` 传入）。

- `term`：`name`（`MC`）、`code`（`DM`）、`xn`（`XNDM`）、`xq`（`XQDM`）、`selection`（`current` / `first`）、`startDate`（`XQKSRQ` 前 10 字）、`totalWeeks`（`ZZC` 原文）。
- `today`：本机日期（`yyyy-MM-dd`），仅在开学日缺失时用于推算所在周周一。
- `courseRows` / `experimentRows`：`KBID`、`KCM`、`TYXMDM_DISPLAY`、`SKJS`、`JSM`、`JASMC`、`SKXQ`、`KSJC`、`JSJC`、`SKZC`、`SYXMMC`。
- `changeRows`：`KBID`、`KCM`、`YSKJS`、`SKZC`、`SKXQ`、`KSJC`、`JSJC`、`TKLXDM`、`XSKZC`、`XSKXQ`、`XKSJC`、`XJSJC`、`XSKJS`、`JASMC`、`XJASMC`。
- `periodRows`：`DM`、`KSSJ`、`JSSJ`。

不读取也不交出：Cookie、本地存储、密码框输入值、页面正文，以及接口返回中夹带的学号、姓名、证件号、手机号、人员 ID 等任何个人信息。`KBID` 为课表块内部编号，仅用于调课记录对回原课；`JSM` 仅作 `SKJS` 为空或占位词时的教师回落。

## 3. 移植手册 §5 八条逐条结论

1. **不碰凭据**：通过。密码框仅检查是否可见，不读取输入值；不读本地存储与 Cookie 文本。
2. **不外发**：通过。仅有上述 `jwgl.hrbeu.edu.cn` 同源请求，无第三方域名与 `allowHosts: []`。
3. **请求域可控**：通过。主机严格限制为 `jwgl.hrbeu.edu.cn`，路径限制为 `/jwapp/` 下非登录页，无通配符。
4. **只读课表**：通过。仅请求学期、节次、理论课、实验课、调课、校历；不请求成绩、学籍、个人资料、缴费。
5. **不埋点**：通过。无统计、上报或遥测。
6. **不动态执行远程代码**：通过。无 `eval`、`new Function`。
7. **不写页面**：通过。不修改 DOM、不提交表单、不触发点击。
8. **不依赖硬编码秘密**：通过。无令牌、密钥或真实学号；fixtures 与冒烟数据全部为合成数据，冒烟 `SECRETS` 检查通过。

## 4. 与模板的主要差异

- 相比 `tjut`：
  1. 入口守卫放行 `/jwapp/` 下所有非登录页（含门户 `loginUrl` `/jwapp/sys/emaphome/portal/index.do`），并支持可见密码框与祖先隐藏过滤、路由仅查 `pathname`/`hash`（放行 `?loginFrom=portal`）。
  2. 单请求增加 8 秒超时（`AbortController` + 定时器）与 `redirect: 'manual'` 失效拦截。
  3. 课表白名单与名称规则增加 `TYXMDM_DISPLAY`：`SYXMMC` 非空拼 `KCM - SYXMMC`，否则 `TYXMDM_DISPLAY` 非空拼 `KCM(TYXMDM_DISPLAY)`。
  4. 默认节次表为上游的 13 节表（20:55 结束），`jc.do` 增加相邻节次不重叠校验（`prevEnd <= curStart`）并区分「缺失」与「冲突/不完整」提醒；H3 补齐先尝试内置 12 节表再 5+45 顺推。
  5. 教师与地点回落前先过滤占位词（含 `未知`/`待定`/`暂无`/`无` 等）；调课先对完全相同记录去重，防重复加课和计数放大。
- 相比 `qjnu`：入口沿用 `/jwapp/` 非登录页放行规则；选学期按上游取 `xnxqcx.do` + `dqxnxq.do` 匹配（不按月份猜学期）；调课仅对新时间完整且通过校验的 `01`/`03` 改原课，且不用 `ZCMC` 文字周次。

## 5. 上游里删改的内容及理由

- 删除：前置 `showAlert`、选学期 `showSingleSelection`、`showToast`、`notifyTaskCompletion`、保存桥（`saveImportedCourses` 等）、`console.warn`/`console.error` 及 ES6 语法（改 ES5 与 Promise 链）。理由：由空课宿主统一预览保存并运行在 Rhino 1.8.0。
- 改掉：上游写死的 `HEU_API` 相对路径保持同源 `/jwapp` 前缀推导并校验主机；上游实验课判断 `SYXMMC !== undefined && SYXMMC !== null` 改为空串不加 ` - ` 后缀；上游教师直接取 `SKJS.split("/")[0]` 与地点默认 `"待定"` 改为去括号备注、先判占位词再回落 `JSM`、最终无值交 `null`；上游 `jc.do` 不做校验直接采用改为从 1 连续编号、合法时分、`start < end` 且不重叠校验，不合法整表回落 13 节表并提醒；上游调课先删原课周次再判断新时间改为先全部校验通过再删原周次、并对重复调课记录去重；增加第 30 周截断、H3 节次顺推、20 字动态原文截断、20 条提醒溢出汇总与 UX 文案规范化。

## 6. 13 节默认节次表对照（`parse.js` `DEFAULT_PERIODS`）

逐节照抄 `HRBEU/hrbeu.js` lines 15-29：
1 `08:00-08:45`、2 `08:50-09:35`、3 `09:55-10:40`、4 `10:45-11:30`、5 `11:35-12:20`、6 `13:30-14:15`、7 `14:20-15:05`、8 `15:25-16:10`、9 `16:15-17:00`、10 `17:05-17:50`、11 `18:30-19:15`、12 `19:20-20:05`、13 `20:10-20:55`。

## 7. 自检、变异测试与冒烟记录

- **自检**：`node D:/NullClass/.test/port-batch5/tools/check.js D:/NullClass/jw-adapters/hrbeu` → 8 对合成 fixtures（`basic`、`weeks-bitmap`、`changes`、`changes-only`、`fallbacks`、`bad-periods`、`long-warnings`、`overflow`）全部 `MATCH`，`RESULT: PASS`。
- **变异测试**：在 `C:/Users/23703/AppData/Local/Temp/hrbeu-port40/mut` 副本上对 `parse.js` 逐处注入 6 处变异并跑 `check.js`，6 处全部变红（exit 1），临时目录已清理删除：
  - M1（`formatCourseName()` 去掉 `TYXMDM_DISPLAY` 后缀拼接）：`basic` `DIFF`（`RESULT: FAIL (2)`）。
  - M2（`schoolPeriods()` 去掉相邻节次 `prevEnd > curStart` 重叠校验）：`bad-periods` `DIFF`（`RESULT: FAIL (2)`）。
  - M3（`applyChange()` 去掉 `seenChanges` 完全相同调课记录去重）：`changes` `DIFF`（`RESULT: FAIL (2)`）。
  - M4（`applyChange()` 在新时间完整性校验前提前调用 `dropWeeks()`）：`changes`、`long-warnings` `DIFF` 且 `changes-only` 因无课报错（`RESULT: FAIL (4)`）。
  - M5（H3 顺推 `CLASS_MINUTES` 从 `45` 改为 `50`）：`fallbacks` `DIFF`（`RESULT: FAIL (2)`）。
  - M6（溢出汇总 `warnings.slice(0, MAX_WARNINGS - 1)` 改为 `MAX_WARNINGS`）：`overflow` `DIFF`（`RESULT: FAIL (2)`）。
- **浏览器冒烟**（`$env:NC_PW_CHANNEL='msedge'; python -I -X utf8 D:/NullClass/.test/port-batch40/hrbeu/smoke.py all`）：13/13 `OK`，覆盖 `normal`、门户页 `portal`、隐藏密码框 + `?loginFrom=portal` 的 `portal-hidden-pw`、可见密码框 `login-pw`（0 请求）、登录路径 `login-path`（0 请求）、非 `/jwapp/` `non-jwapp`（0 请求）、外校主机 `other-host`（0 请求）、可选接口降级（`dq-fail`、`jc-fail`、`side-fail`、`no-calendar`）、课表 500 `courses-500` 与空课表 `empty`，隐私字段 `SECRETS` 在 `extract` 与 `parse` 输出均零泄漏。

## 8. 已知风险与未验证项

- 没有哈尔滨工程大学真实教务账号，未在真机/校园网/WebVPN 环境实测，所有接口路径、参数与返回字段均基于上游 `HRBEU/hrbeu.js` 与金智 `wdkb` 同族经验。
- `TKLXDM` 仅按上游与同族经验将 `02` 视为停课、`01`/`03` 视为调到新时间，其余代码一律原课不动并提醒。
- 若教务系统对课表接口分页，当前仅读取第一页 `rows`；若 `dqxnxq` 与用户页面切换学期不同，将以 `dqxnxq` 标记的当前学期导入并提醒。

0x7E7-2023（批次四十移植，2026-12-02）
