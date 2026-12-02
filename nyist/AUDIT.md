# 安全审计 —— `nyist`（南阳理工学院 · 超星教务）

移植者签名：0x7E7-2023（批次三十九移植，2026-12-02）

出处：shiguang_warehouse（MIT）`resources/NYIST/nyist.js`（327 行），作者「阿巴怪」（同目录 `adapters.yaml` 的 maintainer）。上游快照 `30a1a15`（2026-12-01）；本校脚本最后一次修改 `c7f2965`（2026-11-25）。未改快照。

模板：`jw-adapters/ccsut`（同为超星教务 `/admin/pkgl/xskb`），并参照 `jw-adapters/xsyu` 的节次与合并规则。

## 0. 本校与上游的结构分析

上游 `NYIST/nyist.js` 的实际执行顺序：

1. 检查 `window.location.href` 是否包含 `cas.nyist.edu.cn`，是则提示先完成统一身份认证。
2. 弹确认框 `alertUser`。
3. `loadKbPage`：始终请求 `GET /admin/pkgl/xskb/queryKbForXsd`（因为实测首页 `/admin` 有同名 32 位 `#xhid` 会使课程接口返回 `ret=-1`，必须取课表页的 86 位 `#xhid`、`#xqdm` 与 `#xnxq1`）。
4. `chooseSemester`：弹窗让用户选学期（默认选中 `#xnxq1` 的 `selected` 项）。
5. `fetchCourses`：`GET /admin/xsd/pkgl/xskb/sdpkkbList?xnxq=...&xhid=...&xqdm=...&xskbxslx=0`，校验 `ret === 0`。校本部与东校区课表、作息一致，不请求校区列表也不弹窗问校区。
6. `fetchTimeAndWeekData`：`GET /admin/api/getZclistByXnxq?xnxq=...&xqid=<xqdm>`，读取 `jcsjszList`（节次时间）和 `zclist`（第 1 周 `minrq` 与总周数）；失败时回落上游实测 10 节表并提示。
7. 解析课程：多 `<a>` 提取、`tmc` 剥括号备注并以 `、` 拼接、空地点写成「待定」、按周合并相邻节次再按节次签名归并周次，调拾光桥写库。

空课移植的对应决定：

- 学期不弹窗，取 `#xnxq1` 当前选中项（没有选中则取首个非空项）。
- 校区不请求 `getXqList`、不弹窗，固定用课表页 `#xqdm`。
- 入口参数获取（避开 32 位 `#xhid` 坑）：仅当当前 `pathname` 就是 `/admin/pkgl/xskb/queryKbForXsd` 且 `#xhid`、`#xqdm`、`#xnxq1` 三元素齐全时读当前页（尊重用户在页面手动切换的学期），否则（包括首页 `/admin`）一律 `GET /admin/pkgl/xskb/queryKbForXsd` 并校验返回非登录页。
- `cas.nyist.edu.cn`、外站、登录页上点「提取课表」直接给大白话提示，请求数为 0；登录页判断不扫整个 `href`，只查 `pathname`，且当前页密码框检测忽略隐藏元素。
- 全部请求加 8 秒超时（`AbortController` 可用时启用）。

## 1. 请求清单（手册 §5 第 3 条）

全部为同源相对路径 `GET` 请求，实际只请求 `ngjw.nyist.edu.cn`；`allowHosts` 为 `["ngjw.nyist.edu.cn"]`（无通配）。代码不请求 `cas.nyist.edu.cn`。

| # | 方法 | 地址（相对路径） | 用途与条件 | 失败处理 |
|---|---|---|---|---|
| 1 | GET | `/admin/pkgl/xskb/queryKbForXsd` | 按需：仅当不在课表页或页面三元素不全时请求，读 `#xhid`、`#xqdm`、`#xnxq1` | 非 2xx / 超时 / 跳登录页 / 密码框 / 缺元素均报错；`xhid` 不进报错 |
| 2 | GET | `/admin/xsd/pkgl/xskb/sdpkkbList?xnxq=&xhid=&xqdm=&xskbxslx=0` | 课程列表（校验 `ret === 0`，白名单挑 `kcmc`、`tmc`、`croommc`、`xingqi`、`djc`、`zcstr`） | 非 2xx / 超时 / 非 JSON / `ret !== 0` / 空列表均报错，不回显教务原话 |
| 3 | GET | `/admin/api/getZclistByXnxq?xnxq=&xqid=` | 可选：周次表（`zc`、`minrq`）与节次时间（`jc`、`kssj`、`jssj`） | 任何失败（HTTP 错误 / 超时 / 非 JSON / `ret !== 0`）均返回 `null`，课表照常导入 |

## 2. 读了什么与交出什么（手册 §5 第 2、4 条）

