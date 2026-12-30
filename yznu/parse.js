(function () {
    // 长江师范学院 课表解析（强智科技 /jsxsd/ 学生端理论课表）。
    // 移植自 shiguang_warehouse 的 YZNU/yznu_01.js（MIT，上游作者 RunRunxka）
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse
    // 上游快照 6e802a4（2026-12-28），脚本提交 6ece9ae。
    // 卡片切分与字段白名单（parseBlock）、周次与节次（parseTime）、同课合并（mergeCourses）照上游判据重写，降到 ES5。
    //
    // 移植改动（逐条对得上 AUDIT.md）：
    //   ① 单张卡片坏了不整次失败（上游任何一条不合格就整次报错）：跳过这一条，同一原因合成一条提醒；全部不合格才报错；
    //   ② 周次上限 30（载荷规范），超过的周次截掉并提醒；
    //   ③ 周次用批次统一的 weeksOf；节次认连写、空格分隔；几段各自判断，用不上的段点名；
    //      缺老师或教室、带认不出内容的卡片照常导入（后者提醒）；
    //   ④ 超出 10 节的节次顺延推算节次时间并提醒（上游报错）；
    //   ⑤ 教学周历取不到、对不上所选学期或周号与日期矛盾时，开学日与总周数兜底并提醒（上游直接失败）；
    //      周号认不出的行按日期推算；从周日排起也取周一；第 1 周日期不是周一时回退到周一；
    //   ⑥ 教师、地点为占位词（未知、暂无、待定……）时留空（null）；
    //   ⑦ 同课合并沿用上游：同一周内只合并相交的节次，相邻的独立排课保留；
    //   ⑧ 学期只认页面选中的那一学期（extract 已不弹窗），没标选中时用下拉框当前项并提醒；
    //   ⑨ 学分、考试、备注不读、不导入。
    //
    // 输入是 extract.js 交出来的原始结构（纯函数，CI 的 Rhino 里没有 DOM），形状：
    //   { source, now, term, termSource, blocks: [ { day, cell, tokens: [ {t:'t',v} | {t:'s'} | {t:'f',title,v} | {t:'b'} | {t:'n'} ] } ], calendar }
    var data = JSON.parse(__ncInput);

    // 节次时间：照上游的 10 节表（上游 runImportFlow 的 slots）
    var SLOTS = [
        { periodIndex: 1, start: '08:20', end: '09:05' },
        { periodIndex: 2, start: '09:15', end: '10:00' },
        { periodIndex: 3, start: '10:20', end: '11:05' },
        { periodIndex: 4, start: '11:15', end: '12:00' },
        { periodIndex: 5, start: '14:20', end: '15:05' },
        { periodIndex: 6, start: '15:15', end: '16:00' },
        { periodIndex: 7, start: '16:10', end: '16:55' },
        { periodIndex: 8, start: '17:15', end: '18:00' },
        { periodIndex: 9, start: '19:00', end: '19:45' },
        { periodIndex: 10, start: '19:55', end: '20:40' }
    ];
    var MAX_WEEK = 30;
    var FALLBACK_TOTAL_WEEKS = 20;
    var MAX_WARNING_TEXT = 200;
    var SCHOOL_NAME = '长江师范学院';
    var FIELD_TEACHER = '老师';
    var FIELD_TIME = '周次(节次)';
    var FIELD_PLACE = '教室';
    var TERM_CODE = /^(\d{4})-(\d{4})-(\d)$/;
    var CN_DATE = /^(\d{4})年(\d{1,2})月(\d{1,2})日?$/;
    // 教师、地点的占位词：拿不到就留空，不写「未知」
    var PLACEHOLDER = /^(<待定>|未知(教师|老师|地点|教室)?|暂无(教师|老师|地点|教室)?|待定(教师|老师|地点|教室)?|无|未指定|未安排|空)$/;

    var warnings = [];
    // 跳过的安排按原因归组：{ why, count, names, seen }
    var dropped = [];
    // 下面几项都按课名归并，同一门课只点名一次
    // partial / noteNames 存完整课名，Text 存每门课的几处原文
    var partial = [];
    var partialText = {};
    var overNames = [];
    var unknownNames = [];
    var noteNames = [];
    var noteText = {};
    var bothNames = [];
    // 同一格里几份内容的老师或教室配不齐的课
    var unsureNames = [];

    function clean(value) {
        return String(value === null || value === undefined ? '' : value).replace(/\s+/g, ' ').trim();
    }

    function clipText(text, max) {
        var one = String(text);
        if (one.length <= max) return one;
        var head = one.substring(0, max - 1);
        var last = head.charCodeAt(head.length - 1);
        if (last >= 0xD800 && last <= 0xDBFF) head = head.substring(0, head.length - 1);
        return head + '…';
    }

    function pushWarning(message) {
        warnings.push(clipText(message, MAX_WARNING_TEXT));
    }

    // 最多 20 条：多出来时前 19 条照出，第 20 条写还有几条没显示
    function capped(list) {
        if (list.length <= 20) return list;
        return list.slice(0, 19).concat('另有 ' + (list.length - 19) + ' 条提醒没有显示，请对照教务课表核对');
    }

    function pad2(n) {
        return (n < 10 ? '0' : '') + n;
    }

    // 用 UTC 算日期，避免本地时区把日期挪一天
    function isoOfParts(y, m, d) {
        var t = new Date(Date.UTC(y, m - 1, d));
        if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null;
        return y + '-' + pad2(m) + '-' + pad2(d);
    }

    // 某天所在那一周的周一（ISO 串 yyyy-MM-dd）
    function mondayOf(iso) {
        var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
        if (!m) return null;
        var t = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
        var back = (t.getUTCDay() + 6) % 7;
        t = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3] - back));
        return t.getUTCFullYear() + '-' + pad2(t.getUTCMonth() + 1) + '-' + pad2(t.getUTCDate());
    }

    var BAD_FORM = '周次或节次的写法没认出来';

    // 一段节次 → 区间列表。"1-4" 是区间；"1-2-5-6"、"1 2 5 6" 是连写，按相邻的节拆段；写法不对返回 null
    function rangesOf(text, listed) {
        if (!/^\d{1,2}(-\d{1,2})*$/.test(text)) return null;
        var nums = text.split('-').map(Number);
        if (nums[0] < 1) return null;
        if (nums.length === 2 && !listed) return nums[1] < nums[0] ? null : [nums];
        var ranges = [[nums[0], nums[0]]];
        for (var n = 1; n < nums.length; n++) {
            if (nums[n] <= nums[n - 1]) return null;
            var last = ranges[ranges.length - 1];
            if (nums[n] === last[1] + 1) last[1] = nums[n];
            else ranges.push([nums[n], nums[n]]);
        }
        return ranges;
    }

    // 节次串：逗号分段，段内空格也是分隔。返回 { ranges, bad: [认不出的段] }
    function sectionsOf(text) {
        var out = { ranges: [], bad: [] };
        var parts = text.replace(/\s*-\s*/g, '-').split(',');
        for (var i = 0; i < parts.length; i++) {
            if (!clean(parts[i])) continue;
            var tokens = clean(parts[i]).split(' ');
            var listed = tokens.length > 1 && /^[\d ]+$/.test(clean(parts[i]));
            if (listed) tokens = [tokens.join('-')];
            for (var t = 0; t < tokens.length; t++) {
                var ranges = rangesOf(tokens[t], listed);
                if (ranges) out.ranges = out.ranges.concat(ranges);
                else out.bad.push(tokens[t]);
            }
        }
        return out;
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

    function addUnique(list, text) {
        if (list.indexOf(text) < 0) list.push(text);
    }

    // 全角字符、各种方括号、写在圆括号里的节次换成统一写法。逐字替换，长度不变，下标能对回页面原文
    function unify(text) {
        return text.replace(/[\uFF01-\uFF5E]/g, function (c) {
            return String.fromCharCode(c.charCodeAt(0) - 0xFEE0);
        }).replace(/[【〔]/g, '[').replace(/[】〕]/g, ']')
            .replace(/\((\s*第?\s*\d[\d\s,，、\-~至到第节]*节\s*)\)/g, '[$1]');
    }

    // 时间串是一组或几组「周次[节次]」，逐组解析；后面紧跟着的「[节次]」沿用前一组的周次。
    // parts 是认出来的组，missing 是没能用上的部分，notes 是要请学生核对的写法（都引页面原文）；一组都用不上时给 why
    function parseTime(text) {
        var raw = clean(text);
        var whole = unify(raw);
        // 「[01-02节]1-16(周)」：节次写在前面、只有一组时，换回常见顺序
        var front = /^(\[[^\[\]]*节\s*\])\s*[^\[\]]+$/.exec(whole);
        if (front && !weeksOf(raw.slice(front[1].length)).error) {
            raw = raw.slice(front[1].length).replace(/^\s+/, '') + raw.slice(0, front[1].length);
            whole = unify(raw);
        }
        var re = /\[([^\[\]]*)节\s*\]/g;
        var out = { parts: [], over: 0, both: false, notes: [], missing: [] };
        var whys = [];
        var lost = false;
        var weekText = null;
        var at = 0;
        var m;
        while ((m = re.exec(whole)) !== null) {
            var own = raw.slice(at, m.index).replace(/^[\s,，、;；]+|[\s,，、;；]+$/g, '');
            at = re.lastIndex;
            if (own || weekText === null) weekText = own;
            var got = weeksOf(weekText);
            out.over += got.over;
            // 原因已经是「写法没认出来」时不用再说一遍
            if (got.lost.length && got.error && got.error !== 'bad') lost = true;
            if (got.error) {
                addUnique(whys, got.error === 'over' ? '周次全部超过第 ' + MAX_WEEK + ' 周' :
                    (got.error === 'except' ? '写明了某几周不上，没法照周次导入' : (got.error === 'empty' ? '没写周次' : BAD_FORM)));
                if (got.error !== 'over' || got.lost.length) addUnique(out.missing, weekText ? '周次 ' + weekText : '没写周次的一段');
                continue;
            }
            var inner = m[1].replace(/[第节]/g, '').replace(/[，、]/g, ',').replace(/[\u2010-\u2015\u2212~至到]/g, '-');
            var sections = sectionsOf(clean(inner));
            var page = raw.slice(m.index, at);
            if (sections.bad.length) addUnique(out.missing, '节次 ' + page);
            if (!sections.ranges.length) {
                addUnique(whys, BAD_FORM);
                continue;
            }
            if (got.lost.length) addUnique(out.missing, '周次 ' + weekText);
            else if (got.note) addUnique(out.notes, weekText);
            out.both = out.both || got.both;
            out.parts.push({ weeks: got.weeks, ranges: sections.ranges });
            // 紧跟在这一组后面、写明停课调课的文字只算这一组的：这一组不导入
            var after = /^\s*([^,，、;；\[\]\s]+)(?=$|[\s,，、;；])/.exec(raw.slice(at));
            if (after && weeksOf('1周 ' + after[1]).error === 'except') {
                out.parts.pop();
                addUnique(whys, '写明了某几周不上，没法照周次导入');
                addUnique(out.missing, '周次 ' + weekText + page + after[1]);
                at += after[0].length;
                re.lastIndex = at;
            }
        }
        if (!at) return { why: BAD_FORM };
        var rest = raw.slice(at).replace(/^[\s,，、;；]+|[\s,，、;；]+$/g, '');
        if (rest) {
            // 末尾多出的文字：说了停课调课或只有周次没有节次的，那一段没导入；别的只请核对
            var tail = weeksOf(rest);
            if (tail.error === 'except' || weeksOf('1周 ' + rest).error === 'except') {
                // 这段停课说明说的若是已经认出的周次（或没写哪几周），整条不导入；说的是另一段周次才照导其余部分
                var named = weeksOf(rest.replace(/停课|调课|调休|取消|不上|停上|放假|停/g, ''));
                var apart = !named.error && !out.parts.some(function (part) {
                    return named.weeks.some(function (w) { return part.weeks.indexOf(w) >= 0; });
                });
                if (!apart) return { why: '写明了某几周不上，没法照周次导入' };
                addUnique(out.missing, rest);
                addUnique(whys, '写明了某几周不上，没法照周次导入');
            } else if (!tail.error && /周/.test(rest)) {
                addUnique(out.missing, rest + ' 没写节次，没有导入');
            } else addUnique(out.notes, rest);
        }
        if (!out.parts.length) return { why: (whys.sort().join('；') || BAD_FORM) + (lost ? '，另有读不出的部分' : '') };
        return out;
    }

    function minutesOf(text) {
        return Number(text.substring(0, 2)) * 60 + Number(text.substring(3));
    }

    function hhmm(minutes) {
        return pad2(Math.floor(minutes / 60)) + ':' + pad2(minutes % 60);
    }

    // 学校只给 10 节（到 20:40）。内置 12 节表的第 11 节 20:20 开始、接不上，所以后面一律按课间 5 分钟、每节 45 分钟顺推，不过 23:59
    function periodTable() {
        var table = SLOTS.slice();
        for (;;) {
            var no = table.length + 1;
            var start = minutesOf(table[table.length - 1].end) + 5;
            if (start + 45 > 1439) return table;
            table.push({ periodIndex: no, start: hhmm(start), end: hhmm(start + 45) });
        }
    }

    // 占位词 → null；拿不到值也是 null
    function realValue(v) {
        var s = clean(v);
        if (!s || PLACEHOLDER.test(s)) return null;
        return s;
    }

    // 升序周次拆成极大段：连续 → ALL；隔周且起点为奇数 → ODD；隔周且起点为偶数 → EVEN；落单 → ALL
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

    // name 传 null 表示这一处连课名都没有交出来，只计数；place 相同的同一处只算一次
    function noteDropped(name, why, place) {
        var group = null;
        for (var i = 0; i < dropped.length; i++) {
            if (dropped[i].why === why) group = dropped[i];
        }
        if (!group) {
            group = { why: why, count: 0, names: [], seen: [] };
            dropped.push(group);
        }
        if (name !== null) {
            if (group.seen.indexOf(place) >= 0) return;
            group.seen.push(place);
            addUnique(group.names, name || '(没认出课名)');
        }
        group.count++;
    }

    function namesText(names) {
        return names.slice(0, 3).map(function (n) { return clipText(n, 20); }).join('、') + (names.length > 3 ? ' 等' : '');
    }

    // 把一格的片段按分隔线切成卡片。bad 表示卡片里有认不出的内容，noTime 表示只交来了「这里有一张没有上课时间的卡片」
    function cardsOf(tokens, cards) {
        var cur = { names: [], fields: {}, bad: false, twoTimes: false, noTime: false };
        function finish() {
            var empty = !cur.names.length && !Object.keys(cur.fields).length && !cur.bad && !cur.noTime;
            if (!empty) cards.push(cur);
            cur = { names: [], fields: {}, bad: false, twoTimes: false, noTime: false };
        }
        for (var i = 0; i < tokens.length; i++) {
            var tk = tokens[i];
            if (tk.t === 's') finish();
            else if (tk.t === 'n') cur.noTime = true;
            else if (tk.t === 't') cur.names.push(clean(tk.v));
            else if (tk.t === 'f' && (tk.title === FIELD_TEACHER || tk.title === FIELD_TIME || tk.title === FIELD_PLACE)) {
                if (cur.fields.hasOwnProperty(tk.title)) {
                    cur.bad = true;
                    if (tk.title === FIELD_TIME && cur.fields[tk.title] !== clean(tk.v)) cur.twoTimes = true;
                } else cur.fields[tk.title] = clean(tk.v);
            } else cur.bad = true;
        }
        finish();
    }

    // 课表格子 → 课程记录（每个节次区间一条）。用不上的卡片跳过并归组
    function recordsOf(blocks, lastPeriod) {
        var records = [];
        for (var bi = 0; bi < blocks.length; bi++) {
            var block = blocks[bi];
            var cell = block.cell >= 0 ? block.cell : 'b' + bi;
            var cards = [];
            cardsOf(block.tokens || [], cards);
            for (var ci = 0; ci < cards.length; ci++) {
                var card = cards[ci];
                var name = clean(card.names.join(' '));
                var place = cell + '|' + name + '|' + card.fields[FIELD_TIME];
                if (card.noTime) {
                    noteDropped(null, '没认出上课时间');
                    continue;
                }
                if (!(block.day >= 1 && block.day <= 7)) {
                    noteDropped(name, '没认出是星期几', place);
                    continue;
                }
                if (!name || !card.fields.hasOwnProperty(FIELD_TIME) || card.twoTimes) {
                    noteDropped(name, card.bad ? '卡片里有认不出的内容' : (!name ? '没认出课名' : '没认出上课时间'), place);
                    continue;
                }
                var parsed = parseTime(card.fields[FIELD_TIME]);
                if (parsed.why) {
                    noteDropped(name, parsed.why, place);
                    continue;
                }
                var missing = parsed.missing;
                var used = 0;
                for (var pi = 0; pi < parsed.parts.length; pi++) {
                    var part = parsed.parts[pi];
                    for (var ri = 0; ri < part.ranges.length; ri++) {
                        if (part.ranges[ri][1] > lastPeriod) {
                            addUnique(missing, '节次 ' + (part.ranges[ri][0] === part.ranges[ri][1] ? part.ranges[ri][0] : part.ranges[ri].join('-')));
                            continue;
                        }
                        used++;
                        records.push({
                            name: name,
                            teacher: realValue(card.fields[FIELD_TEACHER]),
                            position: realValue(card.fields[FIELD_PLACE]),
                            day: block.day,
                            start: part.ranges[ri][0],
                            end: part.ranges[ri][1],
                            weeks: part.weeks,
                            cell: cell
                        });
                    }
                }
                if (!used) {
                    noteDropped(name, '节次超出一天能排的范围', place);
                    continue;
                }
                if (missing.length) {
                    addUnique(partial, name);
                    partialText[name] = partialText[name] || [];
                    addUnique(partialText[name], missing.join('、'));
                }
                if (parsed.over) addUnique(overNames, name);
                if (card.bad) addUnique(unknownNames, name);
                // 单双同写只出下面那一条，不再按写法不常见重复提醒
                if (parsed.both) addUnique(bothNames, name);
                else if (parsed.notes.length) {
                    addUnique(noteNames, name);
                    noteText[name] = noteText[name] || [];
                    addUnique(noteText[name], parsed.notes.join(' '));
                }
            }
        }
        return records;
    }

    // 强智一格里常有默认隐藏和可见两份详情。只在同一格里合并：内容完全相同的算一份；
    // 课名、星期、上课的周与节都相同、一方缺老师或教室且彼此是唯一能配的，合成内容全的那条。
    // 老师或教室两边都有而不同的是两个教学班，都保留；能配的不止一个时都保留并提醒。结果与出现顺序无关
    function mergeCopies(records) {
        var items = [];
        var byKey = {};
        records.forEach(function (r) {
            var key = JSON.stringify([r.cell, r.name, r.day, r.teacher, r.position]);
            if (!byKey[key]) {
                byKey[key] = { rec: r, list: [], slots: {} };
                items.push(byKey[key]);
            }
            byKey[key].list.push(r);
            r.weeks.forEach(function (w) {
                for (var n = r.start; n <= r.end; n++) byKey[key].slots[w + ':' + n] = true;
            });
        });
        items.forEach(function (it) {
            it.time = Object.keys(it.slots).sort().join();
        });
        // 同一格里同一门课，老师、教室两边不打架（缺的一方算合得上）
        function compatible(a, b) {
            return a.rec.cell === b.rec.cell && a.rec.name === b.rec.name && a.rec.day === b.rec.day &&
                (!a.rec.teacher || !b.rec.teacher || a.rec.teacher === b.rec.teacher) &&
                (!a.rec.position || !b.rec.position || a.rec.position === b.rec.position);
        }
        function fits(a, b) {
            return a !== b && a.time === b.time && compatible(a, b);
        }
        // 缺老师或教室、时间只和另一份对上一部分：两条都留，请学生核对
        items.forEach(function (a) {
            var partly = items.some(function (b) {
                return a !== b && a.time !== b.time && compatible(a, b) && Object.keys(a.slots).some(function (s) { return b.slots[s]; });
            });
            if (partly) addUnique(unsureNames, a.rec.name);
        });
        items.forEach(function (it) {
            it.mates = items.filter(function (other) { return fits(it, other); });
        });
        items.forEach(function (it) {
            if (!it.mates.length) return;
            var mate = it.mates[0];
            if (it.mates.length > 1 || mate.mates.length > 1) {
                addUnique(unsureNames, it.rec.name);
                return;
            }
            var teacher = it.rec.teacher || mate.rec.teacher;
            var position = it.rec.position || mate.rec.position;
            it.list.concat(mate.list).forEach(function (r) {
                r.teacher = teacher;
                r.position = position;
            });
        });
        return records;
    }

    // 同课合并（上游 mergeCourses）：同名、同老师、同地点、同星期分组；组内每周只合并相交的节次；节次相同的周收拢后切成极大段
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
            var weeks = groups[gkey].weeks;
            for (var w = 0; w < rec.weeks.length; w++) {
                var wk = String(rec.weeks[w]);
                if (!weeks[wk]) weeks[wk] = [];
                weeks[wk].push([rec.start, rec.end]);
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
                for (var ii = 0; ii < intervals.length; ii++) {
                    var last = merged[merged.length - 1];
                    if (last && intervals[ii][0] <= last[1]) last[1] = Math.max(last[1], intervals[ii][1]);
                    else merged.push([intervals[ii][0], intervals[ii][1]]);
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
            for (var si = 0; si < sigOrder.length; si++) {
                var part = sigs[sigOrder[si]];
                var runs = runsOf(part.weeks);
                for (var rn = 0; rn < runs.length; rn++) {
                    entries.push({
                        name: g.rec.name,
                        teacher: g.rec.teacher,
                        position: g.rec.position,
                        day: g.rec.day,
                        start: part.start,
                        end: part.end,
                        startWeek: runs[rn].start,
                        endWeek: runs[rn].end,
                        weekType: runs[rn].weekType
                    });
                }
            }
        }
        return entries;
    }

    var DAY_MS = 86400000;

    function dayNumber(text) {
        var m = CN_DATE.exec(clean(text));
        var iso = m ? isoOfParts(Number(m[1]), Number(m[2]), Number(m[3])) : null;
        return iso ? Date.parse(iso + 'T00:00:00Z') / DAY_MS : null;
    }

    function isoOfDay(n) {
        return new Date(n * DAY_MS).toISOString().substring(0, 10);
    }

    // 一行的日期：优先星期一那一格；没有就用别的格子推到星期一
    function rowMonday(row, monCol) {
        var own = row[monCol] ? dayNumber(row[monCol].title) : null;
        if (own !== null) return { day: own, own: true };
        for (var c = 1; c < row.length; c++) {
            var n = dayNumber(row[c].title);
            if (n !== null) return { day: n - (c - monCol), own: false };
        }
        return null;
    }

    function mondayNumber(day) {
        return day - (new Date(day * DAY_MS).getUTCDay() + 6) % 7;
    }

    // 教学周历：标题写明的学期、第 1 周落在该学期开学的月份、每行的周号与日期互相对得上（按日期所在的那一周比）。
    // 有日期没周号的行：落在写明的周号范围内的补上空缺，之前和之后的（报到、寒假）忽略。
    // 对不上返回 null，前后矛盾返回 { conflict }（由调用方兜底并提醒）
    function calendarOf(cal, sy, ey, half) {
        if (!cal || !cal.rows || !cal.rows.length) return null;
        if (cal.heading !== sy + '-' + ey + '学年第' + half + '学期教学周历') return null;
        var header = cal.rows[0];
        var monCol = 0;
        for (var h = 1; h < header.length; h++) {
            if (clean(header[h].text) === '星期一') monCol = h;
        }
        if (!monCol) return null;
        var rows = cal.rows.slice(1).map(function (row) {
            var text = row[0] ? clean(row[0].text) : '';
            var date = rowMonday(row, monCol);
            return { week: /^\d+$/.test(text) ? Number(text) : null, date: date, monday: date ? mondayNumber(date.day) : null };
        }).filter(function (row) { return row.week !== null || row.date; });
        var written = 0;
        var i;
        for (i = 0; i < rows.length; i++) {
            if (rows[i].week !== null) written = Math.max(written, rows[i].week);
        }
        // 一个周号都没有：按日期推，最早的那一行算第 1 周
        if (!written) {
            var earliest = null;
            for (i = 0; i < rows.length; i++) {
                if (earliest === null || rows[i].monday < earliest) earliest = rows[i].monday;
            }
            rows.forEach(function (row) { row.week = (row.monday - earliest) / 7 + 1; });
            rows.sort(function (a, b) { return a.week - b.week; });
        }
        // 按页面顺序走：周号要递增且连续；缺的周号由中间没写周号的行补上，再多出来的那种行是假期，
        // 假期之后的周号比日期顺延相应几周是正常的。首尾多出的无周号行（报到、寒假）不算
        var conflict = { conflict: true };
        var pending = [];
        var holidays = 0;
        var shifted = false;
        var last = 0;
        var lastDated = null;
        var one = null;
        for (i = 0; i < rows.length; i++) {
            var week = rows[i].week;
            if (week === null) {
                pending.push(rows[i]);
                continue;
            }
            var gap = week - last - 1;
            if (gap < 0 || gap > pending.length || week < 1) return conflict;
            if (last === 0 && gap > 0) pending = pending.slice(pending.length - gap);
            if (last === 0 && gap === 0) pending = [];
            if (week === 1) one = rows[i];
            else if (last === 0) one = pending[0];
            holidays += pending.length - gap;
            if (rows[i].date) {
                if (lastDated) {
                    var moved = (rows[i].monday - lastDated.monday) / 7 - (week - lastDated.week);
                    if (moved !== 0 && moved !== holidays) return conflict;
                    if (moved) shifted = true;
                }
                lastDated = { week: week, monday: rows[i].monday };
                holidays = 0;
            }
            pending = [];
            last = week;
        }
        if (!one || !one.date) return null;
        var total = last;
        var first = one.monday;
        var own = one.date.own;
        var raw = one.date.day;
        var year = Number(isoOfDay(raw).substring(0, 4));
        var month = Number(isoOfDay(raw).substring(5, 7));
        var fits = half === '1' ? year === Number(sy) && month >= 8 && month <= 10 :
            year === Number(ey) && (half === '2' ? month >= 1 && month <= 4 : half === '3' && month >= 6 && month <= 8);
        return fits ? { firstDay: isoOfDay(first), weeks: total, noMonday: !own, offDay: own && raw !== first, shifted: shifted } : null;
    }

    function termNameOf(code) {
        var m = TERM_CODE.exec(code);
        if (!m) return '';
        var tail = { '1': '第一学期', '2': '第二学期', '3': '第三学期' }[m[3]] || ('第' + m[3] + '学期');
        return m[1] + '-' + m[2] + '学年' + tail;
    }

    function run() {
        var code = clean(data.term);
        var m = TERM_CODE.exec(code);
        var table = periodTable();
        var records = mergeCopies(recordsOf(data.blocks || [], table.length));
        if (!records.length) {
            if (dropped.length) {
                var head = '本学期的课一门也没能导入：';
                var tail = '。请把教务页面的课表截图反馈给空课';
                var list = dropped.map(function (g) {
                    return (g.names.length ? namesText(g.names) : '有 ' + g.count + ' 处') + '（' + g.why + '）';
                }).join('；');
                throw new Error(head + clipText(list, MAX_WARNING_TEXT - head.length - tail.length) + tail);
            }
            throw new Error('本学期没有解析到任何课程：可能是还没排课，或教务页面改了结构（也可能登录状态已失效）');
        }

        var entries = mergeRecords(records);
        var courseMap = {};
        var courseOrder = [];
        var maxWeek = 0;
        for (var ei = 0; ei < entries.length; ei++) {
            var e = entries[ei];
            var ckey = JSON.stringify([e.name, e.teacher]);
            if (!courseMap[ckey]) {
                courseMap[ckey] = { name: e.name, teacher: e.teacher, note: null, blocks: [] };
                courseOrder.push(ckey);
            }
            courseMap[ckey].blocks.push({
                dayOfWeek: e.day,
                startPeriod: e.start,
                endPeriod: e.end,
                startWeek: e.startWeek,
                endWeek: e.endWeek,
                weekType: e.weekType,
                location: e.position
            });
            if (e.endWeek > maxWeek) maxWeek = e.endWeek;
        }
        var courses = courseOrder.map(function (k) { return courseMap[k]; });

        // 学期名：页面选中的学期；没标选中时按下拉框当前项并提醒
        var termName = termNameOf(code);
        if (!termName) {
            termName = SCHOOL_NAME + '当前学期';
            pushWarning('没能识别出学年学期的名字，学期名已用「' + termName + '」占位，请在「学期管理」里改名');
        }
        if (data.termSource === 'guessed') {
            pushWarning('教务页面没有标出当前选中的学期，已按下拉框当前显示的（' + termName + '）导入，请核对是不是这张课表的学期');
        }

        // 开学日与总周数：教学周历优先；取不到或对不上就推算并提醒
        var cal = m ? calendarOf(data.calendar, m[1], m[2], m[3]) : null;
        var conflict = !!(cal && cal.conflict);
        if (conflict) cal = null;
        var firstDay;
        if (cal) {
            firstDay = cal.firstDay;
            if (cal.noMonday) {
                pushWarning('教学周历第 1 周没有星期一的日期，开学日期已按那一周的周一（' + firstDay + '）计，请在「学期管理」里核对');
            } else if (cal.offDay) {
                pushWarning('教学周历「星期一」那一列的日期不是周一，开学日期已按那一周的周一（' + firstDay + '）计，请在「学期管理」里核对');
            }
        } else {
            firstDay = mondayOf(data.now);
            if (!firstDay) throw new Error('无法确定今天的日期，无法推算开学日期，请重新导入');
            pushWarning((conflict ? '教学周历前后矛盾，没有采用' : '教学周历没有取到或与所选学期对不上') +
                '，开学日期已按最近的周一（' + firstDay + '）推算，请在「学期管理」里核对');
        }
        if (cal && cal.shifted) pushWarning('教学周历中间有假期行，周次日期往后顺延了，开学日期按第 1 周计，请在「学期管理」里核对');
        // 总周数只出一条提醒
        var base = cal ? cal.weeks : FALLBACK_TOTAL_WEEKS;
        var totalWeeks = Math.min(Math.max(base, maxWeek), MAX_WEEK);
        var totalNote = '';
        if (!cal) {
            totalNote = (conflict ? '教学周历没有采用' : '教务没有给出学期总周数') + (maxWeek > base ? '，课表里最晚到第 ' + maxWeek + ' 周' : '');
        } else if (base > MAX_WEEK) {
            totalNote = '教学周历有 ' + base + ' 周，超过了上限 ' + MAX_WEEK + ' 周';
        } else if (maxWeek > base) {
            totalNote = '课表里有到第 ' + maxWeek + ' 周的课，比学期的 ' + base + ' 周多';
        }
        if (totalNote) pushWarning(totalNote + (cal ? '，学期总周数' : '，') + '已按 ' + totalWeeks + ' 周计，请在「学期管理」里核对');
        var lastPeriod = SLOTS.length;
        for (var ri = 0; ri < records.length; ri++) lastPeriod = Math.max(lastPeriod, records[ri].end);
        if (lastPeriod > SLOTS.length) {
            pushWarning('学校的节次时间只到第 ' + SLOTS.length + ' 节，第 ' + (SLOTS.length + 1) + ' 节到第 ' + lastPeriod +
                ' 节的时间是推算的，请在「节次时间」里核对');
        }
        if (data.dayGuessed) pushWarning('课表的星期表头没认全，已按从左到右是星期一到星期日导入，请核对每门课是星期几');
        // 一门课几处原文不同时分别列出
        function detailed(names, texts) {
            var list = [];
            names.forEach(function (n) {
                texts[n].forEach(function (t) { list.push(clipText(n, 20) + '（' + clipText(t, 24) + '）'); });
            });
            return list.slice(0, 3).join('、') + (list.length > 3 ? ' 等' : '');
        }
        if (partial.length) pushWarning('有 ' + partial.length + ' 门课只导入了一部分，请核对没读全的地方：' + detailed(partial, partialText));
        for (var di = 0; di < dropped.length; di++) {
            pushWarning('有 ' + dropped[di].count + ' 处上课安排没能导入（' + dropped[di].why + '）' +
                (dropped[di].names.length ? '：' + namesText(dropped[di].names) : ''));
        }
        if (overNames.length) {
            pushWarning('有 ' + overNames.length + ' 门课超过第 ' + MAX_WEEK + ' 周的周次没有导入：' + namesText(overNames));
        }
        if (noteNames.length) pushWarning('有 ' + noteNames.length + ' 门课的周次不是常见写法，请核对：' + detailed(noteNames, noteText));
        if (bothNames.length) {
            pushWarning('有 ' + bothNames.length + ' 门课的周次同时写了单周和双周，已按每周导入，请核对：' + namesText(bothNames));
        }
        if (unsureNames.length) {
            pushWarning('有 ' + unsureNames.length + ' 门课在同一格里有几份对不齐的老师或教室，都保留了，请核对：' + namesText(unsureNames));
        }
        if (unknownNames.length) {
            pushWarning('有 ' + unknownNames.length + ' 门课的课表格子里有认不出的内容，已按认出的课名和时间导入，请核对：' +
                namesText(unknownNames));
        }

        return JSON.stringify({
            specVersion: 1,
            kind: 'schedule',
            ocrAssisted: false,
            warnings: capped(warnings),
            terms: [{
                name: termName,
                firstDay: firstDay,
                totalWeeks: totalWeeks,
                periodTimes: table.slice(0, lastPeriod),
                courses: courses
            }]
        });
    }

    return run();
})()
