# 安全审计 —— 滇西科技师范学院（wynu，金智 ehall wdkb + kbapp 双模式）

审计对象：`jw-adapters/wynu/` 下的 `manifest.json`、`extract.js`、`parse.js` 与 `fixtures/`。
上游：`shiguang_warehouse` 的 `WYNU/wynu.js`（MIT，作者及 `adapters.yaml` 维护者 `ZGxudQ`）。
上游快照 `30a1a15`（2026-12-01），本校脚本最后修改 `300536d`（2026-11-22）。未修改快照，未在快照目录运行任何程序。

## 0. 通读结论与模板选择

上游 `WYNU/wynu.js` 按页面路径 `/^(.*\/sys)\/(wdkb|kbapp)(?:\/|$)/` 自动区分两套金智模块：`wdkb`（老课表模块）与 `kbapp`（新课表应用）。本件按任务卡以 `tjut` + `qjnu` 作为 `wdkb` 侧模板、以 `neu` 作为 `kbapp` 侧模板，取数链与字段映射严格以上游 `WYNU/wynu.js` 为准。

## 1. 请求清单（与 `extract.js` 一致）

所有请求均在 `inspectLocation()`（`extract.js:53-78`）通过校验后发出，基址固定为 `origin + systemRoot + '/'`（仅限 `ehall.wynu.edu.cn` 同源），单请求 8s 超时（`AbortController` + 定时器，`extract.js:113-178`），校验响应含 `datas` 且 `code` 为空 / `"0"` / `"200"`，只带同源会话 Cookie（`credentials: 'same-origin'`，`redirect: 'manual'`）。

### 入口零请求拦截（`extract.js:39-78`）
- 页面有可见密码框（`hasVisiblePassword()` 检查 `getClientRects().length > 0`，不因隐藏修改密码弹窗误杀）、`pathname` 匹配 `/\/authserver(?:\/|$)/` 或 `/\/login(?:\/|$|\.)/`（不扫 query，防止 `?loginFrom=portal` 误杀）、或主机为 `ciap.wynu.edu.cn` → 零请求报登录提示。
- 非 `ehall.wynu.edu.cn` 主机 → 零请求报错。
- 路径不匹配 `/^(.*\/sys)\/(wdkb|kbapp)(?:\/|$)/`（含 `/new/index.html` 门户与 `/homeapp`）→ 零请求提示打开「学生课表」或「我的课表」。

### 模式 A：`wdkb` 请求（`extract.js:180-264`）
| 顺序 | 方法 | 路径 | 请求体 | 失败处理 |
|---|---|---|---|---|
| 1 | POST | `wdkb/modules/jshkcb/xnxqcx.do` | 空 | 失败或无有效学期则整次报错 |
| 2 | POST | `wdkb/modules/jshkcb/dqxnxq.do` | 空 | 可选；失败按 `DM` 降序第 1 项并标 `source: 'first'` |
| 3 | POST | `wdkb/modules/xskcb/cxxszhxqkb.do` | `XNXQDM=<DM>` | 必须成功，否则报错 |
| 4 | POST | `wdkb/modules/xskcb/xsdkkc.do` | `XNXQDM=<DM>&*order=-SQSJ` | 可选；失败传 `null` 并由 `parse.js` 提醒 |
| 5 | POST | `wdkb/modules/dzkz/jc.do` | 空 | 可选；失败传 `null` 并由 `parse.js` 用 13 节表且提醒 |
| 6 | POST | `wdkb/modules/jshkcb/cxjcs.do` | `XN=<XNDM>&XQ=<XQDM>` | 可选（缺 `XNDM`/`XQDM` 不发请求）；失败则开学日/总周数由 `parse.js` 推算并提醒 |

### 模式 B：`kbapp` 请求（`extract.js:320-430`）
| 顺序 | 方法 | 路径 | 请求体 | 失败处理 |
|---|---|---|---|---|
| 1 | GET | `homeapp/api/home/currentUser.do` | 无 | 必须取到 `datas.welcomeInfo.xnxqdm`，否则报错 |
| 2 | POST | `kbapp/api/wdkbcx/getMySectionList.do` | `XNXQDM=<term>&XQDM=01` | 可选；失败传 `null` 并由 `parse.js` 用 13 节表且提醒 |
| 3 | POST | `homeapp/api/home/getTermWeeks.do` | `termCode=<term>` | 必须成功且 `serialNumber` 连续；最多取前 30 周 |
| 4 | POST | `kbapp/api/wdkbcx/getMyScheduleDetail.do` | `XNXQDM=<term>&XQDM=01&ZC=<week>` | 按每批 3 周并发抓取，强制 20s 内部总截止时间（`TOTAL_DEADLINE_MS = 20000`）；单周失败或超时记入 `skippedWeeks`，全部周均失败才报错 |

## 2. 读了什么、交出什么（逐字段白名单）