- 读了但不交出：学生标识 `#xhid`（仅拼进第 2、第 3 个请求的查询串，不写进 `extract.js` 输出也不进报错）、课程行白名单以外的任何字段（如学号、姓名、身份证号、手机号、学分、校区号等）、课表页 HTML 的其余部分。
- `extract.js` 交出白名单：
  - `term`: `{ code, text }`
  - `rows[]`: 仅 `kcmc`、`tmc`、`croommc`、`xingqi`、`djc`、`zcstr`
  - `weekData`: `null` 或 `{ weeks: [{ zc, minrq }], slots: [{ jc, kssj, jssj }] }`
- `parse.js` 交出规范载荷：`specVersion`、`kind`、`ocrAssisted`、`warnings`（≤20 条、每条 ≤200 字）、`terms[]`（`name`、`firstDay`、`totalWeeks`、`periodTimes`、`courses`）。拿不到的 `teacher` / `location` 为 `null`。

## 3. 手册 §5 八条逐条结论

| # | 条目 | 结论 |
|---|---|---|
| 1 | 不碰凭据 | 不读取账号、密码、Cookie、localStorage / sessionStorage；`credentials: "include"` 仅携带会话 |
| 2 | 不外发 | 只有相对路径 `fetch`；无 `sendBeacon`、WebSocket、图片信标、第三方脚本 |
| 3 | 请求域可控 | `allowHosts: ["ngjw.nyist.edu.cn"]` 无通配；代码只请求 `ngjw.nyist.edu.cn`，`cas.nyist.edu.cn` 零请求 |
| 4 | 只读课表 | 仅课表页、课程列表、周次/节次三个接口，不请求成绩、学籍、缴费、个人信息接口 |
| 5 | 不埋点 | 无统计、上报或调试日志输出 |
| 6 | 不 eval | 无 `eval`、`new Function`；HTML 只用 `DOMParser` 读 `#xhid`、`#xqdm`、`#xnxq1` |
| 7 | 不写页面 | 不改页面 DOM、不提交表单；已移除上游写库桥 |
| 8 | 不硬编码秘密 | 无真实学号、姓名、密钥；fixture 与冒烟全部使用合成标识 |

## 4. 与模板（`ccsut`）的主要差异

1. **入口与校区策略**：`ccsut` 拒绝对 `/admin` 门户页发请求，且入口页无 `#xqdm` 时请求 `getXqList` 并可能弹窗；`nyist` 校本部与东校区作息一致，不请求 `getXqList` 也不弹窗，且在 `/admin` 首页等教务内页允许直接抓 `/admin/pkgl/xskb/queryKbForXsd` 的 86 位 `#xhid`（仅当前路径已是课表页且三元素齐全时读当前页）。
2. **多教师分隔符与括号**：`ccsut` 用 `,` 拼教师并保留部分括号内容；`nyist` 按本校上游规则剥除括号备注并用 `、` 拼接（`赵正阳、张霄`）。
3. **合并算法**：`ccsut` 按 `weeksKey` 分组后再连续合并；`nyist` 先按周合并相邻/重叠节次，再按节次签名归并周次（可把单节不同周次的拆行合成完整连堂）。
4. **兜底节次表**：`ccsut` 无校内表，回落 12 节默认表；`nyist` 回落上游实测 10 节表（第 5-6 与 7-8 节之间零课间），校验允许 `prevEnd <= curStart`。
5. **工程加固**：补齐单请求 8 秒超时（`AbortController`）、当前页隐藏密码框过滤、仅查 `pathname` 防查询参数误杀、第 1 周无日期按后续周倒推并对齐周一、周次内混入 `第X-Y节` 摘除、满 20 条 `warn()` 溢出计数精确（保留 19 条 + 第 20 条写 `另有 N 条`）。

## 5. 上游删改清单及理由

- 删去 `alertUser` 开始确认框、`toast` 进度提示、`saveImportedCourses` / `saveCourseConfig` / `savePresetTimeSlots` / `notifyTaskCompletion`：由空课宿主统一接管导入交互与存储。
- 删去 `chooseSemester` 学期弹窗：改取 `#xnxq1` 当前选中项，不打断提取流程。
- 改写 `parseTeachers` / `extractTexts`：改以 `<[^>]*>` 拆分文本并过滤非字母/数字/汉字分隔符、解码 HTML 实体，解决标签外混合文字丢失与畸形括号残留问题。
- 改写空地点处理：上游把空 `croommc` 写成 `"待定"`；空课改为置 `null` 并按课程汇总提醒，避免「待定」进入真实课表。
- 改写 `formatTime` / ES6+ 语法：全部降级为严格 ES5（无 `const`/`let`/箭头函数/模板串/`async`/`await`/`padStart`/`Array.from`）。
- 增强 `parseWeeks`：除逗号列表外兼容区间、单双周前置/后置/空格分隔、「共 N 周」、混入节次、序号备注与超出 30 周过滤。

## 6. 兜底节次时间表（上游实测 10 节表）

教务 `jcsjszList` 缺失或校验不合格（不从 1 连续、`start >= end`、`curStart < prevEnd`）时使用：

