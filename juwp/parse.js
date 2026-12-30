(function () {
    // 江西水利电力大学（强智科技「教务管理系统」新版界面 /jsxsd/）课表解析
    // 移植自 shiguang_warehouse 的 JUWP/juwp.js（MIT，上游作者 江西水利电力大学校学生会）
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse
    // 上游快照 6e802a4（2026-12-28）；juwp.js 最后一次修改 d871ad1。
    // 上游的核心是 parseWeeks()（周次）、parseHeaderDays()（星期表头）、parseCellAtomic()（tooltip 里的课程详情）、
    // parseTimetableToModel()（按跨行跨列还原网格）、mergeAndDistinctCourses()（同课合并）、fetchSemesterInfo()（开学日与最大周次）
    // 和写死的 11 节统一作息 saveAppTimeSlots()。这里照同样的判据重写，并降到 ES5。
    // 课表 DOM 与东北林业大学件（nefu）同属强智新版界面（table.qz-weeklyTable），同课合并与教学周历的兜底沿用同平台的 hnu 件；周次用批次统一实现；
    // 表头与网格按本件规则（见 ⑩）；课程详情（tooltip 里的老师 / 地点 / 时间）、节次时间（写死 11 节）、开学日按本校上游重写。
    //
    // 移植改动（逐条对得上 AUDIT.md）：
    //   ① 单个上课安排坏了不整表失败：课名读不出、没有时间、周次或节次写法认不出、写明有几周不上 → 这一条跳过，
    //      按类型计数并点名；整张表认不出哪列是星期几时才整体报错；
    //   ② 周次用批次统一实现 weeksOf（tailLast=true：整串末尾的单双只管最后一段）：前后缀单双都认；括号里的序号、组号
    //      不当周次；读不出的段单独丢掉并点名；写明有几周不上的整条跳过；说明文字不采用但提醒；
    //   ③ 节次写成多段（[1-2,5-6节]、[01-02-05-06节]）时，上游取最小到最大（会把 3-4 节也算进去），这里拆成多段；
    //   ④ 上游遇到没有老师 / 地点就写「未知教师」「未知地点」，这里留空（null）并按类型汇总提醒；
    //   ⑤ 节次时间：上游写死 11 节，照抄；课表用到第 12 节及以后时，按「统一修订 H3」在上一节下课后顺推并提醒；
    //   ⑥ 开学日：同上游，用第 1 周第一个带「MM月DD日」的格子减去它的下标得到第 1 周第一天，年份靠学期代码推；
    //      只写日号的格子用来核对，对不上才提醒；周历从周日排起时取行里的周一，其余非周一起点往前回退并提醒；
    //      周历页写明的学期里没有本学期、或开学周一不在本学期该开学的月份时不采用；
    //   ⑦ 超过第 30 周的周次丢弃并计数提醒（上游静默丢）；
    //   ⑧ 一格里有内容却没认出课程详情（页面结构变了）时计数提醒，不静默；
    //   ⑨ 同课合并沿用 hnu 的按周拆开再合并（只合并同一周内相邻或重叠的节次），切段输出照移植手册 §4.1；
    //   ⑩ 用表头格的实际列号定星期（每天占几列、中间空列、标题行、两个行头列、只写部分星期、周日或周六起排都可以）；
    //      课在星期几以页面排出来的列为准，格数与表头对不上、或表头没盖住节次列时照页面位置导入并提醒核对；
    //      不在星期列里的课点名不导入；表头有字却一个星期都没认出时按周一到周日并提醒；
    //   ⑪ 节次后面紧跟的「(单)」「单周」按这一段的单双周算；后面其余没有数字和单双的字记为没采用的说明。
    //
    // 输入是 extract.js 交出来的原始结构（纯函数，CI 的 Rhino 里没有 DOM），形状见 AUDIT.md 第 4 节：
    //   { source, pageUrl, now, loginTitle, loginForm, term: { code, label, guessed },
    //     tables: [ { head: [ [ { text, col, colSpan, filled } ] ], body: [ [ { label, rowSpan, colSpan, hasText, cards: [ { title, details } ] } ] ] } ],
    //     calendar: { rows: [ { label, cells: [ { text, title } ] } ] } 或 null }
    var data = JSON.parse(__ncInput);

    // 学校节次时间（江西水利电力大学）：上游 saveAppTimeSlots() 写死的 11 节，逐节照抄
    var SCHOOL_PERIOD_TIMES = [
        { start: '08:30', end: '09:10' },
        { start: '09:15', end: '09:55' },
        { start: '10:15', end: '10:55' },
        { start: '11:00', end: '11:40' },
        { start: '14:00', end: '14:40' },
        { start: '14:45', end: '15:25' },
        { start: '15:45', end: '16:25' },
        { start: '16:30', end: '17:10' },
        { start: '19:00', end: '19:40' },
        { start: '19:45', end: '20:25' },
        { start: '20:30', end: '21:10' }
    ];
    var SCHOOL_SLOT_COUNT = SCHOOL_PERIOD_TIMES.length;
    // 顺推：课间 5 分钟、每节 45 分钟（与统一修订 H3 一致）
    var EXTEND_BREAK_MINUTES = 5;
    var EXTEND_CLASS_MINUTES = 45;
    // 载荷规范的周次上限是 30
    var MAX_WEEK = 30;
    // 单日节次上限：超过它一定是脏数据（学校 11 节，更晚的节次顺推）
    var MAX_PERIOD = 20;
    // 没有周历时的兜底总周数（上游 semesterTotalWeeks = totalWeeks || 20）
    var FALLBACK_TOTAL_WEEKS = 20;
    var MAX_WARNINGS = 20;
    var MAX_WARNING_TEXT = 200;
    var NAME_TEXT_LIMIT = 20;
    var MAX_MINUTE = 23 * 60 + 59;
    var SCHOOL_NAME = '江西水利电力大学';
    var LOGIN_TEXT = '请先在页面里登录教务系统并打开「课表查询」，确认能看到课表再点提取';
    var HEADER_DAY = /^(?:星期|周)([一二三四五六日天])$/;
    var DAY_CHARS = '一二三四五六日天';
    var TERM_CODE = /^\d{4}-\d{4}-\d$/;
    var DETAIL_FIELD = /^(老师|地点|时间)\s*[:：]\s*([\s\S]*)$/;
    // 占位词：教务写了这些就当没有（上游会把它们原样显示成真名 / 真地点）
    var PLACEHOLDER = /^(<待定>|未知(教师|老师|地点|教室)?|暂无(教师|老师|地点|教室)?|无|待定(教师|老师|地点|教室)?|未指定|未安排|空)$/;
    // 一段上课时间：周次文字 + 方括号里的节次（「1-16周 [1-2节]」）
    // 周次文字里可以带别的方括号（「[周]」「【单】」），只有「[…节]」是节次
    var TIME_PIECE = /((?:[^\[\]]|\[[^\[\]]*\])*?)\[([^\[\]]*?)节\]/g;
    // 计数：一个都不许静默丢，全部进 warnings
    // 跳过的上课安排按原因归组：同一原因只占一条提醒
    var dropReasons = [];
    var drops = {};
    var droppedWeeks = 0;
    var noteGroups = 0;
    var noteSample = '';
    var bothMarks = 0;
    var mergedCells = 0;
    var unreadCells = 0;

    // 载荷里的核对提示。**一律经 pushWarning() 出去**：每条 ≤200 字（超了按码位截断加省略号）。
    // 一共 ≤20 条是载荷校验的硬上限：超过时由 finalWarnings() 收尾（前 19 条照常，第 20 条写成汇总），绝不静默丢。
    var warnings = [];

    function clipText(text, max) {
        var one = String(text);
        if (one.length <= max) return one;
        var head = one.substring(0, max - 1);
        var last = head.charCodeAt(head.length - 1);
        if (last >= 0xD800 && last <= 0xDBFF) head = head.substring(0, head.length - 1);
        return head + '…';
    }

    function pushWarning(message) {
        var text = clipText(message, MAX_WARNING_TEXT);
        warnings.push(text);
    }

    function finalWarnings() {
        if (warnings.length <= MAX_WARNINGS) return warnings;
        var kept = warnings.slice(0, MAX_WARNINGS - 1);
        var hidden = warnings.length - kept.length;
        kept.push(clipText('另有 ' + hidden + ' 条提醒未列出', MAX_WARNING_TEXT));
        return kept;
    }

    // 提醒里点名的课名：截到 20 字
    function shortName(name) {
        return clipText(clean(name), NAME_TEXT_LIMIT);
    }

    function clean(value) {
        if (value === null || value === undefined) return '';
        return String(value).replace(/\s+/g, ' ').trim();
    }

    function pad2(n) {
        return (n < 10 ? '0' : '') + n;
    }

    function isoOf(date) {
        return date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate());
    }

    // 某个日期所在那一周的周一。不用 Date.parse：Rhino 对 ISO 串的支持不齐。
    function mondayOf(isoDate) {
        var m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(clean(isoDate));
        if (!m) return null;
        var day = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
        var back = (day.getDay() + 6) % 7;
        return isoOf(new Date(day.getFullYear(), day.getMonth(), day.getDate() - back));
    }

    // 「2026-2027-1」→「2026-2027学年第一学期」
    function termNameFromCode(code) {
        var m = /^(\d{4})-(\d{4})-(\d)$/.exec(clean(code));
        if (!m) return '';
        if (m[3] === '1') return m[1] + '-' + m[2] + '学年第一学期';
        if (m[3] === '2') return m[1] + '-' + m[2] + '学年第二学期';
        if (m[3] === '3') return m[1] + '-' + m[2] + '学年第三学期';
        return m[1] + '-' + m[2] + '学年第' + m[3] + '学期';
    }

    // 「HH:mm」→ 分钟数
    function clockMinutes(text) {
        var m = /^(\d{1,2}):(\d{2})$/.exec(clean(text));
        if (!m) return -1;
        var hour = parseInt(m[1], 10);
        var minute = parseInt(m[2], 10);
        if (hour > 23 || minute > 59) return -1;
        return hour * 60 + minute;
    }

    function clockText(minutes) {
        var value = minutes;
        if (value < 0) value = 0;
        if (value > MAX_MINUTE) value = MAX_MINUTE;
        return pad2(Math.floor(value / 60)) + ':' + pad2(value % 60);
    }

    function fullWidthToHalf(source) {
        return String(source)
            .replace(/[０-９]/g, function (ch) {
                return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0);
            })
            .replace(/（/g, '(')
            .replace(/）/g, ')')
            .replace(/：/g, ':')
            .replace(/[，、；;]/g, ',')
            .replace(/[～~—－–−至到]/g, '-');
    }

    // 升序数字拆成连续区间：[1,2,5] → [[1,2],[5,5]]
    function rangesOf(list) {
        var out = [];
        for (var i = 0; i < list.length; i++) {
            var last = out[out.length - 1];
            if (last && list[i] === last[1] + 1) last[1] = list[i];
            else out.push([list[i], list[i]]);
        }
        return out;
    }

    // 升序周次拆成极大段（移植手册 §4.1）：连续 → ALL；隔周且起点为奇数 → ODD；隔周且起点为偶数 → EVEN；落单 → ALL
    function runsOf(weeks) {
        var runs = [];
        var i = 0;
        while (i < weeks.length) {
            var step = 1;
            if (i + 1 < weeks.length && weeks[i + 1] - weeks[i] === 2) step = 2;
            var j = i;
            while (j + 1 < weeks.length && weeks[j + 1] - weeks[j] === step) j++;
            var run = { start: weeks[i], end: weeks[j] };
            if (run.start === run.end || step === 1) run.weekType = 'ALL';
            else run.weekType = run.start % 2 === 1 ? 'ODD' : 'EVEN';
            runs.push(run);
            i = j + 1;
        }
        return runs;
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

    // 节次文字 → 区间列表 [[起, 止], ...]。认得 "1-2" / "01-02" / "1,2" / "1-2,5-6" / "第3-4"；连写 "01-02-05-06" 是逐节列出；认不出或越界返回 null
    function sectionsOf(source) {
        // 空格是分隔：「1 2」是第 1、2 节，不是第 12 节
        var text = clean(fullWidthToHalf(clean(source)).replace(/第/g, '')).replace(/\s*([-,])\s*/g, '$1').replace(/ /g, ',');
        if (!/^[0-9]+(?:-[0-9]+)*(?:,[0-9]+(?:-[0-9]+)*)*$/.test(text)) return null;
        var seen = {};
        var list = [];
        var parts = text.split(',');
        for (var i = 0; i < parts.length; i++) {
            var bounds = parts[i].split('-');
            // 两个数是起止区间；三个及以上是逐节连写，必须递增
            var listed = bounds.length > 2;
            var a = parseInt(bounds[0], 10);
            var previous = 0;
            for (var j = 0; j < bounds.length; j++) {
                var value = parseInt(bounds[j], 10);
                if (value < 1 || value > MAX_PERIOD || value < previous || (listed && value === previous)) return null;
                previous = value;
                if (listed && !seen[value]) {
                    seen[value] = true;
                    list.push(value);
                }
            }
            if (listed) continue;
            for (var n = a; n <= previous; n++) {
                if (!seen[n]) {
                    seen[n] = true;
                    list.push(n);
                }
            }
        }
        list.sort(function (x, y) { return x - y; });
        return rangesOf(list);
    }

    // 时间文字（「1-16周 [1-2节]」，可连着写几段）。几段各自判断：合格的照常导入，不合格的记进 fails。
    // 提醒里引用的一律是页面原文，不引用解析过程中改写过的字串。
    // 返回 { pieces, fails: [ { reason, text } ], over, both, notes, sample }；一段都不合格时 { error }
    function timeOf(source) {
        var text = clean(source);
        var pieces = [];
        var fails = [];
        var total = { over: 0, both: 0, notes: 0, sample: '' };
        var end = 0;
        var m;
        function fail(reason, part) {
            var shown = clean(part).replace(/^[,，、;；\s]+|[,，、;；\s]+$/g, '');
            if (shown) fails.push({ reason: reason, text: shown });
        }
        // 多出来的字里没有数字、单双、停课一类的话（「线上」「(不限)」）就不是丢了一段时间，只记为没采用的文字
        function leftover(part) {
            var rest = clean(part.replace(/(?:每周|每星期|星期|周)[一二三四五六日天]|每周/g, ' ').replace(/[,，、;；]/g, ' '));
            if (!rest) return;
            if (/[0-9节单双除停缺]|不上|不排|无课|没课|没有课|放假|休息|取消|调/.test(rest)) {
                fail('time', part);
                return;
            }
            total.notes++;
            if (!total.sample) total.sample = rest;
        }
        TIME_PIECE.lastIndex = 0;
        while ((m = TIME_PIECE.exec(text)) !== null) {
            leftover(text.substring(end, m.index));
            end = TIME_PIECE.lastIndex;
            // 紧跟在节次后面的「(单)」「(双)」「单周」「双周」是这一段的单双周
            var tail = /^\s*(?:[(（]\s*([单双])周?\s*[)）]|([单双])周)(?=\s*(?:$|[,，、;；]|星期|周))/.exec(text.substring(end));
            if (tail) {
                end += tail[0].length;
                TIME_PIECE.lastIndex = end;
            }
            var w = weeksOf(tail ? m[1] + '(' + (tail[1] || tail[2]) + ')' : m[1], true);
            var ranges = sectionsOf(m[2]);
            if (w.error || !ranges) {
                fail(w.error || 'time', m[0]);
                continue;
            }
            pieces.push({ weeks: w.weeks, ranges: ranges });
            if (w.lost.length) fail('lost', m[0]);
            total.over += w.over;
            if (w.both) total.both++;
            if (w.note) {
                total.notes++;
                if (!total.sample) total.sample = clean(m[1]).replace(/^[,，、;；\s]+/, '');
            }
        }
        leftover(text.substring(end));
        if (!pieces.length) return { error: fails.length ? fails[0].reason : 'time' };
        total.pieces = pieces;
        total.fails = fails;
        return total;
    }

    var REASON_TEXT = {
        name: '没有课名',
        notime: '没有上课时间',
        time: '周次或节次的写法没认出来',
        empty: '没有写周次',
        bad: '周次读不出来',
        lost: '其中有读不出的周次',
        except: '写明了有几周不上，没法照着导入',
        over: '周次超出第 30 周',
        grid: '排在节次那一列里，对不上星期几',
        extra: '不在星期列里'
    };

    // 记一个被跳过的上课安排；给了 part 表示这门课只少了这一段
    function noteDropped(name, reason, part) {
        var key = part ? 'part:' + reason : reason;
        if (!drops[key]) {
            drops[key] = { count: 0, names: [], reason: reason, part: !!part };
            dropReasons.push(key);
        }
        drops[key].count++;
        var label = '「' + shortName(name || '(没认出课名)') + '」' + (part ? '的「' + shortName(part) + '」' : '');
        if (drops[key].names.indexOf(label) < 0) drops[key].names.push(label);
    }

    // 「有 N 个上课安排没能导入（原因）：「甲」「乙」「丙」等」
    function dropText(key) {
        var group = drops[key];
        var head = group.part ? ' 处上课时间里有一段没能导入（' : ' 个上课安排没能导入（';
        return '有 ' + group.count + head + REASON_TEXT[group.reason] + '）：' +
            group.names.slice(0, 3).join('') + (group.names.length > 3 ? '等' : '') + (group.part ? '，其余时间段已导入' : '');
    }

    // 单个星期字 → 1..7（「日」「天」都是星期日）
    function dayOfChar(ch) {
        var at = DAY_CHARS.indexOf(ch);
        if (at < 0 || ch.length !== 1) return 0;
        return ch === '天' ? 7 : at + 1;
    }

    function dayOfHeader(text) {
        var m = HEADER_DAY.exec(clean(text));
        return m ? dayOfChar(m[1]) : 0;
    }

    // ---------- 登录页、学期 ----------
    if (data.loginForm === true || data.loginTitle === true) {
        throw new Error('当前页面不是课表，' + LOGIN_TEXT);
    }
    var termData = data.term || {};
    var termCode = clean(termData.code);
    if (!TERM_CODE.test(termCode)) {
        throw new Error('找不到学年学期，' + LOGIN_TEXT);
    }

    // ---------- 课表表格：表头能明确认出星期一至星期日各一次的那一张 ----------
    var tables = data.tables || [];
    if (!tables.length) {
        throw new Error('没有找到课表，' + LOGIN_TEXT);
    }

    // 表头 → { map: 列号 → 星期, width: 表头占几列 }；一个星期名都没有返回 null。重复的星期（两行表头）只算第一次
    function headerOf(table) {
        var map = {};
        var seenDay = {};
        var width = 0;
        var any = false;
        (table.head || []).forEach(function (line) {
            line.forEach(function (h) {
                width = Math.max(width, h.col + h.colSpan);
                var day = dayOfHeader(h.text);
                if (!day || seenDay[day]) return;
                seenDay[day] = true;
                any = true;
                for (var c = h.col; c < h.col + h.colSpan; c++) map[c] = day;
            });
        });
        return any ? { map: map, width: width } : null;
    }

    var usable = [];
    for (var ti = 0; ti < tables.length; ti++) {
        var headInfo = headerOf(tables[ti]);
        if (headInfo) usable.push({ table: tables[ti], head: headInfo });
    }
    // 一张带星期表头的都没有：同上游按星期一到星期日，只认带课程的表
    for (var nh = 0; !usable.length && nh < tables.length; nh++) {
        var hasCards = (tables[nh].body || []).some(function (line) {
            return line.some(function (c) { return (c.cards || []).length > 0; });
        });
        if (hasCards) usable.push({ table: tables[nh], head: null });
    }
    if (!usable.length) {
        throw new Error('课表表头和预期不一样：认不出每一列是星期几');
    }
    var table = usable[0].table;
    var header = usable[0].head;
    var inferredDay = false;
    // 一个星期名都没认出、表头却写着字
    var unknownHead = !header && (table.head || []).some(function (line) { return line.some(function (h) { return h.filled; }); });
    var extraTables = usable.length - 1;

    var rows = table.body || [];
    if (!rows.length) {
        throw new Error('课表里没有节次行，无法识别');
    }

    // 网格（上游 parseTimetableToModel）：按浏览器的表格排版规则还原每个格子的实际列号（rowspan=0 一直跨到末行，colspan=0 当 1）
    var grid = [];
    for (var gr = 0; gr < rows.length; gr++) grid.push([]);
    var placed = [];
    var broken = [];
    for (var r = 0; r < rows.length; r++) {
        var column = 0;
        var rowCells = rows[r] || [];
        var line = [];
        for (var k = 0; k < rowCells.length; k++) {
            var cell = rowCells[k];
            while (grid[r][column]) column++;
            var tall = cell.rowSpan === 0 ? rows.length - r : Math.max(cell.rowSpan, 1);
            var wide = Math.min(Math.max(cell.colSpan, 1), 20);
            for (var rr = r; rr < Math.min(r + tall, rows.length); rr++) {
                for (var cc = column; cc < column + wide; cc++) {
                    if (grid[rr][cc]) broken[r] = true;
                    grid[rr][cc] = cell;
                }
            }
            line.push({ cell: cell, column: column, width: wide, height: tall });
            column += wide;
        }
        for (var fc = 0; fc < grid[r].length; fc++) {
            if (!grid[r][fc]) broken[r] = true;
        }
        placed.push(line);
    }

    // 能当「这张表一行有几列」依据的行：至少 3 格、不重叠
    var plain = [];
    for (var pr = 0; pr < rows.length; pr++) {
        if (placed[pr].length >= 3 && !broken[pr]) plain.push(pr);
    }

    // 数值最多的那个；并列时取离 near 最近的
    function commonest(values, near) {
        var tally = {};
        var best = null;
        values.forEach(function (v) { tally[v] = (tally[v] || 0) + 1; });
        values.forEach(function (v) {
            if (best === null || tally[v] > tally[best] || (tally[v] === tally[best] && Math.abs(v - near) < Math.abs(best - near))) best = v;
        });
        return best;
    }

    // 节次标签最靠右在第几列（按行取众数，个别错位的行带不偏）
    var labelCols = [];
    placed.forEach(function (spots) {
        var at = -1;
        spots.forEach(function (p) { if (p.cell.label) at = Math.max(at, p.column + p.width - 1); });
        if (at >= 0) labelCols.push(at);
    });
    var labelEnd = labelCols.length ? commonest(labelCols, 0) + 1 : 0;

    // dayMap：列号 → 表头写明的星期；firstDayCol：7 天从哪一列开始；headWidth：表头对应的总列数
    var dayMap = {};
    var firstDayCol = Math.max(labelEnd, 1);
    var headWidth = firstDayCol + 7;
    var knownCols = [];
    // 表头没盖住节次那几列：课的星期靠推断，要提醒核对
    var headShort = false;
    if (header) {
        var cols = Object.keys(header.map).map(Number).sort(function (x, y) { return x - y; });
        // 表头没带左上角那一格（或比正文少几个节次列）时整体右移
        var shift = labelEnd > cols[0] ? labelEnd - cols[0] : (cols[0] === 0 ? 1 : 0);
        cols.forEach(function (c) {
            dayMap[c + shift] = header.map[c];
            knownCols.push(c + shift);
        });
        headWidth = header.width + shift;
        headShort = shift > 0 && !(cols[0] === 0 && shift === 1);
        var k0 = knownCols[0];
        var d0 = dayMap[k0];
        firstDayCol = k0;
        if (d0 !== 7) {
            // 表头开头没写星期：按「周一起」往左推。再左边那一列有课、表头又没写星期日，就是「周日起」
            var lowest = Math.max(labelEnd, 1);
            var monday = k0 - (d0 - 1);
            if (monday >= lowest) firstDayCol = monday;
            var sunday = monday - 1;
            var hasSunday = knownCols.some(function (c) { return dayMap[c] === 7; });
            var used = placed.some(function (spots) {
                return spots.some(function (p) { return p.column === sunday && (p.cell.cards || []).length > 0; });
            });
            if (!hasSunday && sunday >= lowest && used) firstDayCol = sunday;
        }
    } else {
        for (var dn = 0; dn < 7; dn++) {
            dayMap[firstDayCol + dn] = dn + 1;
            knownCols.push(firstDayCol + dn);
        }
    }
    // 表头写明的星期是不是逐列连续的；连续才往没写的列上推
    var anchor = knownCols[0];
    var consecutive = knownCols.every(function (c) {
        return dayMap[c] === (dayMap[anchor] - 1 + c - anchor) % 7 + 1;
    });

    // 星期列的右边界：逐列连续时补足 7 天；表头每天占两列、中间空一列时到最后一个写了星期的列为止
    var lastKnown = Math.max.apply(null, knownCols);
    var dayEnd = consecutive ? Math.max(firstDayCol + 7, lastKnown + 1) : lastKnown + 1;

    // 一行应有几列：以表头为准。表头写满而各行整齐地停在周五或周六（整张表没排周末）时不算不一致。
    var widths = plain.map(function (p) { return grid[p].length; });
    var mode = widths.length ? commonest(widths, headWidth) : headWidth;
    var wanted = headWidth;
    if (mode < headWidth && widths.indexOf(headWidth) < 0) {
        var even = widths.length >= 2 && mode >= firstDayCol + 5 && widths.every(function (w) { return w === mode; });
        if (widths.indexOf(dayEnd) >= 0) wanted = dayEnd;
        else if (even) wanted = mode;
    }

    // 课在星期几，以页面把表格排出来后它所在的列为准（grid 就是按跨行跨列规则还原的列号），学生看到什么就导入什么。
    // 只有节次那几列和表头没有星期的列里的课点名不导入；格子数和表头对不上的行照页面位置导入，并提醒核对。
    var cells = [];
    var oddRows = 0;
    var oddNames = [];
    for (var sr = 0; sr < rows.length; sr++) {
        var odd = headShort || broken[sr] || grid[sr].length !== wanted;
        var placedCourse = false;
        // 格子数对不上、又一门课都没有的行（备注、午休）照旧整行忽略
        var hasCards = placed[sr].some(function (p) { return (p.cell.cards || []).length > 0; });
        for (var pk = 0; pk < placed[sr].length; pk++) {
            var spot = placed[sr][pk];
            var cards = spot.cell.cards || [];
            if (!cards.length) {
                if ((!odd || hasCards) && !spot.cell.label && spot.cell.hasText === true && spot.width < dayEnd - firstDayCol &&
                    spot.column >= firstDayCol && spot.column < dayEnd) unreadCells++;
                continue;
            }
            var span = [];
            var guessed = false;
            for (var sc = spot.column; sc < Math.min(spot.column + spot.width, dayEnd); sc++) {
                if (sc < firstDayCol) continue;
                if (dayMap[sc]) {
                    if (span.indexOf(dayMap[sc]) < 0) span.push(dayMap[sc]);
                } else if (consecutive) {
                    span.push((dayMap[anchor] - 1 + sc - anchor + 7) % 7 + 1);
                    guessed = true;
                }
            }
            if (spot.column < firstDayCol || !span.length) {
                var why = spot.column < firstDayCol ? 'grid' : 'extra';
                for (var lc = 0; lc < cards.length; lc++) noteDropped(clean(cards[lc].title), why);
                continue;
            }
            if (span.length > 1) mergedCells++;
            if (guessed) inferredDay = true;
            cells.push({ days: span, cards: cards });
            placedCourse = true;
            if (odd) {
                for (var oc = 0; oc < cards.length; oc++) {
                    var label = '「' + shortName(cards[oc].title) + '」';
                    if (oddNames.indexOf(label) < 0) oddNames.push(label);
                }
            }
        }
        if (odd && placedCourse) oddRows++;
    }

    // ---------- 课程详情（上游 parseCellAtomic）----------
    // 每条：课名 + 「老师：…」「地点：…」「时间：…」。读不出课名、没有时间、周次或节次写法认不出 → 跳过、计数、点名。
    var records = [];
    var recordSeen = {};
    var noTeacherNames = {};
    var noPlaceNames = {};
    var noTeacherCount = 0;
    var noPlaceCount = 0;
    var sampleNames = [];
    var maxPeriod = 0;
    for (var ci = 0; ci < cells.length; ci++) {
        var items = cells[ci].cards;
        for (var cj = 0; cj < items.length; cj++) {
            var name = clean(items[cj].title);
            var teacher = null;
            var position = null;
            var timeText = null;
            var details = items[cj].details || [];
            var gotTeacher = false;
            var gotPlace = false;
            for (var dj = 0; dj < details.length; dj++) {
                var field = DETAIL_FIELD.exec(clean(details[dj]));
                if (!field) continue;
                var value = clean(field[2]);
                if (field[1] === '老师' && !gotTeacher) {
                    gotTeacher = true;
                    teacher = value && !PLACEHOLDER.test(value) ? value : null;
                } else if (field[1] === '地点' && !gotPlace) {
                    gotPlace = true;
                    // 上游：地点是「()」（只有括号）时当作没有
                    position = /^[()（）\s]*$/.test(value) || PLACEHOLDER.test(value) ? null : value;
                } else if (field[1] === '时间' && timeText === null) {
                    timeText = value;
                }
            }
            if (!name) {
                noteDropped('', 'name');
                continue;
            }
            if (timeText === null) {
                noteDropped(name, 'notime');
                continue;
            }
            var parsed = timeOf(timeText);
            if (parsed.error) {
                noteDropped(name, parsed.error);
                continue;
            }
            for (var pf = 0; pf < parsed.fails.length; pf++) noteDropped(name, parsed.fails[pf].reason, parsed.fails[pf].text);
            droppedWeeks += parsed.over;
            bothMarks += parsed.both;
            noteGroups += parsed.notes;
            if (!noteSample && parsed.sample) noteSample = parsed.sample;
            if (!teacher) {
                if (!noTeacherNames[name]) {
                    noTeacherNames[name] = true;
                    noTeacherCount++;
                    if (sampleNames.indexOf(name) < 0) sampleNames.push(name);
                }
            }
            if (!position) {
                if (!noPlaceNames[name]) {
                    noPlaceNames[name] = true;
                    noPlaceCount++;
                    if (sampleNames.indexOf(name) < 0) sampleNames.push(name);
                }
            }
            for (var pi = 0; pi < parsed.pieces.length; pi++) {
                var piece = parsed.pieces[pi];
                for (var rg = 0; rg < piece.ranges.length; rg++) {
                    var start2 = piece.ranges[rg][0];
                    var end2 = piece.ranges[rg][1];
                    if (end2 > maxPeriod) maxPeriod = end2;
                    for (var di = 0; di < cells[ci].days.length; di++) {
                        var record = {
                            name: name,
                            teacher: teacher,
                            position: position,
                            day: cells[ci].days[di],
                            startSection: start2,
                            endSection: end2,
                            weeks: piece.weeks.slice()
                        };
                        var key = JSON.stringify([name, teacher, position, record.day, start2, end2, piece.weeks]);
                        if (recordSeen[key]) continue;
                        recordSeen[key] = true;
                        records.push(record);
                    }
                }
            }
        }
    }

    // ---- 同课合并（上游 mergeAndDistinctCourses）：同名、同老师、同地点、同星期，先按周拆开，每周内合并相邻或重叠的节次，
    //      再把节次相同的周收拢，最后每组周次切成极大段。
    function textCompare(x, y) {
        var a = x || '';
        var b = y || '';
        if (a < b) return -1;
        if (a > b) return 1;
        return 0;
    }

    function compareEntries(a, b) {
        return (a.day - b.day) || (a.startSection - b.startSection) || (a.endSection - b.endSection) ||
            textCompare(a.name, b.name) || textCompare(a.teacher, b.teacher) ||
            textCompare(a.position, b.position) || (a.startWeek - b.startWeek);
    }

    function mergeRecords(list) {
        var groups = {};
        var order = [];
        var i;
        for (i = 0; i < list.length; i++) {
            var rec = list[i];
            var gkey = JSON.stringify([rec.name, rec.teacher, rec.position, rec.day]);
            if (!groups[gkey]) {
                groups[gkey] = { rec: rec, weeks: {} };
                order.push(gkey);
            }
            var group = groups[gkey];
            for (var w = 0; w < rec.weeks.length; w++) {
                var wk = String(rec.weeks[w]);
                if (!group.weeks[wk]) group.weeks[wk] = [];
                group.weeks[wk].push([rec.startSection, rec.endSection]);
            }
        }
        var entries = [];
        for (var o = 0; o < order.length; o++) {
            var g = groups[order[o]];
            var weekKeys = Object.keys(g.weeks).sort(function (x, y) { return Number(x) - Number(y); });
            var sigs = {};
            var sigOrder = [];
            for (var wi = 0; wi < weekKeys.length; wi++) {
                var intervals = g.weeks[weekKeys[wi]].slice().sort(function (x, y) {
                    return x[0] - y[0] || x[1] - y[1];
                });
                var merged = [];
                for (var ii2 = 0; ii2 < intervals.length; ii2++) {
                    var last = merged[merged.length - 1];
                    if (last && intervals[ii2][0] <= last[1] + 1) {
                        last[1] = Math.max(last[1], intervals[ii2][1]);
                    } else {
                        merged.push([intervals[ii2][0], intervals[ii2][1]]);
                    }
                }
                for (var mi = 0; mi < merged.length; mi++) {
                    var sig = merged[mi][0] + ':' + merged[mi][1];
                    if (!sigs[sig]) {
                        sigs[sig] = { start: merged[mi][0], end: merged[mi][1], weeks: [] };
                        sigOrder.push(sig);
                    }
                    sigs[sig].weeks.push(Number(weekKeys[wi]));
                }
            }
            for (var si2 = 0; si2 < sigOrder.length; si2++) {
                var part = sigs[sigOrder[si2]];
                var runs = runsOf(part.weeks);
                for (var rn = 0; rn < runs.length; rn++) {
                    entries.push({
                        name: g.rec.name,
                        teacher: g.rec.teacher,
                        position: g.rec.position,
                        day: g.rec.day,
                        startSection: part.start,
                        endSection: part.end,
                        startWeek: runs[rn].start,
                        endWeek: runs[rn].end,
                        weekType: runs[rn].weekType
                    });
                }
            }
        }
        entries.sort(compareEntries);
        return entries;
    }

    if (!records.length) {
        if (dropReasons.length) {
            var tail = '。请把教务页面的课表截图反馈给空课';
            var why = [];
            for (var dr = 0; dr < dropReasons.length; dr++) why.push(dropText(dropReasons[dr]));
            // 只截中间的明细，末尾的处理办法必须完整
            throw new Error(clipText('本学期没有解析到任何课程：' + why.join('；'), MAX_WARNING_TEXT - tail.length) + tail);
        }
        if (unreadCells > 0) {
            throw new Error('本学期没有解析到任何课程：课表里有 ' + unreadCells +
                ' 个格子有内容，但认不出课程信息，可能是教务页面改了结构，请把课表截图反馈给空课');
        }
        throw new Error('本学期没有解析到任何课程：可能是还没排课，或教务页面改了结构（也可能登录状态已失效）');
    }

    var entries = mergeRecords(records);
    var courseMap = {};
    var courseOrder = [];
    for (var ei = 0; ei < entries.length; ei++) {
        var entry = entries[ei];
        var ckey = JSON.stringify([entry.name, entry.teacher]);
        if (!courseMap[ckey]) {
            courseMap[ckey] = { name: entry.name, teacher: entry.teacher, note: null, blocks: [] };
            courseOrder.push(ckey);
        }
        courseMap[ckey].blocks.push({
            dayOfWeek: entry.day,
            startPeriod: entry.startSection,
            endPeriod: entry.endSection,
            startWeek: entry.startWeek,
            endWeek: entry.endWeek,
            weekType: entry.weekType,
            location: entry.position
        });
    }
    var courses = [];
    var maxWeek = 0;
    for (var oi = 0; oi < courseOrder.length; oi++) {
        var item = courseMap[courseOrder[oi]];
        for (var bi = 0; bi < item.blocks.length; bi++) {
            if (item.blocks[bi].endWeek > maxWeek) maxWeek = item.blocks[bi].endWeek;
        }
        courses.push(item);
    }

    // ---------- 节次时间：写死的 11 节（逐节照抄上游）；用到第 12 节及以后时，在上一节下课后顺推（统一修订 H3）----------
    var periodTimes = [];
    for (var sp = 0; sp < SCHOOL_PERIOD_TIMES.length; sp++) {
        periodTimes.push({ periodIndex: sp + 1, start: SCHOOL_PERIOD_TIMES[sp].start, end: SCHOOL_PERIOD_TIMES[sp].end });
    }
    var filledPeriods = [];
    var uncoveredFrom = 0;
    for (var fp = SCHOOL_SLOT_COUNT + 1; fp <= maxPeriod; fp++) {
        var prevEnd = clockMinutes(periodTimes[periodTimes.length - 1].end);
        var nextStart = prevEnd + EXTEND_BREAK_MINUTES;
        var nextEnd = nextStart + EXTEND_CLASS_MINUTES;
        if (nextEnd > MAX_MINUTE) {
            uncoveredFrom = fp;
            break;
        }
        periodTimes.push({ periodIndex: fp, start: clockText(nextStart), end: clockText(nextEnd) });
        filledPeriods.push(fp);
    }

    // ---------- 学期名：教务给的学年学期文字 → 学期代码拼出的名字 ----------
    var termLabel = clean(termData.label);
    var termName = '';
    if (termLabel && TERM_CODE.test(termLabel)) termName = termNameFromCode(termLabel);
    else if (termLabel) termName = termLabel;
    if (!termName) termName = termNameFromCode(termCode);
    if (!termName) termName = SCHOOL_NAME + '当前学期';

    if (termData.guessed === true) {
        pushWarning('教务页面没有标出当前是哪一学期，已按学期下拉框里显示的「' + shortName(termName) + '」导入，请核对是不是要导入的学期');
    }

    if (unknownHead) {
        pushWarning('课表表头里没有认出星期几，已按从左到右是星期一到星期日导入，请对照教务系统核对上课日期');
    }
    if (inferredDay) {
        pushWarning('课表表头只写了一部分星期，其余列按从左到右的顺序推断是星期几，请对照教务系统核对上课日期');
    }

    // ---------- 教学周历：开学日期与学期总周数（上游 fetchSemesterInfo）----------
    // 周历的表：每个周一行，行首标签写「第N周」，其余格子是当周每天的日期（「09月07日」，没有年份）。
    var calendarRows = data.calendar && data.calendar.rows ? data.calendar.rows : [];

    function weekNumberOf(label) {
        var text = clean(label);
        var m = /第\s*([0-9]+|[一二三四五六七八九十]+)\s*周/.exec(text) || /^([0-9]+)$/.exec(text);
        if (!m) return 0;
        if (/^[0-9]/.test(m[1])) return parseInt(m[1], 10);
        var digits = '一二三四五六七八九';
        var ten = m[1].indexOf('十');
        if (ten < 0) return m[1].length === 1 ? digits.indexOf(m[1]) + 1 : 0;
        return (ten === 0 ? 1 : digits.indexOf(m[1].charAt(0)) + 1) * 10 +
            (ten === m[1].length - 1 ? 0 : digits.indexOf(m[1].charAt(ten + 1)) + 1);
    }

    // 一个格子里的日期 → { year, month, day }。优先认 title 或文字里带年份的写法，其次「MM月DD日」+ 学期代码推年份
    // （上游的推法：学年起始年，月份小于 8 的算下一年）；日期要真存在，认不出返回 null
    function dateOfCell(cell) {
        var text = clean(cell.title) + ' ' + clean(cell.text);
        var year = 0;
        var month = 0;
        var day = 0;
        var m = /(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日?/.exec(text);
        if (m) {
            year = parseInt(m[1], 10);
            month = parseInt(m[2], 10);
            day = parseInt(m[3], 10);
        } else {
            m = /(\d{1,2})\s*月\s*(\d{1,2})\s*日/.exec(text);
            if (!m) return null;
            month = parseInt(m[1], 10);
            day = parseInt(m[2], 10);
            // 按上游：8 月起用学年前一年；第三学期的 8 月在后一年（上游算前一年）。第二学期只认 1-4 月，不必单列
            year = parseInt(termCode.substring(0, 4), 10) + (termCode.charAt(10) === '3' || month < 8 ? 1 : 0);
        }
        if (month < 1 || month > 12 || day < 1 || day > 31) return null;
        var probe = new Date(Date.UTC(year, month - 1, day));
        if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) return null;
        return { year: year, month: month, day: day };
    }

    function isoOfDate(d) {
        return d.year + '-' + pad2(d.month) + '-' + pad2(d.day);
    }

    var calendarWeeks = 0;
    var week1Row = null;
    for (var cr = 0; cr < calendarRows.length; cr++) {
        var weekNo = weekNumberOf(calendarRows[cr].label);
        if (weekNo > calendarWeeks) calendarWeeks = weekNo;
        if (weekNo === 1 && !week1Row) week1Row = calendarRows[cr];
    }

    // 第 1 周第一天（上游 fetchSemesterInfo）：第一个带「MM月DD日」的格子减去它的下标；其余格子（含只写日号的）拿来核对
    var week1Start = null;
    var calendarOdd = false;
    var week1Cells = week1Row ? (week1Row.cells || []).slice(0, 7) : [];
    for (var wc = 0; wc < week1Cells.length && !week1Start; wc++) {
        var one = dateOfCell(week1Cells[wc]);
        if (one) week1Start = new Date(Date.UTC(one.year, one.month - 1, one.day - wc));
    }
    for (var ck = 0; week1Start && ck < week1Cells.length; ck++) {
        var expected = new Date(week1Start.getTime() + ck * 86400000);
        var full = dateOfCell(week1Cells[ck]);
        var bare = /^(\d{1,2})日?$/.exec(clean(week1Cells[ck].text));
        if (full) {
            if (full.month !== expected.getUTCMonth() + 1 || full.day !== expected.getUTCDate()) calendarOdd = true;
        } else if (bare && parseInt(bare[1], 10) !== expected.getUTCDate()) {
            calendarOdd = true;
        }
    }

    // 周历从星期日排起时，行里的星期一才是开学日；行里没有星期一才往前回退
    var startIso = '';
    var aligned = null;
    if (week1Start) {
        if (week1Start.getUTCDay() === 0 && week1Cells.length > 1) week1Start = new Date(week1Start.getTime() + 86400000);
        startIso = isoOfDate({ year: week1Start.getUTCFullYear(), month: week1Start.getUTCMonth() + 1, day: week1Start.getUTCDate() });
        aligned = mondayOf(startIso);
    }

    // 周历要和课表是同一个学期：页面写明的学期里没有本学期，或开学那个周一不在本学期该开学的月份，都不采用
    var stated = clean(data.calendar && data.calendar.term);
    var otherTerm = stated !== '' && stated.split(',').indexOf(termCode) < 0;
    var season = { '1': [0, 8, 10], '2': [1, 1, 4], '3': [1, 6, 8] }[termCode.charAt(10)];
    if (season && aligned) {
        var month1 = Number(aligned.substring(5, 7));
        if (Number(aligned.substring(0, 4)) !== parseInt(termCode.substring(0, 4), 10) + season[0] ||
            month1 < season[1] || month1 > season[2]) otherTerm = true;
    }
    if (otherTerm) {
        week1Start = null;
        calendarWeeks = 0;
    }

    var baseWeeks = calendarWeeks > 0 ? calendarWeeks : FALLBACK_TOTAL_WEEKS;
    var wantedWeeks = Math.max(baseWeeks, maxWeek);
    var totalWeeks = Math.min(wantedWeeks, MAX_WEEK);

    // 取不到（没有周历、没有第 1 周、没有带月份的格子、别的学期的周历）按提取时刻推算。推算值和真值长得一样，必须说明。
    var firstDay = null;
    if (week1Start) {
        firstDay = aligned;
        if (calendarOdd) {
            pushWarning('教务的教学周历里第 1 周的日期前后对不上，开学日期暂按 ' + firstDay + ' 导入，请在「学期管理」里核对');
        }
        if (firstDay !== startIso) {
            pushWarning('教务的教学周历里第 1 周从 ' + startIso + ' 开始，不是星期一；开学日期已往前对齐到 ' + firstDay +
                '，周次可能差一周，请在「学期管理」里核对');
        }
    } else {
        firstDay = mondayOf(data.now);
        if (!firstDay) throw new Error('无法确定今天的日期，无法推算开学日期，请重新导入');
        if (otherTerm) {
            pushWarning('教务还没有录入这个学期的教学周历（查到的是别的学期的），开学日期已按最近的周一（' + firstDay +
                '）推算，总周数暂按 ' + totalWeeks + ' 周，请在「学期管理」里核对');
        } else {
            pushWarning('开学日期无法从教务获取（教学周历没有取到第 1 周的日期），已按最近的周一（' + firstDay + '）推算，请在「学期管理」里核对');
        }
    }

    // ---------- 提醒 ----------
    var lastSlot = SCHOOL_PERIOD_TIMES[SCHOOL_PERIOD_TIMES.length - 1];
    if (calendarWeeks === 0 && !otherTerm) {
        pushWarning('教务没有给出学期总周数，已按 ' + FALLBACK_TOTAL_WEEKS + ' 周计' +
            (maxWeek > FALLBACK_TOTAL_WEEKS ? '（课表里有到第 ' + maxWeek + ' 周的课，已抬高到 ' + totalWeeks + ' 周）' : '') +
            '，请在「学期管理」里核对');
    }
    if (wantedWeeks > MAX_WEEK) {
        pushWarning('学期总周数算出来是 ' + wantedWeeks + ' 周，超过了上限 ' + MAX_WEEK + ' 周，已按 ' + MAX_WEEK + ' 周计，请在「学期管理」里核对');
    } else if (calendarWeeks > 0 && totalWeeks > calendarWeeks) {
        pushWarning('课表里有到第 ' + maxWeek + ' 周的课，比教务教学周历的 ' + calendarWeeks +
            ' 周多，学期总周数已按 ' + totalWeeks + ' 周计，请在「学期管理」里核对');
    }
    pushWarning('节次时间没有从教务系统读取，已按学校公布的 ' + SCHOOL_SLOT_COUNT + ' 节时间导入（第 1 节 ' +
        SCHOOL_PERIOD_TIMES[0].start + '-' + SCHOOL_PERIOD_TIMES[0].end + '，第 ' + SCHOOL_SLOT_COUNT + ' 节 ' +
        lastSlot.start + '-' + lastSlot.end + '），与实际不符时请在「学期管理」里核对');
    if (filledPeriods.length) {
        var fillText = filledPeriods.length === 1 ? ('第 ' + filledPeriods[0] + ' 节') :
            ('第 ' + filledPeriods[0] + '-' + filledPeriods[filledPeriods.length - 1] + ' 节');
        pushWarning('课表用到了' + fillText + '，学校公布的节次时间只到第 ' + SCHOOL_SLOT_COUNT +
            ' 节，已按上一节下课后课间 5 分钟、每节 45 分钟顺推补上，请在「学期管理」里核对');
    }
    if (uncoveredFrom > 0) {
        pushWarning('课表用到了第 ' + uncoveredFrom + ' 节及以后，顺推的时间会越过当天 23:59，' +
            '这些节次没有补上时间（课程已导入），请在「学期管理」里补上');
    }
    if (oddRows > 0) {
        pushWarning('有 ' + oddRows + ' 行的格子数和表头不一致，已按页面上显示的位置导入，请核对星期：' +
            oddNames.slice(0, 3).join('') + (oddNames.length > 3 ? '等' : ''));
    }
    for (var dw = 0; dw < dropReasons.length; dw++) {
        pushWarning(dropText(dropReasons[dw]) + '，请对照教务系统核对');
    }
    if (unreadCells > 0) {
        pushWarning('课表里有 ' + unreadCells + ' 个格子有内容，但认不出课程信息，这些格子没有导入，请对照教务系统核对');
    }
    if (extraTables > 0) {
        pushWarning('页面里有 ' + (extraTables + 1) + ' 张课表，只导入了第一张，请核对导入结果');
    }
    if (noTeacherCount > 0 || noPlaceCount > 0) {
        var lackParts = [];
        if (noTeacherCount > 0) lackParts.push(noTeacherCount + ' 门课没给上课教师');
        if (noPlaceCount > 0) lackParts.push(noPlaceCount + ' 门课没给上课地点');
        var shownNames = [];
        for (var sn = 0; sn < sampleNames.length && sn < 3; sn++) shownNames.push(shortName(sampleNames[sn]));
        var emptyText = noTeacherCount > 0 && noPlaceCount > 0 ? '教师或地点暂时空着' :
            (noTeacherCount > 0 ? '教师暂时空着' : '上课地点暂时空着');
        pushWarning('有 ' + lackParts.join('、') + '（例如 ' + shownNames.join('、') + '）：已照常导入，' + emptyText +
            '，可在「编辑课程」里补上');
    }
    if (droppedWeeks > 0) {
        pushWarning('有 ' + droppedWeeks + ' 个周次超过第 ' + MAX_WEEK + ' 周，这些周次没有导入');
    }
    if (noteGroups > 0) {
        pushWarning('有 ' + noteGroups + ' 处周次的写法不是常见格式（如「' + clipText(noteSample, 30) + '」），请对照教务系统核对这几门课的周次');
    }
    if (bothMarks > 0) {
        pushWarning('有 ' + bothMarks + ' 处周次里「单」「双」同时出现（如「1-16周(单双周)」），已按每周都上处理，请核对');
    }
    if (mergedCells > 0) {
        pushWarning('有 ' + mergedCells + ' 处课占了连续几天的格子，这些课被同时放进了这几天，请核对导入结果');
    }

    var term = {
        name: termName,
        firstDay: firstDay,
        totalWeeks: totalWeeks,
        periodTimes: periodTimes,
        courses: courses
    };

    return JSON.stringify({
        specVersion: 1,
        kind: 'schedule',
        ocrAssisted: false,
        warnings: finalWarnings(),
        terms: [term]
    });
})()
