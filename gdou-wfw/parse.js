(function () {
    // 广东海洋大学（校外通道）教务适配器（正方教务 V9 新版 jwglxt，经学校零信任通道访问）—— 第二步：教务原始数据 → 空课课表载荷。
    //
    // 移植自 shiguang_warehouse 的 GDOU/gdou2.js（与 gdou.js 逻辑一致；本文件除这段文件头外与 jw-adapters/gdou/parse.js 逐字相同，以后跟进上游一处改两件）
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 Mccurtain）
    //   上游快照 6e802a4（2026-12-28；1.1.2 跟进，原快照 e15c6274ac347c9642da890504651a9b4e374391）
    //   本校脚本 gdou2.js 由 3976cfa 新增（2026-10-25，PR #892，作者 Mccurtain，上游版本号 1.0）
    //   同目录的阳江校区脚本 gdouyj.js / gdouyj2.js 不在本件范围内
    //
    // 上游在同一段脚本里算周次、拼课程、存配置；这里只做纯转换（不碰页面、不发请求，CI 用 Rhino 实跑），
    // 取数全部在 extract.js 里，交出来的是教务行对象里 parse 用得到的字段（kbList / sjkList），外加学期周次校历。
    //
    // 移植改动（按移植手册 §4 与本批检查表逐条对照）：
    //   ① 周次分两步读：先用批次统一解析（下面「====」之间那段，各件逐字相同）；它说读不准或丢了段，就整串退回
    //      已发布版（1.1.1 / 1.0.1）的 legacyWeeksOf。上游逐个逗号段只取第一个区间、只认半角的「(单)」「(双)」
    //   ② 提醒一串只出一种：写着某几周不上（仍按有课导入）/ 写法不常见 / 已按能认出的周次导入，都引整串原文
    //   ③ 上游已经允许教师、教室为空，只要求课名 / 星期 / 节次 / 周次齐全；这里同样，缺教师或缺教室的课照常导入（对应项为空，
    //      手册 §4.7），按类型汇总计数写进 warnings，跳过的行按原因分类计数写进 warnings，不静默
    //   ④ 节次从 "1-2" 放宽到 "第9-10节" / "1,2" / 两位一拼的 "0102"（上游的节次格式正则认不出后两种），
    //      多段（"1-2,5-6"）按最大跨度放入并说明
    //   ⑤ 开学日与总周数：上游从学期周次校历（cxZcByXnxq）取第 1 周日期（zrq → zcrq → rq → ksrq，日期写法认「-」「/」「.」「年月日」），
    //      总周数取「校历周数」与「课表最大周次」中较大者；这里同样，开学日再回退到那一周的周一（手册 §4.3），校历取不到才推算并写 warnings；
    //      上游找不到第 1 周时拿第一行顶替，这里不顶替，宁可推算也不写错日期
    //   ⑥ 节次时间（1.1.2 跟进上游）：优先用教务节次时间接口返回的，逐行校验（格式、起止、从 1 连续、相邻不重叠），
    //      第 4 节 11:05-11:55 按上游修正为 11:50；两张候选表按顺序取第一张合法的（逐行校验，不合法就换下一张）；都不合法或没给，用本校固定 10 节（逐节照抄上游 TimeSlots）；教务表只给前几节时，缺的节次先用同号固定表（开始不早于上一节下课才用），接不上再顺推；
    //      warnings 说明来源；课表用到第 11 节及以后时，在上一节下课后顺推（课间 5 分钟、每节 45 分钟），顺推越过 23:59 的如实说明（批次五统一修订 H3）
    //   ⑦ 连堂特殊时间：上游给指定教学楼 / 室外场地的第 3-4 节、第 7-8 节打 isCustomTime（10:05-11:35、16:25-17:50）。
    //      载荷没有按课自定义时间的字段（手册 §4.4），所以课照节次导入，另用一条提醒说清楚有几门课、例子和这两段时间。
    //      上游弹窗问校区（湖光 / 海滨）来决定哪些场地算数；这里不问（一条提醒不值得每次弹窗）。课程 xqmc / xqh1 认出湖光、海滨时按该校区规则判断，认不出的课按课表里最多的校区（平票取先出现的），整张课表都认不出才用两个校区规则的并集
    //      上游在合并之前逐行打标、合并后只撤销不新增；这里只在合并之后按最终节次区间判断（行 3 与行 4 分开写的同一节连堂也算）
    //   ⑧ 课名规范化：上游 normalizeCourseName 把开头括号里的标签挪到末尾（「（公选）大学英语」→「大学英语(公选)」），照搬
    //   ⑨ 学期名取教务下拉框的学年学期，不拿适配器名当学期名（手册 §4.7）；读不出学年时用「广东海洋大学 第 X 学期」
    //   ⑩ 同课合并：照上游 mergeAndDistinctCourses 的两阶段（连续节次合并 + 同节次周次并集），合并前先去掉完全相同的行
    //      （dropExactDuplicates；上游只跟当前合并中的那条比，漏掉合并后才出现的重复行，这里修正）。
    //      见 mergeStageOne / mergeStageTwo。先把每行收成 entry 再合并，不丢课、不改任何一周的安排
    //   ⑪ 上游的导出流程（开场弹窗、学年学期与校区选择弹窗、saveImportedCourses / saveCourseConfig / savePresetTimeSlots、
    //      showToast / notifyTaskCompletion）全部不移植：这些是「拾光」的桥能力，空课由宿主负责保存，适配器只交载荷
    //   ⑫ 1.1.0 跟进上游 3976cfa：室外场地关键词由「球场」改为「场」（上游 outdoorKeywords），匹克场、运动场、田径场等不含「球」字的场地也算室外场地
    var data = JSON.parse(typeof __ncInput === 'undefined' ? '{}' : __ncInput);
    var term = data.term || {};
    var raw = data.raw || {};
    var rows = Array.isArray(raw.kbList) ? raw.kbList : [];
    var practiceRows = Array.isArray(raw.sjkList) ? raw.sjkList : [];
    var fetchedPeriodRows = Array.isArray(data.periodRows) ? data.periodRows : [];

    var MAX_WEEK = 30;             // 载荷校验：totalWeeks ∈ 1..30，周次也只在这个区间里取
    var MAX_PERIOD = 20;           // 单日节次上限：超过它一定是脏数据（本校 10 节，更晚的节次顺推）
    var SCHOOL_NAME = '广东海洋大学';   // 学期名兜底时用（拿不到学年时「学校名 + 学期」，不用适配器名）
    var SCHOOL_TOTAL_WEEKS = 20;   // 上游配置里的学期总周数（config.semesterTotalWeeks = 20），校历取不到时用它
    var MAX_WARNINGS = 20;         // 载荷校验：warnings ≤20 条
    var MAX_WARNING_TEXT = 200;    // 载荷校验：每条 ≤200 字
    var NAME_TEXT_LIMIT = 20;      // 提醒里点名的课名最多显示的字数（超出截断并以「…」结尾）
    var EXTEND_BREAK_MINUTES = 5;  // 节次时间顺推：下一节比上一节下课晚几分钟开始
    var EXTEND_CLASS_MINUTES = 45; // 节次时间顺推：每节几分钟

    // 本校节次时间（广东海洋大学）：上游 GDOU/gdou.js 的 TimeSlots 那 10 节，逐节照抄原值。
    // 只在教务没给节次时间（或只给了前几节、给的有误）时使用，导入时 warnings 会说明来源。
    var SCHOOL_PERIOD_TIMES = [
        { periodIndex: 1, start: '08:10', end: '08:55' },
        { periodIndex: 2, start: '09:00', end: '09:45' },
        { periodIndex: 3, start: '10:15', end: '11:00' },
        { periodIndex: 4, start: '11:05', end: '11:50' },
        { periodIndex: 5, start: '14:30', end: '15:15' },
        { periodIndex: 6, start: '15:20', end: '16:05' },
        { periodIndex: 7, start: '16:30', end: '17:15' },
        { periodIndex: 8, start: '17:20', end: '18:05' },
        { periodIndex: 9, start: '19:30', end: '20:15' },
        { periodIndex: 10, start: '20:25', end: '21:10' }
    ];

    // 连堂特殊时间（上游 SPECIAL_TIME_BLOCKS）：指定场地的这两段连堂不按上面的节次时间上课
    var SPECIAL_BLOCKS = [
        { start: 3, end: 4, from: '10:05', to: '11:35' },
        { start: 7, end: 8, from: '16:25', to: '17:50' }
    ];

    // 特殊场地（上游 CAMPUS_CONFIGS 里湖光、海滨两个校区的规则并集）：venues 是整栋楼（教室文本里包含即命中，
    // 如「实验楼」命中「实验楼301」「网球场（实验楼东面）」；广学楼、明德楼属湖光，实验楼属海滨），
    // patterns 是楼名简写（海滨「实」+房间号 = 实验楼简写，如「实506-1计算机（2）室」），outdoor 是海滨的室外场地关键词（「场」通用覆盖网球场 / 匹克场 / 田径场等各类场地，方向词覆盖「XX（实验楼东面）」这类括号写法）；
    // venueText 是写进提醒里的场地说法
    var SPECIAL_VENUES = {
        venues: ['广学楼', '明德楼', '实验楼'],
        patterns: [/^实[0-9]/],
        outdoor: ['场', '东面', '南面', '西面', '北面'],
        venueText: '广学楼、明德楼、实验楼及球场等室外场地'
    };
    // 按课程自身校区（教务 xqmc / xqh1 写「湖光」「海滨」）识别的单校区规则（上游 CAMPUS_CONFIGS 逐项）；
    // 课上没写校区的，按课表里最多的校区；一门都认不出才用上面的并集（不弹窗问校区）
    var CAMPUS_VENUES = {
        huguang: { venues: ['广学楼', '明德楼'], patterns: [], outdoor: [] },
        haibin: { venues: ['实验楼'], patterns: [/^实[0-9]/], outdoor: ['场', '东面', '南面', '西面', '北面'] }
    };

    var KIND_CN = { first: '一', second: '二', third: '三' };
    // 推算开学日的锚点：第一学期多在 9 月初、第二学期多在 2 月下旬、夏季学期 7 月初。
    // 别把锚点直接当 firstDay：手册 §4.3 要求回退到「第 1 周的第一天」那一周的周一（含当天）。
    var KIND_ANCHOR = {
        first: { month: 9, day: 1, rule: '第一学期 = 9 月 1 日所在周的周一' },
        second: { month: 2, day: 20, rule: '第二学期 = 2 月 20 日所在周的周一' },
        third: { month: 7, day: 1, rule: '夏季学期 = 7 月 1 日所在周的周一' }
    };

    function text(value) {
        if (value === null || value === undefined) return '';
        return String(value).replace(/\s+/g, ' ').trim();
    }

    // 课名过长时截短，避免一个超长课名就把整条提醒撑破上限（载荷校验超了整包拒收）
    function shortName(name) {
        var line = text(name);
        return line.length > NAME_TEXT_LIMIT ? line.substring(0, NAME_TEXT_LIMIT - 1) + '…' : line;
    }

    // 字典里有多少个键（用对象当字典，不引入集合类）
    function countKeys(dict) {
        var n = 0;
        for (var key in dict) {
            if (Object.prototype.hasOwnProperty.call(dict, key)) n++;
        }
        return n;
    }

    function intOf(value) {
        var n = parseInt(value, 10);
        return isNaN(n) ? null : n;
    }

    function pad2(n) {
        return (n < 10 ? '0' : '') + n;
    }

    function isoOf(date) {
        return date.getUTCFullYear() + '-' + pad2(date.getUTCMonth() + 1) + '-' + pad2(date.getUTCDate());
    }

    // 该日期所在周的周一（用 UTC 算，避免时区把日期挪一天）
    function mondayOnOrBefore(year, month, day) {
        var date = new Date(Date.UTC(year, month - 1, day));
        var offset = (date.getUTCDay() + 6) % 7;
        return new Date(date.getTime() - offset * 86400000);
    }

    // 任意形态的日期 → ISO 日期（只认年月日，后面的时间/星期/区间后半段忽略）。
    // 上游 normalizeStartDate 认「-」「/」「.」和中文「年月日」分隔，且不要求出现在开头，这里照办
    function isoOfAny(value) {
        var m = /(^|[^0-9])([0-9]{4})[-/.年]([0-9]{1,2})[-/.月]([0-9]{1,2})/.exec(text(value));
        if (!m) return null;
        var month = parseInt(m[3], 10);
        var day = parseInt(m[4], 10);
        if (month < 1 || month > 12 || day < 1 || day > 31) return null;
        return m[2] + '-' + pad2(month) + '-' + pad2(day);
    }

    function mondayOfIso(iso) {
        if (!iso) return null;
        return isoOf(mondayOnOrBefore(
            parseInt(iso.substring(0, 4), 10),
            parseInt(iso.substring(5, 7), 10),
            parseInt(iso.substring(8, 10), 10)
        ));
    }

    function localTodayIso() {
        var now = new Date();
        return now.getFullYear() + '-' + pad2(now.getMonth() + 1) + '-' + pad2(now.getDate());
    }

    function minutesOf(hhmm) {
        return parseInt(hhmm.substring(0, 2), 10) * 60 + parseInt(hhmm.substring(3, 5), 10);
    }

    // 教务接口的返回可能是裸数组，也可能套一层信封（{rows:[]} / {code:0,datas:{…}}）。
    // 校历在 extract.js 里已经收成白名单数组，这里仍按「最像行数组的那一层」找（多一层防护）；找不到就返回空数组，
    // 调用方据此回落到推算并如实写进 warnings。
    function rowsIn(value) {
        if (Array.isArray(value)) return value;
        if (!value || typeof value !== 'object') return [];
        var keys = ['rows', 'datas', 'data', 'list', 'items', 'kbList'];
        var i;
        for (i = 0; i < keys.length; i++) {
            var known = rowsIn(value[keys[i]]);
            if (known.length) return known;
        }
        for (var key in value) {
            if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
            var found = rowsIn(value[key]);
            if (found.length) return found;
        }
        return [];
    }

    // ---------- warnings（载荷上限 20 条 × 200 字，超了整包会被拒，所以由这里统一收口） ----------
    var warnings = [];
    var droppedWarnings = 0;

    function warn(message) {
        var line = text(message);
        if (!line) return;
        // 单条超长直接截断（载荷校验是「超了就整包拒收」，截断至少还能让用户看到前半句）
        if (line.length > MAX_WARNING_TEXT) line = line.substring(0, MAX_WARNING_TEXT - 1) + '…';
        if (warnings.length >= MAX_WARNINGS) { droppedWarnings++; return; }
        warnings.push(line);
    }

    // ---------- 学期名与学期序号 ----------
    // 优先看教务下拉框的文本（「一/二/三」），认不出来再看正方自己的学期代号
    // （正方 jwglxt：3 = 第一学期、12 = 第二学期、16 = 第三学期；个别部署写成 1 / 2）
    function termKind() {
        var label = text(term.xqmText);
        if (label.indexOf('二') >= 0) return 'second';
        if (label.indexOf('三') >= 0) return 'third';
        if (label.indexOf('一') >= 0) return 'first';
        var code = text(term.xqm);
        if (code === '12' || code === '2') return 'second';
        if (code === '16') return 'third';
        return 'first';
    }

    function termYear() {
        return /^[0-9]{4}$/.test(text(term.xnm)) ? parseInt(text(term.xnm), 10) : 0;
    }

    function yearLabel() {
        var label = text(term.xnmText);
        if (/^[0-9]{4}-[0-9]{2,4}$/.test(label)) return label;
        var year = termYear();
        if (year) return year + '-' + (year + 1);
        return label || text(term.xnm);
    }

    // 学期名用教务自己的学年学期（手册 §4.7：别拿适配器名当学期名）
    function termName() {
        var explicit = text(term.name);
        if (explicit) return explicit;
        var whole = text(term.xqmText);
        // 有的学校把整个「2026-2027学年第一学期」放进学期下拉框
        if (whole && whole.indexOf('学年') >= 0 && whole.indexOf('学期') >= 0) return whole;
        var label = yearLabel();
        // 学年读不出来（xnm 为空或不是年份，下拉框文本也不是「YYYY-YYYY」）：学校名 + 学期，不用适配器名
        if (!termYear() && !/^[0-9]{4}-[0-9]{2,4}$/.test(label)) {
            return SCHOOL_NAME + ' 第' + KIND_CN[termKind()] + '学期';
        }
        return label + '学年第' + KIND_CN[termKind()] + '学期';
    }

    // 教务校历取不到时的开学日推算。依赖学期序号的锚点，推算结果一律写进 warnings。
    function estimateStart(todayIso) {
        var anchor = KIND_ANCHOR[termKind()];
        var kind = termKind();
        var year = termYear();
        if (!year) {
            // 学年读不出来（课表页被改过）时退回「今天的周一」。这条分支依赖当天日期，
            // 不要写进 fixture 用例 —— 用例会随日期失效
            return { iso: mondayOfIso(todayIso) || todayIso, rule: '今天的周一' };
        }
        return {
            iso: isoOf(mondayOnOrBefore(year + (kind === 'first' ? 0 : 1), anchor.month, anchor.day)),
            rule: anchor.rule
        };
    }

    // 校历万一给的是别的学期（例如接口忽略了 xnm / xqm），宁可按推算走 + 说出来，
    // 也不要悄悄写一个错日期：开学日错了整学期的课都会错位。
    function plausibleStart(iso) {
        var year = termYear();
        if (!year) return true;
        var kind = termKind();
        var anchor = KIND_ANCHOR[kind];
        var anchorYear = kind === 'first' ? year : year + 1;
        var target = Date.UTC(anchorYear, anchor.month - 1, anchor.day);
        var value = Date.UTC(
            parseInt(iso.substring(0, 4), 10),
            parseInt(iso.substring(5, 7), 10) - 1,
            parseInt(iso.substring(8, 10), 10)
        );
        if (isNaN(target) || isNaN(value)) return true;
        return Math.abs(value - target) <= 45 * 86400000;
    }

    // ---------- 周次 ----------
    // 周次文本 → 周次集合（去重、升序）。正方 V9 常见的写法：
    //   "1-16周" / "1-16周(单)" / "(单)1-16周" / "1-16(单周)" / "1-3,5-9周" / "17周" / "1-3周 5-9周"
    // 四个必须显式处理的坑：
    //   ① 「周」只是量词，不能拿它当分段边界：「1-16周(单)」里紧跟「周」的「(单)」会被切到另一段，
    //      单双标记整段丢掉 —— 这门课就退化成「每周都上」而且一声不吭。所以先把「周」整个删掉再切段；
    //   ② 单/双标记有三种位置（括号里跟在「周」后、括号里在最前、跟在数字后），标记只跟它自己那一段走；
    //      万一标记自己成了一段（"1-16周,双"），并给最近的周次段，不丢；
    //   ③ 括号先于删「周」逐组判断：括号里只有数字的（"(1)"、"(1-2)"）是教学班序号，整组摘掉，免得被当成第 1-2 周；
    //      含非周次字的（"(3组)"）也摘掉，计数后写进 warnings；其它（"(1-16周)"、"(单)"）保留内容；每组都换成逗号，数字不会粘连；
    //   ④ 空白两头都要顾：破折号**连同两侧的空白**先归一成半角 '-'（"1 -16周(单)"、"1- 16周" 这类
    //      区间带空格的写法，不归一就会被切段劈成两块）；剩下的空白**当分段符**折成逗号 ——
    //      "1-16周 双" 的标记自成一段、"1-3周 5-9周" 是两段。先全文删空白会把 "1-3周 5-9周"
    //      拼成 "1-35" → 1-30 全周，静默吞掉一段（本批统一口径，与 xawl 一致）。
    var droppedWeeks = 0;    // 超出 1..MAX_WEEK 被丢掉的周次个数
    var orphanMarkers = 0;   // 带单/双标记但附近一个周次段都没有的段数
    var serialGroups = 0;    // 被摘掉的教学班序号括号个数（纯数字，不是周次）
    var noteGroups = 0;      // 被摘掉的备注括号个数（如「(3组)」，含非周次的字，不是周次）
    var noteSample = '';     // 第一个备注括号的原文，写进提醒
    var bothMarks = 0;       // 同时写了「单」和「双」的段数（按每周都上处理，要说出来）

    function fullWidthToHalf(source) {
        return source
            .replace(/[０-９]/g, function (ch) {
                return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0);
            })
            .replace(/（/g, '(')
            .replace(/）/g, ')')
            .replace(/[，、；;]/g, ',')
            .replace(/[～~—－–至]/g, '-');
    }

    // ==== 周次解析（批次四十六统一实现，各件逐字相同；改动请改 .test/port-batch46/weeks.js 后同步）====
    // weeksOf("1-8周(单),10-16周") → { weeks: [1,3,5,7,10,…], error, over, both, lost, note }
    //   error：'' | empty 没写 | except 写了哪几周不上 | over 全超 30 周 | bad 读不出
    //   over 超出 30 周的个数；both 单双同时写（按每周）；lost 没导入的段原文；note 没采用的说明文字
    // 口径：
    //   标记紧贴哪一段就归哪一段，两边都贴时归还没有标记的前一段；前一段已有不同标记时归后一段。
    //   整串只在末尾写了单双，向前作用到写了「周」或已有标记的段为止（tailLast 为 true 时只管最后一段）。
    //   写法不是标准的「a-b周 / 单双 / 逗号空格分段」时，note 一定不为空（没有具体说明就给整串原文），调用方据此提醒核对。
    //   单独一个周数与单双对不上时保留这一周。读不出的段单独丢掉，其余照常。
    function weeksOf(raw, tailLast) {
        function chinese(n, all) {
            var digits = '一二三四五六七八九';
            var ten = n.indexOf('十');
            if (ten < 0) return n.length === 1 ? String(digits.indexOf(n) + 1) : all;
            if (ten > 1 || n.length - ten > 2) return all;
            return String((ten ? digits.indexOf(n.charAt(0)) + 1 : 1) * 10 + (n.length > ten + 1 ? digits.indexOf(n.charAt(ten + 1)) + 1 : 0));
        }
        var out = { weeks: [], error: '', over: 0, both: false, lost: [], note: '' };
        var s = String(raw === null || raw === undefined ? '' : raw).replace(/^((?:(?![周单双第至到])[\u4e00-\u9fa5])+)[0-9]+ *<br\s*\/?>/i, function (all, word) { return /星期$/.test(word) ? ',' : word + ' '; }).replace(/<br\s*\/?>/gi, ',').replace(/[\uFF01-\uFF5E]/g, function (c) {
            return String.fromCharCode(c.charCodeAt(0) - 0xFEE0);
        }).replace(/[\s\u3000\u00A0]+/g, ' ').replace(/^ | $/g, '');
        if (!s) { out.error = 'empty'; return out; }
        if (s.length > 500) { out.error = 'bad'; return out; }
        // 中文数字：「第一周至第十六周」
        s = s.replace(/第([一二三四五六七八九十]{1,3})(?=周|至|到|[-~\u2013\u2014]|、|,)/g, function (all, n) { return '第' + chinese(n, all); })
            .replace(/([一二三四五六七八九十]{1,3})(?=周(?!一次|[0-9一二三四五六]次))/g, function (all, n, at, whole) { return /[至到\-~\u2013\u2014]第?$|第[0-9]+(?:[、,][0-9]+)*[、,]$/.test(whole.slice(0, at)) ? chinese(n, all) : all; });
        s = s.replace(/\(\[周\]\)|\[周\]/g, '(周)').replace(/^[ ,;\u3001]+|[ ,;\u3001]+$/g, '');
        // 标准写法：不在此列的，读出来也要提醒核对。整串套着一层括号、「全周」「每周」「周三」没有歧义，先去掉
        s = s.replace(/^\(([^()]*[0-9]周?)\)$/, function (all, body) { return /周|[0-9][^0-9]+[0-9]/.test(body) ? body : all; }).replace(/([0-9](?: ?周)?) ?(?:全周|\((?:全周|每周)\)| 每周)$/, '$1').replace(/^每周 (?=第?[0-9]+(?:-[0-9]+)?周$)/, '').replace(/周 (?:星期|周)[一二三四五六日天]$/, '周');
        var SEG = '(?:\\([单双]周?\\)|[单双]周?)?(?:第 ?)?[0-9]+(?:(?: ?周)? ?(?:[-~\u2013\u2014]|至|到) ?(?:第 ?)?[0-9]+)?(?: ?周| ?\\(周\\))?(?: ?\\([单双]周?\\)| ?[单双]周?(?![0-9第]))?';
        // 两边都空着的单双先排除：既能算前一段也能算后一段，留给正则会指数级回溯
        var plain = !/ (?:\([单双]周?\)|[单双]周?) 第?[0-9]/.test(s) && new RegExp('^' + SEG + '(?:(?: ?[,;\u3001] ?| )' + SEG + ')*$').test(s) && !/周(?:\([单双]周?\)|[单双]周?)? [0-9]+(?![0-9周\-~\u2013\u2014至到]| ?周)/.test(s);
        var original = s;
        // 有歧义、照口径读但要提醒：开头单双后面接列举；单双两边都空着；没写「周」的段排在更早的位置
        if (/^\(?[单双]周?\)? *第?[0-9][^单双]*[0-9周)][ ,\u3001;]+第?[0-9][^单双]*$/.test(s) || /周\)? \(?[单双]周?\)? 第?[0-9]/.test(s)) plain = false;
        // 写明某几周不上：照周次导入会多排课，不替学生猜。带这些字却与停课无关的词先放过
        var HARMLESS = /双休|停课不停学|排除故障|不上早自习|不(?:停课|放假|调课|取消|休息)|无课(?:本|件|程设计|堂)|除 *[0-9]+ *(?:[组班](?!周)|[号种台]|个(?!周))|不含 *[0-9]+ *(?:学时|课时|学分)|停车|停机坪|[拆消清扫]除(?!(?:第 *)?[0-9])|除(?:尘|草|锈|湿|法|颤|霜|油|污)|可调课|缺勤|休息[室区]|不排考试?|(?:不含|不包括?)(?=(?:实验|理论|上机|实践|讲课|考试)(?!周))/g;
        if (/没有(?!教室)|少 *[0-9]+ *次|(?:^|[^0-9\-第])(?:[2-9]|[两二三四五]) *周 *[1-9一二两三] *次|轮空|顺延|无需(?=上|来|到)|不用(?=上|来|到)|[改换移]到 *(?:第|[0-9])|[0-9]周?无(?=$|[ ,)\u3001;课])|隔 *[0-9一两] *周|[3-9三四五] *周[1一]次|[两二]周 *1 *次|冲掉|去掉|不开(?!放)|[减非](?=(?:第 *)?[0-9])|周空(?=$|[ ,)\u3001;课])|隔周|每 *[2两二] *周|(?:^|[^0-9\-])[2两二] *周一次|[单双]周?(?:休|空|无|没)(?=$|[ ,)\u3001;课])|非[单双]|[0-9]周?(?:(?:休|空)(?=$|[ ,)\u3001;课])|免)|免 *(?:第 *)?[0-9]|除|停|缺|跳过|不含|不包|不上|不排|无课|没课|没有课|放假|休息|取消|调课|调休|调至|调到/.test(s.replace(HARMLESS, ''))) { out.error = 'except'; return out; }

        function addNote(text) {
            var t = text.replace(/^[\s,]+|[\s,]+$/g, '');
            if (t && out.note.indexOf(t) < 0) out.note += (out.note ? ' ' : '') + t;
        }

        s = s.replace(/^周次 *: */, '');
        // 「12-20周(1)(机房3)」：数字后面、说明括号前面单独一个数字的括号是教学班序号
        s = s.replace(/([0-9].*?[^0-9(])\([0-9]{1,2}\) *(?=\([\u4e00-\u9fa5])/, function (all, head) { addNote(original); return head; });
        // 「1-1610月8日」「3-48:00」「1-162学时」：区间终点和后面的数粘在一起，终点取不超过 30 的那一截
        s = s.replace(/(^|[^\u4e00-\u9fa50-9\-]|[第周单双])([0-9]{1,2}) *([-~\u2010-\u2015]|至|到) *([0-9]{2,4})(?=(学时|课时|学分|月[0-9]|:[0-5][0-9](?![0-9])))/g, function (all, head, a, dash, tail, unit) {
            if (+tail <= 30) return all;
            var most = /^月/.test(unit) ? 12 : unit.charAt(0) === ':' ? 23 : 99;   // 后一截是月份、钟点时有上限
            for (var n = 2; n > 0; n--) {
                var end = +tail.slice(0, n);
                if (tail.length > n && end <= 30 && end > +a && +tail.slice(n) <= most && tail.charAt(n) !== '0') return head + a + dash + tail.slice(0, n) + ' ' + tail.slice(n);
            }
            return all;
        });
        // 「实验1:【3周】」「(1)[3-8周]」：括号前的编号
        s = s.replace(/^星期 *[1-7] *: *(?=[(\[\u3010])/, function () { addNote(original); return ''; })
            .replace(/^(?:(?![周单双第至到])[\u4e00-\u9fa5])+[0-9]{1,2} *: *[(\[\u3010]([0-9]+)[)\]\u3011](?= *(?:$|[(\[\u3010]|(?![单双周节班组人次])[\u4e00-\u9fa5]))/, function (all, n) { addNote(original); return n + '周 '; })   // 「实训3:(3)」
            .replace(/^(?:(?![周单双第至到])[\u4e00-\u9fa5])+[0-9]{1,2} *: *[(\[\u3010]([0-9 ,;\/\u3001\-~\u2010-\u2015第周单双至到]*[0-9] *(?:周|[\-~\u2010-\u2015至到])[0-9 ,;\/\u3001\-~\u2010-\u2015第周单双至到]*)[)\]\u3011](?! *[(\[\u3010]? *[单双周](?![\u4e00-\u9fa5]))/, function (all, body) { addNote(original); return body.replace(/([0-9]) +周/g, '$1周').replace(/([单双])$/, '$1周') + (/周|[单双]$/.test(body) ? ' ' : '周 '); })
            .replace(/^((?:(?![周单双第至到])[\u4e00-\u9fa5])+)[0-9]{1,2} *: *(?=[(\[\u3010])/, function (all, word) { addNote(original); return word + ' '; })
            .replace(/^\([0-9]+\) *(?=[(\[\u3010][^()\[\]\u3010\u3011]*(?:周|[0-9] *[-~\u2010-\u2015至到]))/, function () { addNote(original); return ''; });
        // 「[3周][3-4节]外教」「共8次,【4-8周,11周】(3-4节)A302」：括号里写明了「周」、后面跟着节次，去掉括号当普通周次
        s = s.replace(/[(\[\u3010]([^()\[\]\u3010\u3011]*[0-9] *周[^()\[\]\u3010\u3011]*)[)\]\u3011](?= *(?:[(\[\u3010]|第)[^()\[\]\u3010\u3011]{0,12}节)/g, function (all, body, at) {
            if (/[^0-9 ,;\/\u3001\-~\u2010-\u2015第周单双至到]/.test(body)) return all;
            addNote(original);
            return (at ? ',' : '') + body.replace(/([0-9]) +周/g, '$1周');
        });
        // 「第4-7周[01-02节]教3-101」：夹在中间的节次先换成空格，免得前后两段粘在一起
        s = s.replace(/[(\[\u3010](?:第 *)?[0-9]+(?:(?:[\-~\u2010-\u2015,\u3001]|至|到) *(?:第 *)?[0-9]+)* *节[)\]\u3011]/g, function (all, at, whole) {
            var left = whole.slice(0, at);
            var right = whole.slice(at + all.length);
            if (!/[0-9]/.test(left)) return all;
            addNote(original);
            if (/[0-9周)\]\u3011\/] *[单双]$/.test(left) && right) return '周 ';
            if (/^ *[0-9]/.test(right)) return ',';
            return !right ? '' : /^ *[(\[\u3010]? *[单双](?![\u4e00-\u9fa5])/.test(right) ? '' : ' ';
        });
        // 「[4-8]S101」「理论：【第1周,第3-11周】(1)外教」：整组周次写在开头的括号里，后面没有别的周次，都是说明
        var group = /^((?:(?![单双0-9])[^()\[\]\u3010\u3011:])*(?:[0-9]{0,2} *: *)?)?[(\[\u3010]((?:[0-9 ,;\/\u3001\-~\u2010-\u2015第周单双至到]|\([单双]周?\))*)[)\]\u3011](.*)$/.exec(s);
        if (group && /[0-9]/.test(group[2]) && (/[^ ]/.test(group[1] || '') || group[3])) {
            var rest = group[3].replace(/(?:[01]?[0-9]|2[0-3]):[0-5][0-9](?: *(?:[-~\u2010-\u2015]|至|到) *(?:[01]?[0-9]|2[0-3]):[0-5][0-9])?/g, '').replace(/(?:第 *)?[0-9]+(?:[\-~,\u3001][0-9]+)* *节/g, '');
            var WORD = /^[单双](?=[\u4e00-\u9fa5])(?!周|双)/;
            // 括号外还有像周次的数（「(1-8周),10,12」）：不能只取括号里的
            var loose = rest.replace(/^[ ,]*\([0-9]+\)/, '').replace(/[0-9]{1,2}月[0-9]{1,2}[日号]?/g, '').replace(/[A-Za-z]+[0-9]+(?:-[0-9]+)?|[0-9]+-[0-9]{3,}|[0-9]{3,}|[0-9]+ *(?:号|楼|层|班|组|人|次|级|栋|幢|座|室|学时|课时|学分|小时)|(?:教|楼|房|室|班|组|第)[0-9]+(?![0-9]|[ ,\u3001]*[0-9])/g, '');
            var many = /[0-9] *(?:[^0-9 ]|[ ]+[0-9])/.test(group[2]);
            if (!/(?:^|[^0-9:\-])(?:[1-9]|[12][0-9]|30)(?![0-9:\-])/.test(loose) && !/^ *,? *第[0-9]/.test(rest) && (/: *$/.test(group[1] || ':') || many || /周/.test(group[2])) && !/^ *(?:[单双周节班组人次楼号]|学时|学分|[(\[\u3010] *(?:[单双]|周))/.test(rest.replace(WORD, '')) && !/周|[单双]|[0-9] *(?:[-~\u2010-\u2015]|至|到) *[0-9]{1,2}(?![0-9])/.test(rest.replace(WORD, '')) && (many || /[0-9] *周/.test(group[2]) || !/[0-9]/.test(rest))) {
                addNote(original);
                s = group[2];
            }
        }

        // 「双语」不是双周；「1-8周单次」就是单周
        s = s.replace(/(?:批次|课次|次数) *:? *[0-9]+(?:-[0-9]+)?(?![0-9\-]| *周)|[0-9]+ *次 *\/ *[0-9]* *周/g, function () { addNote(original); return ' '; });
        s = s.replace(/双语(?:教学|授课|课)?/g, function (all) { addNote(all); return ' '; })
            .replace(/([单双] *[)\]\u3011])次(?!课)/g, '$1 ').replace(/([0-9周)\/] *[单双])次(?!课)/g, '$1周').replace(/([单双]周? *[0-9]+ *(?:[-~\u2010-\u2015]|至|到) *[0-9]+) *次(?!课)/g, function (all, seg) { addNote(all); return seg + '周'; });
        // 「9-16周 第8周报到」「9-16周 实习2周」：说明里提到的周数，不是上课周次
        s = s.replace(/(周[^0-9]{0,4})(?:第 *)?[0-9]+ *周(?=考试|报到|报名|答辩|结课|交作业|考核|测验|汇报)/g, function (all, head) { addNote(original); return head; })
            .replace(/([0-9]-[0-9]+周[ ,(\u3001;]*)(?:实习|实训|实践|集中|见习)[0-9]+周/g, function (all, head) { addNote(original); return head; });
        // 别处写了「N周」时，「1-2次」「17、18次」是次数
        if (/[0-9]\)?周/.test(s)) {
            s = s.replace(/(^|[^0-9周\-])(?:第 *)?[0-9]+(?: *(?:[-~\u2010-\u2015\u3001]|至|到) *[0-9]+)+ *次(?!课)/g, function (all, head) { addNote(original); return head + ' '; });
        }
        // 「(1)双2-5周」：开头单独一个数字的括号是教学班序号
        s = s.replace(/^\([0-9]+\) *(?=\(?[单双])/, function () { addNote(original); return ''; });
        // 整串没写「周」：「第4次」「1,3,5次」的数就是周次；只写「4次」分不清是第 4 周还是共 4 次，不猜
        if (!/周/.test(s) && !/[共总计每]/.test(s)) {
            s = s.replace(/(第 *[0-9]+(?: *[,\u3001] *(?:第 *)?[0-9]+)*|[0-9]+(?: *[,\u3001] *(?:第 *)?[0-9]+)+) *次(?!课)/g, function (all, list) { addNote(all); return list + '周'; });
        }

        // 钟点、日期、「实验2:」这类编号不是周次；「单数周」「奇数周」就是单周
        // 「星期3」是星期；「实验1:11-21周」冒号前是编号，要赶在认钟点之前去掉
        s = s.replace(/每? *星期 *[1-7](?![0-9\-]) *:?/g, function () { addNote(original); return ' '; })
            .replace(/([\u4e00-\u9fa5])[0-9]+ *:(?![0-5][0-9](?![0-9]| *(?:[-~\u2010-\u2015]|至|到|周|,|\u3001)))(?= *\(?[单双]?周?\)? *(?:第 *)?[0-9])/g, function (all, ch) { return /[第周单双至到午晚早间时点上下]/.test(ch) ? all : ch + ','; })
            .replace(/^((?:(?![周单双第至到])[\u4e00-\u9fa5])+)([0-9]+) *([\/,]|和|及|与) *(?=\(?[单双]?周?\)? *([0-9]+) *(?:周 *)?(?:[-~\u2010-\u2015]|至|到))/, function (all, word, no, sep, from) {
                addNote(original);
                return +no < +from && (sep === ',' || (sep !== '/' && !(/(?:实验|项目|实训)$/.test(word) && +no === 1))) ? all : word + ' ';   // 「理论2,10-11周」的 2 更像第 2 周，留着并提醒
            })
            // 「1-7周教1-101」「3-4(双)A101」「1-2周实训楼B203」：写完周次后跟着的地点编号
            .replace(/([周单双)]|[0-9] *(?:[-~\u2010-\u2015]|至|到) *(?:第 *)?[0-9]{1,2}(?= *[\u4e00-\u9fa5]))( *(?:(?![周单双第至到])[\u4e00-\u9fa5]){0,8}?) *(?:[A-Za-z]+[0-9]+(?:-[0-9]+)?|[0-9]{1,2}-[0-9]{3,}|[0-9]{3,})(?![0-9A-Za-z\-:]| *[周月年])/g, function (all, mark, word) { addNote(original); return mark + word + ' '; })
            // 「1-5周单缺勤扣分」：周次后面的单双，后面是已知的说明词才算标记（「单摆实验」「双缝干涉」「双导师」都不是单双周）
            .replace(/([0-9周)] *\/? *[单双])(?= *(?:缺勤|除尘|拆除|不排考试|休息[室区]|可调课|全部|停车|不含|星期|周[一二三四五六日天]|教(?=[ 0-9]|$)|综合楼|实训楼|实验楼|机房|教室|空调|上课|授课|讲课|讲授|线上|线下|实验|理论|实践|上机|讨论|见习|实训|合班|腾讯会议))/g, '$1周').replace(/([0-9周)] *\/? *[单双])(?=\()/g, '$1周');
        s = s.replace(/(节) *(?=(?:[01]?[0-9]|2[0-3]):[0-5][0-9])/g, '$1 ');
        s = s.replace(/(^|[^0-9\-])(?:[01]?[0-9]|2[0-3]):[0-5][0-9](?::[0-5][0-9])?(?![0-9]| *周)(?: *(?:[-~\u2013\u2014]|至|到) *(?:[01]?[0-9]|2[0-3]):[0-5][0-9](?::[0-5][0-9])?)?/g, '$1 ')
            .replace(/(?:[0-9]{4}年)?[0-9]{1,2}月[0-9]{1,2}[日号]?/g, function (all) { addNote(all); return ' '; })
            .replace(/([单双])[数号](?=周|[ ,\u3001;)\]\u3011]|$)/g, '$1').replace(/奇数?(?=周|[ ,)\]]|$)/g, '单').replace(/偶数?(?=周|[ ,)\]]|$)/g, '双')
            .replace(/([单双])周? *: */g, '$1#')   // 「双周:2-8,10-16」管到下一个标记，后面再展开
            .replace(/([0-9周)]) *\/ *([单双]周?)(?=[ ,;\u3001]|$)/g, '$1$2')   // 「1-8周/单 9-16周」
            .replace(/(^|[^0-9\-~\/\u2013\u2014至到])(?:0?[1-9]|1[0-2])\/(?:[12][0-9]|3[01]|0?[1-9]) *(?:[-~\u2013\u2014]|至|到) *(?:0?[1-9]|1[0-2])\/(?:[12][0-9]|3[01]|0?[1-9])(?![0-9\-~\/\u2013\u2014至到])/g, '$1 ')   // 日期
            .replace(/(^|[ ,周(])[0-9]+ *\/ *(?:周|[0-9]+ *(?:学时|课时))/g, '$1 ')
            .replace(/^[0-9]+[).] *(?=.*周)/, '')
            .replace(/(^|[ ,(\u3001;])[1一]周 *[0-9]+(?:[,\u3001\-][0-9]+)* *次/g, '$1 ')
            .replace(/[0-9]+(?:-[0-9]+)?(?: +[0-9]+(?:-[0-9]+)?)+ *节/g, function (all) { return all.replace(/ +(?=[0-9])/g, ','); })
            .replace(/(^|[ ,(\u3001;)])周[1-7](?![0-9\-]| *(?:周|学时|课时|学分|节|次|班|组|人|号|楼|个|位|小时|分钟))/g, function (all, head, at, whole) { return head === ' ' && /(?:^|[^0-9\-~\u2010-\u2015至到])[0-9]+ *$/.test(whole.slice(0, at)) ? all : head + ' '; })
            .replace(/([房室楼]) *[0-9]+(?! *(?:[-~\u2010-\u2015]|至|到|周))(?= *(?:[ ,\u3001;]|$))/g, function (all, ch) { addNote(all); return ch + ' '; })   // 「机房3,8-11周」
            .replace(/(^|[ ,\u3001;])([\u4e00-\u9fa5]*(?:教|英语|体育|数学|物理|实验)) *[0-9]+(?:-[0-9]+)?(?= +第?[0-9]+(?:[-~]|至|到)|$)/g, function (all, head, word) { var no = /([0-9]+)-([0-9]+)/.exec(all); if (/[周单双第]/.test(word) || (no && no[2] - no[1] > 1)) return all; addNote(original); return head; })
            .replace(/节次 *:? *[0-9]+(?:-[0-9]+)?(?: *节)?/g, ' ')
            .replace(/\( *周 *\)/g, '周');

        s = s.replace(/[\[\u3010{\u3014]/g, '(').replace(/[\]\u3011}\u3015]/g, ')')
            .replace(/[\u3001;:\/\\|\u3002]|和|及|与/g, ',')
            .replace(/([改换移报])到(?! *(?:第|[0-9]))/g, '$1 ')
            .replace(/ *(?:[-~\u2010-\u2015\u2212\uFE63\u301C\u223C\u2026\u2192]|至|到)+ */g, '-')
            .replace(/每周[一二两三四五六]次/g, ' ')
            .replace(/每(?=(?:星期|周|礼拜)[一二三四五六日天])/g, ' ')
            .replace(/(?:星期|周|礼拜)[一二三四五六日天]/g, ' ')
            .replace(/每周 *[0-9]+(?:[,\-][0-9]+)* *(?:次课|次|小节|节课|节|学时|课时)/g, ' ')
            .replace(/每(?=[单双]周)/g, ' ')
            .replace(/教学周|周次|周数|连续周|全周|每周/g, function (w, at, all) { return /[0-9)]\s*$/.test(all.slice(0, at)) ? '周' : ' '; })
            .replace(/([0-9]) *第 *(?=[0-9])/g, '$1,').replace(/周 +第 *(?=[0-9])/g, '周,')   // 「2-8第3-4节」「5-11周 第14」
            .replace(/第 */g, '')
            // 「1-16周A101」：周次写完后跟着的教室号、班号；「1-8周B9-16周」分不清，不动
            .replace(/(周[()单双周]* *|^|[ ,]|[0-9]-[0-9]{1,2}(?=[A-Za-z]+[0-9](?:[0-9]|-[0-9])))([A-Za-z]+[0-9]+(?:-[0-9]+)?)(?![0-9A-Za-z\-]| *周)/g, function (all, zhou, code) { addNote(code); return zhou + ' '; })
            // 混进来的节次、总数、学时：从带单位的那个数往前，连着的递增数都算
            .replace(/(^|[^设])(?:总共|总计|合计|共计|共|总|计) *[0-9]+(?![0-9\-]) *(?:周|次课|次|学时|课时|学分|节课|节|讲)?/g, '$1 ')
            .replace(/[0-9]+(?:-[0-9]+)*(?: *, *[0-9]+(?:-[0-9]+)*)* *(?:大节|小节|节|学时|课时|学分|次|班|组|人|小时|分钟|号楼|个班|位老师|批|(?:楼|级|届)(?=[ ,()]|$))(?:,?周)?/g, function (all, at, whole) {
                var parts = all.replace(/[^0-9]*$/, '').split(/ *, */);
                var i = parts.length - 1;
                // 「6-9次」不会是总次数，留着当周次，「次」字进 note 提醒
                if (/次/.test(all) && parts[i].indexOf('-') >= 0 && !(parts.length === 1 && /周 *$/.test(whole.slice(0, at)))) return all;
                var next = parseInt(parts[i], 10);
                while (i > 0 && /[节班组楼级]/.test(all)) {
                    var nums = parts[i - 1].split('-');
                    if (nums.length > 1 && !/节/.test(all)) break;
                    if (parseInt(nums[nums.length - 1], 10) >= next) break;
                    next = parseInt(nums[0], 10);
                    i--;
                }
                // 「1-8,9-10节」：整串没写「周」又收光了，留下前面的段并提醒
                if (!i && parts.length > 1 && /节/.test(all) && !/[0-9]周|周 *[0-9]/.test(whole)) { i = parts.length - 1; addNote(original); }
                return i ? parts.slice(0, i).join(',') + ',' : ' ';
            });

        s = s.replace(/([单双])#([^单双]*)/g, function (all, mark, rest) {
            return /^\(/.test(rest) ? mark + rest : rest.replace(/(^|[ ,])(?=[0-9])/g, '$1' + mark);
        });

        // 括号由里到外拆：自成一段的数字是周次；跟在周次后面的数字是教学班序号；说明文字只取其中的单双
        var inner = /\(([^()]*)\)/;
        var m;
        function bareOf(text) {
            while (inner.test(text)) text = text.replace(inner, '');
            return !/[0-9]/.test(text);
        }
        // 「理论(1-8) 实验(9-16)」「张三(1-8周),李四(9周)」：每组括号前各有说明，都是周次
        if (bareOf(s) && /[\u4e00-\u9fa5]\([0-9][^()]*\)[ ,]*[\u4e00-\u9fa5]+\([0-9]/.test(s) && !/[单双]周?\(/.test(s)) {
            addNote(original);
            s = s.replace(/[\u4e00-\u9fa5]+\(([0-9][^()]*)\)/g, ',$1,');
        }
        // 「(2-3)(1)」「[4-9,13-20](1)」：跟在一组周次后面、单独一个数字的括号是教学班序号
        s = s.replace(/([0-9]-[0-9][^()]*\)) *\([0-9]+\)(?= *(?:$|[(,]))/g, function (all, head) { addNote(original); return head; });
        var bare = bareOf(s);   // 括号外面没有数字时，括号里的就是周次：「(2-10周)理论」
        if (bare) s = s.replace(/(-[0-9]+|周)\) *\((?=[0-9])/g, '$1),(');   // 「(1-8)(9-16)周」
        // 「9-16周8周」：后一个正好是前面的周数，是总数
        s = s.replace(/([0-9]+)-([0-9]+)周([0-9]+)周/g, function (all, a, b, n) {
            if (b - a + 1 !== +n) return all;
            addNote(n + '周');
            return a + '-' + b + '周';
        });
        while ((m = inner.exec(s)) !== null) {
            var before = s.slice(0, m.index).replace(/ +$/, '');
            var after = s.slice(m.index + m[0].length).replace(/^ +/, '');
            var body = m[1].replace(/^[ ,]+|[ ,]+$/g, '');
            var marks = body.match(/单双周?|双单周?|[单双]周|(?:^|[ ,])[单双](?=[ ,]|$)/g);
            // 「(1),9-16周」「9-16周,(1)」：别处写了「周」，单独一个数字的是教学班序号
            if (/^[0-9]+$/.test(body) && /[0-9]\)?周/.test(before + ',' + after) && !/^周/.test(after) && (!before || !after)) {
                addNote(m[0]);
                s = before + ',' + after;
                continue;
            }
            var alone = (!before || /[,(]$/.test(before)) && (!after || bare || /^(?:[,)(周]|[单双])/.test(after));
            if (bare && !/[0-9]/.test(before) && /[0-9]周/.test(body)) alone = true;
            if (bare && /-/.test(body) && /[单双]周?$/.test(before)) alone = true;   // 「单周(1-8),双周(9-16)」
            if (bare && /^[0-9]+$/.test(body) && /^\([0-9]+-/.test(after)) alone = false;   // 「(1)(2-16周)」
            var put;
            // 括号里是一段周次：自带单双；前面是单双标记；或三周以上、与相邻的周次不重叠（「1-5周(7-9)」）
            var span = /^([0-9]+)-([0-9]+)$/.exec(body);
            var near = /([0-9]+)周?$/.exec(before);
            var next = /^周?([0-9]+)-/.exec(after);
            var long = span && span[2] - span[1] > 1;
            if (/^(?:[单双]周?)?[0-9]+-[0-9]+周?(?:[单双]周?)?$/.test(body) && (!span || (/(?:^|[ ,])[单双]周?$/.test(before)) ||
                (long && ((near && +span[1] > +near[1]) || (!before && next && +span[2] < +next[1]))))) {
                s = (/[单双]周?$/.test(before) && !/[0-9周][单双]周?$/.test(before) ? before : before + ',') + body + ',' + after.replace(/^周/, '');
                continue;
            }
            if (long && !alone) addNote(m[0]);
            if (/^[0-9 ,\-单双周]*$/.test(body) && /[0-9]/.test(body) && (alone || (/[单双]/.test(body) && !/[0-9]/.test(before + after)))) put = body;
            else if (!body) put = '';
            else if (/^[0-9]+-[0-9]+周$/.test(body)) put = ',' + body + ',';   // 「1-8周 (10-16周)」
            else if (body === '周') put = '周';
            else {
                put = marks && !/[0-9]周/.test(body) ? marks.join('').replace(/[^单双]/g, '') + '周' : '';
                if (/^-|-$/.test(body) || !/^[0-9 ,\-单双周]*$/.test(body) || /周/.test(body.replace(/[单双]+周/g, ''))) addNote(m[0]);
            }
            s = s.slice(0, m.index) + put + (/[0-9]$/.test(before) && !put && /^[0-9]/.test(after) ? ',' : '') + s.slice(m.index + m[0].length);
        }
        s = s.replace(/[()]/g, ',').replace(/([0-9]) +周/g, '$1周').replace(/ +/g, ' ').replace(/ *, */g, ',').replace(/-+/g, '-').replace(/周+/g, '周')
            .replace(/([0-9])周-/g, '$1-').replace(/([0-9])-+(?=[^0-9]|$)/g, '$1');

        // 切成记号：R 区间、M 单双、S 空格、C 逗号、X 丢掉的段
        var items = [];
        var pieces = s.split(/([ ,])/);
        for (var p = 0; p < pieces.length; p++) {
            var piece = pieces[p];
            if (!piece) continue;
            if (piece === ' ' || piece === ',') { items.push({ k: piece === ' ' ? 'S' : 'C' }); continue; }
            // 会改变周次含义的字、数字贴着字母：这一段读不准
            var broken = /前|后|末|起|始|隔|约|或|每(?!次)/.test(piece) || /[0-9][A-Za-z]|[A-Za-z][0-9]/.test(piece);
            var found = [];
            var glued = false;   // 数字前面紧贴着说明文字
            var re = /([0-9]+)(?:-([0-9]+))?(周)?|([单双]+)(?:周|(?=[0-9]|$|[^\u4e00-\u9fa5]|理论|实验|实践|上机|上课|讲课|讲授|授课|上|线上|线下|机房|教室|讨论|见习|实训|合班))|([^0-9单双]+|[单双])/g;
            var t;
            while (!broken && (t = re.exec(piece)) !== null) {
                if (t[1]) {
                    var a = parseInt(t[1], 10);
                    var b = t[2] ? parseInt(t[2], 10) : a;
                    if (a < 1 || b < a || b > 60) broken = true;
                    found.push({ k: 'R', a: a, b: b, zhou: !!t[3], mark: 0, glued: glued });
                    glued = false;
                } else if (t[4]) {
                    found.push({ k: 'M', v: (t[4].indexOf('单') >= 0 ? 1 : 0) | (t[4].indexOf('双') >= 0 ? 2 : 0) });
                } else if (t[5] !== '周') {
                    addNote(t[5]);
                    glued = true;
                }
            }
            if (broken) {
                out.lost.push(piece);
                items.push({ k: 'X' });
                // 管整串的末尾标记不跟着坏段丢
                if (p === pieces.length - 1 && found.length && found[found.length - 1].k === 'M') items.push(found[found.length - 1]);
            } else {
                items = items.concat(found);
            }
        }

        // 「9-16周 机房3」「9-16周实验2」：写完周次后贴着文字的单个数字是编号；「1-8周理论9,10周」是列举，留着
        var written = false;
        var marked = false;
        var top = 0;
        items = items.filter(function (x, at) {
            if (x.k !== 'R') return true;
            var more = items[at + 1] && /[SC]/.test(items[at + 1].k) && items[at + 2] && items[at + 2].k === 'R' && !items[at + 2].glued;
            // 「5-16周 1」：写完周次后只隔空格的零散数字；比前面的周次都大时像是漏写了「周」，留着并提醒
            if (written && !x.zhou && x.b < top) addNote(original);
            var loose = items[at - 1] && items[at - 1].k === 'S' && !(items[at + 1] && items[at + 1].k === 'M');
            if (x.a <= top && x.glued && more && items[at + 2].b > items[at + 2].a) more = false;   // 「10-14周实验1、14-22」
            if ((written || (x.glued && marked)) && (x.glued || loose) && !x.zhou && x.a === x.b && !more) {
                addNote(original);
                if (x.glued || x.a <= top) return false;
            }
            top = Math.max(top, x.b);
            written = written || x.zhou;
            marked = marked || !!(items[at + 1] && items[at + 1].k === 'M');   // 「3-7(单)实验2」
            return true;
        });

        var ranges = items.filter(function (x) { return x.k === 'R'; });
        if (!ranges.length) { out.error = 'bad'; return out; }
        var last = items.lastIndexOf(ranges[ranges.length - 1]);
        var tail = 0;
        for (var i = 0; i < items.length; i++) {
            if (items[i].k !== 'M') continue;
            var v = items[i].v;
            if (i > last) {
                // 「单1-8周(双) 16-9周」：前一段已有不同标记、后面又是读不出的段，这个标记属于那一段，跟着丢
                var lost = items[i + 1] && items[i + 1].k === 'S' ? items[i + 2] : items[i + 1];
                var own = ranges[ranges.length - 1].mark;
                if (!(own && own !== v && lost && lost.k === 'X')) tail |= v;
                continue;
            }
            var left = items[i - 1];
            var right = items[i + 1];
            var far = right && right.k === 'S' ? items[i + 2] : right;
            var prev = left && left.k === 'S' && !(right && right.k === 'R') ? items[i - 2] : left;
            // 「3-7/单,9-10周」：标记自成一段，归前一段，前面没有才归后一段
            if (left && left.k === 'C' && far && far.k === 'C') prev = items[i - 2];
            prev = prev && prev.k === 'R' ? prev : null;
            if (!left && far && far.k === 'C') far = items[items.indexOf(far) + 1];
            var next = far && far.k === 'R' ? far : null;
            if (prev && (!prev.mark || prev.mark === v)) prev.mark = v;
            else if (next) next.mark |= v;
            else if (prev && !(far && far.k === 'X')) prev.mark |= v;
            // 剩下的情况：标记属于读不出的那一段，跟着丢
        }
        if (tail) {
            var k = ranges.length - 1;
            var open = !ranges[k].mark && !tailLast;
            ranges[k].mark |= tail;
            for (k--; open && k >= 0 && !ranges[k].mark && !ranges[k].zhou; k--) ranges[k].mark = tail;
        }

        var seen = {};
        ranges.forEach(function (r) {
            if (r.mark === 3) out.both = true;
            for (var w = r.a; w <= r.b; w++) {
                if (r.a !== r.b && ((r.mark === 1 && w % 2 === 0) || (r.mark === 2 && w % 2 === 1))) continue;
                if (w > 30) { out.over++; continue; }
                if (!seen[w]) { seen[w] = true; out.weeks.push(w); }
            }
        });
        out.weeks.sort(function (x, y) { return x - y; });
        if (!out.weeks.length) out.error = out.over ? 'over' : 'bad';
        else if (!plain && !out.note) out.note = original;
        return out;
    }
    // ==== 周次解析结束 ====

    // 已发布版（1.1.1 / 1.0.1）的读法，除函数名外逐字照搬：上面那个说读不准时退回它
    function legacyWeeksOf(source) {
        var cleaned = text(source);
        if (!cleaned) return [];
        // 同批统一修正：周次里常夹着「共8周」这类课程总周数备注，它不是上课周次，只剥备注本身；
        // 不能从第一个「共」一路删到行尾 —— 「1-8周(共8周),9-16周」后面的 9-16 周会被一起吞掉
        cleaned = cleaned.replace(/共\s*[0-9]+\s*周?/g, '');
        // ④ 第一步：破折号（半角 / 全角 / 波浪 / 减号 / 汉字「至」「到」）连同两侧空白 → 半角 '-'，
        //    "1 -16周(单)" / "1- 16周" / "1～16周" / "1至16周" 都归成标准形态。**不要在这里删掉全部空白**。
        cleaned = cleaned.replace(/\s*[-～－−–—~至到]\s*/g, '-');
        cleaned = fullWidthToHalf(cleaned);
        // 同批统一修正（模板缺陷）：紧挨周次的单/双括号按相邻关系先归属，再交给下面的通用括号处理 ——
        //   标记前面紧挨着数字或「周」（中间只隔空白）时是后缀，归前一段；只有在段首（开头或分隔符之后）才是下一段的前缀。
        //   所以必须先处理后缀：先处理前缀的话，"1-8周(单) 9-16周(双)" 里第一个「(单)」后面跟着数字，
        //   会被当成「9-16周」的前缀，读成 1-8 每周 + 9-16 单双错位；
        //   前缀写法 "(单)1-8周,(双)9-16周" 里两个标记都并到前一段，会把 1-16 周都读成每周都上。
        //   后缀折成 "8单,"（带逗号，免得紧邻的下一段 "9-16" 粘在后面），前缀折成 "单9"，标记就跟着自己那一段走
        cleaned = cleaned.replace(/([0-9])\s*周?\s*\(([单双])(?:周)?\)/g, function (all, digit, mark, offset, whole) {
            // 无逗号前置单双标记修正：标记所在的这一段本身以前置标记开头时（"(单)1-8周(双)9-16周"），它是下一段的前缀，不折成后缀
            if (/^\([单双]/.test(whole.substring(0, offset + all.indexOf('(')).replace(/\s+$/, '').split(/[,\s]+/).pop())) return all;
            return digit + mark + ',';
        });
        cleaned = cleaned.replace(/\(([单双])(?:周)?\)\s*(?=[0-9])/g, function (all, mark, offset, whole) {
            // 无逗号前置单双标记修正：标记前面紧挨数字或「周」时是上一步留下的前缀（夹在两段中间），前面补逗号隔开两段
            if (/[0-9周]\s*$/.test(whole.substring(0, offset))) return ',' + mark;
            return mark;
        });
        // 括号先于删「周」逐组处理（全角括号已在上一步归成半角）：
        // 只有数字的（"(1)"、"(1-2)"、"(1,2)"）是教学班序号，整组摘掉；含非周次字的（"(3组)"、"(实验)"）是备注，也摘掉，另计一个数；
        // 其余（"(1-16周)"、"(单)"、"(双周)"）保留内容。每一组都换成逗号，不让两侧的数字粘在一起
        cleaned = cleaned.replace(/\(([^()]*)\)/g, function (all, inner) {
            if (/^[0-9\s,-]+$/.test(inner) && /[0-9]/.test(inner)) {
                serialGroups++;
                return ',';
            }
            if (/[^0-9\s,单双周第-]/.test(inner)) {
                noteGroups++;
                if (!noteSample) noteSample = all;
                return ',';
            }
            return ',' + inner + ',';
        });
        cleaned = cleaned.replace(/[()]/g, ',');   // 剩下落单的括号字符（没有闭合）也换成逗号，不许直接删
        cleaned = cleaned.replace(/周/g, '');
        // 区间终点前的「第」（「第1-第8周」）：去掉，否则区间会被拆成第 1 周与第 8 周两段
        cleaned = cleaned.replace(/-\s*第\s*/g, '-');
        // ④ 第二步：剩下的空白当分段符折成逗号（fullWidthToHalf 已把全角逗号 / 顿号 / 分号折成半角逗号）
        var tokens = cleaned.replace(/\s+/g, ',').split(/[,]+/);
        var segments = [];
        var i;
        for (i = 0; i < tokens.length; i++) {
            var token = text(tokens[i]);
            if (token) segments.push(token);
        }
        // 单/双自己成一段时并给最近的周次段（就近向前找，找不到再向后）
        for (i = 0; i < segments.length; i++) {
            if (/[0-9]/.test(segments[i])) continue;
            if (segments[i].indexOf('单') < 0 && segments[i].indexOf('双') < 0) continue;
            var into = -1;
            var near;
            for (near = i - 1; near >= 0; near--) {
                if (/[0-9]/.test(segments[near])) { into = near; break; }
            }
            for (near = i + 1; into < 0 && near < segments.length; near++) {
                if (/[0-9]/.test(segments[near])) { into = near; break; }
            }
            if (into < 0) { orphanMarkers++; continue; }
            segments[into] = segments[into] + segments[i];
            segments[i] = '';
        }
        var seen = {};
        var weeks = [];
        for (i = 0; i < segments.length; i++) {
            var segment = segments[i];
            if (!segment || !/[0-9]/.test(segment)) continue;
            var onlyOdd = segment.indexOf('单') >= 0;
            var onlyEven = segment.indexOf('双') >= 0;
            // 「单」「双」都写了 = 每周都上（两边互相排除会让整段周次变空，那才是真丢数据）；
            // 这是个判断不是事实，所以计数后写进 warnings
            if (onlyOdd && onlyEven) { bothMarks++; onlyOdd = false; onlyEven = false; }
            var found = segment.match(/[0-9]+(?:[ ]*-[ ]*[0-9]+)?/g) || [];
            for (var f = 0; f < found.length; f++) {
                var bounds = found[f].split('-');
                var start = parseInt(bounds[0], 10);
                var end = bounds.length > 1 ? parseInt(bounds[1], 10) : start;
                if (isNaN(start) || isNaN(end)) continue;
                if (end < start) { var swap = start; start = end; end = swap; }
                for (var week = start; week <= end; week++) {
                    if (onlyOdd && week % 2 === 0) continue;
                    if (onlyEven && week % 2 === 1) continue;
                    if (week < 1 || week > MAX_WEEK) { droppedWeeks++; continue; }
                    if (!seen[week]) { seen[week] = true; weeks.push(week); }
                }
            }
        }
        weeks.sort(function (a, b) { return a - b; });
        return weeks;
    }

    // 周次集合 → 极大段：步长 1 视作每周，步长 2 视作单周 / 双周（手册 §4.1）。
    // 一个上游 course 切出多段就写成多个 block，语义等价。
    function runsOf(weeks) {
        var runs = [];
        var i = 0;
        while (i < weeks.length) {
            var step = 1;
            if (i + 1 < weeks.length && weeks[i + 1] - weeks[i] === 2) step = 2;
            var j = i;
            while (j + 1 < weeks.length && weeks[j + 1] - weeks[j] === step) j++;
            var run = { start: weeks[i], end: weeks[j], weekType: 'ALL' };
            if (step === 2 && run.start !== run.end) {
                run.weekType = run.start % 2 === 1 ? 'ODD' : 'EVEN';
            }
            runs.push(run);
            i = j + 1;
        }
        return runs;
    }

    // ---------- 节次 ----------
    // 节次文本 → {start, end, sparse}；读不出来返回 null（调用方计数进 warnings，不静默丢课）。
    // 认得的写法：正方的 "1-2" / "3-4节" / "第9-10节" / "1,2"，以及个别部署把每节占两位拼成的
    // "0102"（= 第 1、2 节）。括号里的纯数字是序号不是节次，先摘掉。
    var sparseRows = 0;   // 节次写成多段（"1-2,5-6"）的行数
    function sectionsOf(row) {
        var source = text(row.jcs);
        if (!source) return null;
        var cleaned = fullWidthToHalf(source)
            .replace(/\([ ]*[0-9]+[ ]*\)/g, '')
            .replace(/节|\[|\]|【|】/g, ' ')
            .replace(/\s*-\s*/g, '-')
            .replace(/第\s+/g, '第');
        // 空格是分隔："1 2节" 是第 1、2 节，不能拼成第 12 节
        var pieces = cleaned.split(/[,\s]+/).filter(function (piece) { return piece; });
        var numbers = [];
        var chained = false;   // 连写「01-02-05-06」：逐节列出，断开处拆成两段
        var i;
        for (i = 0; i < pieces.length; i++) {
            var piece = pieces[i];
            if (/^第?[0-9]{1,2}(-[0-9]{1,2}){2,}$/.test(piece)) {
                var listed = piece.replace(/第/g, '').split('-');
                for (var w = 0; w < listed.length; w++) numbers.push(parseInt(listed[w], 10));
                chained = pieces.length === 1;
                continue;
            }
            var range = /^第?([0-9]{1,2})[-]([0-9]{1,2})$/.exec(piece);
            if (range) {
                var from = parseInt(range[1], 10);
                var to = parseInt(range[2], 10);
                if (to < from) { var swap = from; from = to; to = swap; }
                for (var n = from; n <= to; n++) numbers.push(n);
                continue;
            }
            if (/^第?[0-9]{1,2}$/.test(piece)) {
                numbers.push(parseInt(piece.replace(/[^0-9]/g, ''), 10));
                continue;
            }
            if (/^[0-9]{4}$/.test(piece)) {
                numbers.push(parseInt(piece.substring(0, 2), 10));
                numbers.push(parseInt(piece.substring(2), 10));
                continue;
            }
            return null;
        }
        if (!numbers.length) return null;
        var start = numbers[0];
        var end = numbers[0];
        var unique = [];
        var seen = {};
        for (i = 0; i < numbers.length; i++) {
            var value = numbers[i];
            if (value < start) start = value;
            if (value > end) end = value;
            if (!seen[value]) { seen[value] = true; unique.push(value); }
        }
        if (start < 1 || end > MAX_PERIOD) return null;
        unique.sort(function (a, b) { return a - b; });
        var sparse = false;
        for (i = 1; i < unique.length; i++) {
            if (unique[i] - unique[i - 1] !== 1) sparse = true;
        }
        if (sparse && chained) {
            var parts = [{ start: unique[0], end: unique[0] }];
            for (i = 1; i < unique.length; i++) {
                if (unique[i] - unique[i - 1] === 1) parts[parts.length - 1].end = unique[i];
                else parts.push({ start: unique[i], end: unique[i] });
            }
            return { parts: parts };
        }
        if (sparse) sparseRows++;
        return { parts: [{ start: start, end: end }] };
    }

    // ---------- 教务的学期周次校历（extract.js 另取的，取不到就是 null） ----------
    // 校历：一行一周，zs / zsmc = 第几周，日期字段各部署叫法不一（zrq / zcrq / rq / ksrq）
    function calendarInfo(value) {
        var list = rowsIn(value);
        var info = { firstIso: null, weeks: 0, rejectedIso: null };
        for (var i = 0; i < list.length; i++) {
            var row = list[i] || {};
            var week = intOf(row.zs);
            if (week === null) week = intOf(row.zsmc);
            var iso = isoOfAny(row.zrq) || isoOfAny(row.zcrq) || isoOfAny(row.rq) || isoOfAny(row.ksrq);
            if (week === null || week < 1 || !iso) continue;
            if (week > info.weeks) info.weeks = week;
            if (week === 1) {
                if (plausibleStart(iso)) info.firstIso = iso;
                else info.rejectedIso = iso;
            }
        }
        return info;
    }

    // ---------- 连堂特殊时间 ----------
    // 教室文本是否命中特殊场地（整栋楼 / 楼名简写 / 室外关键词，任一即可）
    function isSpecialVenue(place, campus) {
        var where = text(place);
        if (!where) return false;
        var rules = (campus && CAMPUS_VENUES[campus]) || SPECIAL_VENUES;
        var i;
        for (i = 0; i < rules.venues.length; i++) {
            if (where.indexOf(rules.venues[i]) >= 0) return true;
        }
        for (i = 0; i < rules.patterns.length; i++) {
            if (rules.patterns[i].test(where)) return true;
        }
        for (i = 0; i < rules.outdoor.length; i++) {
            if (where.indexOf(rules.outdoor[i]) >= 0) return true;
        }
        return false;
    }

    // 课程所属校区：教务 xqmc / xqh1 里出现「湖光」「海滨」才认，认不出返回 null（调用方回落到课表主校区）
    function campusOf(row) {
        var campusText = text(row.xqmc) + ' ' + text(row.xqh1);
        if (campusText.indexOf('湖光') >= 0) return 'huguang';
        if (campusText.indexOf('海滨') >= 0) return 'haibin';
        return null;
    }

    // 教务节次时间（cxRjc）：逐行校验，全部合法才采用（与 1.1.1 的上游 normalizeFetchedTimeSlots 一致）；
    // 任一行格式、起止顺序、连续性不合法，这张候选表作废（换下一张）。第 4 节 11:05-11:55 是教务误填，改成 11:50
    function fetchedPeriodTimesOf(rows) {
        var seen = {};
        var slots = [];
        for (var i = 0; i < rows.length; i++) {
            var row = rows[i] || {};
            var numText = text(row.jcmc);
            if (!/^[0-9]+$/.test(numText) || !text(row.qssj) || !text(row.jssj)) continue;
            var num = parseInt(numText, 10);
            if (num < 1 || seen[num]) continue;
            var start = text(row.qssj).substring(0, 5);
            var end = text(row.jssj).substring(0, 5);
            if (!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(start) || !/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(end)) return null;
            if (num === 4 && start === '11:05' && end === '11:55') end = '11:50';
            if (start >= end) return null;
            seen[num] = true;
            slots.push({ periodIndex: num, start: start, end: end });
        }
        if (!slots.length) return null;
        slots.sort(function (a, b) { return a.periodIndex - b.periodIndex; });
        for (var j = 0; j < slots.length; j++) {
            if (slots[j].periodIndex !== j + 1) return null;
            if (j > 0 && slots[j].start < slots[j - 1].end) return null;
        }
        return slots;
    }

    // 节次区间恰好是一段连堂特殊时间（第 3-4 节或第 7-8 节）就返回那一段，否则 null
    function specialBlockOf(start, end) {
        for (var i = 0; i < SPECIAL_BLOCKS.length; i++) {
            if (SPECIAL_BLOCKS[i].start === start && SPECIAL_BLOCKS[i].end === end) return SPECIAL_BLOCKS[i];
        }
        return null;
    }

    // 上游 normalizeCourseName：开头括号里的标签（「（公选）大学英语」）挪到末尾（「大学英语(公选)」）；
    // 括号后面没有课名的保持原样
    function normalizeCourseName(rawName) {
        var name = text(rawName);
        var m = /^[（(]([^（）()]+)[）)]\s*/.exec(name);
        if (!m) return name;
        var rest = name.substring(m[0].length);
        if (!rest) return name;
        return rest + '(' + m[1] + ')';
    }

    // ---------- 逐行转换 ----------
    var courses = [];
    var byName = {};
    var missing = { name: 0, day: 0, period: 0, week: 0, over: 0, text: 0 };
    var skippedNames = [];   // 没导入的课名（去重），提醒里最多点 3 门
    var excluded = [];       // 写着某几周不上、仍按有课导入的课
    var uncommon = [];       // 统一解析读不准、退回已发布版读法的课
    var toCheck = [];        // 带说明文字或单双同写、需要核对的课
    // 已导入、但教务没给上课教师 / 上课地点的课（按课名去重，提醒里说「N 门课」才准）
    var missingTeacherCourses = {};
    var missingLocationCourses = {};
    var fieldSamples = [];     // 这两类课里点名用的课名，最多 3 个
    var weekSamples = [];   // 没解析出周次的原始文本，最多留 3 个，写进 warnings 方便反馈
    var maxWeek = 0;
    var maxPeriod = 0;

    // 课程按「名称 + 教师」归档，顺序取第一次出现的顺序；节次与周次先收成 entry，合并后再拆成 block
    function courseOf(name, teacher) {
        var bucket = byName['k' + name];
        if (!bucket) { bucket = {}; byName['k' + name] = bucket; }
        var key = 't' + (teacher || '');
        var found = bucket[key];
        if (found) return found;
        found = { name: name, teacher: teacher, note: null, blocks: [] };
        bucket[key] = found;
        courses.push(found);
        return found;
    }

    // ---------- 同课合并（对齐上游 mergeAndDistinctCourses 的两阶段语义） ----------
    // 每行收成一条 entry（课程、教师、教室、星期、起止节次、周次集合）后套三步：
    //   0：完全相同的行只留一条（dropExactDuplicates）；
    //   阶段 1：名称、教师、教室、星期、周次都一样、且节次首尾相接的合成一条；
    //   阶段 2：名称、教师、教室、星期、起止节次都一样的，周次取并集。
    // 只合并首尾相接的节次，重叠的节次保持原样（上游也是这么做的）：不丢课、不改任何一周的安排。
    var entries = [];

    // 完全相同的行（课名、教师、教室、星期、起止节次、周次都一样）只留第一条：账本记下见过的，再遇到就丢。
    // 必须在阶段 1 之前做：阶段 1 只跟当前正在合并的那一条比，合并之后才出现的重复会漏网
    // （如 1-2、3-4、3-4：第三行与第二行相同，不先去重会得到 1-4 与 3-4 两块，在 3-4 节重叠）。
    // 完全相同的两行是同一个上课安排，去掉它不算丢课。
    function dropExactDuplicates(list) {
        var ledger = {};
        var out = [];
        for (var i = 0; i < list.length; i++) {
            var entry = list[i];
            var key = 'k' + JSON.stringify([entry.name, entry.teacher, entry.location, entry.day, entry.start, entry.end, entry.weeks]);
            if (ledger[key]) continue;
            ledger[key] = true;
            out.push(entry);
        }
        return out;
    }

    function cmpText(a, b) {
        return a < b ? -1 : (a > b ? 1 : 0);
    }

    function sameSlotDay(a, b) {
        return a.name === b.name && a.teacher === b.teacher && a.location === b.location && a.day === b.day;
    }

    function weeksKey(entry) {
        return entry.weeks.join(',');
    }

    function orderStageOne(a, b) {
        return cmpText(a.name, b.name) || cmpText(a.teacher, b.teacher) || cmpText(a.location, b.location) ||
            (a.day - b.day) || cmpText(weeksKey(a), weeksKey(b)) || (a.start - b.start);
    }

    function orderStageTwo(a, b) {
        return cmpText(a.name, b.name) || cmpText(a.teacher, b.teacher) || cmpText(a.location, b.location) ||
            (a.day - b.day) || (a.start - b.start) || (a.end - b.end);
    }

    function unionWeeks(a, b) {
        var all = a.concat(b);
        var have = {};
        var out = [];
        for (var i = 0; i < all.length; i++) {
            if (have[all[i]]) continue;
            have[all[i]] = true;
            out.push(all[i]);
        }
        return out.sort(function (x, y) { return x - y; });
    }

    // 阶段 1（输入已按 orderStageOne 排好）
    function mergeStageOne(list) {
        var out = [];
        var current = null;
        for (var i = 0; i < list.length; i++) {
            var next = list[i];
            if (current && sameSlotDay(current, next) && weeksKey(current) === weeksKey(next)) {
                if (current.end + 1 === next.start) { current.end = next.end; continue; }
            }
            if (current) out.push(current);
            current = next;
        }
        if (current) out.push(current);
        return out;
    }

    // 阶段 2（输入已按 orderStageTwo 排好）
    function mergeStageTwo(list) {
        var out = [];
        var current = null;
        for (var i = 0; i < list.length; i++) {
            var next = list[i];
            if (current && sameSlotDay(current, next) && current.start === next.start && current.end === next.end) {
                current.weeks = unionWeeks(current.weeks, next.weeks);
                continue;
            }
            if (current) out.push(current);
            current = next;
        }
        if (current) out.push(current);
        return out;
    }

    function skip(reason, name) {
        missing[reason]++;
        if (name && skippedNames.indexOf(name) < 0) skippedNames.push(name);
    }

    // 没导入的行合成一句：课名在前、处理办法在末尾；超过上限时少点几门课，保证末尾不被截掉
    function skippedText(head, tail) {
        var labels = {
            name: '缺课程名', day: '缺星期或星期不在 1-7', period: '缺节次或节次超出 1-' + MAX_PERIOD + ' 节',
            week: '缺周次', over: '周次全超出 1-' + MAX_WEEK + ' 周',
            text: '周次写法认不出'
        };
        var reasons = [];
        for (var key in labels) {
            if (missing[key]) reasons.push(labels[key] + ' ' + missing[key] + ' 行');
        }
        var sample = weekSamples.length ? '，如「' + shortName(weekSamples[0]) + '」' : '';
        var line = '';
        for (var shown = 3; shown >= 0; shown--) {
            var names = [];
            for (var i = 0; i < skippedNames.length && i < shown; i++) names.push(shortName(skippedNames[i]));
            var about = names.length
                ? '（' + names.join('、') + (skippedNames.length > names.length ? ' 等' : '') + '）'
                : '';
            line = head + about + '：' + reasons.join('、') + sample + '。' + tail;
            if (line.length <= MAX_WARNING_TEXT) break;
        }
        return line;
    }

    for (var r = 0; r < rows.length; r++) {
        var row = rows[r] || {};

        var name = normalizeCourseName(row.kcmc);
        if (!name) { skip('name', ''); continue; }

        var day = intOf(row.xqj);
        if (!(day >= 1 && day <= 7)) { skip('day', name); continue; }

        var sections = sectionsOf(row);
        if (!sections) { skip('period', name); continue; }

        // 先用统一解析；它说读不准（或有丢掉的段）就整串退回已发布版读法。末尾单双只管最后一段（同已发布版与上游）
        var parsed = weeksOf(row.zcd, true);
        var weeks = parsed.weeks;
        var listed = null;
        if (parsed.error || parsed.lost.length) {
            var droppedBefore = droppedWeeks;
            weeks = legacyWeeksOf(row.zcd);
            // 第 0 周也被旧读法记成「超出」，那种不重复提醒；原文真写了 30 周以后的照旧提醒
            if (!weeks.length || !/(^|[^0-9])(3[1-9]|[4-9][0-9])/.test(text(row.zcd))) droppedWeeks = droppedBefore;
            listed = parsed.error === 'except' ? excluded : uncommon;
        } else {
            droppedWeeks += parsed.over;
            if (parsed.note || parsed.both) listed = toCheck;
        }
        if (!weeks.length) {
            var reason = parsed.error === 'over' ? 'over' : (text(row.zcd) ? 'text' : 'week');
            skip(reason, name);
            var sample = reason === 'text' ? text(row.zcd) : '';
            if (sample && weekSamples.length < 3 && weekSamples.indexOf(sample) < 0) weekSamples.push(sample);
            continue;
        }

        // 教师、教室没有就让它是空的（手册 §4.7：写「未知」会被课表当成真名显示）；
        // 缺了也照常导入，按类型计数后汇总写进 warnings，不静默
        var teacher = text(row.xm);
        var location = text(row.cdmc);
        if (!teacher) missingTeacherCourses['n' + name] = true;
        if (!location) missingLocationCourses['n' + name] = true;
        if ((!teacher || !location) && fieldSamples.length < 3 && fieldSamples.indexOf(name) < 0) {
            fieldSamples.push(name);
        }
        if (listed) {
            var quoted = text(row.zcd);
            if (quoted.length > 30) quoted = quoted.substring(0, 29) + '…';
            var about = shortName(name) + (listed === excluded ? '的周次里写着「' : '的周次「') + quoted + '」';
            if (listed.indexOf(about) < 0) listed.push(about);
        }

        for (var part = 0; part < sections.parts.length; part++) {
            entries.push({
                course: courseOf(name, teacher || null),
                name: name,
                campus: campusOf(row),
                teacher: teacher,
                location: location,
                day: day,
                start: sections.parts[part].start,
                end: sections.parts[part].end,
                weeks: weeks
            });
        }
    }

    // 去完全相同的行 → 排序 → 阶段 1 → 再排序 → 阶段 2（与上游 mergeAndDistinctCourses 的两阶段一致，前面多一步去重）
    entries = dropExactDuplicates(entries);
    entries.sort(orderStageOne);
    var merged = mergeStageOne(entries);
    merged.sort(orderStageTwo);
    merged = mergeStageTwo(merged);

    // 合并后的每条 entry 按周次拆成 block（步长 2 → 单 / 双周，见 runsOf）
    var specialCourses = {};       // 命中连堂特殊时间的课（按课名去重）
    var specialNames = [];         // 提醒里点名用，按出现顺序
    // 课上没写校区（或写的不是湖光、海滨）：同上游，按整张课表里最多的校区判断；一门都认不出才用并集
    var campusCount = { huguang: 0, haibin: 0 };
    var campusOrder = [];    // 平票取先出现的（同上游）
    var mainCampus = null;
    for (var cr = 0; cr < rows.length; cr++) {
        var found = campusOf(rows[cr] || {});
        if (found) {
            if (!campusCount[found]) campusOrder.push(found);
            campusCount[found]++;
        }
    }
    for (var co = 0; co < campusOrder.length; co++) {
        if (!mainCampus || campusCount[campusOrder[co]] > campusCount[mainCampus]) mainCampus = campusOrder[co];
    }
    var usedCampus = {};     // 命中特殊场地的课按哪套规则判断的，提醒里的场地说法跟着它
    for (var m = 0; m < merged.length; m++) {
        var item = merged[m];
        var campus = item.campus || mainCampus;
        if (specialBlockOf(item.start, item.end) && isSpecialVenue(item.location, campus) && !specialCourses['n' + item.name]) {
            usedCampus[campus || 'all'] = true;
            specialCourses['n' + item.name] = true;
            specialNames.push(item.name);
        }
        var runs = runsOf(item.weeks);
        for (var k = 0; k < runs.length; k++) {
            var run = runs[k];
            if (run.end > maxWeek) maxWeek = run.end;
            if (item.end > maxPeriod) maxPeriod = item.end;
            item.course.blocks.push({
                dayOfWeek: item.day,
                startPeriod: item.start,
                endPeriod: item.end,
                startWeek: run.start,
                endWeek: run.end,
                weekType: run.weekType,
                location: item.location || null
            });
        }
    }

    var skipped = 0;
    for (var skipKey in missing) skipped += missing[skipKey];
    if (!courses.length && skipped > 0) {
        throw new Error(skippedText('没有导入任何课程，' + skipped + ' 行都读不成', '请对照教务课表手动添加，或反馈给我们'));
    }
    if (!courses.length) {
        throw new Error(
            '这个学期没有解析到任何课程：可能还没排课，也可能登录状态已失效。' +
            '请重新登录、打开「信息查询 - 学生课表查询」确认能看到课表后再试'
        );
    }

    // 合并用的 entry 与分组表都是内部数据，不进载荷
    var payloadCourses = [];
    for (var c = 0; c < courses.length; c++) {
        payloadCourses.push({
            name: courses[c].name,
            teacher: courses[c].teacher,
            note: courses[c].note,
            blocks: courses[c].blocks
        });
    }

    // ---------- 学期名 / 开学日 / 总周数 ----------
    var name0 = termName();
    var todayIso = isoOfAny(data.today) || localTodayIso();
    var calendar = calendarInfo(data.calendar);
    // 第 1 周日期被判为「不属于这个学期」时，这份校历是别的学期的，周数也一并作废，不拿来定学期总周数
    var calendarRejected = !calendar.firstIso && !!calendar.rejectedIso;
    if (calendarRejected) calendar.weeks = 0;

    var start;
    if (calendar.firstIso) {
        // 校历从周日排起时，这一周里的周一是第二天，不能往前回退一整周
        var first = new Date(calendar.firstIso + 'T00:00:00Z');
        var monday = first.getUTCDay() === 0 ? isoOf(new Date(first.getTime() + 86400000)) : mondayOfIso(calendar.firstIso);
        start = { iso: monday, rule: '教务校历' };
    } else {
        start = estimateStart(todayIso);
    }

    // 正文接口不给总周数（上游直接写死 20）。校历给得出就先用校历，但课表里更晚的周次
    // 必须放得下（endWeek 超过 totalWeeks 会被载荷校验拒掉），抬高时单独说明。
    var calendarWeeks = calendar.weeks > 0 ? calendar.weeks : 0;
    var totalWeeks = calendarWeeks > 0 ? calendarWeeks : SCHOOL_TOTAL_WEEKS;
    var raisedBySchedule = false;
    var clamped = false;
    if (maxWeek > totalWeeks) { totalWeeks = maxWeek; raisedBySchedule = true; }
    if (totalWeeks > MAX_WEEK) { totalWeeks = MAX_WEEK; clamped = true; }
    if (totalWeeks < 1) totalWeeks = SCHOOL_TOTAL_WEEKS;

    // 分钟数写回 HH:mm（补时间用）
    function hhmmOf(total) {
        var h = Math.floor(total / 60);
        var m = total % 60;
        return (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m;
    }
    // 节次号（已升序）写成「第 9-12 节」「第 9 节」「第 9、11-12 节」这几种
    function sectionsText(list) {
        var runs = [];
        var i = 0;
        while (i < list.length) {
            var j = i;
            while (j + 1 < list.length && list[j + 1] === list[j] + 1) {
                j++;
            }
            runs.push(list[i] === list[j] ? String(list[i]) : list[i] + '-' + list[j]);
            i = j + 1;
        }
        return '第 ' + runs.join('、') + ' 节';
    }

    // ---------- 节次时间 ----------
    // 教务候选表按顺序取第一张合法的（fetchedPeriodTimesOf 逐行校验）；都不合法或没给，就只用本校固定表。
    // 教务表只给前几节时，缺的节次先用本校固定表同号节次（开始不早于上一节下课才用），接不上再按课间 5 分钟、每节 45 分钟顺推
    var fetchedTimes = null;
    var invalidFetched = false;
    for (var c = 0; c < fetchedPeriodRows.length && !fetchedTimes; c++) {
        if (!Array.isArray(fetchedPeriodRows[c]) || !fetchedPeriodRows[c].length) continue;
        fetchedTimes = fetchedPeriodTimesOf(fetchedPeriodRows[c]);
        if (!fetchedTimes) invalidFetched = true;
    }
    var periodTimes = [];
    var fromFetched = 0;     // 采用了教务给的节次数
    var fromFixed = 0;       // 用本校固定表补的节次数
    var fromExtended = 0;    // 顺推补的节次数
    var bySequence = [];
    var givenList = [];      // 取自教务的节次号
    var fixedList = [];      // 用本校固定时间的节次号
    var uncoveredFrom = 0;
    var lastEnd = -1;
    var p;
    for (p = 1; p <= maxPeriod || p <= (fetchedTimes ? fetchedTimes.length : SCHOOL_PERIOD_TIMES.length); p++) {
        var given = fetchedTimes && fetchedTimes[p - 1] ? fetchedTimes[p - 1] : null;
        var fixed = SCHOOL_PERIOD_TIMES[p - 1] || null;
        if (given) {
            periodTimes.push({ periodIndex: p, start: given.start, end: given.end });
            fromFetched++;
            givenList.push(p);
            lastEnd = minutesOf(given.end);
            continue;
        }
        if (fixed && (lastEnd < 0 || minutesOf(fixed.start) >= lastEnd)) {
            periodTimes.push({ periodIndex: p, start: fixed.start, end: fixed.end });
            fromFixed++;
            fixedList.push(p);
            lastEnd = minutesOf(fixed.end);
            continue;
        }
        if (p > maxPeriod) break;
        // 顺推：课间 5 分钟、每节 45 分钟；越过 23:59 就停，这一节起不再补
        var nextStart = lastEnd + EXTEND_BREAK_MINUTES;
        var nextEnd = nextStart + EXTEND_CLASS_MINUTES;
        if (nextEnd > 23 * 60 + 59) { uncoveredFrom = p; break; }
        periodTimes.push({ periodIndex: p, start: hhmmOf(nextStart), end: hhmmOf(nextEnd) });
        bySequence.push(p);
        fromExtended++;
        lastEnd = nextEnd;
    }
    // 只补到课表用到的节次为止，多出来的教务节次照样保留（已经在上面的循环里加入）
    var lastSlot = periodTimes[periodTimes.length - 1];

    // ---------- warnings（顺序固定：算出来的、猜出来的、丢掉的都要说清楚） ----------
    if (term.guessed) {
        warn('页面上没有选中的学期，已按列表第一项（' + shortName(name0) + '）导入，学期不对的话开学日期也会错，请核对');
    } else {
        warn(
            '只导入了教务系统当前选中的学期（' + name0 +
            '）；要导入别的学期，请在教务页面里切到那个学期再点「提取课表」'
        );
    }

    if (calendar.firstIso) {
        warn('开学日期取自教务系统的学期周次校历：第 1 周从 ' + start.iso + ' 开始，请在学期管理里核对');
    } else if (calendar.rejectedIso) {
        warn(
            '教务校历给出的开学日期（' + calendar.rejectedIso + '）不属于这个学期，已忽略；第 1 周按「' +
            start.rule + '」推算为 ' + start.iso + '，请在学期管理里核对成学校实际开学日'
        );
    } else {
        warn(
            '教务系统没有给出开学日期，第 1 周按「' + start.rule +
            '」推算为 ' + start.iso + '，请在学期管理里核对成学校实际开学日'
        );
    }

    if (raisedBySchedule && calendarWeeks > 0) {
        warn(
            '教务校历写的一学期是 ' + calendarWeeks + ' 周，课表里有第 ' + maxWeek + ' 周的课，已按 ' +
            totalWeeks + ' 周导入（否则第 ' + (calendarWeeks + 1) + ' 周起的课放不下）'
        );
    } else if (raisedBySchedule) {
        warn(
            '课表里有第 ' + maxWeek + ' 周的课，超过 ' + SCHOOL_TOTAL_WEEKS + ' 周，学期总周数已按 ' +
            totalWeeks + ' 周导入，如与实际不符可在学期管理里改'
        );
    } else if (calendarWeeks > 0) {
        warn(
            '学期总周数取自教务校历（' + totalWeeks + ' 周）' +
            (clamped ? '，已按最多 ' + MAX_WEEK + ' 周导入' : '') + '，如与实际不符可在学期管理里改'
        );
    } else if (calendarRejected) {
        warn(
            '教务校历不属于这个学期（见上一条），学期总周数按 ' + SCHOOL_TOTAL_WEEKS +
            ' 周导入（课表里最晚排到第 ' + maxWeek + ' 周），如与实际不符可在学期管理里改'
        );
    } else {
        warn(
            '教务系统没有给出学期校历，学期总周数按 ' + SCHOOL_TOTAL_WEEKS +
            ' 周导入（课表里最晚排到第 ' + maxWeek + ' 周），如与实际不符可在学期管理里改'
        );
    }

    // 节次时间来源：只说事实（没给 / 给了但有误未采用 / 全部取自教务 / 部分取自教务、其余用本校固定或顺推）
    if (fromFetched === 0) {
        var fixedLast = SCHOOL_PERIOD_TIMES[SCHOOL_PERIOD_TIMES.length - 1];
        if (invalidFetched) {
            warn(
                '教务给的节次时间有误，未采用，已按本校固定的 ' + SCHOOL_PERIOD_TIMES.length + ' 节时间导入（第 1 节 ' +
                SCHOOL_PERIOD_TIMES[0].start + '-' + SCHOOL_PERIOD_TIMES[0].end + '、第 ' + fixedLast.periodIndex + ' 节 ' +
                fixedLast.start + '-' + fixedLast.end + '），与学校实际不符时请在学期管理里核对'
            );
        } else {
            warn(
                '教务系统没有给出节次时间，已按本校固定的 ' + SCHOOL_PERIOD_TIMES.length + ' 节时间导入（第 1 节 ' +
                SCHOOL_PERIOD_TIMES[0].start + '-' + SCHOOL_PERIOD_TIMES[0].end + '、第 ' + fixedLast.periodIndex + ' 节 ' +
                fixedLast.start + '-' + fixedLast.end + '），与学校实际不符时请在学期管理里核对'
            );
        }
    } else if (fromFixed === 0 && fromExtended === 0) {
        warn('节次时间取自教务系统（第 1-' + fromFetched + ' 节），请在学期管理里核对');
    } else {
        // 三种来源按节次分别写清楚：固定时间可能因为早于上一节下课而跳过，节次号不一定连续
        var sources = [sectionsText(givenList) + '取自教务系统'];
        if (fixedList.length) sources.push(sectionsText(fixedList) + '用本校固定时间');
        if (bySequence.length) sources.push(sectionsText(bySequence) + '按课间 5 分钟、每节 45 分钟顺推');
        warn('节次时间：' + sources.join('，') + '，请在学期管理里核对');
    }
    if (bySequence.length && fromFetched === 0) {
        warn(
            '课表用到了' + sectionsText(bySequence) + '，本校固定的节次时间没有覆盖，' +
            '已按上一节下课后课间 5 分钟、每节 45 分钟顺推补上，请在学期管理里核对'
        );
    }
    if (uncoveredFrom) {
        warn(
            '课表用到了第 ' + uncoveredFrom + ' 节及以后，顺推的时间会越过当天 23:59，这些节次没有补上时间（课程已导入），请在学期管理里补上'
        );
    }

    // 连堂特殊时间：这几门课已按节次导入，但学校给指定场地的第 3-4 节、第 7-8 节另排了上课时间，课表里显示的节次时间会有出入
    if (specialNames.length) {
        var specialShown = [];
        for (var sn = 0; sn < specialNames.length && sn < 3; sn++) specialShown.push(shortName(specialNames[sn]));
        var rangeTexts = [];
        var blockTexts = [];
        for (var sb = 0; sb < SPECIAL_BLOCKS.length; sb++) {
            var block = SPECIAL_BLOCKS[sb];
            var rangeText = '第 ' + block.start + '-' + block.end + ' 节';
            rangeTexts.push(rangeText);
            blockTexts.push(rangeText + ' ' + block.from + '-' + block.to);
        }
        warn(
            '有 ' + specialNames.length + ' 门课（例如 ' + specialShown.join('、') + '）在' +
            (usedCampus.all || (usedCampus.huguang && usedCampus.haibin) ? SPECIAL_VENUES.venueText
                : (usedCampus.huguang ? '广学楼、明德楼' : '实验楼及球场等室外场地')) +
            '上' + rangeTexts.join('或') + '：学校给这两段连堂另排了上课时间（' + blockTexts.join('、') +
            '），与课表里显示的节次时间略有出入，请以学校实际为准'
        );
    }

    // 取数是否取全：正方这个接口一次性返回整学期排课，本来没有分页；但响应里带了记录总数时
    // 必须对账 —— 取到的比总数少说明响应被截断/被挡了，要出声（手册：取不全要说）
    var reportedTotal = intOf(data.total);
    if (reportedTotal !== null && reportedTotal > rows.length) {
        warn(
            '教务系统说这个学期有 ' + reportedTotal + ' 条排课记录，实际只取到 ' + rows.length +
            ' 条，课表可能不完整，请重试或反馈'
        );
    }

    // 集中实践课：教务单独给的一批课，只有课名与起止周，没有星期节次，排不进周课表 —— 但不能吞掉
    var practiceNames = [];
    for (var q = 0; q < practiceRows.length; q++) {
        var practiceName = text(practiceRows[q] && practiceRows[q].kcmc);
        if (practiceName && practiceNames.indexOf(practiceName) < 0) practiceNames.push(practiceName);
    }
    if (practiceNames.length) {
        var shownNames = [];
        for (var pn = 0; pn < practiceNames.length && pn < 3; pn++) {
            shownNames.push(shortName(practiceNames[pn]));
        }
        var shown = shownNames.join('、');
        if (practiceNames.length > 3) shown = shown + ' 等';
        warn(
            '教务系统另外给了 ' + practiceNames.length + ' 门集中实践课（' + shown +
            '）：它们没有固定的星期与节次，排不进周课表，请自行在学期里添加'
        );
    }

    // 超过上限时少列几门，保证末尾的处理办法不被截掉
    function warnListed(list, tail) {
        if (!list.length) return;
        var line = '';
        for (var shown = 3; shown >= 1; shown--) {
            line = list.slice(0, shown).join('、') + (list.length > shown ? '等' : '') + tail;
            if (line.length <= MAX_WARNING_TEXT) break;
        }
        warn(line);
    }
    warnListed(excluded, '，有几周可能不上课，现在仍按有课导入，请对照教务课表核对');
    warnListed(uncommon, '写法不常见，请对照教务课表核对');
    warnListed(toCheck, '已按能认出的周次导入，请对照教务课表核对');
    if (skipped > 0) {
        warn(skippedText('有 ' + skipped + ' 行课表没有导入', '请对照教务课表手动添加'));
    }
    // 缺教师 / 缺教室：课照常导入（对应项为空），但按类型汇总计数说出来，不静默
    var missingTeacher = countKeys(missingTeacherCourses);
    var missingLocation = countKeys(missingLocationCourses);
    if (missingTeacher > 0 || missingLocation > 0) {
        var fieldParts = [];
        if (missingTeacher > 0) fieldParts.push(missingTeacher + ' 门课没给上课教师');
        if (missingLocation > 0) fieldParts.push(missingLocation + ' 门课没给上课地点');
        var shownFieldNames = [];
        for (var fs = 0; fs < fieldSamples.length; fs++) shownFieldNames.push(shortName(fieldSamples[fs]));
        var emptyText = missingTeacher > 0 && missingLocation > 0
            ? '教师或地点暂时空着'
            : (missingTeacher > 0 ? '教师暂时空着' : '上课地点暂时空着');
        warn(
            '有 ' + fieldParts.join('、') + '（例如 ' + shownFieldNames.join('、') + '）：已照常导入，' +
            emptyText + '，可在「编辑课程」里补上'
        );
    }
    if (droppedWeeks > 0) {
        warn('有 ' + droppedWeeks + ' 个周次超出 1-' + MAX_WEEK + ' 周，已丢弃（教务给出的周次不正常）');
    }
    if (sparseRows > 0) {
        warn(
            '有 ' + sparseRows + ' 行课表的节次写成了多段（例如「1-2,5-6」），已按最大跨度放入' +
            '（中间几节也算上），请核对'
        );
    }

    // 兜底：真到了上限就说清楚（正常路径下这些计数永远是 0）
    if (droppedWarnings > 0) {
        warnings[MAX_WARNINGS - 1] = '另有 ' + (droppedWarnings + 1) + ' 条核对提示超出上限未显示';
    }

    return JSON.stringify({
        specVersion: 1,
        kind: 'schedule',
        ocrAssisted: false,
        warnings: warnings,
        terms: [
            {
                name: name0,
                firstDay: start.iso,
                totalWeeks: totalWeeks,
                periodTimes: periodTimes,
                courses: payloadCourses
            }
        ]
    });
})()
