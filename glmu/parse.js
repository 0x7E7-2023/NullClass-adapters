(function () {
    // 桂林医科大学教务适配器（Struts2 教务平台）—— 第二步：教务原始行 → 空课课表载荷。
    //
    // 移植自 shiguang_warehouse 的 GLMU/glmu.js
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 xhh李）
    // 上游 GLMU/glmu.js 与同平台 HBMU/hbmu.js 是逐字克隆（diff 只有文件头、URL 主机、
    // 第 1–5 节的作息时间、登录提示语四处差异），所以本适配器与 jw-adapters/hbmu 同源同结构 ——
    // 但**作息时间必须是 GLMU 自己那张表**：把 hbmu 的早晨 08:00 起照抄过来是错的，
    // 桂医第一节课是 08:30（上游 GLMU 脚本与桂医公开作息表一致）。
    // 四处的逐条核对见 AUDIT.md §4。
    // 移植改动：
    //   ① 周次解析（批次四十六统一实现，整串末尾的单双只管最后一段，同 1.0.0）。原先的修正是：上游只把**第一个**「周」字去掉再按逗号切，遇到 "1-8周,10-16周" 会把
    //      "10-16周" 算成 NaN（整门课的周次就废了）；这里去掉所有「周」并顺带认单/双周，
    //      单/双写在「周」之后（"1-16周(双)"）或之前（"双周1-16"）都算数；
    //   ② 开学日与总周数上游没存（它只存了作息时间）：开学日优先用同平台排课日期接口的结果，
    //      拿不到就按「最近的周一」推算，并**在 warnings 里如实说明** —— 推算值和真值在库里
    //      长得一模一样，不说用户就没有任何机会发现；总周数按「不早于最晚周次、不少于 20 周」给，
    //      被课表里更晚的周次抬高时同样出声；
    //   ③ 过不了校验的行（缺课名 / 缺星期 / 缺节次 / 缺周次）逐条计数写进 warnings，不静默丢课；
    //      周次文本一个数字都解析不出来时（"第周" 这类）也逐条记原文，同样是丢数据，不许无声；
    //   ④ 作息时间用上游 GLMU 那张 12 节表（随载荷交出去）。第一节 08:30 与桂医公开作息表一致，
    //      但第 6–9 节与网上那份「临桂校区作息时间表」（第六节 14:00 起）对不上，见 AUDIT.md §5，
    //      拿不到权威口径前照上游原样给，并在 warnings 里如实说明；
    //   ⑤ 取数是否取全也写进 warnings：接口报了记录总数就对账，没报就说明「是按翻页取完的」
    //      （extract.js 在没有 total 时会一直翻到取不满一页为止）。
    //
    //   ⑥ 1.0.1 跟进上游 44eec57（快照 6e802a4）：节次先用 ps / pe、缺了才用 jcdm；按周取到的行
    //      （data.weekly）按「课名、教师、地点、星期、节次」合并周次再切段；没取到的周和
    //      第 20 周之后不取都写进 warnings。
    //
    // 这一步是纯转换：没有任何网络与 DOM 访问，所以能（也只在）CI 里用 Rhino 真跑。
    var data = JSON.parse(__ncInput);
    if (!data || typeof data !== 'object') {
        throw new Error('适配器没有拿到教务数据：请重新登录教务系统后再点「提取课表」');
    }

    var rows = data.rows || [];
    var term = data.term || {};
    var code = textOf(term.code);
    var warnings = [];

    var MAX_WEEKS = 30;      // 载荷校验：totalWeeks ∈ 1..30
    var MIN_TOTAL_WEEKS = 20;   // 学校作息是 20 周；教务没给总周数时的兜底

    // 学校作息（上游 GLMU/glmu.js 里那张表，原样搬过来；**不是** hbmu 那张）。
    // 与 hbmu 的差别只在第 1–5 节：桂医是 08:30 起、每节 40 分钟、课间 10 分钟，第五小节 12:30 下课。
    var PERIOD_TIMES = [
        { periodIndex: 1, start: '08:30', end: '09:10' },
        { periodIndex: 2, start: '09:20', end: '10:00' },
        { periodIndex: 3, start: '10:10', end: '10:50' },
        { periodIndex: 4, start: '11:00', end: '11:40' },
        { periodIndex: 5, start: '11:50', end: '12:30' },
        { periodIndex: 6, start: '14:30', end: '15:10' },
        { periodIndex: 7, start: '15:20', end: '16:00' },
        { periodIndex: 8, start: '16:10', end: '16:50' },
        { periodIndex: 9, start: '17:00', end: '17:40' },
        { periodIndex: 10, start: '19:00', end: '19:40' },
        { periodIndex: 11, start: '19:50', end: '20:30' },
        { periodIndex: 12, start: '20:40', end: '21:20' }
    ];

    var TERM_SUFFIX = { '01': '第一学期', '02': '第二学期', '03': '短学期' };
    var DAY_NAMES = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '日': 7, '天': 7 };
    var MAX_NOTE_TOKENS = 3;    // 一条提醒里最多举几门课
    var MAX_TEXT = 200;         // 一条提醒或报错的字数上限

    function textOf(value) {
        if (value === null || value === undefined) return '';
        return String(value).replace(/\s+/g, ' ').trim();
    }

    function intOf(value) {
        var n = parseInt(value, 10);
        return isNaN(n) ? null : n;
    }

    function pad2(value) {
        return (value < 10 ? '0' : '') + value;
    }

    // 星期：数字（"3"）、全角数字（"３"）、中文（"周三" / "星期三" / "三"）都认。
    var FULLWIDTH_DIGITS = '０１２３４５６７８９';
    var HALFWIDTH_DIGITS = '0123456789';

    function asciiDigits(value) {
        var out = '';
        for (var i = 0; i < value.length; i++) {
            var pos = FULLWIDTH_DIGITS.indexOf(value.charAt(i));
            out += pos >= 0 ? HALFWIDTH_DIGITS.charAt(pos) : value.charAt(i);
        }
        return out;
    }

    function dayOfWeekOf(value) {
        var raw = asciiDigits(textOf(value));
        if (!raw) return null;
        var direct = /^(\d{1,2})$/.exec(raw);
        if (direct) {
            var day = parseInt(direct[1], 10);
            return day >= 1 && day <= 7 ? day : null;
        }
        var chinese = /([一二三四五六日天])$/.exec(raw);
        if (chinese && (raw.indexOf('周') >= 0 || raw.indexOf('星期') >= 0 || raw.length === 1)) {
            var mapped = DAY_NAMES[chinese[1]];
            return mapped ? mapped : null;
        }
        return null;
    }

    // 同平台的 JSON 里带 HTML 实体（GDUT 那份脚本就在解码），这里用纯字符串解码 ——
    // parse.js 在 CI 里跑，没有 document 可用。
    function codePointOf(value) {
        if (!(value > 0) || value > 0x10ffff) return '';
        if (value <= 0xffff) return String.fromCharCode(value);
        var rest = value - 0x10000;
        return String.fromCharCode(0xd800 + (rest >> 10), 0xdc00 + (rest & 0x3ff));
    }

    function decodeEntities(value) {
        if (value === null || value === undefined) return '';
        var out = String(value);
        if (out.indexOf('&') < 0) return out;
        out = out
            .replace(/&nbsp;/gi, ' ')
            .replace(/&lt;/gi, '<')
            .replace(/&gt;/gi, '>')
            .replace(/&quot;/gi, '"')
            .replace(/&apos;/gi, "'");
        out = out
            .replace(/&#x([0-9a-f]{1,5});/gi, function (all, hex) { return codePointOf(parseInt(hex, 16)); })
            .replace(/&#(\d{1,6});/g, function (all, dec) { return codePointOf(parseInt(dec, 10)); });
        return out.replace(/&amp;/gi, '&');   // &amp; 最后解，免得 "&amp;lt;" 被解成 "<"
    }

    function termNameOf(source) {
        var m = /^(\d{4})(\d{2})$/.exec(source);
        if (!m) return null;
        var suffix = TERM_SUFFIX[m[2]];
        if (!suffix) return null;
        return m[1] + '-' + (parseInt(m[1], 10) + 1) + '学年' + suffix;
    }

    function parseIsoDate(value) {
        var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(textOf(value));
        if (!m) return null;
        var date = new Date(parseInt(m[1], 10), parseInt(m[2], 10) - 1, parseInt(m[3], 10));
        return isNaN(date.getTime()) ? null : date;
    }

    function isoOf(date) {
        return date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate());
    }

    function isoOfAny(value) {
        var m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(textOf(value));
        if (!m) return null;
        var month = parseInt(m[2], 10);
        var day = parseInt(m[3], 10);
        if (month < 1 || month > 12 || day < 1 || day > 31) return null;
        return m[1] + '-' + pad2(month) + '-' + pad2(day);
    }

    // 日期接口回的是「某周的星期几 → 日期」。同平台脚本取的是 [1] 那一层（第 1 周），
    // 这里两种形状都认：先看 [1]，再看整棵树；找不到就返回 null（由调用方退回推算）。
    function firstDayFromDateInfo(dateInfo, termCode) {
        if (!dateInfo || typeof dateInfo !== 'object') return null;
        var scopes = [];
        if (dateInfo[1]) scopes.push(dateInfo[1]);
        scopes.push(dateInfo);
        for (var i = 0; i < scopes.length; i++) {
            var found = findMondayIso(scopes[i], termCode, 0);
            if (found) return found;
        }
        return null;
    }

    function findMondayIso(node, termCode, depth) {
        if (!node || typeof node !== 'object' || depth > 3) return null;
        if (typeof node.xqmc !== 'undefined' && typeof node.rq !== 'undefined') {
            var weekday = textOf(node.xqmc);
            if (weekday === '1' || weekday === '周一' || weekday === '一') {
                var iso = isoOfAny(node.rq);
                if (iso && plausibleFirstDay(iso, termCode)) return iso;
            }
            return null;
        }
        for (var key in node) {
            if (!Object.prototype.hasOwnProperty.call(node, key)) continue;
            var found = findMondayIso(node[key], termCode, depth + 1);
            if (found) return found;
        }
        return null;
    }

    // 只做粗筛：接口万一回的是别的学期，宁可按推算走（并说出来），也不要悄悄写一个错日期。
    function plausibleFirstDay(iso, termCode) {
        var m = /^(\d{4})-(\d{2})/.exec(iso);
        var c = /^(\d{4})(\d{2})$/.exec(termCode);
        if (!m || !c) return true;
        var year = parseInt(m[1], 10);
        var month = parseInt(m[2], 10);
        var startYear = parseInt(c[1], 10);
        if (c[2] === '01') return (year === startYear && month >= 7) || (year === startYear + 1 && month === 1);
        if (c[2] === '02') return year === startYear + 1 && month >= 1 && month <= 5;
        return true;
    }

    function recentMondayIso(todayIso) {
        var base = parseIsoDate(todayIso);
        if (!base) base = new Date();
        var offset = (base.getDay() + 6) % 7;
        return isoOf(new Date(base.getTime() - offset * 86400000));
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

    function uniqueSorted(weeks) {
        var seen = {};
        var out = [];
        for (var i = 0; i < weeks.length; i++) {
            var week = weeks[i];
            if (week >= 1 && !seen[week]) {
                seen[week] = true;
                out.push(week);
            }
        }
        out.sort(function (a, b) { return a - b; });
        return out;
    }

    // 连续段 → 段；步长 2 的段按首周奇偶标成单/双周（与 dlutci 的切法同口径）。
    function runsOf(weeks) {
        var runs = [];
        var i = 0;
        while (i < weeks.length) {
            var step = 1;
            if (i + 1 < weeks.length && weeks[i + 1] - weeks[i] === 2) step = 2;
            var j = i;
            while (j + 1 < weeks.length && weeks[j + 1] - weeks[j] === step) j++;
            var run = { start: weeks[i], end: weeks[j] };
            if (run.start === run.end || step === 1) {
                run.weekType = 'ALL';
            } else {
                run.weekType = run.start % 2 === 1 ? 'ODD' : 'EVEN';
            }
            runs.push(run);
            i = j + 1;
        }
        return runs;
    }

    // 节次代码：平台约定每节占两位（"0102" = 第 1、2 节），也可能是区间（"03-04"）或
    // 连写列表（"01-02-05-06"）。返回若干段连续节次；读不出返回空数组。
    // 单节的三种写法都认："9" / "第9节" / "10"。
    function sectionRangesOf(source) {
        var raw = textOf(source).replace(/[\s第节\[\]【】]/g, '');
        var sections = [];
        var i;
        var range = /^(\d{1,2})[-–—－~～至到](\d{1,2})$/.exec(raw);
        if (range) {
            var start = parseInt(range[1], 10);
            var end = parseInt(range[2], 10);
            for (i = Math.min(start, end); i <= Math.max(start, end); i++) sections.push(i);
        } else if (/^\d{1,2}([-,，、]\d{1,2})+$/.test(raw)) {
            var parts = raw.split(/[-,，、]/);
            for (i = 0; i < parts.length; i++) sections.push(parseInt(parts[i], 10));
        } else if (/^\d+$/.test(raw)) {
            if (raw.length % 2 === 0) {
                for (i = 0; i < raw.length; i += 2) sections.push(parseInt(raw.substr(i, 2), 10));
            } else {
                sections.push(parseInt(raw, 10));
            }
        }
        var ranges = [];
        var sorted = uniqueSorted(sections);
        for (i = 0; i < sorted.length; i++) {
            var last = ranges[ranges.length - 1];
            if (last && sorted[i] === last.end + 1) last.end = sorted[i];
            else ranges.push({ start: sorted[i], end: sorted[i] });
        }
        return ranges;
    }

    // 先用 ps / pe（起止节次），缺了或不是正整数才看 jcdm。
    function rangesOfRow(row) {
        var ps = textOf(row.ps);
        var pe = textOf(row.pe);
        if (/^\d{1,2}$/.test(ps) && /^\d{1,2}$/.test(pe)) {
            var a = parseInt(ps, 10);
            var b = parseInt(pe, 10);
            if (a >= 1 && b >= 1) return [{ start: Math.min(a, b), end: Math.max(a, b) }];
        }
        return sectionRangesOf(row.jcdm);
    }

    function previewOf(value) {
        var text = textOf(value).replace(/[\u0000-\u001f\u007f]/g, '').replace(/"/g, '');
        if (text.length > 20) text = text.substr(0, 20) + '…';
        return text;
    }

    // ---------- 学期名与开学日 ----------
    var termName = textOf(term.name) || termNameOf(code) || '教务导入';

    var firstDay = firstDayFromDateInfo(data.dateInfo, code);
    var firstDayFromSchool = !!firstDay;
    if (!firstDay) firstDay = recentMondayIso(data.today);

    if (textOf(term.source) === 'auto') {
        warnings.push('学期是按当前日期推算的（' + termName + '）。如果这不是你要导入的学期，请在学期管理里修改。');
    }
    if (!firstDayFromSchool) {
        warnings.push('开学日期无法从教务获取，已按最近的周一（' + firstDay + '）推算，请在学期管理里核对。');
    }

    // ---------- 逐行转换 ----------
    // weekly：同一条安排会在每一周的结果里各出现一次，周次要并起来，跳过的行只算一次。
    var weekly = data.weekly === true;
    var order = [];
    var byCourse = {};
    var seenBlocks = {};
    var entries = [];
    var byEntry = {};
    var counted = {};
    var missing = { name: 0, day: 0, period: 0, week: 0, over: 0, bad: 0, except: 0 };
    var badNames = [];
    var skippedNames = [];
    var lost = { rows: 0, samples: [] };
    var noted = { rows: 0, samples: [] };
    var both = { rows: 0, samples: [] };
    var droppedWeeks = 0;
    var maxWeek = 0;
    var signature = '';

    function firstTime(kind) {
        if (!weekly) return true;
        var key = kind + '|' + signature;
        if (counted[key]) return false;
        counted[key] = true;
        return true;
    }

    // 样例是 [带原文的长写法, 只有课名的短写法]，放不下长的就用短的
    function addSample(list, name, extra) {
        var short = '「' + previewOf(name) + '」';
        if (list.length >= MAX_NOTE_TOKENS || list.some(function (item) { return item[1] === short; })) return;
        list.push([short + extra, short]);
    }

    function skip(reason, name, raw) {
        if (!firstTime('skip')) return;
        missing[reason]++;
        if (!name) return;
        if (reason === 'bad' || reason === 'except') addSample(badNames, name, '写着「' + previewOf(raw) + '」');
        else addSample(skippedNames, name, '');
    }

    function tally(kind, bucket, name, extra) {
        if (!firstTime(kind)) return;
        bucket.rows++;
        addSample(bucket.samples, name, extra);
    }

    // 宿主只收 200 字以内：原因、条数和处理办法先占位，剩下的长度才放课名和原文
    function fit(head, samples, tail) {
        var shown = '';
        for (var i = 0; i < samples.length && i < MAX_NOTE_TOKENS; i++) {
            for (var k = 0; k < 2; k++) {
                if ((head + '，例如' + shown + samples[i][k] + tail).length <= MAX_TEXT) {
                    shown += samples[i][k];
                    break;
                }
            }
        }
        return head + (shown ? '，例如' + shown : '') + tail;
    }

    for (var r = 0; r < rows.length; r++) {
        var row = rows[r] || {};
        signature = [row.kcmc, row.teaxms, row.jxcdmc, row.xq, row.ps, row.pe, row.jcdm].join('|');

        // 按周取时空行也会带上请求的周次：课名、星期、节次全空就当没有这一行
        if (!textOf(row.kcmc) && !textOf(row.xq) && !textOf(row.ps) && !textOf(row.jcdm)) continue;

        var name = textOf(decodeEntities(row.kcmc));
        if (!name) { skip('name', ''); continue; }

        var day = dayOfWeekOf(row.xq);
        if (day === null) { skip('day', name); continue; }

        var ranges = rangesOfRow(row);
        if (!ranges.length) { skip('period', name); continue; }

        var parsed = weeksOf(row.zc, true);
        if (parsed.error) {
            skip(parsed.error === 'empty' ? 'week' : parsed.error, name, row.zc);
            continue;
        }
        var weeks = parsed.weeks;
        if (parsed.lost.length) tally('lost', lost, name, '缺「' + previewOf(parsed.lost.join(',')) + '」');
        if (parsed.note) tally('note', noted, name, '写着「' + previewOf(row.zc) + '」');
        if (parsed.both) tally('both', both, name, '');
        if (parsed.over && firstTime('over')) droppedWeeks += parsed.over;

        var teacher = textOf(decodeEntities(row.teaxms)) || null;
        var location = textOf(decodeEntities(row.jxcdmc)) || null;
        var key = name + '\u0001' + (teacher || '');
        if (!byCourse[key]) {
            byCourse[key] = { name: name, teacher: teacher, note: null, blocks: [] };
            seenBlocks[key] = {};
            order.push(key);
        }

        for (var g = 0; g < ranges.length; g++) {
            var entryKey = [key, day, ranges[g].start, ranges[g].end, location || ''].join('\u0001');
            var entry = weekly ? byEntry[entryKey] : null;
            if (!entry) {
                entry = { key: key, day: day, range: ranges[g], location: location, weeks: [] };
                byEntry[entryKey] = entry;
                entries.push(entry);
            }
            entry.weeks = entry.weeks.concat(weeks);
        }
    }

    for (var q = 0; q < entries.length; q++) {
        var item = entries[q];
        var runs = runsOf(uniqueSorted(item.weeks));
        for (var n = 0; n < runs.length; n++) {
            var run = runs[n];
            var blockKey = [item.day, item.range.start, item.range.end, run.start, run.end, run.weekType, item.location || ''].join('|');
            if (seenBlocks[item.key][blockKey]) continue;   // 翻页重叠导致的重复行：同一条安排只留一条
            seenBlocks[item.key][blockKey] = true;
            if (run.end > maxWeek) maxWeek = run.end;
            byCourse[item.key].blocks.push({
                dayOfWeek: item.day,
                startPeriod: item.range.start,
                endPeriod: item.range.end,
                startWeek: run.start,
                endWeek: run.end,
                weekType: run.weekType,
                location: item.location
            });
        }
    }

    var reasons = [];
    if (missing.name) reasons.push('缺课程名 ' + missing.name + ' 条');
    if (missing.day) reasons.push('缺星期 ' + missing.day + ' 条');
    if (missing.period) reasons.push('缺节次 ' + missing.period + ' 条');
    if (missing.week) reasons.push('缺周次 ' + missing.week + ' 条');
    if (missing.over) reasons.push('周次超过第 ' + MAX_WEEKS + ' 周 ' + missing.over + ' 条');
    if (missing.bad) reasons.push('周次没认出来 ' + missing.bad + ' 条');
    if (missing.except) reasons.push('写明有几周不上 ' + missing.except + ' 条');

    if (order.length === 0) {
        if (!reasons.length) {
            throw new Error('这学期的课表里没有解析出任何课程：可能是课表还没发布，或教务系统改了数据格式');
        }
        throw new Error(fit('课程一门都没能导入（' + reasons.join('、') + '）', badNames.concat(skippedNames),
            '。请在教务页面核对后手动添加。'));
    }

    // 教务接口不给学期总周数（上游脚本也没存）：不能早于课表里最晚的周次，也不能少于学校作息的 20 周。
    // 被课表里更晚的周次抬高时必须出声 —— 抬高的是整学期的长度，用户不核对就发现不了。
    var totalWeeks = maxWeek > MIN_TOTAL_WEEKS ? maxWeek : MIN_TOTAL_WEEKS;
    if (totalWeeks > MAX_WEEKS) totalWeeks = MAX_WEEKS;
    if (maxWeek > MIN_TOTAL_WEEKS) {
        warnings.push('教务没有给出学期总周数，课表里最晚排到第 ' + maxWeek + ' 周，已把学期总周数按 ' +
            totalWeeks + ' 周计，如与实际不符可在学期管理里改。');
    } else {
        warnings.push('教务没有给出学期总周数，已取 ' + totalWeeks + ' 周（课表里最晚到第 ' + maxWeek + ' 周，学校作息按 ' +
            MIN_TOTAL_WEEKS + ' 周），如与实际不符可在学期管理里改。');
    }

    // 作息时间表：上游 GLMU 脚本自带的那张。第 1–5 节与桂医公开作息表一致（08:30 起），
    // 第 6–9 节与网上那份「临桂校区作息时间表」对不上（那份是第六节 14:00 起）。
    // 拿不到权威口径之前照上游原样给，但**必须说出来** —— 作息表决定每节课显示的时间。
    warnings.push('上下课时间取自适配器内置的桂医作息表（第一节 08:30），下午与晚上的时间未能与学校公开作息表核对一致，请在「学期管理」里核对一遍。');

    if (weekly) {
        var failedWeeks = data.failedWeeks || [];
        if (failedWeeks.length) {
            warnings.push('第 ' + failedWeeks.join('、') + ' 周的课表没有取到，这几周的课可能缺失，请稍后重新提取或对照教务页面核对。');
        }
        warnings.push(maxWeek > 20
            ? '教务按周给出课表，只查了第 1 到 20 周；查到的课里写着更晚周次的已照常导入，第 20 周之后才开始的课可能没有取到，请对照教务页面核对。'
            : '教务按周给出课表，这次只取第 1 到 20 周；第 20 周之后如果还有课，请对照教务页面手动添加。');
    }

    var skipped = missing.name + missing.day + missing.period + missing.week + missing.over + missing.bad + missing.except;
    if (skipped > 0) {
        warnings.push(fit('有 ' + skipped + ' 条课程记录信息不完整，已跳过（' + reasons.join('、') + '）',
            badNames.concat(weekly ? skippedNames : []), '。'));
    }
    if (lost.rows) {
        warnings.push(fit('有 ' + lost.rows + ' 条课程记录有一段周次没认出来、没有导入，请在教务页面核对', lost.samples, '。'));
    }
    if (noted.rows) {
        warnings.push(fit('有 ' + noted.rows + ' 条课程记录的周次不是常见写法，请核对导入的周次', noted.samples, '。'));
    }
    if (both.rows) {
        warnings.push(fit('有 ' + both.rows + ' 条课程记录同时写了单周和双周，按每周都上导入', both.samples, '。'));
    }
    if (droppedWeeks > 0) {
        warnings.push('有 ' + droppedWeeks + ' 个周次超出 ' + MAX_WEEKS + ' 周上限，已忽略。');
    }

    // 取数是不是取全了：接口回了 total 就按 total 对账；没回 total 时 extract.js 是「每页取满
    // 就继续翻、取不满为止」取完的（见 extract.js 的 fetchRows），这种情况也要如实说出来 ——
    // 没有总数就没有任何东西能证明课表是完整的，不说用户没有机会发现。
    var total = intOf(data.total);
    if (weekly) {
        // 按周取的没有记录总数可对账
    } else if (total !== null) {
        if (total > rows.length) {
            warnings.push('教务系统返回 ' + total + ' 条记录，只取到 ' + rows.length + ' 条，课表可能不完整。');
        }
    } else if (data.truncated === true) {
        warnings.push('教务系统没有返回记录总数，翻页已经到了页数上限、后面可能还有没取到的记录（已取 ' + rows.length + ' 条），课表可能不完整。');
    } else {
        warnings.push('教务系统没有返回记录总数，课表是按翻页取完的（共 ' + rows.length + ' 条），请核对课表是否完整。');
    }

    var courses = [];
    for (var c = 0; c < order.length; c++) courses.push(byCourse[order[c]]);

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
                periodTimes: PERIOD_TIMES,
                courses: courses
            }
        ]
    });
})()
