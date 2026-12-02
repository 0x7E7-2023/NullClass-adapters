# 安全审计 —— 武汉船舶职业技术学院（whcb，金智 EMAP jwapp 课表 DOM）

审计对象：`jw-adapters/whcb/` 下的 `manifest.json`、`extract.js`、`parse.js` 与 `fixtures/`。
上游：`shiguang_warehouse` 的 `WHCB/WHCB.js`（MIT，作者及 `adapters.yaml` 维护者 `一丝不旺`）。
上游快照 `30a1a15`（2026-12-01），本校脚本最后修改 `1fe584c`（2026-08-23）。未修改快照，未在快照目录运行任何程序。

## 0. 通读结论与模板选择

上游 `WHCB/WHCB.js` 为金智 EMAP `jwapp` 纯 DOM 课表提取，读取 `td[data-role="item"]` 与 `.mtt_arrange_item` 并内置 12 节时间表。本件参照 `jw-adapters/hrbeu/` 的入口守卫、ES5 工具、`shortName`/`warn()` 与 H3 节次顺推模式，以及 `jw-adapters/ylnu/` 的多形态周次解析逻辑实现。

## 1. 请求清单（与 `extract.js` 一致）

`extract.js` 为**纯页面提取，零网络请求**，不调用 `fetch`、`XMLHttpRequest`、`sendBeacon` 或 `WebSocket`。

### 入口零请求拦截（`extract.js` lines 214-231）
- 主机名是 `authserver.wspc.edu.cn`（或包含 `authserver`）→ 零请求报登录页提示。
- 主机名不是 `jw.wspc.edu.cn`（放行 `http:` 与 `https:`）→ 零请求报非本校教务提示。
- `isLoginRoute()`（lines 90-95）检查 `pathname` 与 SPA `hash`（按 `?` 截去 query 后）是否匹配 `/authserver` 或 `login`（放行 `?loginFrom=portal`），或 `hasVisibleLogin()`（lines 67-88）递归检查当前页及可见同源 `iframe`/`frame` 内的可见密码框与可见登录表单（`isElementVisible()` lines 43-65 检查 `getClientRects().length > 0` 及祖先链 `hidden`、`aria-hidden="true"`、`display: none`、`visibility: hidden`，过滤隐藏修改密码弹窗）→ 零请求报登录页提示。
- `collectFromDoc()`（lines 136-173）在当前页及可见同源 `iframe`/`frame` 中未找到可见 `td[data-role="item"]`（`state.cellCount === 0`）→ 零请求报错提示进入「我的课表」页面。

## 2. 读了什么、交出去什么（逐字段白名单）

`extract.js` 只输出下列字段；`parse.js` 为纯函数，无网络、无 DOM、无存储、无本地时钟（`today` 由 `extract.js` 传入）。

- `today`：本机日期（`yyyy-MM-dd`，`localTodayIso()` lines 33-36），仅用于按本周周一推算第 1 周 `firstDay`。
- `termName`：由 `extractTermFromDoc()`（lines 182-212）从可见 `<select>` 选中项、可见标题/学期标签或 `document.title` 中**仅匹配 `TERM_PATTERN`（`20XX-20XX` 学年学期形式）**提取的子串；绝不读取周边学号/姓名文本，匹配不到交空串。
- `items[]`：每个可见 `td[data-role="item"]` 内可见 `.mtt_arrange_item` 的 6 个白名单字符串字段：
  - `rawName`（`.mtt_item_kcmc` 首文本节点，若为空则回落直接文本节点或非教师/教室子标签文本，`extractCourseName()` lines 103-129）
  - `teacher`（`.mtt_item_jxbmc` 可见文本）
  - `rawRoom`（`.mtt_item_room` 可见文本）
  - `day`（单元格 `data-week`）
  - `beginUnit`（单元格 `data-begin-unit`）
  - `endUnit`（单元格 `data-end-unit`）

不读取也不交出：Cookie、`localStorage`/`sessionStorage`、密码框输入值、页面其余正文，以及学号、姓名、证件号、手机号等任何个人信息。

## 3. 移植手册 §5 八条逐条结论

1. **不碰凭据**：通过。密码框与登录表单仅检查是否可见，不读取输入值；不碰 Cookie 与本地存储。
2. **不外发**：通过。`extract.js` 零网络请求，`allowHosts: []`。
3. **请求域可控**：通过。主机严格限定为 `jw.wspc.edu.cn`（拒绝 `authserver.wspc.edu.cn` 及外校），无通配符。
4. **只读课表**：通过。仅读 `td[data-role="item"]` 课程项与正则限定格式的学年学期名。
5. **不埋点**：通过。无统计、上报或遥测。
6. **不动态执行远程代码**：通过。无 `eval`、`new Function`。
7. **不写页面**：通过。不修改 DOM、不提交表单、不触发点击。
8. **不依赖硬编码秘密**：通过。无密钥、令牌或真实学号；fixtures 与冒烟数据均为合成数据，冒烟 `SECRETS` 零泄漏检查通过。

## 4. 与模板的主要差异

- 相比 `hrbeu`：
  1. `whcb` 为纯 DOM 提取（无 7 个 `wdkb` POST 接口），`extract.js` 递归遍历 `document` 及可见同源 `iframe`/`frame` 采集 `td[data-role="item"]`，`allowHosts: []` 且零网络请求。
  2. 新增 `parseRoomField()`（`parse.js` lines 219-316）与 `weeksIn()`（lines 322-414）：从 `rawRoom` 混合串拆出周次、回落节次与地点，支持全套单双周前后缀、裸单双、`共 N 周` 剥离、序号/备注忽略及第 30 周截断，并防 `1-101`/`3-204` 数字教室被吞作周次或误判节次。
  3. 当 `beginUnit === 1 && endUnit === 1` 或属性缺失时从 `rawRoom` 回落提取节次（带 `节` 字或 1..20 范围内裸区间），无有效节次且属性缺失时跳过并提醒。
  4. 默认节次表为上游 `WHCB.js` 的 12 节表（08:10-20:40）；`firstDay` 固定按 `today` 所在周周一推算，`totalWeeks` 默认 20（课表超 20 周时抬高至最多 30）。