- **`currentUser.do` 安全边界（`extract.js:322-326`）**：只读取 `userDatas.welcomeInfo.xnxqdm` 作为学期编号；绝不读取、存储或输出 `welcomeInfo` 中的姓名、学号、学院、身份证号等任何个人字段。
- **`wdkb` 输出白名单（`extract.js:20-23, 246-261`）**：
  - `term`：`name`（`MC`）、`code`（`DM`）、`xn`（`XNDM`）、`xq`（`XQDM`）、`source`（`current`/`first`）、`startDate`（`XQKSRQ` 前 10 字）、`totalWeeks`（`ZZC`）；
  - `courseRows`：`KBID`、`KCM`、`SYXMMC`、`SKJS`、`JSM`、`JASMC`、`SKXQ`、`KSJC`、`JSJC`、`SKZC`；
  - `changeRows`：`KBID`、`KCM`、`SKZC`、`SKXQ`、`KSJC`、`JSJC`、`XSKZC`、`XSKXQ`、`XKSJC`、`XJSJC`、`XSKJS`、`XJASMC`；
  - `periodRows`：`DM`、`KSSJ`、`JSSJ`。
- **`kbapp` 输出白名单（`extract.js:23, 266-318, 410-427`）**：
  - `term`：`name`（`termCode`）、`code`（`termCode`）、`startDate`（第 1 周 `startDate` 前 10 字）、`totalWeeks`（周表长度）；
  - `sectionRows`：`name`、`startTime`、`endTime`；
  - `weekItems`：`{ week, items: [{ courseName, dayOfWeek, beginSection, endSection, beginTime, endTime, week, campusName, placeName, teacherName, details: [{ plainText, anchorText }] }] }`（HTML 通过 `DOMParser` 预解）；
  - `skippedWeeks`：失败或超时的周号列表。
- **不读取也不交出**：页面正文、Cookie、本地存储、密码框值，以及行内夹带的学号、姓名、证件号、手机号、学院、人员 ID 等任何个人信息。

## 3. 移植手册 §5 八条逐条结论

1. **不碰凭据**：通过。密码框只用 `getClientRects().length > 0` 判断是否可见，不读值、不读存储、不读 Cookie 文本。
2. **不外发**：通过。仅有上表 `ehall.wynu.edu.cn` 同源请求，无 `sendBeacon` / `WebSocket` / `new Image` / 第三方请求；`allowHosts: ["ehall.wynu.edu.cn"]`。
3. **请求域可控**：通过。`manifest.json` 明确声明 `loginUrl`（`ciap.wynu.edu.cn`）与 `allowHosts: ["ehall.wynu.edu.cn"]`，无通配符。
4. **只读课表**：通过。仅查学期、节次、校历/教学周、课表与调课；`currentUser.do` 仅作 `kbapp` 模式获取当前学期编号 `xnxqdm` 之用，未读取或输出任何个人资料。
5. **不埋点**：通过。无统计、遥测或控制台日志。
6. **不动态执行远程代码**：通过。无 `eval`、`new Function`。
7. **不写页面**：通过。仅用 `DOMParser` 离线解析详情片段（不写页面 DOM，不改表单，不点击）。
8. **不依赖硬编码秘密**：通过。无硬编码密钥、他人学号或令牌；fixtures 与冒烟均为合成数据。

## 4. 与模板的主要差异

- 相比 `tjut`/`qjnu`（单 `wdkb`）：本件同时支持 `wdkb` 与 `kbapp` 双模式；`wdkb` 节次路径为上游指定的 `dzkz/jc.do`（非 `jshkcb/jc.do`），学期列表 `xnxqcx.do` 请求体为空，无 `syjxkcb` 单独实验课请求（`SYXMMC` 在主课表行内直接拼接）；`wdkb` 调课仅在新周次/星期/起止节次全部合法且与原周次有交集时才删原周次加新安排。
- 相比 `neu`（单 `kbapp`）：本件因上游 `kbapp` 无公开学期列表接口而保留 `currentUser.do` 并严格单取 `xnxqdm`；并发 3 批逐周抓课，加 8s 单请求超时、20s 内部总截止时间、最多 30 周及 `skippedWeeks` 降级提醒；用 `DOMParser` 预解详情为 `{ plainText, anchorText }` 元组交 `parse.js`，`parse.js` 用 `beginTime`/`endTime` 反查节次表再回落 `beginSection`/`endSection`。

## 5. 上游里删改的内容及理由

- 删除：上游弹窗（`showSingleSelection` / `showAlert`）、`showToast`、`notifyTaskCompletion`、保存桥与 ES6 语法（改为 ES5 与 Promise 链），交由空课宿主统一预览保存。
- 改进：入口放宽为不误杀隐藏密码框与 `?loginFrom=portal`，拒绝 `ciap` 与非 `ehall` 及门户页；`kbapp` 上限从 60 周收紧为取前 30 周并加 8s/20s 超时；`kbapp` `beginTime`/`endTime` 找不到时回落 `beginSection`/`endSection`；周次文字扩展支持前置/后置单双标记、空格/全角逗号/无逗号分隔、「共 N 周」、节次/学分/教学班序号剥离及占位词先滤后回落；补充 H3 节次顺推、20 字提醒截断与 20 条溢出汇总。