| 节 | 时间 | 节 | 时间 |
|---|---|---|---|
| 1 | 08:00–08:45 | 6 | 15:15–16:00 |
| 2 | 08:55–09:40 | 7 | 16:30–17:15 |
| 3 | 10:10–10:55 | 8 | 17:15–18:00 |
| 4 | 11:05–11:50 | 9 | 19:00–19:45 |
| 5 | 14:30–15:15 | 10 | 19:55–20:40 |

超出所用节次表时按 H3 规则先试空课内置 12 节表同号节次（`builtinStart >= prevEnd`），接不上再按课间 5 分钟、每节 45 分钟顺推；越过 23:59 停止并提醒。

## 7. 变异测试记录

在临时目录 `C:/Users/23703/AppData/Local/Temp/nyist-port39/` 的 4 份副本上分别改坏 `parse.js` 跑 `check.js`，全部变红（随后已清理临时目录，`nyist` 原件未改动）：

| # | 改坏位置 | 变红的用例 |
|---|---|---|
| 1 | 单双标记归属：`else if (nextNonWsNum && (runFirstIsMark || !prevAdjNum))` 改为 `else if (false)` | `weeks-formats`（`(单)1-8周(双) 9-16周` 等前置/空格标记失灵） |
| 2 | 按周合并节次：`if (cur.end + 1 >= parts[p].start)` 改为 `if (false)` | `basic`、`fallback-h3`、`no-calendar`、`dup-merge`（连堂无法合并） |
| 3 | 满 20 条溢出计数：`warnings.length - (MAX_WARNINGS - 1)` 改为 `warnings.length - MAX_WARNINGS` | `overflow`（漏算被替换的第 20 条，写成「另有 1 条」） |
| 4 | 占位词置 `null`：`return isPlaceholder(s) ? null : s;` 改为 `return s || null;` | `teachers-placeholders`、`long-name`、`overflow`（`待定`/`未知地点`未置 `null`） |

## 8. 冒烟记录（2026-12-02）

`$env:NC_PW_CHANNEL='msedge'; python -I -X utf8 D:/NullClass/.test/port-batch39/nyist/smoke.py all`，Edge 假教务站拦截 `ngjw.nyist.edu.cn` 与 `cas.nyist.edu.cn`，不联网；13 个场景全部 `OK`：

| 场景 | 验证要点与结果 |
|---|---|
| `nyist-kb` | 在 `/admin/pkgl/xskb/queryKbForXsd` 直接读当前页，发 `sdpkkbList`（用 86 位 `#xhid`）与 `getZclistByXnxq` 共 2 次请求；不弹 `__ncSelect`；输出/载荷无隐私字段 |
| `nyist-kb-live-term` | 课表页手动切换 `#xnxq1` 为 `2025-2026-2`，课程与周次请求带 `xnxq=2025-2026-2` |
| `nyist-home` | `/admin` 首页埋入假 32 位 `#xhid`，脚本不读它，先请求 `queryKbForXsd` 再用 86 位 `#xhid` 请求课表 |
| `nyist-hidden-pw` | `/admin?loginFrom=portal` 带隐藏 `display:none` 密码框，不被误判为登录页，正常取数导入 |
| `nyist-cas` / `nyist-login` / `nyist-outside` | CAS 页、`/admin/login`、外校门户均直接提示，请求数为 0 |
| `nyist-week500` | `getZclistByXnxq` 返回 500，`weekData` 为 `null`，回落 10 节表（第 6 节 `15:15` 零课间）与推算开学日/20 周 |
| `nyist-empty` | 空课表返回「没有找到课程」 |
| `nyist-ret` | `ret=-1` 报「代码 -1」，不回显教务原话也不泄漏 `#xhid` |
| `nyist-html` / `nyist-kb-login` | 课程接口或课表页返回登录 HTML，报「登录状态可能已失效」 |
| `nyist-no-xhid` | 课表页缺 `#xhid` 时报「学生标识」提示 |

## 9. 已知风险与未验证项

- 无南阳理工学院真机教务账号，课表页 HTML 结构与接口字段以 `NYIST/nyist.js`（提交 `c7f2965`）及合成用例为准，真机接口返回格式若有变动需联调确认。
- 若教务 `getZclistByXnxq` 的 `jcsjszList` 出现非整数 `jc` 或时间重叠，适配器会整张回落至实测 10 节表并写提醒，避免部分错节次误导学生。
- `tmc` 的括号备注整组剥离，若真机存在「张三(实验)」一类带有效信息的括号而非备注，括号内文字也会被去掉；若存在不带标签的多教师特殊分隔符需实机验证。

## 10. 关键代码位置索引

- `extract.js`：`isInlineHidden`（93 行）、`hasLoginForm`（108 行）、`pageKind`（125 行）、`fetchWithTimeout`（157 行）、`resolveParams`（270 行）、`fetchWeekData`（291 行）、`run`（304 行）
- `parse.js`：`extractTexts`（110 行）、`teacherOf`（139 行）、`serverSlotsOf`（191 行）、`weeksOf`（239 行）、按周合并与签名归并（524 行）、开学日计算（670 行）、溢出汇总（853 行）