- 相比 `ylnu`：不读强智 `#timetable` 表格网格，直接按金智 DOM `.mtt_arrange_item` 取数；并修复 `ylnu` 中裸单双前置接括号（如 `单1-8周(双) 9-16周`）可能粘错段的问题（`weeksIn()` line 335 判 `/[单双]/.test(segmentHead)`）。

## 5. 上游里删改的内容及理由

- 删除：前置 `showAlert`、`showToast`、`notifyTaskCompletion`、保存桥（`saveImportedCourses` / `savePresetTimeSlots` / `saveCourseConfig`）及 ES6 语法（`const`/`let`/箭头函数/`Set`/`Map`/可选链/模板串）。理由：交由空课宿主统一预览保存并适配 Rhino 1.8.0 ES5 运行时。
- 改掉：上游无登录拦截与路径检查改为零请求入口守卫（含可见密码框、可见登录表单与 `pathname`/`hash` 路由判断，且放行隐藏弹窗与 `?loginFrom=portal`）；上游 `parseWeeksFromRoom` 只认 `(\d+)(?:-(\d+))?周` 改为完整单双周/多段/共 N 周剥离/超 30 周丢弃；上游 `parseSections` 容易误把 `3-204` 等教室当节次且在 `parseClassroom` 里 `parts.length >= 3` 可能丢地点改为严格剔除周次与节次段（限定带 `节` 字或 `<= 20`）并原样保留 `1-101`/`3-204`；增加课名尾部 `[...]` 编码剥离、占位词转 `null`、同名同师同地相邻/重叠节次合并（不同教师分开）、H3 节次顺推、20 字 `shortName` 与 20 条提醒溢出汇总。

## 6. 12 节固定节次表对照（`parse.js` `DEFAULT_PERIODS`）

逐节照抄 `WHCB/WHCB.js` lines 3-16：
1 `08:10-08:55`、2 `09:05-09:50`、3 `10:10-10:55`、4 `11:05-11:50`、5 `12:00-12:45`、6 `13:05-13:50`、7 `14:00-14:45`、8 `14:55-15:40`、9 `16:00-16:45`、10 `16:55-17:40`、11 `19:00-19:45`、12 `19:55-20:40`。

## 7. 自检、变异测试与冒烟记录

- **自检**：`node D:/NullClass/.test/port-batch5/tools/check.js D:/NullClass/jw-adapters/whcb` → 8 对合成 fixtures（`basic`、`section-fallback`、`weeks-forms`、`h3-extend`、`placeholders-messy`、`long-warnings`、`overflow`、`dedupe`）全部 `MATCH`，`RESULT: PASS`。
- **变异测试**：在 `C:/Users/23703/AppData/Local/Temp/whcb-port41/mut` 副本上对 `parse.js` 逐处注入 5 处变异并跑 `check.js`，5 处全部变红（exit 1），临时目录已清理删除：
  - M1（`parseRoomField()` 去掉裸节次 `be <= MAX_PERIOD` 上限校验）：`section-fallback` `DIFF`（`RESULT: FAIL (1)`）。
  - M2（`weeksIn()` 缩窄 `segmentHead` 单双判断回 `/^\s*\([单双]/`）：`weeks-forms` `DIFF`（`RESULT: FAIL (2)`）。
  - M3（`gkey` 分组键去掉 `entry.teacher`）：`dedupe` `DIFF`（`RESULT: FAIL (2)`）。
  - M4（H3 顺推 `CLASS_MINUTES` 从 `45` 改为 `50`）：`h3-extend`、`overflow` `DIFF`（`RESULT: FAIL (3)`）。
  - M5（溢出截断 `warnings.slice(0, MAX_WARNINGS - 1)` 改为 `MAX_WARNINGS`）：`overflow` `DIFF`（`RESULT: FAIL (2)`）。
- **浏览器冒烟**（`$env:NC_PW_CHANNEL='msedge'; python -I -X utf8 D:/NullClass/.test/port-batch41/whcb/smoke.py all`）：10/10 `OK`，覆盖 `normal`（多课程单元格 + `[编码]` + `1-1` 节次回落 + `3-204` 防误判 + 隐藏项过滤 + 隐私零泄漏）、`iframe`、`hidden-pw-portal`（隐藏密码框 + `?loginFrom=portal` 放行）、`authserver`（0 请求）、`visible-pw`（0 请求）、`visible-iframe-pw`（0 请求）、`spa-login`（0 请求）、`other-host`（0 请求）、`no-cells`（0 请求）与 `empty`（空课表报错）。

## 8. 已知风险与未验证项

- 没有武汉船舶职业技术学院真实教务账号，未在校园网/真实页面实测，DOM 结构与节次时间全部依据上游 `WHCB/WHCB.js`（2026-08-23）。
- 纯 DOM 页面不提供校历开学日期与学期总周数，`firstDay` 固定按提取日所在周周一推算，`totalWeeks` 默认 20（课表超 20 周则抬高），均已在 `warnings` 明确提醒用户到「学期管理」核对。
- 若实际页面跨 `iframe` 为跨域嵌入，受浏览器同源策略限制无法直接读取该框架内部节点。

0x7E7-2023（批次四十一移植，2026-12-02）
