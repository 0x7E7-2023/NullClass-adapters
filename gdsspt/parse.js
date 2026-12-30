(function () {
    // 广东松山职业技术学院（强智教务系统 /jsxsd/）课表解析
    // 移植自 shiguang_warehouse 的 GDSSPT/gdsspt.js（MIT，上游作者 mikabuka114514）
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse
    // 上游快照 6e802a4；本校脚本提交 ea2a8fd。课程块的拆分在 extract.js 完成，这里只解释文字。主体沿用已审计的 gzpyp。
    //
    // 移植改动（逐条对得上 AUDIT.md）：
    //   ① 周次：用批次统一的 weeksOf；
    //   ② 节次：认写着「节」的方括号（含第、小节、四位连写、逐节列举），不连续处拆开；没有或认不出时回落行首「第 x 节」；
    //   ③ 节次时间：上游的 12 节；超出的按课间 5 分钟、每节 45 分钟顺推到 23:59（最多第 15 节）；
    //   ④ 开学日期与总周数取教学周历（核对学期），取不到推算并提醒；总周数上限 30；
    //   ⑤ 地点 = 教学楼 + 教室（照上游）；占位词留空；
    //   ⑥ 相邻节次不合并（照上游），只去重复；
    //   ⑦ 同一种跳过合成一条提醒；全部跳过时报错写明原因和课名。
    //
    // 输入（纯函数，没有 DOM）：
    //   { now, weekOnly?, dayUnsure?, outside?, floating?, spanned?, term: { code, label, guessed? },
    //     rows: [ { blocks: [ { day, name, teachers, weekText, rooms, buildings, label } ] } ],
    //     calendar: { terms?, rows: [ { first, dates } ] } 或 null }
    var data = JSON.parse(__ncInput);

    // 节次时间：上游 PRESET_TIME_SLOTS 的 12 节
    var PERIOD_TIMES = [
        { start: '08:30', end: '09:10' },
        { start: '09:15', end: '09:55' },
        { start: '10:15', end: '10:55' },
        { start: '11:00', end: '11:40' },
        { start: '14:00', end: '14:40' },
        { start: '14:45', end: '15:25' },
        { start: '15:45', end: '16:25' },
        { start: '16:30', end: '17:10' },
        { start: '18:00', end: '18:40' },
        { start: '18:45', end: '19:25' },
        { start: '19:45', end: '20:25' },
        { start: '20:30', end: '21:10' }
    ];
    var PERIOD_COUNT = PERIOD_TIMES.length;
    var EXT_BREAK_MINUTES = 5;
    var EXT_CLASS_MINUTES = 45;
    var DAY_END_MINUTE = 23 * 60 + 59;
    // 节次上限：12 节之后按顺推补到 23:59 为止，正好到第 15 节
    var MAX_PERIOD = 15;
    var MAX_WEEK = 30;
    var FALLBACK_TOTAL_WEEKS = 20;
    var MAX_WARNING_TEXT = 200;
    var MAX_NAME_IN_WARNING = 20;
    var SCHOOL_NAME = '广东松山职业技术学院';
    var SEP = String.fromCharCode(0);
    var PLACEHOLDER = /^(未知|待定|暂无|无|未指定|未安排|空)$/;
    var PLACEHOLDER_PERSON = /^(未知|待定|暂无)(教师|老师|教室|地点)$/;
    var DATE_TEXT = /(\d{4})[年-](\d{1,2})[月-](\d{1,2})日?/;
    var WEEK_CELL = /^(?:第\s*)?(\d{1,2})\s*周?$/;

    // 同一种提醒合成一条；末尾另有宿主 20 条上限的保护
    var warnings = [];

    function clipText(text, max) {
        var one = String(text);
        if (one.length <= max) return one;
        var head = one.substring(0, max - 1);
        var last = head.charCodeAt(head.length - 1);
        if (last >= 0xD800 && last <= 0xDBFF) head = head.substring(0, head.length - 1);
        return head + '…';
    }

    function warn(message) {
        warnings.push(clipText(message, MAX_WARNING_TEXT));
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

    // 某个日期所在那一周的周一（往前回退）。不用 Date.parse：Rhino 对 ISO 串的支持不齐。
    function mondayOf(isoDate) {
        var m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(clean(isoDate));
        if (!m) return null;
        var day = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
        var back = (day.getDay() + 6) % 7;
        return isoOf(new Date(day.getFullYear(), day.getMonth(), day.getDate() - back));
    }

    function toMinutes(hm) {
        var m = /^(\d{1,2}):(\d{2})$/.exec(hm);
        return parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
    }

    function toHm(minutes) {
        return pad2(Math.floor(minutes / 60)) + ':' + pad2(minutes % 60);
    }

    function shortName(text) {
        return clipText(clean(text), MAX_NAME_IN_WARNING);
    }

    function namesText(list) {
        var shown = list.slice(0, 3).map(function (name) { return shortName(name); }).join('、');
        return list.length > 3 ? shown + ' 等' : shown;
    }

    function uniqueSorted(list) {
        var sorted = list.slice().sort(function (a, b) { return a - b; });
        var out = [];
        for (var i = 0; i < sorted.length; i++) {
            if (!out.length || out[out.length - 1] !== sorted[i]) out.push(sorted[i]);
        }
        return out;
    }

    function isPlaceholder(text) {
        var t = clean(text).replace(/[<＜>＞]/g, '').replace(/\s+/g, '');
        return t === '' || PLACEHOLDER.test(t) || PLACEHOLDER_PERSON.test(t);
    }

    // 备用字段按顺序取第一个非占位值
    function pickValue(list) {
        for (var i = 0; i < list.length; i++) {
            var v = clean(list[i]);
            if (!isPlaceholder(v)) return v;
        }
        return null;
    }

    // 两个数连着短横线是起止（[5-8节]）；三个以上或用空格分开的是逐节列举，不连续处拆成几段
    function sectionsOf(list) {
        var nums = [];
        var groups = clean(list).replace(/\s*-\s*/g, '-').split(/[\s,，、]+/);
        for (var g = 0; g < groups.length; g++) {
            var v = groups[g].split('-').map(function (x) { return parseInt(x, 10); });
            for (var k = 0; k < v.length; k++) {
                if (!(v[k] >= 1 && v[k] <= 99)) return null;
            }
            if (v.length === 2) {
                if (v[1] < v[0]) return null;
                for (var n = v[0]; n <= v[1]; n++) nums.push(n);
            } else {
                nums = nums.concat(v);
            }
        }
        var runs = [{ start: nums[0], end: nums[0] }];
        for (var i = 1; i < nums.length; i++) {
            var run = runs[runs.length - 1];
            if (nums[i] < run.end) return null;
            if (nums[i] <= run.end + 1) run.end = nums[i];
            else runs.push({ start: nums[i], end: nums[i] });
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

    // 节次写法归一：「第01-02节」「0102节」「1-2小节」「第1节-第4节」→「01-02」
    function sectionList(body) {
        return body.replace(/小?节|第/g, '').replace(/[–—－~～至到]/g, '-').replace(/\d{4,}/g, function (run) {
            return run.length % 2 ? run : run.match(/\d\d/g).join(',');
        });
    }

    function labelRuns(label) {
        var list = sectionList(clean(label));
        return list ? sectionsOf(list) : null;
    }

    function normalizeSections(text) {
        return text.replace(/([\[【［(（])([第0-9小节\s,，、\-–—－~～至到]+)([\]】］)）])/g, function (whole, open, body, close) {
            // 圆括号里单独一位数的「(2节)」是每次几节，原样留着
            if (!/节/.test(body) || /^\s*\d\s*节\s*$/.test(body) && /[（(]/.test(open)) return whole;
            return open + sectionList(body) + '节' + close;
        });
    }

    function trimPunct(text) {
        return text.replace(/^[\s,，、;；]+|[\s,，、;；]+$/g, '');
    }

    // 按节次括号切开：每个节次括号管它前面那段周次。最后一个括号后面的文字（tail）不参与取周次。
    // 返回 { times: [ { raw, list, section } ], tail, moved }；moved 表示有个单双标记归属靠推断，要提醒核对
    function timesOf(text) {
        function scan(re) {
            var out = [];
            var m = re.exec(text);
            while (m) {
                out.push({ at: m.index, end: re.lastIndex, list: m[1], section: m[0], unit: m[2] });
                m = re.exec(text);
            }
            return out;
        }
        var found = scan(/[\[【［]([0-9\s,，、-]+)(节?)\s*[\]】］]/g);
        // 没有方括号时才认写了「节」的圆括号
        // 圆括号里单独一位数的「(2节)」是每次两节，不是第 2 节：要有区间、列举、「第」或两位编号才认
        if (!found.length) {
            found = scan(/[（(]\s*((?:第\s*)?[0-9\s,，、-]+)(节)\s*[）)]/g).filter(function (f) {
                return /^第|[0-9][\s,，、-]+[0-9]|^[0-9]{2}\s*$/.test(f.list);
            });
            found.forEach(function (f) { f.list = f.list.replace(/第/, ''); });
        }
        // 没写「节」的方括号（教室号之类）不当节次（照上游）
        found = found.filter(function (f) { return f.unit; });
        var from = 0;
        var times = [];
        var moved = false;
        found.forEach(function (f) {
            var part = text.substring(from, f.at);
            // 紧跟在上一个节次括号后面的单双属于上一段
            var mark = times.length ? /^\s*(?:[（(]\s*[单双]周?\s*[）)]|[单双]周?(?=[\s,，、;；]|$))/.exec(part) : null;
            if (mark) {
                times[times.length - 1].raw += mark[0];
                part = part.substring(mark[0].length);
                if (!/^\s*([,，、;；]|$)/.test(part)) moved = true;
            }
            var raw = trimPunct(part);
            if (!raw && times.length) raw = times[times.length - 1].raw;
            times.push({ raw: raw, list: f.list, section: f.section });
            from = f.end;
        });
        return { times: times, tail: trimPunct(text.substring(from)), moved: moved };
    }

    // 切成极大段：连续的是 ALL，隔一周且起止同奇偶的是 ODD / EVEN，落单的一周是 ALL 一段
    function segmentsOf(weeks) {
        var out = [];
        var i = 0;
        while (i < weeks.length) {
            var a = weeks[i];
            var step = i + 1 < weeks.length ? weeks[i + 1] - a : 0;
            var j = i;
            if (step === 1 || step === 2) {
                while (j + 1 < weeks.length && weeks[j + 1] - weeks[j] === step) j++;
            }
            if (step === 1) out.push({ s: a, e: weeks[j], t: 'ALL' });
            else if (step === 2) out.push({ s: a, e: weeks[j], t: a % 2 === 1 ? 'ODD' : 'EVEN' });
            else out.push({ s: a, e: a, t: 'ALL' });
            i = j + 1;
        }
        return out;
    }

    function termNameFromCode(code) {
        var m = /^(\d{4})-(\d{4})-(\d)$/.exec(clean(code));
        if (!m) return '';
        if (m[3] === '1') return m[1] + '-' + m[2] + '学年第一学期';
        if (m[3] === '2') return m[1] + '-' + m[2] + '学年第二学期';
        if (m[3] === '3') return m[1] + '-' + m[2] + '学年第三学期';
        return m[1] + '-' + m[2] + '学年第' + m[3] + '学期';
    }

    // ---- 1. 课程块 → 上课安排（先判节次上限，再合并） ------------------------------------
    var records = [];
    var skipped = [];
    var clipped = { count: 0, names: [] };
    var bothWeeks = { count: 0, names: [] };
    var partial = [];
    var remarked = [];
    var remarkedKeys = [];

    function lose(name, part) {
        var text = '「' + shortName(name) + '」的' + shortName(part);
        if (partial.indexOf(text) < 0) partial.push(text);
    }

    // 周次里有没被用上或靠推断的内容：引页面原文，同一门课的同一段原文只提一次
    function remark(name, raw) {
        if (remarkedKeys.indexOf(name + SEP + raw) >= 0) return;
        remarkedKeys.push(name + SEP + raw);
        remarked.push('「' + shortName(name) + '」的' + shortName(raw));
    }

    function note(group, name) {
        group.count++;
        if (name && group.names.indexOf(name) < 0) group.names.push(name);
    }

    function skip(reason, name) {
        for (var i = 0; i < skipped.length; i++) {
            if (skipped[i].reason === reason) { note(skipped[i], name); return; }
        }
        skipped.push({ reason: reason, count: 0, names: [] });
        note(skipped[skipped.length - 1], name);
    }

    function skipText(g) {
        return '有 ' + g.count + ' 处上课安排' + g.reason + '，已跳过' +
            (g.reason === '的周次有特殊说明' ? '，请手动添加' : '') + (g.names.length ? '（' + namesText(g.names) + '）' : '');
    }

    var SKIP_REASON = { except: '的周次有特殊说明', over: '的周次都超过第 ' + MAX_WEEK + ' 周', bad: '周次读不出来',
        empty: '没有写周次' };

    // 教学楼 + 教室（上游口径）：楼名去【】，教室去（临）（莲），教室里已含楼名就不重复
    function placeOf(b) {
        var building = pickValue((b.buildings || []).map(function (t) { return t.replace(/^[【\[]|[】\]]$/g, ''); })) || '';
        var room = pickValue((b.rooms || []).map(function (t) { return t.replace(/[（(][临莲][）)]/g, ''); })) || '';
        if (building && room) return room.indexOf(building) >= 0 ? room : building + ' ' + room;
        return room || building;
    }

    function addBlock(b) {
        var name = clean(b.name);
        if (!name) { skip('没认出课名', ''); return; }
        var weekText = clean(b.weekText);
        if (!weekText) { skip(SKIP_REASON.empty, name); return; }
        var split = timesOf(normalizeSections(weekText));
        var byLabel = labelRuns(b.label);
        // 没写节次：整段是周次，节次按行首（照上游）
        if (!split.times.length && byLabel) split = { times: [{ raw: weekText, list: '', section: '' }], tail: '', moved: false };
        if (!split.times.length) { skip('没认出节次', name); return; }
        // 节次后面打头的单双归最后一段；剩下的文字里还有周次字样却用不上，提醒核对
        var lead = /^(?:[（(]\s*[单双]周?\s*[）)]|[单双]周?(?=[\s,，。.]|$))/.exec(split.tail);
        if (lead) split.times[split.times.length - 1].raw += lead[0];
        var unused = /[周单双]/.test(split.tail.substring(lead ? lead[0].length : 0));
        var founds = split.times.map(function (t) { return weeksOf(t.raw); });
        // 任何一处写明某几周不上，整条都不导
        var except = founds.some(function (f) { return f.error === 'except'; }) ||
            (split.tail !== '' && weeksOf('1周 ' + split.tail).error === 'except');
        if (except) { skip(SKIP_REASON.except, name); return; }
        if (unused || split.moved) remark(name, weekText);

        var usable = split.times.map(function (t, i) {
            var runs = t.list ? sectionsOf(t.list) : null;
            // 括号里的节次认不出时回落行首（照上游），提醒核对
            if (!runs && byLabel) {
                if (t.list) remark(name, weekText);
                runs = byLabel;
            }
            return { raw: t.raw, section: t.section, found: founds[i], runs: runs };
        });
        var whole = usable.length === 1;
        var fits = usable.some(function (u) {
            return !u.found.error && u.runs && u.runs.some(function (sec) { return sec.end <= MAX_PERIOD; });
        });
        usable.forEach(function (u) {
            if (!u.runs) {
                if (fits) lose(name, u.section);
                else skip('没认出节次', name);
                return;
            }
            if (u.found.error) {
                // 整条不导时，读不出的那几段也要说出来
                if (!(fits && !whole)) u.found.lost.forEach(function (part) { lose(name, part); });
                if (fits && !whole) lose(name, u.raw || u.section);
                else skip(SKIP_REASON[u.found.error], name);
                return;
            }
            if (u.found.over) note(clipped, name);
            if (u.found.both) note(bothWeeks, name);
            u.found.lost.forEach(function (part) { lose(name, part); });
            // 单双周已有专门的提醒，不再重复
            if (u.found.note && !u.found.both) remark(name, u.raw);
            u.runs.forEach(function (sec) {
                if (sec.end > MAX_PERIOD) {
                    if (fits) lose(name, '第 ' + sec.start + '-' + sec.end + ' 节');
                    else skip('的节次超过第 ' + MAX_PERIOD + ' 节', name);
                    return;
                }
                records.push({
                    name: name,
                    teacher: pickValue(b.teachers || []) || '',
                    location: placeOf(b),
                    day: b.day,
                    start: sec.start,
                    end: sec.end,
                    weeks: u.found.weeks
                });
            });
        });
    }

    (data.rows || []).forEach(function (row) {
        (row.blocks || []).forEach(addBlock);
    });
    (data.outside || []).forEach(function (name) { skip('不在星期列里（比如备注列）', clean(name)); });
    (data.floating || []).forEach(function (name) { skip('没有固定星期', clean(name)); });

    if (!records.length) {
        var why = skipped.map(skipText).join('；');
        throw new Error('这个学期的课一门都没能导入' + (why ? '：' + clipText(why, 130) : '') +
            '。请在教务课表页核对学期和内容后重试，仍不行请反馈');
    }

    // ---- 2. 同一位置的记录合并 -------------------------------------------------------------
    var entries = [];
    var keyIndex = {};
    records.forEach(function (r) {
        var key = [r.name, r.teacher, r.location, r.day, r.start, r.end].join(SEP);
        if (Object.prototype.hasOwnProperty.call(keyIndex, key)) {
            var old = entries[keyIndex[key]];
            old.weeks = uniqueSorted(old.weeks.concat(r.weeks));
        } else {
            keyIndex[key] = entries.length;
            entries.push({ name: r.name, teacher: r.teacher, location: r.location, day: r.day,
                start: r.start, end: r.end, weeks: uniqueSorted(r.weeks) });
        }
    });

    // ---- 3. 节次时间：12 节照抄，超出的顺推到 23:59 为止 ------------------------------------
    var maxEnd = 0;
    entries.forEach(function (e) { if (e.end > maxEnd) maxEnd = e.end; });
    var periodTimes = PERIOD_TIMES.map(function (p, i) {
        return { periodIndex: i + 1, start: p.start, end: p.end };
    });
    var prevEnd = toMinutes(PERIOD_TIMES[PERIOD_COUNT - 1].end);
    for (var n = PERIOD_COUNT + 1; n <= maxEnd; n++) {
        var st = prevEnd + EXT_BREAK_MINUTES;
        var en = st + EXT_CLASS_MINUTES;
        if (en > DAY_END_MINUTE) break;
        periodTimes.push({ periodIndex: n, start: toHm(st), end: toHm(en) });
        prevEnd = en;
    }
    // ---- 4. 课程与周次段 ------------------------------------------------------------------
    var courses = [];
    var courseIndex = {};
    var maxWeek = 0;
    entries.forEach(function (e) {
        var ck = e.name + SEP + e.teacher;
        if (!Object.prototype.hasOwnProperty.call(courseIndex, ck)) {
            courseIndex[ck] = courses.length;
            courses.push({ name: e.name, teacher: e.teacher || null, note: null, blocks: [] });
        }
        var course = courses[courseIndex[ck]];
        segmentsOf(e.weeks).forEach(function (sg) {
            course.blocks.push({
                dayOfWeek: e.day,
                startPeriod: e.start,
                endPeriod: e.end,
                startWeek: sg.s,
                endWeek: sg.e,
                weekType: sg.t,
                location: e.location || null
            });
        });
        e.weeks.forEach(function (w) { if (w > maxWeek) maxWeek = w; });
    });
    // ---- 5. 学期名、开学日期、总周数 -------------------------------------------------------
    var term = data.term || {};
    var label = clean(term.label);
    var termName = (/学期/.test(label) ? label : termNameFromCode(term.code)) || label;

    function dateOf(text) {
        var m = DATE_TEXT.exec(clean(text));
        return m ? m[1] + '-' + pad2(Number(m[2])) + '-' + pad2(Number(m[3])) : null;
    }

    function shiftDays(iso, days) {
        var p = iso.split('-');
        return isoOf(new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]) + days));
    }

    // 学期代码末位 1 / 2 / 3 的第 1 周应落在当年 8–10 月、次年 1–4 月、次年 6–8 月
    function inTerm(iso, code) {
        var m = /^(\d{4})-(\d{4})-([123])$/.exec(clean(code));
        if (!m) return true;
        var range = [[m[1], 8, 10], [m[2], 1, 4], [m[2], 6, 8]][Number(m[3]) - 1];
        var month = Number(iso.substring(5, 7));
        return iso.substring(0, 4) === range[0] && month >= range[1] && month <= range[2];
    }

    var calRows = data.calendar && data.calendar.rows ? data.calendar.rows : [];
    var pick = null;
    var calTotal = null;
    calRows.forEach(function (row) {
        var wm = WEEK_CELL.exec(clean(row.first));
        var no = wm ? parseInt(wm[1], 10) : 0;
        if (no <= 0) return;
        if (calTotal === null || no > calTotal) calTotal = no;
        var dates = [];
        (row.dates || []).forEach(function (t) { var d = dateOf(t); if (d) dates.push(d); });
        // 第 1 周优先；第 1 周没日期时用周次最小的那一行反推
        if (dates.length && (!pick || no < pick.no)) pick = { no: no, dates: dates.sort() };
    });

    var code = (data.term || {}).code;
    var said = (data.calendar && data.calendar.terms) || [];
    var rejected = '';
    // 有一处标题写的是本学期就采用；写了学期而全是别的学期才不用
    if (said.length && said.indexOf(code) < 0) {
        rejected = '教学周历写的是别的学期，没有采用';
        pick = null;
        calTotal = null;
    }

    var firstDay = null;
    if (pick) {
        var mondays = pick.dates.filter(function (d) { return mondayOf(d) === d; });
        var used = mondays.length ? mondays[0] : pick.dates[0];
        var monday = shiftDays(mondayOf(used), -7 * (pick.no - 1));
        if (!inTerm(monday, code)) {
            rejected = '教学周历的日期（' + used + '）不像是这个学期的，没有采用';
            calTotal = null;
        } else {
            firstDay = monday;
            if (pick.no > 1) {
                warn('教学周历第 1 周没有日期，已按第 ' + pick.no + ' 周的日期往前推算开学日期（' + firstDay + '），请在「学期管理」里核对');
            } else if (!mondays.length) {
                warn('教学周历第 1 周没有星期一的日期（' + used + '），开学日期已取那一周的周一（' + firstDay + '），请在「学期管理」里核对');
            }
        }
    }
    if (!firstDay) {
        firstDay = mondayOf(data.now);
        if (!firstDay) throw new Error('无法确定今天的日期，无法推算开学日期，请重新导入');
        warn((rejected || '教学周历没有给出开学日期') + '，已按最近的周一（' + firstDay + '）推算，请在「学期管理」里核对');
    }

    if (!termName) {
        termName = SCHOOL_NAME + '当前学期';
        warn('没能识别出学年学期，学期名已用「' + termName + '」占位，请在「学期管理」里改名');
    }
    if (term.guessed) {
        warn('课表页没有写明当前是哪个学期，已按下拉框里的「' + shortName(termName) + '」导入，请核对课表是不是这个学期的');
    }

    if (data.dayUnsure) {
        warn('课表里有几行认不准星期从哪一格开始，已按能认出的位置排列，请核对这些课是星期几');
    }
    if (data.weekOnly) {
        warn('没能取到整学期课表，只读到' + (data.weekOnly > 0 ? '第 ' + data.weekOnly + ' 周' : '页面上这一张') +
            '的课表，其它周的课可能缺失，请在「课表查询」里选全部周次后重新导入');
    }

    var totalWeeks;
    if (calTotal !== null) {
        totalWeeks = calTotal;
        if (totalWeeks > MAX_WEEK) {
            warn('教务给出的学期总周数超过 ' + MAX_WEEK + ' 周，已按 ' + MAX_WEEK + ' 周计，请在「学期管理」里核对');
            totalWeeks = MAX_WEEK;
        }
    } else {
        totalWeeks = FALLBACK_TOTAL_WEEKS;
    }
    if (maxWeek > totalWeeks) {
        totalWeeks = Math.min(maxWeek, MAX_WEEK);
        if (calTotal !== null) {
            warn('课表里有到第 ' + maxWeek + ' 周的课，比学期总周数多，已把学期总周数抬到 ' + totalWeeks + ' 周，请在「学期管理」里核对');
        } else {
            warn('教务没有给出学期总周数，课表里有到第 ' + maxWeek + ' 周的课，已按 ' + totalWeeks + ' 周计，请在「学期管理」里核对');
        }
    } else if (calTotal === null) {
        warn('教务没有给出学期总周数，已按 ' + FALLBACK_TOTAL_WEEKS + ' 周计，请在「学期管理」里核对');
    }

    if (maxEnd > PERIOD_COUNT) {
        warn('课表里有第 13 节以后的课，节次时间表只到第 12 节，已按前一节顺推补上（课间 5 分钟、每节 45 分钟），请到「学期管理」里核对上下课时间');
    }
    skipped.forEach(function (g) { warn(skipText(g)); });
    if (partial.length) {
        warn('有 ' + partial.length + ' 段上课时间读不出来或超出范围，没有导入：' + partial.slice(0, 3).join('、') +
            (partial.length > 3 ? ' 等' : '') + '，请核对后手动添加');
    }
    if (clipped.count) {
        warn('有 ' + clipped.count + ' 处上课安排的周次超过第 ' + MAX_WEEK + ' 周，超出的周次没有导入（' + namesText(clipped.names) + '）');
    }
    if (bothWeeks.count) {
        warn('有 ' + bothWeeks.count + ' 处上课安排的周次写着「单双周」，已按每周导入（' + namesText(bothWeeks.names) + '），请核对');
    }

    if (data.spanned && data.spanned.length) {
        warn('有 ' + data.spanned.length + ' 处课在课表页上横跨了两天以上，已按跨到的每一天导入（' + namesText(data.spanned.filter(function (name, i, all) {
            return all.indexOf(name) === i;
        })) + '），请核对');
    }
    if (remarked.length) {
        warn('有 ' + remarked.length + ' 处上课安排的周次带有说明文字，只按认出的周次导入，请核对：' + remarked.slice(0, 3).join('、') +
            (remarked.length > 3 ? ' 等' : ''));
    }

    // ---- 6. 没有教师、没有教室的课 -------------------------------------------------------
    var noTeacher = [];
    var noRoom = [];
    entries.forEach(function (e) {
        if (!e.teacher && noTeacher.indexOf(e.name) < 0) noTeacher.push(e.name);
        if (!e.location && noRoom.indexOf(e.name) < 0) noRoom.push(e.name);
    });
    if (noTeacher.length) {
        warn('有 ' + noTeacher.length + ' 门课教务没有给任课教师，已留空（' + namesText(noTeacher) +
            '），可在对应课程的「编辑课程」里补充');
    }
    if (noRoom.length) {
        warn('有 ' + noRoom.length + ' 门课教务没有给上课地点，已留空（' + namesText(noRoom) +
            '），可在对应课程的「编辑课程」里补充');
    }

    // 宿主最多收 20 条
    if (warnings.length > 20) {
        warnings = warnings.slice(0, 19).concat('另有 ' + (warnings.length - 19) + ' 条提醒未列出');
    }

    return JSON.stringify({
        specVersion: 1,
        kind: 'schedule',
        ocrAssisted: false,
        warnings: warnings,
        terms: [
            {
                name: termName,
                firstDay: firstDay,
                totalWeeks: totalWeeks,
                periodTimes: periodTimes,
                courses: courses
            }
        ]
    });
})()
