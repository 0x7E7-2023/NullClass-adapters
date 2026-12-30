(function () {
    // 重庆电力高等专科学校教务适配器（正方教务，jwglxt）—— 第二步：教务原始数据 → 空课课表载荷。
    //
    // 移植自 shiguang_warehouse 的 CQEPC/cqepc.js
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 16Mu）
    //   上游快照 63a6482；空课本地快照 resources/CQEPC，快照提交 6e802a4（2026-12-28）
    // 这一段只做纯转换（不碰页面、不发请求，CI 用 Rhino 实跑）；取数全在 extract.js 里。
    //
    // 移植改动：
    //   ① 周次：逐字符认（认不出的整条跳过并点名，不静默少读）；「单/双」紧挨哪段归哪段，整串末尾的标记只向前作用到
    //      写了「周」或已有标记的那一段为止（「1-9,11-16(单周)」全段生效，「1-8周,9-16周(单)」只管后段），
    //      前面单独一个周数与单双对不上时保留（「6,9-15周(单)」）；读不出的那一段跳过点名，其余段照常导入；
    //      上游只认 "a-b周" 与 "a周"，认不出的写法整段塌成空数组，课被静默丢掉
    //   ② 括号里只有数字的（"(1)"、"(1-2)"）是教学班序号，整组摘掉；整串只有「(1-16)」时认作周次；含其它字的是备注（里面写明的单双周照用）
    //   ③ 上游要求 kcmc/xm/cdmc/xqj/jcs/zcd 六个字段全非空；这里只要求课名、星期、节次、周次，缺教师或教室留空并提醒
    //   ④ 节次连写（01-02-03-04）与不连续（1-2-5-6 拆成两条）；同课合并：去完全相同的行 → 首尾相接的节次合并 → 同节次周次取并集
    //   ⑤ 开学日：取校历第 1 周那一行里的星期一（没有则往前回退并提醒）；只有第 N 周时反推；没写周序号时要求各行正好差 7 天；
    //      第 1 周日期不在本学期应有的月份就整份不用，改推算并说明
    //   ⑥ 节次时间：教务给的坏行跳过、重复去重，缺的节次依次用本校 12 节表、空课内置表、顺推补；冲突则整表不用
    //   ⑦ 学期名取教务下拉框的学年学期，不拿适配器名当学期名；学年读不出来时用「学校名 + 第 X 学期」
    //   ⑧ 集中实践课（sjkList）没有星期节次，只在提醒里点名
    //   ⑨ 提醒条数超过 20 条时，第 20 条换成「另有 N 条…」，N 含被替换的那一条
    var data = JSON.parse(typeof __ncInput === 'undefined' ? '{}' : __ncInput);
    var term = data.term || {};
    var rows = (data.raw && data.raw.kbList instanceof Array) ? data.raw.kbList : [];
    var practiceRows = (data.raw && data.raw.sjkList instanceof Array) ? data.raw.sjkList : [];

    var MAX_WEEK = 30;
    var MAX_PERIOD = 20;
    var SCHOOL_TOTAL_WEEKS = 20;
    var SCHOOL_NAME = '重庆电力高等专科学校';
    var MAX_WARNINGS = 20;
    var MAX_WARNING_TEXT = 200;
    var NAME_TEXT_LIMIT = 20;
    var EXTEND_BREAK_MINUTES = 5;
    var EXTEND_CLASS_MINUTES = 45;
    var PLACEHOLDERS = ['未知', '待定', '暂无', '无', '未指定', '<待定>', '未知教师', '未知老师', '暂无教师', '暂无老师',
        '暂无教室', '暂无地点', '未知地点', '未知教室', '待定教师', '待定地点', '待定教室', '未安排', '空'];

    // 上游写死的 12 节作息（本校固定表：教务没给或缺哪节时用，逐节照抄上游）
    var UPSTREAM_PERIOD_TIMES = [
        { periodIndex: 1, start: '08:30', end: '09:10' },
        { periodIndex: 2, start: '09:20', end: '10:00' },
        { periodIndex: 3, start: '10:20', end: '11:00' },
        { periodIndex: 4, start: '11:10', end: '11:50' },
        { periodIndex: 5, start: '12:40', end: '13:20' },
        { periodIndex: 6, start: '13:30', end: '14:10' },
        { periodIndex: 7, start: '14:30', end: '15:10' },
        { periodIndex: 8, start: '15:20', end: '16:00' },
        { periodIndex: 9, start: '16:20', end: '17:00' },
        { periodIndex: 10, start: '17:10', end: '17:50' },
        { periodIndex: 11, start: '19:00', end: '19:40' },
        { periodIndex: 12, start: '19:50', end: '20:30' }
    ];

    // 空课内置节次表（12 节）：课表用到更晚的节次时，同号节次的开始不早于上一节下课才用它
    var BUILTIN_PERIOD_TIMES = [
        { periodIndex: 1, start: '08:00', end: '08:45' },
        { periodIndex: 2, start: '08:55', end: '09:40' },
        { periodIndex: 3, start: '10:00', end: '10:45' },
        { periodIndex: 4, start: '10:55', end: '11:40' },
        { periodIndex: 5, start: '14:00', end: '14:45' },
        { periodIndex: 6, start: '14:55', end: '15:40' },
        { periodIndex: 7, start: '16:00', end: '16:45' },
        { periodIndex: 8, start: '16:55', end: '17:40' },
        { periodIndex: 9, start: '18:30', end: '19:15' },
        { periodIndex: 10, start: '19:25', end: '20:10' },
        { periodIndex: 11, start: '20:20', end: '21:05' },
        { periodIndex: 12, start: '21:15', end: '22:00' }
    ];

    // 学期序号的推算锚点：第一学期多在 9 月初，第二学期多在 2 月下旬，夏季学期 7 月初；校历不可用时按它推第 1 周
    var KIND_CN = { first: '一', second: '二', third: '三' };
    var KIND_ANCHOR = {
        first: { month: 9, day: 1, rule: '第一学期 = 9 月 1 日所在周的周一' },
        second: { month: 2, day: 20, rule: '第二学期 = 2 月 20 日所在周的周一' },
        third: { month: 7, day: 1, rule: '夏季学期 = 7 月 1 日所在周的周一' }
    };

    // 计数器只记实际导入的行；跳过的行另记在 skipped 里
    var stats = { serial: 0, note: 0, noteSample: '', dropped: 0, both: 0 };
    var SKIP_REASONS = [
        ['noName', '没给课程名'],
        ['noDay', '没给星期或星期不在 1-7'],
        ['noPeriod', '没给节次'],
        ['badPeriod', '节次写法不认识'],
        ['noWeek', '没给周次'],
        ['badWeek', '周次读不出来'],
        ['overWeek', '周次超出第 30 周']
    ];
    var skipped = {};
    var noTeacher = {};
    var noLocation = {};
    var splitNames = {};
    var partial = { count: 0, items: [] };
    var missingSamples = [];

    function text(value) {
        if (value === null || value === undefined) return '';
        return String(value).replace(/\s+/g, ' ').trim();
    }

    function shortName(name) {
        var line = text(name);
        return line.length > NAME_TEXT_LIMIT ? line.substring(0, NAME_TEXT_LIMIT - 1) + '…' : line;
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

    function mondayOnOrBefore(year, month, day) {
        var date = new Date(Date.UTC(year, month - 1, day));
        var offset = (date.getUTCDay() + 6) % 7;
        return new Date(date.getTime() - offset * 86400000);
    }

    function isoOfAny(value) {
        var m = /^(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})/.exec(text(value));
        if (!m) return null;
        var month = parseInt(m[2], 10);
        var day = parseInt(m[3], 10);
        if (month < 1 || month > 12 || day < 1 || day > 31) return null;
        return m[1] + '-' + pad2(month) + '-' + pad2(day);
    }

    function mondayOfIso(iso) {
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

    // "08:10" / "08:10:00" → "08:10"；认不出来（含 24:00、85:45）返回 null
    function timeOf(value) {
        var m = /^([01]?\d|2[0-3]):([0-5]\d)/.exec(text(value));
        if (!m) return null;
        return (m[1].length < 2 ? '0' + m[1] : m[1]) + ':' + m[2];
    }

    function minutesOf(hhmm) {
        return parseInt(hhmm.substring(0, 2), 10) * 60 + parseInt(hhmm.substring(3, 5), 10);
    }

    function hhmmOf(total) {
        return pad2(Math.floor(total / 60)) + ':' + pad2(total % 60);
    }

    // 接口返回可能是裸数组，也可能套了一层对象；取出第一个数组，取不到就是空数组
    function listOf(value) {
        if (value instanceof Array) return value;
        if (value && typeof value === 'object') {
            for (var key in value) {
                if (Object.prototype.hasOwnProperty.call(value, key) && value[key] instanceof Array) return value[key];
            }
        }
        return [];
    }

    // 全角转半角（只管数字、括号、逗号）
    function fullToHalf(source) {
        return source
            .replace(/[０-９]/g, function (ch) { return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0); })
            .replace(/（/g, '(')
            .replace(/）/g, ')')
            .replace(/[，、；;]/g, ',');
    }

    function isPlaceholder(value) {
        for (var i = 0; i < PLACEHOLDERS.length; i++) {
            if (value === PLACEHOLDERS[i]) return true;
        }
        return false;
    }

    // 教师、教室：去掉占位词，剩下的原样留着；没有就是空串（输出时写 null）
    function fieldOf(value) {
        var clean = text(value);
        return isPlaceholder(clean) ? '' : clean;
    }

    var DASHES = /\s*[-~～－‐‑‒–—―−﹣至到]\s*/g;

    // 周次格里混进来的节次（「3-4节」「3,4节」）：从带「节」的那项往前，序号递增的项都算节次
    var SECTION_TEXT = /[0-9]+(?:-[0-9]+)*(?:\s*,\s*[0-9]+(?:-[0-9]+)*)*\s*节/g;
    function dropSections(all) {
        var parts = all.replace(/\s*节$/, '').split(/\s*,\s*/);
        var i = parts.length - 1;
        var next = parseInt(parts[i], 10);
        while (i > 0) {
            var nums = parts[i - 1].split('-');
            if (parseInt(nums[nums.length - 1], 10) >= next) break;
            next = parseInt(nums[0], 10);
            i--;
        }
        return parts.slice(0, i).join(',') + ',';
    }

    var EXCEPT_TEXT = /除|停|不含|不包括|不上|无课|没课|放假|取消|调课/;
    var NEXT_SEGMENT = /,|\s(?=[单双]?[0-9])/;

    // 周次文本 → { weeks, error, serial, note, noteSample, dropped, both }；error：noWeek / badWeek / overWeek
    //   标记归属：紧挨在段之后归前一段，紧挨在段之前归后一段；前一段已有标记时归后一段。
    //   整串末尾的标记归最后一段，并向前作用到没写「周」且没有标记的段（1-9,11-16(单周) 全段生效）
    function weeksOf(source) {
        var out = { weeks: [], error: null, serial: 0, note: 0, noteSample: '', dropped: 0, both: 0, lost: [] };
        var s = fullToHalf(text(source));
        if (!s) { out.error = 'noWeek'; return out; }
        // 「除第5周」「第5周停课」：照周次导入会多排课，整条不导入并点名
        if (EXCEPT_TEXT.test(s)) { out.error = 'badWeek'; return out; }
        s = s.replace(/周数[:：]/g, '').replace(/第/g, '').replace(/共\s*[0-9]+\s*(?:周次|周|次课|次|学时|课时|学分|节课|节|讲)?/g, ' ')
            .replace(DASHES, '-')
            .replace(SECTION_TEXT, dropSections)
            .replace(/([0-9])\s*周(?=-)/g, '$1');
        var bare = !/[0-9]/.test(s.replace(/\([^()]*\)/g, ''));
        s = s.replace(/\(([^()]*)\)(\s*周)?/g, function (all, inner, zhou) {
            var tail = zhou || '';
            if (/^[\s,\-0-9单双周]*$/.test(inner)) {
                if (/[单双周]/.test(inner)) return inner + tail;
                if (!/[0-9]/.test(inner)) return ',';
                if (zhou || bare) return inner + tail;
                out.serial++;
                return ',' + tail;
            }
            out.note++;
            if (!out.noteSample) out.noteSample = all;
            // 「单周上机」「单周,上机」：单双照用，其余文字当备注
            var marks = inner.match(/单双周|[单双]周|(^|,)\s*[单双]\s*(?=,|$)/g);
            return (marks ? marks.join('').replace(/[^单双]/g, '') + '周' : ',') + tail;
        });
        s = s.replace(/[()]/g, ',');

        var items = [];
        var ranges = [];
        var token = /^(?:([0-9]+)(?:-([0-9]+))?(\s*周)?|([单双])周?|(,)|周|\s+)/;
        // 逗号分开的各段各自判断：读不出的那段整段丢掉并记下原文
        var itemMark = 0;
        var rangeMark = 0;
        var segment = s;
        var lose = function () {
            var gone = segment.split(NEXT_SEGMENT)[0].replace(/^\s+|\s+$/g, '');
            out.lost.push(gone);
            items.length = itemMark;
            // 「单1-8周(双) 16-9周」：前一段已有自己的标记，(双) 属于丢掉的那段，一起丢
            var n = items.length;
            if (/[0-9]/.test(gone) && n > 2 && items[n - 1].mark && items[n - 2].range && items[n - 3].mark) items.length = n - 1;
            items.push({ comma: true }); // 标记不能跨过丢掉的段落到后面
            itemMark = items.length;
            ranges.length = rangeMark;
            var next = s.search(NEXT_SEGMENT);
            s = next < 0 ? '' : s.substring(next);
        };
        var spaced = false;
        while (s) {
            var m = token.exec(s);
            if (!m) { lose(); continue; }
            var a = m[1] ? parseInt(m[1], 10) : 0;
            var b = m[2] ? parseInt(m[2], 10) : a;
            // 第 0 周、首大于尾：这一段不导入，不替教务猜
            if (m[1] && (a < 1 || b < a || b > 99)) { lose(); continue; }
            s = s.substring(m[0].length);
            if (/^\s+$/.test(m[0]) && !/^[单双](?![0-9])/.test(s)) {
                itemMark = items.length;
                rangeMark = ranges.length;
                segment = s;
            }
            if (m[1]) {
                var range = { from: a, to: b, mark: 0, zhou: !!m[3] };
                ranges.push(range);
                items.push({ range: range });
            } else if (m[4]) {
                // 「1-8周 单9-16周」：前面空开、后面紧贴数字的标记归后一段
                items.push({ mark: m[4] === '单' ? 1 : 2, ahead: spaced && /^[0-9]/.test(s) });
            } else if (m[5]) {
                items.push({ comma: true });
                itemMark = items.length;
                rangeMark = ranges.length;
                segment = s;
            }
            spaced = /^\s+$/.test(m[0]);
        }
        if (!ranges.length) { out.error = 'badWeek'; return out; }

        // 标记按位存：1 单、2 双、3 两个都写了（按每周都上，并提醒）
        var last = -1;
        var i;
        for (i = 0; i < items.length; i++) if (items[i].range) last = i;
        var tailMark = 0;
        for (i = 0; i < items.length; i++) {
            var item = items[i];
            if (!item.mark) continue;
            if (i > last) { tailMark |= item.mark; continue; }
            var prev = i > 0 ? items[i - 1].range : null;
            var next = items[i + 1] ? items[i + 1].range : null;
            var target = (prev && !item.ahead && (!prev.mark || prev.mark === item.mark)) ? prev : (next || prev);
            if (target) target.mark |= item.mark;
            else if (items[i + 1] && items[i + 1].mark) items[i + 1].mark |= item.mark;
        }
        if (tailMark) {
            var k = ranges.length - 1;
            var open = !ranges[k].mark;
            ranges[k].mark |= tailMark;
            for (k = k - 1; open && k >= 0 && !ranges[k].mark && !ranges[k].zhou; k--) ranges[k].mark = tailMark;
        }

        var seen = {};
        for (i = 0; i < ranges.length; i++) {
            var r = ranges[i];
            if (r.mark === 3) out.both++;
            for (var w = r.from; w <= r.to; w++) {
                // 单独一个周数与单双对不上（6,9-15周(单) 的 6）：保留这一周
                if (r.from !== r.to && ((r.mark === 1 && w % 2 === 0) || (r.mark === 2 && w % 2 === 1))) continue;
                if (w > MAX_WEEK) { out.dropped++; continue; }
                if (!seen[w]) { seen[w] = true; out.weeks.push(w); }
            }
        }
        out.weeks.sort(function (x, y) { return x - y; });
        if (!out.weeks.length) out.error = out.dropped ? 'overWeek' : 'badWeek';
        return out;
    }

    // 周次数组 → 极大段（步长 1 为每周，步长 2 为单双周）；一门课多段就写成多个 block
    function runsOf(weeks) {
        var runs = [];
        var i = 0;
        while (i < weeks.length) {
            var step = 1;
            if (i + 1 < weeks.length && weeks[i + 1] - weeks[i] === 2) step = 2;
            var j = i;
            while (j + 1 < weeks.length && weeks[j + 1] - weeks[j] === step) j++;
            var run = { start: weeks[i], end: weeks[j], weekType: 'ALL' };
            if (step === 2 && run.start !== run.end) run.weekType = run.start % 2 === 1 ? 'ODD' : 'EVEN';
            runs.push(run);
            i = j + 1;
        }
        return runs;
    }

    // 节次：「1-2」「3-4节」「第9-10节」「1,2」「0102」「01-02-03-04」→ 连续段列表；返回错误原因字符串或 { segments }
    //   两个数用连字符是区间；三个以上是逐节连写（必须递增）。括号里的纯数字是序号，先摘掉
    function sectionsOf(source) {
        var s = fullToHalf(text(source)).replace(/\([ ]*[0-9]+[ ]*\)/g, '').replace(DASHES, '-')
            .replace(/节-/g, '-').replace(/-第/g, '-').replace(/[节第\[\]【】]/g, ' ').replace(/\s+/g, ',');
        if (!s) return 'noPeriod';
        var parts = s.split(',');
        var used = {};
        var lost = [];
        var i;
        var j;
        for (i = 0; i < parts.length; i++) {
            var part = parts[i];
            if (!part) continue;
            var nums;
            if (/^([0-9]{2}){2,}$/.test(part)) nums = part.match(/[0-9]{2}/g);
            else if (/^[0-9]{1,2}(-[0-9]{1,2})*$/.test(part)) nums = part.split('-');
            else { lost.push(part); continue; }
            var bad = false;
            for (j = 0; j < nums.length; j++) {
                nums[j] = parseInt(nums[j], 10);
                if (nums[j] < 1 || nums[j] > MAX_PERIOD || (j && (nums[j] < nums[j - 1] || (nums.length > 2 && nums[j] === nums[j - 1])))) bad = true;
            }
            if (bad) { lost.push(part); continue; }
            for (j = 0; j < nums.length; j++) used[nums[j]] = true;
            if (nums.length === 2 && part.indexOf('-') >= 0) {
                for (j = nums[0]; j < nums[1]; j++) used[j] = true;
            }
        }
        var segments = [];
        for (i = 1; i <= MAX_PERIOD; i++) {
            if (!used[i]) continue;
            if (segments.length && segments[segments.length - 1].end === i - 1) segments[segments.length - 1].end = i;
            else segments.push({ start: i, end: i });
        }
        return segments.length ? { segments: segments, lost: lost } : 'badPeriod';
    }

    // 教务节次时间（jcmc / qssj / jssj）→ { status: 'ok' | 'none' | 'bad', given: {节次: 时间}, max }
    //   午休、第 0 节、缺时间、起止颠倒的行跳过；完全重复的去重；同一节给了两个时间算有误
    function givenPeriods(value) {
        var list = listOf(value);
        var result = { status: list.length ? 'bad' : 'none', given: {}, max: 0 };
        for (var i = 0; i < list.length; i++) {
            var row = list[i] || {};
            var m = /^第?\s*([0-9]{1,2})\s*节?$/.exec(text(row.jcmc));
            var index = m ? parseInt(m[1], 10) : 0;
            var start = timeOf(row.qssj);
            var end = timeOf(row.jssj);
            if (index < 1 || index > MAX_PERIOD || !start || !end || minutesOf(start) >= minutesOf(end)) continue;
            var old = result.given[index];
            if (old && (old.start !== start || old.end !== end)) return { status: 'bad', given: {}, max: 0 };
            result.given[index] = { periodIndex: index, start: start, end: end };
            if (index > result.max) result.max = index;
        }
        if (result.max) result.status = 'ok';
        return result;
    }

    // 排出第 1..last 节：教务给了就用；缺的依次试本校固定表、空课内置表的同号节次，都接不上再顺推。
    // 返回 null 表示教务给的时间互相冲突
    function buildPeriods(given, last) {
        var table = { times: [], school: [], builtin: [], sequence: [], uncoveredFrom: 0 };
        var prevEnd = -1;
        for (var p = 1; p <= last; p++) {
            var slot = given[p];
            if (slot) {
                if (minutesOf(slot.start) < prevEnd) return null;
            } else {
                var later = null;
                for (var q = p + 1; q <= MAX_PERIOD && !later; q++) later = given[q] || null;
                var limit = later ? minutesOf(later.start) : 23 * 60 + 59;
                var fits = function (c) {
                    return c && minutesOf(c.start) >= prevEnd && minutesOf(c.end) <= limit;
                };
                if (fits(UPSTREAM_PERIOD_TIMES[p - 1])) {
                    slot = UPSTREAM_PERIOD_TIMES[p - 1];
                    table.school.push(p);
                } else if (fits(BUILTIN_PERIOD_TIMES[p - 1])) {
                    slot = BUILTIN_PERIOD_TIMES[p - 1];
                    table.builtin.push(p);
                } else {
                    var from = prevEnd + EXTEND_BREAK_MINUTES;
                    var to = from + EXTEND_CLASS_MINUTES;
                    if (prevEnd < 0 || to > limit) {
                        if (later || prevEnd < 0) return null;
                        table.uncoveredFrom = p;
                        break;
                    }
                    slot = { start: hhmmOf(from), end: hhmmOf(to) };
                    table.sequence.push(p);
                }
            }
            table.times.push({ periodIndex: p, start: slot.start, end: slot.end });
            prevEnd = minutesOf(slot.end);
        }
        return table;
    }

    var CN_DIGITS = '一二三四五六七八九';
    var WEEK_NUMBER = '([0-9]{1,2}|[一二三]?十[一二三四五六七八九]?|[一二三四五六七八九])';

    function numberOf(s) {
        if (/^[0-9]/.test(s)) return parseInt(s, 10);
        var at = s.indexOf('十');
        if (at < 0) return CN_DIGITS.indexOf(s) + 1;
        return (at ? CN_DIGITS.indexOf(s.charAt(0)) + 1 : 1) * 10 +
            (s.length > at + 1 ? CN_DIGITS.indexOf(s.charAt(at + 1)) + 1 : 0);
    }

    // "1" / "第1周" / "第一周" → 1
    function weekNumberOf(value) {
        var m = new RegExp('^第?\\s*' + WEEK_NUMBER + '\\s*周?$').exec(text(value));
        return m ? numberOf(m[1]) : null;
    }

    function dayOf(iso) {
        return Date.UTC(parseInt(iso.substring(0, 4), 10), parseInt(iso.substring(5, 7), 10) - 1,
            parseInt(iso.substring(8, 10), 10)) / 86400000;
    }

    function isoOfDay(day) {
        return isoOf(new Date(day * 86400000));
    }

    // 一行校历的起始日（天数）：rq / zcrq / ksrq / zrq 里第一个带日期的字段
    function startOf(row) {
        var fields = [row.rq, row.zcrq, row.ksrq, row.zrq];
        for (var i = 0; i < fields.length; i++) {
            var found = text(fields[i]).match(/\d{4}[-\/.]\d{1,2}[-\/.]\d{1,2}/g);
            var first = found && isoOfAny(found[0]);
            if (first) return dayOf(first);
        }
        return null;
    }

    // 校历 → { rows, start: 第 1 周起始日（天数）或 null, guessed: 第 1 周是猜的, weeks }
    //   有周序号：取最小的那一周反推第 1 周；完全没有周序号：各行正好差 7 天才把最早一行当第 1 周
    function calendarInfo(value) {
        var list = listOf(value);
        var info = { rows: list.length, start: null, guessed: false, weeks: 0 };
        var best = null;
        var plain = [];
        var numbered = false;
        for (var i = 0; i < list.length; i++) {
            var row = list[i] || {};
            var week = weekNumberOf(row.zs);
            if (week === null) week = weekNumberOf(row.zsmc);
            if (week === null) {
                var named = new RegExp('第\\s*' + WEEK_NUMBER + '\\s*周').exec(text(row.zcrq));
                if (named) week = numberOf(named[1]);
            }
            var day = startOf(row);
            if (week !== null && week >= 1) {
                numbered = true;
                if (week > info.weeks) info.weeks = week;
                if (day !== null && (!best || week < best.week)) best = { week: week, day: day };
            } else if (day !== null) {
                plain.push(day);
            }
        }
        if (best) {
            info.start = best.day - 7 * (best.week - 1);
        } else if (!numbered && plain.length) {
            plain.sort(function (a, b) { return a - b; });
            for (var k = 1; k < plain.length; k++) {
                if (plain[k] - plain[k - 1] !== 7) return info;
            }
            info.start = plain[0];
            info.guessed = true;
        }
        return info;
    }

    // 开学日取第 1 周的星期一：周日排起时是次日，其余往前回退
    function mondayFor(start) {
        var weekday = new Date(start * 86400000).getUTCDay();
        if (weekday === 0) return { iso: isoOfDay(start + 1), back: false };
        return { iso: mondayOfIso(isoOfDay(start)), back: weekday !== 1 };
    }

    // 第 1 周要落在本学期应有的年月：第一学期 8-10 月，第二学期次年 1-4 月，夏季学期次年 6-8 月
    function plausibleStart(iso, year, kind) {
        var range = { first: [0, 8, 10], second: [1, 1, 4], third: [1, 6, 8] }[kind];
        var month = parseInt(iso.substring(5, 7), 10);
        return parseInt(iso.substring(0, 4), 10) === year + range[0] && month >= range[1] && month <= range[2];
    }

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

    function termName(kind) {
        var label = text(term.xnmText);
        if (/^[0-9]{4}-[0-9]{4}$/.test(label)) return label + '学年第' + KIND_CN[kind] + '学期';
        var year = termYear();
        if (year) return year + '-' + (year + 1) + '学年第' + KIND_CN[kind] + '学期';
        return SCHOOL_NAME + ' 第' + KIND_CN[kind] + '学期';
    }

    // ---------- 逐行转换 ----------
    var courses = [];
    var courseByKey = {};
    var entries = [];

    function courseOf(name, teacher) {
        var key = JSON.stringify([name, teacher]);
        if (!courseByKey[key]) {
            courseByKey[key] = { name: name, teacher: teacher, blocks: [] };
            courses.push(courseByKey[key]);
        }
        return courseByKey[key];
    }

    // 课名去重后最多点 3 个
    function namesText(dict) {
        var names = Object.keys(dict);
        var shown = [];
        for (var i = 0; i < names.length && i < 3; i++) shown.push(shortName(names[i]));
        return shown.join('、') + (names.length > 3 ? ' 等' : '');
    }

    function skip(reason, name, sample) {
        if (!skipped[reason]) skipped[reason] = { count: 0, names: {}, sample: '' };
        var entry = skipped[reason];
        entry.count++;
        if (name) entry.names[name] = true;
        if (!entry.sample) entry.sample = shortName(sample);
    }

    var importedRows = 0;
    for (var r = 0; r < rows.length; r++) {
        var row = rows[r] || {};
        var name = text(row.kcmc);
        // 整行空白：跳过，不提醒
        if (!name && !text(row.xqj) && !text(row.jcs) && !text(row.zcd)) continue;
        if (!name) { skip('noName', '', ''); continue; }
        var day = intOf(row.xqj);
        if (!(day >= 1 && day <= 7)) { skip('noDay', name, ''); continue; }
        var sections = sectionsOf(row.jcs);
        if (typeof sections === 'string') { skip(sections, name, row.jcs); continue; }
        var parsed = weeksOf(row.zcd);
        if (parsed.error) { skip(parsed.error, name, row.zcd); continue; }
        importedRows++;
        stats.serial += parsed.serial;
        stats.note += parsed.note;
        stats.dropped += parsed.dropped;
        stats.both += parsed.both;
        if (!stats.noteSample) stats.noteSample = parsed.noteSample;
        var lostText = sections.lost.map(function (x) { return '节次「' + shortName(x) + '」'; })
            .concat(parsed.lost.map(function (x) { return '周次「' + shortName(x) + '」'; }));
        if (lostText.length) {
            partial.count++;
            if (partial.items.length < 3) partial.items.push(shortName(name) + ' 缺' + lostText.join('、'));
        }
        if (sections.segments.length > 1) splitNames[name] = true;
        var teacher = fieldOf(row.xm);
        var location = fieldOf(row.cdmc);
        if (!teacher) noTeacher[name] = true;
        if (!location) noLocation[name] = true;
        if ((!teacher || !location) && missingSamples.length < 3 && missingSamples.indexOf(shortName(name)) < 0) {
            missingSamples.push(shortName(name));
        }
        for (var sg = 0; sg < sections.segments.length; sg++) {
            entries.push({
                course: courseOf(name, teacher),
                name: name,
                teacher: teacher,
                location: location,
                day: day,
                start: sections.segments[sg].start,
                end: sections.segments[sg].end,
                weeks: parsed.weeks
            });
        }
    }

    // 完全相同的行只留一条（必须在合并之前去，否则合并后才出现的重复会漏网）
    var ledger = {};
    var unique = [];
    for (var e = 0; e < entries.length; e++) {
        var en = entries[e];
        var dupKey = JSON.stringify([en.name, en.teacher, en.location, en.day, en.start, en.end, en.weeks]);
        if (ledger[dupKey]) continue;
        ledger[dupKey] = true;
        unique.push(en);
    }

    function cmpText(a, b) {
        return a < b ? -1 : (a > b ? 1 : 0);
    }

    function weeksKey(en) {
        return en.weeks.join(',');
    }

    // 排序后相邻比较的稳定版本（ES5 的 sort 不保证稳定，用原序号兜底）
    function sortStable(list, cmp) {
        for (var i = 0; i < list.length; i++) list[i].order = i;
        list.sort(function (a, b) { return cmp(a, b) || (a.order - b.order); });
        return list;
    }

    function sameSlot(a, b) {
        return a.name === b.name && a.teacher === b.teacher && a.location === b.location && a.day === b.day;
    }

    // 阶段 1：同课、同日、同周次，节次首尾相接的合成一条
    sortStable(unique, function (a, b) {
        return cmpText(a.name, b.name) || cmpText(a.teacher, b.teacher) || cmpText(a.location, b.location) ||
            (a.day - b.day) || cmpText(weeksKey(a), weeksKey(b)) || (a.start - b.start);
    });
    var stage1 = [];
    var cur = null;
    for (var s1 = 0; s1 < unique.length; s1++) {
        var nx = unique[s1];
        if (cur && sameSlot(cur, nx) && weeksKey(cur) === weeksKey(nx) && cur.end + 1 === nx.start) {
            cur.end = nx.end;
            continue;
        }
        if (cur) stage1.push(cur);
        cur = nx;
    }
    if (cur) stage1.push(cur);

    // 阶段 2：同课、同日、同节次的，周次取并集
    sortStable(stage1, function (a, b) {
        return cmpText(a.name, b.name) || cmpText(a.teacher, b.teacher) || cmpText(a.location, b.location) ||
            (a.day - b.day) || (a.start - b.start) || (a.end - b.end);
    });
    var merged = [];
    cur = null;
    for (var s2 = 0; s2 < stage1.length; s2++) {
        var n2 = stage1[s2];
        if (cur && sameSlot(cur, n2) && cur.start === n2.start && cur.end === n2.end) {
            var have = {};
            var union = [];
            var all = cur.weeks.concat(n2.weeks);
            for (var u = 0; u < all.length; u++) {
                if (!have[all[u]]) { have[all[u]] = true; union.push(all[u]); }
            }
            cur.weeks = union.sort(function (x, y) { return x - y; });
            continue;
        }
        if (cur) merged.push(cur);
        cur = n2;
    }
    if (cur) merged.push(cur);

    var maxWeek = 0;
    var maxPeriod = 0;
    for (var mi = 0; mi < merged.length; mi++) {
        var item = merged[mi];
        var runs = runsOf(item.weeks);
        for (var ri = 0; ri < runs.length; ri++) {
            var run = runs[ri];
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

    var practiceNames = {};
    for (var q = 0; q < practiceRows.length; q++) {
        var practiceName = text(practiceRows[q] && practiceRows[q].kcmc);
        if (practiceName) practiceNames[practiceName] = true;
    }
    var practiceCount = Object.keys(practiceNames).length;

    var kind = termKind();

    if (!courses.length) {
        var why = [];
        var lostNames = {};
        for (var x = 0; x < SKIP_REASONS.length; x++) {
            var lost = skipped[SKIP_REASONS[x][0]];
            if (!lost) continue;
            why.push(SKIP_REASONS[x][1] + ' ' + lost.count + ' 条');
            for (var lostName in lost.names) lostNames[lostName] = true;
        }
        if (!why.length) {
            throw new Error('教务系统里' + termName(kind) + '没有排进周课表的课' +
                (practiceCount ? '（只有集中实践课：' + namesText(practiceNames) + '）' : '，可能还没排课') +
                '。要导入别的学期，请在教务页面里选好学期再点「提取课表」');
        }
        // 先列全部原因和条数，剩下的长度才放课名
        var head = termName(kind) + '的排课一条都没能导入：' + why.join('；');
        var tail = '。请在教务页面核对，并把这条提示反馈给空课';
        var all = Object.keys(lostNames);
        var listed = '';
        var shownCount = 0;
        for (var n = 0; n < all.length; n++) {
            var more = listed + (listed ? '、' : '。涉及：') + shortName(all[n]);
            if (head.length + more.length + 2 + tail.length > MAX_WARNING_TEXT) break;
            listed = more;
            shownCount++;
        }
        if (listed && shownCount < all.length) listed += ' 等';
        throw new Error(head + listed + tail);
    }

    // ---------- 开学日与总周数 ----------
    var year = termYear();
    var calendar = calendarInfo(data.calendar);
    var start = null;
    var calendarUsed = false;
    var calendarRejected = false;
    var found = calendar.start === null ? null : isoOfDay(calendar.start);
    var monday = found ? mondayFor(calendar.start) : null;
    if (found && year && plausibleStart(monday.iso, year, kind)) {
        start = { iso: monday.iso, back: monday.back };
        calendarUsed = true;
    } else if (year) {
        if (found) calendarRejected = true;
        var anchor = KIND_ANCHOR[kind];
        start = {
            iso: isoOf(mondayOnOrBefore(year + (kind === 'first' ? 0 : 1), anchor.month, anchor.day)),
            rule: anchor.rule
        };
    } else {
        start = { iso: mondayOfIso(isoOfAny(data.today) || localTodayIso()), rule: '今天的周一' };
    }
    // 校历的开学日被判为别的学期时，它的周数也不可信，一并作废
    if (calendarRejected) calendar.weeks = 0;

    var calendarWeeks = calendar.weeks;
    var totalWeeks = calendarWeeks > 0 ? calendarWeeks : SCHOOL_TOTAL_WEEKS;
    var raised = false;
    if (maxWeek > totalWeeks) { totalWeeks = maxWeek; raised = true; }
    var clamped = totalWeeks > MAX_WEEK;
    if (clamped) totalWeeks = MAX_WEEK;

    // ---------- 节次时间 ----------
    var source = givenPeriods(data.periodTimes);
    var table = null;
    if (source.status === 'ok') {
        table = buildPeriods(source.given, Math.max(source.max, maxPeriod));
        if (!table) source.status = 'bad';
    }
    if (!table) table = buildPeriods({}, Math.max(UPSTREAM_PERIOD_TIMES.length, maxPeriod));
    var periodTimes = table.times;

    // ---------- 提醒（顺序固定：学期、日期、总周数、节次时间在前，再说取到的数据有什么问题） ----------
    var warnings = [];
    function warn(message) {
        var line = text(message);
        if (!line) return;
        if (line.length > MAX_WARNING_TEXT) line = line.substring(0, MAX_WARNING_TEXT - 1) + '…';
        warnings.push(line);
    }

    if (term.guessed) {
        warn('没能确认页面上选的是哪个学期，按下拉框第一项（' + termName(kind) +
            '）导入，请核对；不对就在教务页面里选好学期再点「提取课表」');
    } else {
        warn('只导入了教务系统当前选中的学期（' + termName(kind) +
            '）；要导入别的学期，请在教务页面里切到那个学期再点「提取课表」');
    }

    if (calendarUsed && start.back) {
        warn('校历里第 1 周不是从星期一排起，开学日往前取到那一周的星期一 ' + start.iso + '，请在学期管理里核对');
    } else if (calendarUsed && calendar.guessed) {
        warn('教务校历没有写第几周，已把最早的一行当作第 1 周，从 ' + start.iso + ' 开始；校历如果不是从第 1 周列起，开学日期会偏晚，请在学期管理里核对');
    } else if (calendarUsed) {
        warn('开学日期取自教务系统的学期校历，第 1 周从 ' + start.iso + ' 开始，请在学期管理里核对');
    } else if (calendarRejected) {
        warn('教务校历给出的开学日期不属于这个学期，开学日和总周数都没有采用；第 1 周按「' + start.rule +
            '」推算为 ' + start.iso + '，总周数按 ' + SCHOOL_TOTAL_WEEKS + ' 周起算，请在学期管理里核对');
    } else {
        warn((found ? '读不出学年，没有采用教务校历' : calendar.rows ? '教务校历里认不出第 1 周' : '教务系统没有给出可用的开学日期') + '，第 1 周按「' + start.rule + '」推算为 ' + start.iso +
            '，请在学期管理里核对成学校实际开学日');
    }

    if (raised) {
        warn('课表里有第 ' + maxWeek + ' 周的课，超过 ' + (calendarWeeks > 0 ? calendarWeeks : SCHOOL_TOTAL_WEEKS) +
            ' 周，学期总周数已按 ' + totalWeeks + ' 周导入，如与实际不符可在学期管理里改');
    } else if (calendarWeeks > 0) {
        warn('学期总周数取自教务校历（' + totalWeeks + ' 周）' +
            (clamped ? '，超过 ' + MAX_WEEK + ' 周的部分已丢弃' : '') + '，如与实际不符可在学期管理里改');
    } else if (!calendarRejected) {
        warn((calendar.rows ? '教务校历里认不出总周数' : '教务系统没有给出学期校历') + '，学期总周数按 ' + SCHOOL_TOTAL_WEEKS + ' 周导入（课表里最晚排到第 ' +
            maxWeek + ' 周），如与实际不符可在学期管理里改');
    }

    var fillTexts = [];
    if (table.school.length && source.status === 'ok') fillTexts.push('第 ' + table.school.join('、') + ' 节用本校固定时间');
    if (table.builtin.length) fillTexts.push('第 ' + table.builtin.join('、') + ' 节用空课默认的节次时间');
    if (table.sequence.length) {
        fillTexts.push('第 ' + table.sequence.join('、') + ' 节按上一节下课后课间 5 分钟、每节 45 分钟顺推');
    }
    if (source.status !== 'ok') {
        warn((source.status === 'none' ? '教务系统没有给出节次时间' : '教务系统给出的节次时间有误，没有采用') +
            '，已按默认的 ' + UPSTREAM_PERIOD_TIMES.length + ' 节导入（第 1 节 ' +
            UPSTREAM_PERIOD_TIMES[0].start + '-' + UPSTREAM_PERIOD_TIMES[0].end +
            '），时间可能与学校实际作息不符，请在学期管理里核对');
        if (fillTexts.length) {
            warn('课表用到的节次超出了现有的节次时间，已补上：' + fillTexts.join('，') + '，请在学期管理里核对');
        }
    } else if (fillTexts.length) {
        warn('教务系统只给出了一部分节次时间，缺的已补上：' + fillTexts.join('，') + '，请在学期管理里核对');
    }
    if (table.uncoveredFrom) {
        warn('课表用到了第 ' + table.uncoveredFrom + ' 节及以后，顺推的时间会越过当天 23:59，这些节次没有补上时间（课程已导入），请在学期管理里补上');
    }

    var reportedTotal = intOf(data.total);
    if (reportedTotal !== null && reportedTotal > rows.length) {
        warn('教务系统说这个学期有 ' + reportedTotal + ' 条排课记录，实际只取到 ' + rows.length + ' 条，课表可能不完整，请重试或反馈');
    }

    if (practiceCount) {
        warn('教务系统另外给了 ' + practiceCount + ' 门集中实践课（' + namesText(practiceNames) +
            '）：它们没有固定的星期与节次，排不进周课表，请自行添加');
    }

    for (var sr = 0; sr < SKIP_REASONS.length; sr++) {
        var miss = skipped[SKIP_REASONS[sr][0]];
        if (!miss) continue;
        var who = namesText(miss.names);
        warn('有 ' + miss.count + ' 条排课' + SKIP_REASONS[sr][1] + '，没有导入' + (who ? '（' + who + '）' : '') +
            (miss.sample ? '，写法如「' + miss.sample + '」' : '') + '：请在教务页面核对');
    }

    if (partial.count) {
        warn('有 ' + partial.count + ' 条排课里有一段时间读不出来，那一段没有导入，其余照常，请在教务页面核对（' + partial.items.join('；') + '）');
    }

    var missingTeacher = Object.keys(noTeacher).length;
    var missingLocation = Object.keys(noLocation).length;
    if (missingTeacher > 0 || missingLocation > 0) {
        var parts = [];
        if (missingTeacher > 0) parts.push(missingTeacher + ' 门课没给上课教师');
        if (missingLocation > 0) parts.push(missingLocation + ' 门课没给上课地点');
        var empty = missingTeacher > 0 && missingLocation > 0 ? '教师或地点暂时空着' :
            (missingTeacher > 0 ? '教师暂时空着' : '地点暂时空着');
        warn('有 ' + parts.join('、') + '（例如 ' + missingSamples.join('、') + '）：已照常导入，' +
            empty + '，可在「编辑课程」里补上');
    }
    if (stats.serial > 0) {
        warn('有 ' + stats.serial + ' 处括号里只写了纯数字（如「(1)」「(1-2)」）：那是教学班序号不是周次，已忽略，请核对这几门课的周次');
    }
    if (stats.note > 0) {
        warn('有 ' + stats.note + ' 处周次的括号里有备注（如「' + shortName(stats.noteSample) + '」）：备注文字没有采用，写明的单双周照常使用，请核对这几门课的周次');
    }
    if (stats.dropped > 0) {
        warn('有 ' + stats.dropped + ' 个周次超出第 ' + MAX_WEEK + ' 周，超出的部分已丢弃，请核对');
    }
    if (stats.both > 0) {
        warn('有 ' + stats.both + ' 处周次里「单」「双」同时出现，已按每周都上处理，请核对');
    }
    var splitCount = Object.keys(splitNames).length;
    if (splitCount > 0) {
        warn('有 ' + splitCount + ' 门课节次不连续（' + namesText(splitNames) + '），已按实际节次分开导入，请核对');
    }

    // 超出 20 条：前 19 条照常，第 20 条换成「另有 N 条…」，N = 总数 - 19（含被替换的那一条）
    if (warnings.length > MAX_WARNINGS) {
        var overflow = warnings.length - (MAX_WARNINGS - 1);
        warnings = warnings.slice(0, MAX_WARNINGS - 1);
        warnings.push('另有 ' + overflow + ' 条核对提示未显示…');
    }

    var payloadCourses = [];
    for (var c = 0; c < courses.length; c++) {
        payloadCourses.push({
            name: courses[c].name,
            teacher: courses[c].teacher || null,
            blocks: courses[c].blocks
        });
    }

    return JSON.stringify({
        specVersion: 1,
        kind: 'schedule',
        ocrAssisted: false,
        warnings: warnings,
        terms: [
            {
                name: termName(kind),
                firstDay: start.iso,
                totalWeeks: totalWeeks,
                periodTimes: periodTimes,
                courses: payloadCourses
            }
        ]
    });
})()