## 6. 13 节兜底节次表对照（`parse.js:37-51`）

逐分照抄上游 `WYNU/wynu.js` 的 `defaultTimeSlots`：
1 `08:00-08:45`、2 `08:55-09:40`、3 `09:55-10:40`、4 `10:55-11:40`、5 `11:50-12:35`、6 `14:00-14:45`、7 `14:55-15:40`、8 `15:55-16:40`、9 `16:55-17:40`、10 `17:50-18:35`、11 `19:30-20:15`、12 `20:25-21:10`、13 `21:20-22:05`。

## 7. 自检、变异与冒烟记录

- **自检**：`node D:/NullClass/.test/port-batch5/tools/check.js D:/NullClass/jw-adapters/wynu` → 9 对合成 fixtures（`wdkb-basic`、`wdkb-changes`、`wdkb-fallbacks`、`kbapp-basic`、`kbapp-partial`、`weeks-forms`、`h3-extend`、`long-warnings`、`overflow`）全部 `MATCH`，`RESULT: PASS`。
- **变异测试**：在 `%TEMP%/wynu-port39/mut` 副本上测 8 处变异均变红（exit 1），临时目录已清理删除：
  - M1：改坏 13 节表第 1 节开始时间 → 5 对 `DIFF`
  - M2：`wdkb` 调课跳过新时间完整性校验 → `wdkb-changes` `DIFF`
  - M3：`kbapp` 周次解析误删 `(单)/(双)` → `kbapp-partial` `DIFF`
  - M4：H3 顺推 `CLASS_MINUTES` 45 → 50 → `h3-extend` `DIFF`
  - M5：提醒溢出计数少算第 20 条 → `overflow` `DIFF`
  - M6（复审 B1）：`schoolPeriodsKbapp` 不跳过非「第N节」行（如「午休」）直接 `return null` → `kbapp-basic` `DIFF`
  - M7（复审 B2）：`extractWeekPrefix` 无 `anchorText` 时放宽 `precededByComma` 误吞 `", 3-204"` → `kbapp-partial` `DIFF`
  - M8（复审 B2）：`extractWeekPrefix` 过严丢弃 `"1-4周, 6"` 尾段单周 → `weeks-forms` `DIFF`
- **浏览器冒烟**（`NC_PW_CHANNEL=msedge`，`.test/port-batch39/wynu/smoke.py all`）：12/12 `OK`（覆盖 `wdkb-normal`、`wdkb-fallbacks`、`wdkb-500`、`kbapp-normal`、`kbapp-partial`、`kbapp-all-fail`、`portal`、`login-ciap`、`login-path`、`login-pw-vis`、`login-pw-hid`、`other-host`，`currentUser.do` 含 8 项伪造个人信息且零泄漏）。

## 8. 已知风险与未验证项

- 无滇西科技师范学院真实账号，未真机验证；两套模式（`wdkb`/`kbapp`）字段、路径与参数完全依据上游 `WYNU/wynu.js` 静态代码。
- 实际页面所在具体子路径因双模式未写死 `scheduleUrlHint`，若学校后续启用与 `/sys/wdkb`、`/sys/kbapp` 不同的路径需跟进调整。
- `wdkb` 未按 `TKLXDM` 区分纯停课类型，按上游与规范在缺少新时间时不改动原课并进提醒。

## 9. 复审修正记录（2026-12-02）

1. **B1（`parse.js:276-289` `schoolPeriodsKbapp`）**：与上游 `WYNU/wynu.js:297-300` 对齐，对不匹配 `/^第\s*([0-9]+)\s*节?$/` 的非编号行（如「午休」「课间操」）使用 `if (!m) continue;` 跳过，仅校验匹配到的编号行（非法编号如 `第0节` 或非法时间仍返回 `null`，全空由 `validatePeriods` 返回 `null`）。回归用例已在 `kbapp-basic` 中补充「午休」「课间操」行验证。
2. **B2（`parse.js:495-566` `extractWeekPrefix` / `readKbappDetails`）**：收紧无 `anchorText` 时的续接条件，当段不含 `[周单双]` 时先校验数字均在 `1..30` 内（超出如 `3-204` 立即 `break`），且后面不紧跟逗号/分号时拒绝包含 `-` 的连字符段（如 `3-20`）并留给 `remainder` 去前导分隔符后解析为教室；同时确保 `"1, 3, 5-8周"`、`"1-4周, 6"`、`"1-4周, 5-8周"` 正常解析。回归用例已在 `kbapp-partial`（`"1-4周, 3-204"`）与 `weeks-forms`（`"1, 3, 5-8周"`、`"1-4周, 6 实验室601"`、`"1-4周, 5-8周"`）补充并完成 M6–M8 变异验证。

0x7E7-2023（批次三十九移植，2026-12-02）
