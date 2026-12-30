(function () {
    // 中国社会科学院大学 · 本科教务 课表解析（纯函数，不碰页面、不发请求）
    // 移植自 shiguang_warehouse 的 UCASS/ucass_01.js（MIT，上游作者 白舟）
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse
    // 上游快照 6e802a4（2026-12-28）；本校脚本提交 e6c6698。
    // 上游「上课安排」列是一段文字：「周次,星期X,HH:MM-HH:MM 地点 教师」，一格可以有几个时段，
    // 地点教师常只写在最后一个时段后面。
    // 上游给的是钟点：对得上内置 13 节表的换成节次；对不上的按钟点重叠落到最接近的连续节次，并提醒写明原钟点。
    // 页面上没有开学日期：按提取当天所在周的周一推算，并提醒。
    //
    // 移植改动（逐条对得上 AUDIT.md）：
    //   ① 周次解析重写为「段 + 单双标记」：标记紧跟在段后归前一段，出现在段前或逗号后归后一段；
    //      整串只有一个末尾标记、且前面各段都没写「周」时全局生效（「1-9,11-16(单周)」）；
    //   周次从哪里开始：先认换行 / 分号，再按空格切词，分不清的整门跳过（见 splitBetween）；
    //   ② 「(3学分)」「(1)」这类括号只删不读；超 30 周的周次丢弃并提醒；
    //   ③ 整行校验：任一时段的星期、钟点或周次读不出来（含第 0 周、起止颠倒），整行不导入；
    //      同一原因合成一条提醒；
    //   ④ 只认后面跟逗号的「星期X」，「周一鸣」这类姓名不当星期；
    //   ⑤ 同一行多个时段，地点教师缺的倒序继承；同一门课不同教师分开保留；
    //   ⑥ 课名进提醒前截到 20 字；提醒超过 20 条时前 19 条照常，其余合并为「另有 N 条」。
    //
    // 输入是 extract.js 交出来的原始结构：{ now, term: { code, name }, rows: [{ name, text }] }。
    var data = JSON.parse(__ncInput);

    var MAX_WEEK = 30;
    var DEFAULT_WEEKS = 20;
    var MAX_WARNINGS = 20;
    var MAX_WARNING_TEXT = 200;
    var MAX_NAME_IN_WARNING = 20;
    var PLACEHOLDER = /^[<＜]?(未知|待定|暂无|无|未指定|未安排|空)(教师|老师|教室|地点)?[>＞]?$/;
    var UNSCHEDULED = /^[<＜]?(待定|未排课|未安排|暂无|无|未知|未指定|空)?[>＞]?$/;
    // 周次与钟点里认的连接号：各种横线、波浪号、「至」「到」
    var DASH = '(?:[-\\u2010-\\u2015\\u2212\\uFE63\\uFF0D~\\uFF5E\\u301C至到])+';
    var DASH_ONE = DASH.slice(4, -3);
    // 周次写法里允许的字（括号整段先换成 B，括号里写了什么另查）
    var WEEK_CHARS = new RegExp('^(?:B|第|\\d|周|[单双]|[,，、]|' + '[' + DASH_ONE + '])+$');
    // 周次里只认这几种括号，其他的（除第 5 周、停课说明等）整门不导入
    var PLAIN_BRACKET = /^(单周?|双周?|周|\d+(-\d+)?|\d+(\.\d+)?学[分时]|共\d+周)$/;
    // 地点、教师里还剩着周次，说明切错了
    var LEFTOVER_WEEK = /\d周(?!年)|(^|[^（(])[单双]周|\d[（(]周|\d[（(][单双]周?[）)]\s*第?\d/;
    // 像缺了房号的地点（「机房」「教二」）：后面的数字可能是房号
    var LACKS_ROOM = /^\D*(机房|实验室|教室|[楼栋座]|教[一二三四五六七八九十A-Za-z]?)$/;
    // 能带编号的地点词紧贴「数字,」（「健身房3,11周」）
    var NUMBERED_TAIL = /([房楼室场馆栋座区堂]|教[一二三四五六七八九十A-Za-z]?)$/;
    // 内置 13 节表（照搬上游 timeSlots）
    var TIME_TABLE = [
        ['08:00', '08:45'], ['08:50', '09:35'], ['09:45', '10:30'], ['10:35', '11:20'], ['11:25', '12:10'],
        ['13:50', '14:35'], ['14:40', '15:25'], ['15:35', '16:20'], ['16:25', '17:10'], ['17:15', '18:00'],
        ['19:00', '19:45'], ['19:50', '20:35'], ['20:40', '21:25']
    ];
    var DAY_NUM = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '日': 7, '天': 7 };

    function clean(value) {
        if (value === null || value === undefined) return '';
        return String(value).replace(/\s+/g, ' ').trim();
    }

    function pad2(n) {
        return (n < 10 ? '0' : '') + n;
    }

    // 保留换行和分号（时段边界），其余空白压成一个空格
    function cellText(value) {
        var out = [];
        String(value === null || value === undefined ? '' : value).replace(/；/g, ';').split('\n').forEach(function (line) {
            if (clean(line)) out.push(clean(line));
        });
        return out.join('\n');
    }

    function clipText(text, max) {
        var one = String(text);
        if (one.length <= max) return one;
        var head = one.substring(0, max - 1);
        var last = head.charCodeAt(head.length - 1);
        if (last >= 0xD800 && last <= 0xDBFF) head = head.substring(0, head.length - 1);
        return head + '…';
    }

    function shortName(name) {
        return clipText(name, MAX_NAME_IN_WARNING);
    }

    var warnings = [];

    function pushWarning(message) {
        var text = clipText(message, MAX_WARNING_TEXT);
        if (warnings.indexOf(text) >= 0) return;
        warnings.push(text);
    }

    // 超过 20 条：前 19 条照常，第 20 条起合并成「另有 N 条」，N 含被合并的那条
    function finalWarnings() {
        if (warnings.length <= MAX_WARNINGS) return warnings;
        var kept = warnings.slice(0, MAX_WARNINGS - 1);
        kept.push(clipText('另有 ' + (warnings.length - kept.length) + ' 条提醒未列出', MAX_WARNING_TEXT));
        return kept;
    }

    function fieldOf(value) {
        var v = clean(String(value).replace(/\*/g, ''));
        return !v || PLACEHOLDER.test(v) ? null : v;
    }

    // 没导入的课按原因归组，一个原因只占一条提醒
    var REASONS = [
        ['range', '周次从第 0 周起或起止颠倒'],
        ['over', '周次超过第 30 周'],
        ['none', '按单双周挑不出任何一周'],
        ['special', '周次有特殊说明'],
        ['unsure', '上课安排里地点或教师和周次连在一起，分不清'],
        ['shape', '上课时间的写法认不出'],
        ['bad', '周次或时间读不出来'],
        ['unscheduled', '还没排上课时间（待定或未排课）']
    ];
    var skipped = {};

    function addTo(group, name) {
        if (!skipped[group]) skipped[group] = { count: 0, names: [] };
        skipped[group].count++;
        if (skipped[group].names.indexOf(name) < 0) skipped[group].names.push(name);
    }

    function namesText(names, max) {
        return names.slice(0, max).map(function (n) { return '「' + shortName(n) + '」'; }).join('') +
            (names.length > max ? '等' : '');
    }

    // 一门都没导入时的报错：课名和原因放中间，超长只截中间，结尾的处理办法保留
    function emptyError() {
        var head = '这学期的课表没有能导入的课程。';
        var tail = '请到教务系统核对后再导入。';
        var room = MAX_WARNING_TEXT - head.length - tail.length;
        function body(max) {
            return REASONS.filter(function (r) { return skipped[r[0]]; }).map(function (r) {
                return r[1] + '：' + namesText(skipped[r[0]].names, max);
            }).join('；') + '。';
        }
        var text = body(3);
        if (text.length > room) text = body(1);
        return head + clipText(text, room) + tail;
    }

    function minutesOf(text) {
        var m = /^(\d{1,2})[:：](\d{2})$/.exec(clean(text));
        if (!m) return -1;
        var h = Number(m[1]), mi = Number(m[2]);
        return h <= 23 && mi <= 59 ? h * 60 + mi : -1;
    }

    var SLOTS = TIME_TABLE.map(function (pair) {
        return { from: minutesOf(pair[0]), to: minutesOf(pair[1]) };
    });

    // 钟点 → 节次。完全对得上的直接换；对不上的取与时段重叠的节次，没有重叠就取最近的一节。
    function sectionsOf(fromText, toText) {
        var from = minutesOf(fromText), to = minutesOf(toText);
        if (from < 0 || to < 0 || from >= to) return null;
        var s = -1, e = -1, i;
        for (i = 0; i < SLOTS.length; i++) {
            if (SLOTS[i].from === from) s = i;
            if (SLOTS[i].to === to) e = i;
        }
        if (s >= 0 && e >= s) return { startPeriod: s + 1, endPeriod: e + 1, custom: false };
        var lo = -1, hi = -1, best = 0, bestGap = -1;
        for (i = 0; i < SLOTS.length; i++) {
            if (SLOTS[i].from < to && SLOTS[i].to > from) {
                if (lo < 0) lo = i;
                hi = i;
            }
            var gap = Math.max(0, SLOTS[i].from - to, from - SLOTS[i].to);
            if (bestGap < 0 || gap < bestGap) {
                best = i;
                bestGap = gap;
            }
        }
        if (lo < 0) {
            lo = best;
            hi = best;
        }
        return { startPeriod: lo + 1, endPeriod: hi + 1, custom: true };
    }

    // 周次串 → { weeks, over: 超 30 周的个数 }；读不出来返回 { reason }
    function weeksOf(raw) {
        var text = String(raw).replace(/第/g, '')
            .replace(/[（(]\s*周\s*[）)]/g, '周')
            .replace(/[（(]\s*([单双])\s*周?\s*[）)]/g, '$1')
            .replace(/[（(][^）)]*[）)]/g, '')
            .replace(/\s+/g, '');
        var re = new RegExp('([单双])周?|(\\d+)(周)?(?:' + DASH + '(\\d+))?(周)?|([,，、;；])', 'g');
        if (text.replace(re, '')) return { reason: 'bad' };
        var tokens = [], m;
        while ((m = re.exec(text)) !== null) {
            if (m[1]) tokens.push({ mark: m[1] });
            else if (m[2]) {
                tokens.push({ a: Number(m[2]), b: m[4] ? Number(m[4]) : Number(m[2]), zhou: !!(m[3] || m[5]) });
            } else tokens.push({ comma: true });
        }
        var lastRange = -1, earlierZhou = false, marks = [], i;
        for (i = 0; i < tokens.length; i++) {
            if (tokens[i].a !== undefined) {
                if (tokens[i].a < 1 || tokens[i].b < tokens[i].a) return { reason: 'range' };
                if (tokens[i].b > 99) return { reason: 'bad' };
                if (lastRange >= 0 && tokens[lastRange].zhou) earlierZhou = true;
                lastRange = i;
            }
            if (tokens[i].mark) marks.push(i);
        }
        if (lastRange < 0) return { reason: 'bad' };
        // 只有一个标记、在整串末尾、前面各段都没自己写「周」：全局生效
        var whole = !earlierZhou && marks.length === 1 && marks[0] > lastRange ? tokens[marks[0]].mark : '';
        var segs = [], pending = '', comma = false;
        for (i = 0; i < tokens.length; i++) {
            var t = tokens[i];
            if (t.comma) {
                comma = true;
            } else if (t.mark) {
                if (whole) continue;
                var last = segs[segs.length - 1];
                if (!comma && last && !last.mark) last.mark = t.mark;
                else pending = t.mark;
            } else {
                segs.push({ a: t.a, b: t.b, mark: pending });
                pending = '';
                comma = false;
            }
        }
        var out = [], seen = {}, over = [];
        for (i = 0; i < segs.length; i++) {
            var seg = segs[i];
            if (whole) seg.mark = whole;
            for (var w = seg.a; w <= seg.b; w++) {
                if (seg.mark === '单' && w % 2 === 0) continue;
                if (seg.mark === '双' && w % 2 === 1) continue;
                if (!seen[w]) {
                    seen[w] = true;
                    (w > MAX_WEEK ? over : out).push(w);
                }
            }
        }
        if (!out.length && !over.length) return { reason: 'none' };
        out.sort(function (x, y) { return x - y; });
        return { weeks: out, over: over };
    }

    // 排好序的周次 → 连续段（ALL）或隔周段（ODD / EVEN）
    function blocksOfWeeks(weeks) {
        var out = [], i = 0;
        while (i < weeks.length) {
            var step = 1, j = i;
            var gap = i + 1 < weeks.length ? weeks[i + 1] - weeks[i] : 0;
            if (gap === 1 || gap === 2) {
                step = gap;
                while (j + 1 < weeks.length && weeks[j + 1] - weeks[j] === step) j++;
            }
            out.push({
                startWeek: weeks[i],
                endWeek: weeks[j],
                weekType: step === 2 ? (weeks[i] % 2 === 1 ? 'ODD' : 'EVEN') : 'ALL'
            });
            i = j + 1;
        }
        return out;
    }

    // 地点在前、教师在后；有房间号时并进地点
    function partsOf(detail) {
        // 逗号后换行的两位教师（「张三,」「李四」）先接起来；地点行尾的逗号（「机房 2,」）不接
        var tokens = detail ? detail.replace(/^(\S*|[^\n]*\d(?:室|机房)?)[,，]\n/, '$1\n').replace(/([,，、])\n/g, '$1').split(/[\s;；]+/) : [];
        var position = tokens.length ? tokens.shift() : '';
        if (tokens.length && /^[A-Za-z]?\d+(?:[-–]\d+)?[A-Za-z]?(?:室|机房)?[,，]?$/.test(tokens[0])) {
            position += ' ' + tokens.shift().replace(/[,，]$/, '');
        }
        return { position: fieldOf(position.replace(/[,，]$/, '')), teacher: fieldOf(tokens.filter(fieldOf).join('、')) };
    }

    // 是不是一个周次写法的词
    function isWeeks(word) {
        var t = word.replace(/[（(][^（()）]*[）)]/g, 'B');
        // 单独一个数字后面直接跟「第」或单双标记再跟数字（「1第4周」「1(双)2-16周」）：前一个数字像房号
        return WEEK_CHARS.test(t) && !new RegExp('^(?:' + DASH + ')').test(t) && !/(^|[,，、周B单双])\d+(第|(?:[B单双]周?)+第?\d)/.test(t) &&
            /\d/.test(t) && /(周|B|单|双)[,，、]*$/.test(t);
    }

    // 只去掉周次内部的空格，其他空格都是词的边界
    function tighten(text) {
        return clean(text)
            .replace(/[（(]\s*([单双])\s*(周?)\s*[）)]/g, '($1$2)')
            .replace(new RegExp('([\\d周)）单双])\\s*(' + DASH + ')\\s*(?=[第\\d])', 'g'), '$1$2')
            .replace(/\s+(?=[,，、])/g, '')
            .replace(/([,，、])\s+(?=[\d第（(]|[单双]周?[\d第（(）)])/g, '$1')
            .replace(/第\s+(?=\d)/g, '第')
            .replace(new RegExp('(\\d)\\s+周(?=$|[\\s,，、()（）单双]|' + DASH + ')', 'g'), '$1周')
            .replace(new RegExp('周\\s+(?=(?:' + DASH + ')[第\\d])', 'g'), '周')
            .replace(/周\s+(?=[（(][单双]周?\))/g, '周')
            .replace(/(\d)\s+(?=\([单双]周?\)(?!\s*[第\d]))/g, '$1')
            .replace(/周\s+([单双]周?)(?=$|[\s,，])/g, '周$1')
            .replace(/周\s+(?=[（(][^（()）]*[）)](?:$|[\s,，]))/g, '周');
    }

    // 紧贴着写时，开头那个数字能不能拆成「房号 + 周次」（机房12-16周、教二2019-16周）
    function splittable(tail) {
        var num = /\d+/.exec(tail)[0];
        if (tail.charAt(0) === '第') return false;
        if (Number(num) > MAX_WEEK) return true;
        return num.length > 1 && num.charAt(1) !== '0';
    }

    // 规整空格只为了认周次；地点教师仍按原文交出（去掉末尾 n 个非空格字）
    function dropTail(text, n) {
        var i = text.length;
        while (i > 0 && n > 0) {
            i--;
            if (!/\s/.test(text.charAt(i))) n--;
        }
        return clean(text.slice(0, i));
    }

    // 紧贴写法里周次前面像姓名（可以是逗号、分号隔开的两位），不像地点
    function isName(head) {
        return /^([\u4e00-\u9fa5]{2,4}(\*|[（(][^（()）]*[）)])?[,，、;])*[\u4e00-\u9fa5]{2,4}(\*|[（(][^（()）]*[）)])?$/.test(head) &&
            !/[房楼室场馆栋座区]$/.test(head);
    }

    // 紧贴写法里，从这个位置到词尾只能是这些字
    var WEEK_TAIL = new RegExp('^(?:第|\\d|周|[单双]|[,，、()（）]|[' + DASH_ONE + '])+$');

    // 前一个词是「和」「除」这类连接说明：后半截不能单独当周次
    var JOINER = /^([单双和及与或]|(除|停|不含|不上|不包)[了去掉外上课含括]*)$|\d周?([和及与或除停]|不含|不上)$|^[（(][单双]周?[）)]$/;

    // 前一个词是不带「周」的区间（两端在 1–30、前小后大），或末尾紧贴着这样的区间（「张三1-8」「A3011-8」）
    function endsWithRange(word) {
        var m = new RegExp('(\\d+)(?:' + DASH + '|[,，、])(\\d+)[,，、]*$').exec(word);
        if (!m) return false;
        var end = Number(m[2]);
        // 紧贴在别的字后面、或前一个数不小于后一个（「机房 21-8」是机房 2 接 1-8）时，只有末位属于区间
        var start = Number(m[1]);
        if (m.index || start >= end) start = Number(m[1].slice(-1));
        return end <= MAX_WEEK && start < end;
    }

    // 从一段文字末尾切出周次。返回 { weeks, rest }（rest 是上一时段的地点教师）或 { reason }
    function cutWeeks(segment, bounded, hasPlace) {
        var words = tighten(segment).split(' ');
        // 「单单9-16周」「单单(单)1-8周」分不清是名字还是单周
        if (words.some(function (w) { return /(^|[,，、])[单双]{2,}第?\d/.test(w.replace(/[（()）周]/g, '')); })) return { reason: 'unsure' };
        // 整格开头或换行、分号之后的「(双周) 2-16周」：前面没有别的字，标记只能属于这段周次
        if (bounded && words.length === 2 && /^\([单双]周?\)$/.test(words[0])) words = [words.join('')];
        var last = words.pop();
        if (!isWeeks(last)) {
            // 紧贴着写：切点是「到词尾全是周次字符」的最靠前的数字或「第」
            // 周次后面接着连接、排除字样（「1-8和10-16周」）：认不出
            if (new RegExp('^第?\\d+(?:(?:' + DASH + ')\\d+)?周?(?:[和及与或除停]|不含|不上)').test(last)) return { reason: 'shape' };
            var p = -1;
            for (var i = 0; i < last.length && p < 0; i++) {
                if (/[第\d]/.test(last.charAt(i)) && WEEK_TAIL.test(last.slice(i))) p = i;
            }
            if (p <= 0) return { reason: 'shape' };
            var head = last.slice(0, p), tail = last.slice(p);
            var alone = !words.length && !hasPlace;
            // 前面有地点词、自己是姓名：后面的数字都属于周次
            var teacher = (!alone || /[,，、;]/.test(head)) && isName(head);
            if (!isWeeks(tail) || /([单双第除停非]周?|不含|不上|除[了去外]|\([单双]周?\))$|(^|[\d周)）])[和及与或]$/.test(head) ||
                (!teacher && splittable(tail)) ||
                // 「综合楼2-10(双)8-11周」「综合楼2-10单1-8周」：2-10 可能是楼号
                new RegExp('^\\d+(?:' + DASH + ')\\d+(?:[（(][单双]周?[）)]|[单双]周?)第?\\d').test(tail)) {
                return { reason: 'unsure' };
            }
            // 「机房2,9-16周」「健身房3,11周」：按周次读，提醒核对
            return { weeks: tail, rest: dropTail(segment, tail.replace(/\s/g, '').length),
                check: /^\d+[,，、]/.test(tail) && NUMBERED_TAIL.test(head) };
        }
        var taken = [last];
        while (words.length) {
            var w = words[words.length - 1];
            if (isWeeks(w) && /[周单双]/.test(w) && !/^\d+(\([单双]周?\)|[单双]周?)$/.test(w)) {
                taken.unshift(words.pop());
                continue;
            }
            // 「李四1-8(单) 9-16(双周)」「李四1-8单 9-16双周」：带单双标记的区间不能留在地点教师里
            if (new RegExp('\\d(?:' + DASH + '|[,，、])\\d+(?:[（(][单双]周?[）)]|[单双]周?)$').test(w)) return { reason: 'unsure' };
            // 「李双(双周) 2-16周」：括号是名字后的备注还是这段周次的，分不清。紧跟数字的（「教1(单周)」）是地点
            if (/[^\d\s][（(][单双]周?[）)]$/.test(w)) return { reason: 'unsure' };
            // 「教二201(双周) 2-16周」：括号可能是紧贴在房号后的下一段周次标记
            if (/\d\([单双]周\)$/.test(w)) return { reason: 'unsure' };
            // 「2(双周) 2-16周」：2 是房号还是周次分不清
            if (JOINER.test(w) || endsWithRange(w) || /^\d+(\([单双]周?\)|[单双]周?)$/.test(w)) {
                return { reason: 'unsure' };
            }
            break;
        }
        // 「机房 12-16周」也可能是「机房1」接 2-16 周：照现在的读法导入，但要提醒核对
        var before = words.length ? words[words.length - 1] : '';
        var check = /[房楼室教场]$/.test(before) && /^[1-9][1-9](?!\d)/.test(taken[0]);
        return { weeks: taken.join(' '), rest: dropTail(segment, taken.join('').length), check: check };
    }

    // 换行处是不是折在周次中间，要接回去。上一行以「第」或连接号结尾，或最后一个词是周次加逗号
    function wraps(prev, next) {
        var t = tighten(prev);
        var words = t.split(' ');
        var last = words[words.length - 1].replace(/[（(][^（()）]*[）)]/g, '');
        // 「2-16周 ↵ 双周」「5-13周 ↵ (单)」「5-13 ↵ (单)周」
        if (new RegExp('(\\d周|\\d(?:' + DASH + ')\\d+)$').test(t) && /^([（(]\s*[单双]\s*周?\s*[）)]周?|[单双]周?)$/.test(next)) return true;
        // 下一行以连接号或「周」开头：同一段周次
        if (new RegExp('^(?:周|' + DASH + ')').test(next) && /[\d周]$/.test(t)) return true;
        if (!/^[\d第单双（(,，、]/.test(next)) return false;
        // 「单某5, ↵ 9-16周」「张三1-8周, ↵ 9-16周」：紧贴在姓名后面的部分属于下一行的周次
        var glued = /^([^\d第]+)(第?\d.*[,，、])$/.exec(words[words.length - 1]);
        if (glued && isName(glued[1]) && /周|^(\d+[,，、])+$/.test(glued[2]) && /^第?\d/.test(next)) return true;
        if (/第$/.test(t) || new RegExp('(?:' + DASH + ')$').test(t)) return true;
        var one = '第?\\d+(?:(?:' + DASH + ')第?\\d+)?周?';
        var listed = /[,，、]$/.test(last) ? last : /^[,，、]/.test(next) ? last + ',' : '';
        if (!new RegExp('^(?:' + one + '[,，、])+$').test(listed)) return false;
        if (listed.match(/\d+/g).some(function (n) { return Number(n) > 53; })) return false;
        // 「机房 2,」是房号；「机房 1-8,」分不清，留给下面跳过
        return !(words.length === 2 && LACKS_ROOM.test(words[0]) && !/周/.test(listed));
    }

    // 「操场1-8周, ↵ 31-33周」：周次紧贴在地点后又在逗号处折行。接回去按一行读，并提醒核对
    function gluedWrap(prev, next) {
        var last = tighten(prev).split(' ').pop();
        var one = '第?\\d+(?:(?:' + DASH + ')第?\\d+)?';
        var m = new RegExp('^(.*?[^\\d第周,，、' + DASH_ONE.slice(1) + '-])(?:' + one + '周?[,，、])*' + one + '周[,，、]$').exec(last);
        return !!m && !isName(m[1]) && /^第?\d/.test(next);
    }

    // 没接回去的换行：上一行末尾还像半截周次就分不清
    function brokenWeeks(line, weeks) {
        var t = tighten(line);
        var last = t.split(' ').pop();
        if (/第$|(^| )[单双]周?$|[（(][单双]周?[）)]$|\d周?([和及与或除停]|不含|不上)$/.test(t) || new RegExp('(?:' + DASH + ')$').test(t)) return true;
        // 紧贴在楼、室这类字后面的区间（「综合楼2-10」）是地点
        if (endsWithRange(last) && !new RegExp('[房楼室场馆栋座区]\\d+(?:' + DASH + ')\\d+$').test(last)) return true;
        if (!/\d[,，、]$/.test(t)) return false;
        // 「语音教室5, ↵ 9-16周」：5 是房号还是周次分不清
        var room = /[房室场馆堂区](\d)[,，、]$/.exec(last);
        if (room && Number(room[1]) < Number(/\d+/.exec(weeks)[0])) return true;
        return /\d[,，、]\d+[,，、]$/.test(last) || /(^|[^\d])0[,，、]$/.test(last) || !new RegExp('^第?\\d+周?(?:' + DASH + ')').test(weeks);
    }

    // 「机房 2,9-16周」：2 可能是房号。超过 53 的数不会是周次（返回 'skip'）；能带编号的地点词后的按周次导入并提醒（返回 true）
    function roomComma(line) {
        var words = tighten(line).split(' '), check = false;
        for (var j = 0; j < words.length; j++) {
            var listed = /^(\d+)[,，、](?=第|[（(单双]|\d)/.exec(words[j]);
            if (!listed) continue;
            if (Number(listed[1]) > 53) return 'skip';
            // 地点词里已经带了编号（「第1-2教室」「A301」）就不会再缺房号
            if (j && NUMBERED_TAIL.test(words[j - 1]) && !/\d/.test(words[j - 1])) check = true;
        }
        return check;
    }

    // between 是上一时段钟点之后到本时段「星期X」之前的文字
    function splitBetween(between, first) {
        var body = between.replace(/^[\s,，]+|[\s;,，]+$/g, '');
        var cut;
        if (/[;\n]/.test(body)) {
            var lines = [], hard = [], semi = false, glue = false;
            body.split(/([;\n]+)/).forEach(function (piece, i) {
                if (i % 2) {
                    semi = piece.indexOf(';') >= 0;
                    return;
                }
                var one = clean(piece);
                if (!one) return;
                // 分号不会出现在周次内部
                var glued = lines.length > 0 && !semi && gluedWrap(lines[lines.length - 1], one);
                if (glued) glue = true;
                if (glued || (lines.length && !semi && wraps(lines[lines.length - 1], one))) {
                    lines[lines.length - 1] += one;
                } else {
                    hard.push(semi);
                    lines.push(one);
                }
                semi = false;
            });
            var tail = lines.pop(), afterSemi = hard.pop();
            var room = first ? false : roomComma(tail);
            if (room === 'skip') return { reason: 'unsure' };
            cut = cutWeeks(tail, true, lines.length > 0);
            if (cut.reason) return cut;
            if (cut.rest) {
                // 这一行里周次前面的字归上一时段。带排除字样的不猜；分号后的这一段连接字样也不猜
                // 分号后的这一段带停、除、和、及一类字样就不猜；换行后只拦单独成词的排除说明（「停车场」是地点）
                if (afterSemi ? /[停除和及与或]|不含|不上|不包/.test(cut.rest) : /(^|[\s,，])(停课?|除了?|不含|不上|不包括?)($|[\s第\d])/.test(cut.rest)) {
                    return { reason: 'unsure' };
                }
                lines.push(cut.rest);
            } else if (!afterSemi && lines.length) {
                if (brokenWeeks(lines[lines.length - 1], cut.weeks)) return { reason: 'unsure' };
                // 「A3015, ↵ 9-16周」「机房 5, ↵ 9-16周」：照现在的读法导入，但要提醒核对
                if (/\d[,，、]$/.test(lines[lines.length - 1])) cut.check = true;
            }
            cut.rest = lines.join('\n');
            if (glue || room) cut.check = true;
        } else {
            var listed = first ? false : roomComma(body);
            if (listed === 'skip') return { reason: 'unsure' };
            cut = cutWeeks(body, first);
            if (cut.reason) return cut;
            if (listed) cut.check = true;
        }
        if (first && cut.rest) return { reason: 'shape' };
        var brackets = cut.weeks.match(/[（(][^（()）]*[）)]/g) || [];
        for (var i = 0; i < brackets.length; i++) {
            if (!PLAIN_BRACKET.test(brackets[i].slice(1, -1).replace(/\s+/g, ''))) return { reason: 'special' };
        }
        return cut;
    }

    // 解析一格。返回 { items } 或 { reason }
    function parseRow(text) {
        var re = new RegExp('(?:星期|周)([1-7一二三四五六日天])\\s*[,，]\\s*(\\d{1,2}[:：]\\d{2})\\s*' + DASH +
            '\\s*(\\d{1,2}[:：]\\d{2})(?!\\d)', 'g');
        var matches = [], m;
        while ((m = re.exec(text)) !== null) matches.push(m);
        var fields = text.match(/(?:星期|周)[1-7一二三四五六日天](?=\s*[,，])/g) || [];
        if (!matches.length || matches.length !== fields.length) return { reason: 'shape' };

        var weekTexts = [], details = [], prevEnd = 0, check = false, k;
        for (k = 0; k < matches.length; k++) {
            var cut = splitBetween(text.slice(prevEnd, matches[k].index), k === 0);
            if (cut.reason) return { reason: cut.reason };
            weekTexts.push(cut.weeks);
            if (cut.check) check = true;
            if (k) details.push(cut.rest);
            prevEnd = matches[k].index + matches[k][0].length;
        }
        details.push(text.slice(prevEnd));

        // 地点教师：空的倒序继承后面那段
        for (k = 0; k < details.length; k++) {
            details[k] = details[k].replace(/^[\s;,，]+|[\s;,，]+$/g, '');
            if (LEFTOVER_WEEK.test(details[k])) return { reason: 'unsure' };
        }
        for (k = details.length - 2; k >= 0; k--) {
            if (!details[k]) details[k] = details[k + 1];
        }

        var items = [];
        for (k = 0; k < matches.length; k++) {
            var wk = weeksOf(weekTexts[k]);
            var sec = sectionsOf(matches[k][2], matches[k][3]);
            if (wk.reason) return { reason: wk.reason };
            if (!sec) return { reason: 'bad' };
            var parts = partsOf(details[k]);
            items.push({
                day: DAY_NUM[matches[k][1]] || Number(matches[k][1]),
                weeks: wk.weeks,
                over: wk.over,
                startPeriod: sec.startPeriod,
                endPeriod: sec.endPeriod,
                custom: sec.custom,
                from: matches[k][2],
                to: matches[k][3],
                position: parts.position,
                teacher: parts.teacher
            });
        }
        if (!items.some(function (it) { return it.weeks.length; })) return { reason: 'over' };
        return { items: items, check: check };
    }

    function sectionText(a, b) {
        return a === b ? '第 ' + a + ' 节' : '第 ' + a + ' 至 ' + b + ' 节';
    }

    function mondayOf(iso) {
        var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(clean(iso));
        if (!m) return null;
        var d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
        d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
        return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate());
    }

    var firstDay = mondayOf(data.now);
    if (!firstDay) throw new Error('无法确定今天的日期，无法推算开学日期，请重新导入');
    pushWarning('开学日期教务页面上没有，已按提取当天所在周的周一（' + firstDay + '）推算，请在「学期管理」里核对');

    var term = data.term || {};
    var termName = clean(term.name) || clean(term.code);
    if (!termName) {
        pushWarning('课表页上找不到学期选项，无法确认这张课表是哪一学期，请核对是否是要导入的那一学期');
    } else if (term.guessed === true) {
        pushWarning('课表页没有写明这张课表属于哪一学期，已按下拉框里显示的「' + shortName(termName) +
            '」导入，请在「学期管理」里核对');
    }

    var checkNames = [], overWeeks = {}, overNames = [], customWarnings = [];
    var courseKeys = [], courseMap = {};
    (data.rows || []).forEach(function (row) {
        var name = clean(row.name), text = cellText(row.text);
        if (!name) return;
        if (UNSCHEDULED.test(clean(text))) {
            addTo('unscheduled', name);
            return;
        }
        var parsed = parseRow(text);
        if (parsed.reason) {
            addTo(parsed.reason, name);
            return;
        }
        if (parsed.check) checkNames.push(name);
        parsed.items.forEach(function (it) {
            it.over.forEach(function (w) { overWeeks[w] = true; });
            if (it.over.length && overNames.indexOf(name) < 0) overNames.push(name);
            if (!it.weeks.length) return;
            if (it.custom) {
                customWarnings.push('「' + shortName(name) + '」教务写的上课时间 ' + it.from + '–' + it.to +
                    ' 与节次表对不上，已按最接近的' + sectionText(it.startPeriod, it.endPeriod) + '导入，请核对');
            }
            var ck = JSON.stringify([name, it.teacher]);
            if (!courseMap[ck]) {
                courseMap[ck] = { name: name, teacher: it.teacher, blockKeys: [], blocks: {} };
                courseKeys.push(ck);
            }
            var course = courseMap[ck];
            var bk = JSON.stringify([it.day, it.startPeriod, it.endPeriod, it.position]);
            if (!course.blocks[bk]) {
                course.blocks[bk] = {
                    dayOfWeek: it.day, startPeriod: it.startPeriod, endPeriod: it.endPeriod,
                    location: it.position, seen: {}, list: []
                };
                course.blockKeys.push(bk);
            }
            var blk = course.blocks[bk];
            it.weeks.forEach(function (w) {
                if (!blk.seen[w]) {
                    blk.seen[w] = true;
                    blk.list.push(w);
                }
            });
        });
    });

    var maxWeek = 0;
    var courses = courseKeys.map(function (ck) {
        var c = courseMap[ck];
        var blocks = [];
        c.blockKeys.forEach(function (bk) {
            var b = c.blocks[bk];
            b.list.sort(function (x, y) { return x - y; });
            blocksOfWeeks(b.list).forEach(function (run) {
                if (run.endWeek > maxWeek) maxWeek = run.endWeek;
                blocks.push({
                    dayOfWeek: b.dayOfWeek, startPeriod: b.startPeriod, endPeriod: b.endPeriod,
                    startWeek: run.startWeek, endWeek: run.endWeek, weekType: run.weekType,
                    location: b.location
                });
            });
        });
        return { name: c.name, teacher: c.teacher, note: null, blocks: blocks };
    });
    if (!courses.length) {
        if (Object.keys(skipped).length) throw new Error(emptyError());
        throw new Error('这学期的课表里没有读到课程。请确认已打开本学期课表后再导入。');
    }

    var totalWeeks = DEFAULT_WEEKS;
    if (maxWeek > DEFAULT_WEEKS) {
        totalWeeks = Math.min(maxWeek, MAX_WEEK);
        pushWarning('课表最晚排到第 ' + maxWeek + ' 周，已把学期总周数改为 ' + totalWeeks + ' 周，请在「学期管理」里核对');
    }

    // 顺序：开学日、学期、总周数在前，然后是没导入的课，最后是逐门的钟点核对
    REASONS.forEach(function (r) {
        var g = skipped[r[0]];
        if (g) pushWarning(r[1] + '，有 ' + g.count + ' 处没有导入：' + namesText(g.names, 3) + '，请到教务系统核对');
    });
    if (checkNames.length) {
        pushWarning('周次和教室可能连在一起写，有 ' + checkNames.length + ' 处：' + namesText(checkNames, 3) +
            '，已导入，请到教务系统核对周次和教室');
    }
    var overCount = Object.keys(overWeeks).length;
    if (overCount > 0) {
        pushWarning('有 ' + overCount + ' 个周次超过 30 周（' + namesText(overNames, 3) + '），已丢弃，请到教务系统核对');
    }
    customWarnings.forEach(pushWarning);

    var periodTimes = TIME_TABLE.map(function (pair, i) {
        return { periodIndex: i + 1, start: pair[0], end: pair[1] };
    });

    return JSON.stringify({
        specVersion: 1,
        kind: 'schedule',
        ocrAssisted: false,
        warnings: finalWarnings(),
        terms: [{
            name: termName || '当前学期',
            firstDay: firstDay,
            totalWeeks: totalWeeks,
            periodTimes: periodTimes,
            courses: courses
        }]
    });
})()
