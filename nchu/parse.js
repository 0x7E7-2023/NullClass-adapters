(function () {
    // 南昌航空大学（强智新版 .time-table table / .item-box）课表解析
    // 移植自 shiguang_warehouse 的 NCHU/nchu.js（MIT，上游作者 Haooz）
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse
    //   上游快照 30a1a15（2026-12-01），本校脚本提交 a206a73（2026-09-03）。参照模板：cqjtu、mysy（批次四十一）。
    // 上游的核心：读 .time-table table 格内 .item-box，课程名取首 <p>，遍历 .tch-name 与紧邻兄弟 div，
    // 按 item3.png 取周次、item1.png 取教室、.tch-name 的 span 取节次（01~02小节 / 01~02节）与教师（教师：xxx）；
    // 内置 11 节节次时间表（08:00-21:35）。
    //
    // 移植改动（逐条对应 AUDIT.md）：
    //   1. 周次先剥离 星期[一二三四五六日天] / 周[一二三四五六日天] 等干扰文字，支持第 4-6,8-19 周、顿号/逗号/空格分隔、
    //      全部单双前后缀/裸单双/整串末尾单双、「共 N 周」只剥备注、防数字教室（如 3-204 / 1-101）误吞、超 30 周丢弃并提醒；
    //   2. 节次兼容 01~02小节、01~02节、01-02节、1~2、第3节 等，教师/教室占位词（含上游「未指定」与未知/待定/暂无/无等）
    //      先排除再回落，最终无值交 null 并汇总提醒；缺名称/缺周次/缺节次/超 50 节跳过并按原因计数点名提醒；
    //   3. 节次时间内置上游 11 节表，超出 11 节按 H3 补齐（先查通用 12 节表能否衔接，接不上按课间 5 分钟、每节 45 分钟顺推，
    //      越过 23:59 截停并提醒）；
    //   4. 学期名取下拉框名称或按 now 推算（如 2026-2027 学年第一学期），开学日按学期推算周一（或无学期按 now 周一）必出提醒，
    //      总周数默认 20，课表更晚抬高至最多 30 并提醒；
    //   5. 分组键带教师，同课不同教师不合并；同师同地相邻/重叠节次合并、同节周次取并集；
    //      所有动态原文进提醒前截到 20 字，提醒满 20 条时第 20 条替换为「另有 N 条提醒未列出」；全部 ES5 语法。
    var data = JSON.parse(__ncInput);
    var items = data.items || [];
    var term = data.term || null;
    var SCHOOL_NAME = '南昌航空大学';

    // 上游 NCHU/nchu.js lines 169-183 的 11 节节次时间表
    var NCHU_SLOT_TIMES = [
        '08:00-08:45', '08:55-09:40', '10:00-10:45', '10:55-11:40',
        '14:00-14:45', '14:55-15:40', '16:00-16:45', '16:55-17:40',
        '19:00-19:45', '19:55-20:40', '20:50-21:35'
    ];

    // 空课内置 12 节默认表（H3 补齐时先看同号节次能否接上）
    var BUILTIN_SLOT_TIMES = [
        '08:00-08:45', '08:55-09:40', '10:00-10:45', '10:55-11:40',
        '14:00-14:45', '14:55-15:40', '16:00-16:45', '16:55-17:40',
        '18:30-19:15', '19:25-20:10', '20:20-21:05', '21:15-22:00'
    ];

    var NO_MERGE_AFTER = {};
    var MAX_PERIOD = 50;
    var EXTEND_BREAK_MINUTES = 5;
    var EXTEND_CLASS_MINUTES = 45;
    var MAX_WEEK = 30;
    var FALLBACK_TOTAL_WEEKS = 20;
    var MAX_WARNINGS = 20;
    var MAX_WARNING_TEXT = 200;
    var NAME_TEXT_LIMIT = 20;
    var MAX_MINUTE = 23 * 60 + 59;
    var SEP = String.fromCharCode(1);

    var PLACEHOLDERS = {
        '未知': 1, '待定': 1, '暂无': 1, '无': 1, '未指定': 1,
        '待安排': 1, '无教师': 1, '无老师': 1, '无教室': 1, '不安排教室': 1,
        '未知教师': 1, '未知老师': 1, '暂无教师': 1, '暂无老师': 1, '待定教师': 1, '待定老师': 1, '未指定教师': 1, '未指定老师': 1,
        '暂无教室': 1, '暂无地点': 1, '未知地点': 1, '未知教室': 1, '待定地点': 1, '待定教室': 1, '未指定地点': 1, '未指定教室': 1
    };

    function isPlaceholder(text) {
        var norm = String(text || '').replace(/[<>\[\]()（）\s]/g, '');
        return !norm || PLACEHOLDERS[norm] === 1;
    }

    var warnings = [];
    var noNameBlocks = 0;
    var noWeekBlocks = 0;
    var noWeekNames = [];
    var noPeriodBlocks = 0;
    var noPeriodNames = [];
    var overPeriodBlocks = 0;
    var overPeriodNames = [];
    var badDayBlocks = 0;
    var droppedTotal = 0;
    var droppedNames = [];
    var droppedWeeks = 0;
    var ambiguousMarks = 0;
    var ambiguousSamples = [];
    var serialGroups = 0;
    var noteGroups = 0;
    var noteSample = '';
    var orphanMarkers = 0;
    var missingTeacherNames = [];
    var missingRoomNames = [];

    function clean(value) {
        if (value === null || value === undefined) return '';
        return String(value).replace(/\s+/g, ' ').trim();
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
        return clipText(clean(name), NAME_TEXT_LIMIT);
    }

    function addUnique(list, value) {
        if (list.indexOf(value) < 0) list.push(value);
    }

    function namesText(list) {
        var shown = [];
        for (var i = 0; i < list.length && i < 3; i++) shown.push(shortName(list[i]));
        return shown.join('、') + (list.length > 3 ? ' 等' : '');
    }

    function pushWarning(message) {
        var text = clipText(message, MAX_WARNING_TEXT);
        if (warnings.indexOf(text) >= 0) return;
        warnings.push(text);
    }

    function finalWarnings() {
        if (warnings.length <= MAX_WARNINGS) return warnings;
        var kept = warnings.slice(0, MAX_WARNINGS - 1);
        var hidden = warnings.length - kept.length;
        kept.push(clipText('另有 ' + hidden + ' 条提醒未列出', MAX_WARNING_TEXT));
        return kept;
    }

    function pad2(n) {
        return (n < 10 ? '0' : '') + n;
    }

    function isoOf(date) {
        return date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate());
    }

    function mondayOf(isoDate) {
        var m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(clean(isoDate));
        if (!m) return null;
        var day = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
        var back = (day.getDay() + 6) % 7;
        return isoOf(new Date(day.getFullYear(), day.getMonth(), day.getDate() - back));
    }

    function minutesOf(text) {
        var m = /^(\d{1,2}):(\d{2})$/.exec(clean(text));
        if (!m) return -1;
        var hh = parseInt(m[1], 10);
        var mm = parseInt(m[2], 10);
        if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return -1;
        return hh * 60 + mm;
    }

    function clockText(minutes) {
        return pad2(Math.floor(minutes / 60)) + ':' + pad2(minutes % 60);
    }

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

    function newStats() {
        return { serial: 0, notes: 0, noteSample: '', dropped: 0, orphan: 0, ambiguous: 0, samples: [] };
    }

    function addStats(st) {
        serialGroups += st.serial;
        noteGroups += st.notes;
        if (!noteSample && st.noteSample) noteSample = st.noteSample;
        droppedWeeks += st.dropped;
        orphanMarkers += st.orphan;
        ambiguousMarks += st.ambiguous;
        for (var i = 0; i < st.samples.length; i++) {
            if (ambiguousSamples.length < 3) addUnique(ambiguousSamples, st.samples[i]);
        }
    }

    function noteAmbiguous(segment, st) {
        st.ambiguous++;
        var text = clean(segment);
        if (!text || st.samples.indexOf(text) >= 0) return;
        if (st.samples.length >= 3) return;
        st.samples.push(text);
    }

    // 剥离星期几等干扰文字并解析周次，支持单双前后缀/裸单双/整串末尾单双/共N周/防数字教室3-204吞并
    function weeksIn(source, st) {
        var cleaned = clean(source);
        if (!cleaned) return [];
        cleaned = cleaned.replace(/(?:星期|礼拜)\s*[一二三四五六日天1-7]/g, ' ');
        cleaned = cleaned.replace(/周[一二三四五六日天]/g, ' ');
        cleaned = cleaned.replace(/[\[【][^\]】]*[\]】]/g, ' ');
        cleaned = cleaned.replace(/第?\s*[0-9]{1,2}(?:\s*[-~～]\s*[0-9]{1,2})?\s*小?节/g, ' ');
        cleaned = cleaned.replace(/共\s*[0-9]+\s*周?/g, '');
        cleaned = cleaned.replace(/\s*[-～－−–—~至到]\s*/g, '-');
        cleaned = clean(fullWidthToHalf(cleaned));
        if (!cleaned) return [];

        // 无[周单双]锚点且形如 3-204 / 1-101（非逗号分隔且上界超出 30 周）时视作数字教室号而非周次
        if (!/[周单双]/.test(cleaned) && /^[0-9]+-[0-9]+$/.test(cleaned)) {
            var bareEnd = parseInt(cleaned.split('-')[1], 10);
            if (bareEnd > MAX_WEEK) return [];
        }
        // 混合串中独立的前置数字教室号（如 3-204 第1-16周 或 1-101 1-16周）先行剥除
        cleaned = clean(cleaned.replace(/(^|\s)([0-9]+)-([0-9]+)(?=\s|$)/g, function (all, sp, a, b) {
            return parseInt(b, 10) > MAX_WEEK ? sp : all;
        }));
        if (!cleaned) return [];

        var globalMark = '';
        var trailingAll = /^((?:第\s*)?[0-9][0-9\s,第周-]*)\s*\((单|双)周?\)$/.exec(cleaned);
        if (trailingAll && !/[单双]/.test(trailingAll[1])) {
            globalMark = trailingAll[2];
            cleaned = clean(trailingAll[1]);
        }

        cleaned = cleaned.replace(/(^|,)\s*([单双])\s+(?=第?\s*[0-9])/g, '$1$2');
        cleaned = cleaned.replace(/\(([单双])(?:周)?\)\s*(?=第?\s*[0-9])/g, function (all, mark, offset, whole) {
            var before = whole.substring(0, offset);
            if (!/[0-9周]\s*$/.test(before)) return mark;
            var segmentHead = before.substring(before.lastIndexOf(',') + 1);
            if (/^\s*\(?[单双]/.test(segmentHead)) return ',' + mark;
            return all;
        });
        cleaned = cleaned.replace(/([0-9])\s*周?\s*\(([单双])(?:周)?\)/g, function (all, digit, mark, offset, whole) {
            var glue = /^\s*第?\s*[0-9]/.test(whole.substring(offset + all.length)) ? ',' : '';
            return digit + mark + glue;
        });
        cleaned = cleaned.replace(/\(([^()]*)\)/g, function (all, inner) {
            if (/^[0-9\s,-]+$/.test(inner) && /[0-9]/.test(inner)) {
                st.serial++;
                return ',';
            }
            if (/[^0-9\s,单双周第-]/.test(inner)) {
                st.notes++;
                if (!st.noteSample) st.noteSample = all;
                return ',';
            }
            return ',' + inner + ',';
        });
        cleaned = cleaned.replace(/[()]/g, ',');
        cleaned = cleaned.replace(/周/g, '');
        cleaned = cleaned.replace(/第/g, '');

        var tokens = cleaned.replace(/\s+/g, ',').split(/[,]+/);
        var segments = [];
        var i;
        for (i = 0; i < tokens.length; i++) {
            var token = clean(tokens[i]);
            if (token) segments.push(token);
        }

        for (i = 0; i < segments.length; i++) {
            if (/[0-9]/.test(segments[i])) continue;
            if (segments[i].indexOf('单') < 0 && segments[i].indexOf('双') < 0 && segments[i].indexOf('隔') < 0) continue;
            var into = -1;
            var near;
            for (near = i - 1; near >= 0; near--) {
                if (/[0-9]/.test(segments[near])) { into = near; break; }
            }
            for (near = i + 1; into < 0 && near < segments.length; near++) {
                if (/[0-9]/.test(segments[near])) { into = near; break; }
            }
            if (into < 0) { st.orphan++; continue; }
            segments[into] = segments[into] + segments[i];
            segments[i] = '';
        }

        var seen = {};
        var weeks = [];
        for (i = 0; i < segments.length; i++) {
            var segment = segments[i];
            if (!segment || !/[0-9]/.test(segment)) continue;
            var onlyOdd = segment.indexOf('单') >= 0 || globalMark === '单';
            var onlyEven = segment.indexOf('双') >= 0 || globalMark === '双';
            if (onlyOdd && onlyEven) {
                noteAmbiguous(segment, st);
                onlyOdd = false;
                onlyEven = false;
            } else if (!onlyOdd && !onlyEven && segment.indexOf('隔') >= 0) {
                noteAmbiguous(segment, st);
            }
            var found = segment.match(/[0-9]+(?:-[0-9]+)?/g) || [];
            for (var f = 0; f < found.length; f++) {
                var bounds = found[f].split('-');
                var start = parseInt(bounds[0], 10);
                var end = bounds.length > 1 ? parseInt(bounds[1], 10) : start;
                if (isNaN(start) || isNaN(end)) continue;
                if (end < start) { var swap = start; start = end; end = swap; }
                for (var week = start; week <= end; week++) {
                    if (onlyOdd && week % 2 === 0) continue;
                    if (onlyEven && week % 2 === 1) continue;
                    if (week < 1 || week > MAX_WEEK) { st.dropped++; continue; }
                    if (!seen[week]) { seen[week] = true; weeks.push(week); }
                }
            }
        }
        weeks.sort(function (a, b) { return a - b; });
        return weeks;
    }

    function parseSectionText(text) {
        var s = clean(fullWidthToHalf(text));
        if (!s || s.indexOf('学分') >= 0 || /^(?:任课教师|授课教师|教师|老师)\s*[:：]/.test(s)) return null;
        var m = /(?:^|[^0-9])(\d{1,2})\s*-\s*(\d{1,2})\s*小?节/.exec(s);
        if (m) return { start: parseInt(m[1], 10), end: parseInt(m[2], 10) };
        m = /(?:^|[^0-9])第\s*(\d{1,2})\s*小?节/.exec(s);
        if (m) {
            var sv = parseInt(m[1], 10);
            return sv >= 1 ? { start: sv, end: sv } : null;
        }
        m = /(?:^|[^0-9])(\d{1,2})\s*小?节/.exec(s);
        if (m) {
            var sv2 = parseInt(m[1], 10);
            return sv2 >= 1 ? { start: sv2, end: sv2 } : null;
        }
        m = /^第?\s*(\d{1,2})\s*-\s*(\d{1,2})\s*$/.exec(s);
        if (m) return { start: parseInt(m[1], 10), end: parseInt(m[2], 10) };
        return null;
    }

    function parseSectionsFromItem(item) {
        var spans = item.tchSpans || [];
        var i;
        for (i = 0; i < spans.length; i++) {
            var got = parseSectionText(spans[i]);
            if (got && got.start >= 1 && got.end >= got.start) return got;
        }
        var fallback = clean(item.tchText || '')
            .replace(/(?:任课教师|授课教师|教师|老师)\s*[:：].*$/, '')
            .replace(/学分\s*[:：]?\s*[0-9]+(?:\.[0-9]+)?/g, '')
            .replace(/[0-9]+(?:\.[0-9]+)?\s*学分/g, '');
        var got2 = parseSectionText(fallback);
        if (got2 && got2.start >= 1 && got2.end >= got2.start) return got2;
        return null;
    }

    function parseTeacherFromItem(item) {
        var spans = item.tchSpans || [];
        var i, m, val;
        for (i = 0; i < spans.length; i++) {
            var span = clean(spans[i]);
            if (!span || span.indexOf('学分') >= 0 || /\d+\s*[~～\-—]\s*\d+\s*小?节/.test(span)) continue;
            m = /(?:任课教师|授课教师|教师|老师)\s*[:：]\s*(.+)/.exec(span);
            if (m) {
                val = clean(m[1]);
                if (val && !isPlaceholder(val)) return val;
            }
        }
        var tchText = clean(item.tchText || '');
        if (tchText) {
            m = /(?:任课教师|授课教师|教师|老师)\s*[:：]\s*(.+)/.exec(tchText);
            if (m) {
                val = clean(m[1].replace(/\s+\d+\s*[~～\-—]\s*\d+\s*小?节.*$/, '').replace(/\s+学分.*$/, ''));
                if (val && !isPlaceholder(val)) return val;
            }
        }
        return null;
    }

    function parseRoomFromItem(item) {
        var text = clean(item.roomText || '');
        if (!text || isPlaceholder(text)) return null;
        return text;
    }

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

    function noteDropped(name, reason) {
        droppedTotal++;
        if (droppedNames.length < 3) {
            droppedNames.push((name ? shortName(name) : '没认出课名') + '（' + reason + '）');
        }
    }

    var order = [];
    var byCourse = {};

    for (var idx = 0; idx < items.length; idx++) {
        var raw = items[idx];
        if (!raw) continue;
        var name = clean(raw.name);
        if (!name) {
            noNameBlocks++;
            noteDropped('', '缺少课程名称');
            continue;
        }
        var day = Number(raw.day);
        if (!(day >= 1 && day <= 7 && Math.floor(day) === day)) {
            badDayBlocks++;
            noteDropped(name, '星期无效');
            continue;
        }
        var sec = parseSectionsFromItem(raw);
        if (!sec) {
            noPeriodBlocks++;
            addUnique(noPeriodNames, name);
            noteDropped(name, '没认出节次');
            continue;
        }
        if (sec.end > MAX_PERIOD) {
            overPeriodBlocks++;
            addUnique(overPeriodNames, name);
            noteDropped(name, '节次超过 ' + MAX_PERIOD + ' 节');
            continue;
        }
        var st = newStats();
        var weeks = weeksIn(raw.weekText || '', st);
        if (!weeks.length) {
            if (st.orphan > 0) orphanMarkers += st.orphan;
            noWeekBlocks++;
            addUnique(noWeekNames, name);
            noteDropped(name, '没认出周次');
            continue;
        }
        addStats(st);

        var teacher = parseTeacherFromItem(raw);
        var location = parseRoomFromItem(raw);
        var key = name + SEP + (teacher || '');
        var course = byCourse[key];
        if (!course) {
            course = { name: name, teacher: teacher, entries: [], seen: {} };
            byCourse[key] = course;
            order.push(key);
        }
        var entry = {
            day: day,
            start: sec.start,
            end: sec.end,
            weeks: weeks,
            location: location
        };
        var entryKey = [entry.day, entry.start, entry.end, entry.weeks.join(','), entry.location || ''].join(SEP);
        if (course.seen[entryKey]) continue;
        course.seen[entryKey] = true;
        course.entries.push(entry);

        if (!teacher) addUnique(missingTeacherNames, name);
        if (!location) addUnique(missingRoomNames, name);
    }

    if (order.length === 0) {
        if (droppedTotal > 0) {
            throw new Error(clipText('本学期没有解析到任何课程：课表里的 ' + droppedTotal +
                ' 个上课安排都没能认出来（' + droppedNames.join('；') +
                '）。请把教务页面的课表截图反馈给空课', MAX_WARNING_TEXT));
        }
        throw new Error('本学期没有解析到任何课程：可能本学期还没排课，或尚未在页面上查询全部周的课表');
    }

    function mergeAdjacent(list) {
        var groups = {};
        var keys = [];
        var i;
        for (i = 0; i < list.length; i++) {
            var e = list[i];
            var k = [e.day, e.location || '', e.weeks.join(',')].join(SEP);
            if (!groups[k]) {
                groups[k] = [];
                keys.push(k);
            }
            groups[k].push(e);
        }
        var out = [];
        for (var g = 0; g < keys.length; g++) {
            var groupItems = groups[keys[g]].slice(0);
            groupItems.sort(function (a, b) { return (a.start - b.start) || (a.end - b.end); });
            var cur = null;
            for (i = 0; i < groupItems.length; i++) {
                var item = groupItems[i];
                if (!cur) {
                    cur = { day: item.day, start: item.start, end: item.end, weeks: item.weeks, location: item.location };
                    continue;
                }
                if (item.start >= cur.start && item.end <= cur.end) continue;
                if (item.start <= cur.end || (item.start === cur.end + 1 && !NO_MERGE_AFTER[cur.end])) {
                    if (item.end > cur.end) cur.end = item.end;
                    continue;
                }
                out.push(cur);
                cur = { day: item.day, start: item.start, end: item.end, weeks: item.weeks, location: item.location };
            }
            if (cur) out.push(cur);
        }
        return out;
    }

    function unionWeeks(list) {
        var groups = {};
        var keys = [];
        var i;
        for (i = 0; i < list.length; i++) {
            var e = list[i];
            var k = [e.day, e.start, e.end, e.location || ''].join(SEP);
            if (!groups[k]) {
                groups[k] = { day: e.day, start: e.start, end: e.end, weeks: [], location: e.location };
                keys.push(k);
            }
            for (var w = 0; w < e.weeks.length; w++) {
                if (groups[k].weeks.indexOf(e.weeks[w]) < 0) groups[k].weeks.push(e.weeks[w]);
            }
        }
        var out = [];
        for (var g = 0; g < keys.length; g++) {
            groups[keys[g]].weeks.sort(function (a, b) { return a - b; });
            out.push(groups[keys[g]]);
        }
        return out;
    }

    var maxWeek = 0;
    var maxPeriod = 0;
    for (var oi = 0; oi < order.length; oi++) {
        var held = byCourse[order[oi]];
        held.merged = unionWeeks(mergeAdjacent(held.entries));
        for (var ei = 0; ei < held.merged.length; ei++) {
            var me = held.merged[ei];
            if (me.end > maxPeriod) maxPeriod = me.end;
            if (me.weeks[me.weeks.length - 1] > maxWeek) maxWeek = me.weeks[me.weeks.length - 1];
        }
    }

    var courses = [];
    for (var ci = 0; ci < order.length; ci++) {
        var cItem = byCourse[order[ci]];
        var outBlocks = [];
        var blockSeen = {};
        for (var mi = 0; mi < cItem.merged.length; mi++) {
            var m2 = cItem.merged[mi];
            var runs = runsOf(m2.weeks);
            for (var rn = 0; rn < runs.length; rn++) {
                var block = {
                    dayOfWeek: m2.day,
                    startPeriod: m2.start,
                    endPeriod: m2.end,
                    startWeek: runs[rn].start,
                    endWeek: runs[rn].end,
                    weekType: runs[rn].weekType,
                    location: m2.location
                };
                var blockKey = [block.dayOfWeek, block.startPeriod, block.endPeriod, block.startWeek,
                    block.endWeek, block.weekType, block.location || ''].join(SEP);
                if (blockSeen[blockKey]) continue;
                blockSeen[blockKey] = true;
                outBlocks.push(block);
            }
        }
        outBlocks.sort(function (a, b) {
            return (a.dayOfWeek - b.dayOfWeek) || (a.startPeriod - b.startPeriod) ||
                (a.startWeek - b.startWeek) || (a.endWeek - b.endWeek);
        });
        courses.push({ name: cItem.name, teacher: cItem.teacher, note: null, blocks: outBlocks });
    }

    // ---- 节次时间：内置 11 节表，超出按 H3 补齐（先查通用 12 节表能否衔接，否则 5 分钟课间 + 45 分钟顺推，越 23:59 停止） ----
    var periodTimes = [];
    var iSlot;
    for (iSlot = 0; iSlot < NCHU_SLOT_TIMES.length; iSlot++) {
        var spParts = NCHU_SLOT_TIMES[iSlot].split('-');
        periodTimes.push({ periodIndex: iSlot + 1, start: spParts[0], end: spParts[1] });
    }
    var basePeriodCount = periodTimes.length;
    var filledByBuiltin = [];
    var filledBySequence = [];
    var uncoveredFrom = 0;
    for (var extra = basePeriodCount + 1; extra <= maxPeriod; extra++) {
        var prevEnd = minutesOf(periodTimes[periodTimes.length - 1].end);
        var builtin = extra <= BUILTIN_SLOT_TIMES.length ? BUILTIN_SLOT_TIMES[extra - 1].split('-') : null;
        if (builtin && minutesOf(builtin[0]) >= prevEnd) {
            periodTimes.push({ periodIndex: extra, start: builtin[0], end: builtin[1] });
            filledByBuiltin.push(extra);
        } else {
            var nextStart = prevEnd + EXTEND_BREAK_MINUTES;
            var nextEnd = nextStart + EXTEND_CLASS_MINUTES;
            if (nextEnd > MAX_MINUTE) {
                uncoveredFrom = extra;
                break;
            }
            periodTimes.push({ periodIndex: extra, start: clockText(nextStart), end: clockText(nextEnd) });
            filledBySequence.push(extra);
        }
    }

    // ---- 学期名称、开学日与总周数 ----
    if (!data.now) throw new Error('无法确定今天的日期，无法推算开学日期，请重新导入');

    function termNameFromCode(code) {
        var m = /^(\d{4})-(\d{4})[- ]?([123])$/.exec(clean(code));
        if (!m) return '';
        if (m[3] === '1') return m[1] + '-' + m[2] + ' 学年第一学期';
        if (m[3] === '2') return m[1] + '-' + m[2] + ' 学年第二学期';
        return m[1] + '-' + m[2] + ' 学年第三学期';
    }

    function inferTermFromDate(isoDate) {
        var m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(clean(isoDate));
        if (!m) return '';
        var year = parseInt(m[1], 10);
        var month = parseInt(m[2], 10);
        if (month >= 8) return year + '-' + (year + 1) + ' 学年第一学期';
        if (month === 1) return (year - 1) + '-' + year + ' 学年第一学期';
        return (year - 1) + '-' + year + ' 学年第二学期';
    }

    function anchorFromTerm(termObj) {
        if (!termObj) return null;
        var combined = clean(termObj.code) + ' ' + clean(termObj.name);
        var m = /(\d{4})-(\d{4})[- ]?([123])/.exec(combined);
        var year, termType;
        if (m) {
            year = parseInt(m[1], 10);
            termType = m[3];
        } else {
            var m2 = /(\d{4})-\d{4}.*?(第一|第二|第三|[123])学期/.exec(combined);
            if (!m2) return null;
            year = parseInt(m2[1], 10);
            termType = m2[2] === '第一' ? '1' : (m2[2] === '第二' ? '2' : (m2[2] === '第三' ? '3' : m2[2]));
        }
        if (termType === '1') return mondayOf(year + '-09-08');
        if (termType === '2') return mondayOf((year + 1) + '-03-02');
        return mondayOf((year + 1) + '-07-01');
    }

    var rawTermCode = term ? clean(term.code) : '';
    var rawTermName = term ? clean(term.name) : '';
    var termName = '';
    if (rawTermName) termName = termNameFromCode(rawTermName) || rawTermName;
    else if (rawTermCode) termName = termNameFromCode(rawTermCode);

    var inferredTerm = false;
    if (!termName) {
        termName = inferTermFromDate(data.now) || (SCHOOL_NAME + '当前学期');
        inferredTerm = true;
    }

    var anchoredDay = anchorFromTerm(term);
    var firstDay = anchoredDay || mondayOf(data.now);
    if (!firstDay) throw new Error('无法确定今天的日期，无法推算开学日期，请重新导入');

    if (anchoredDay) {
        pushWarning('学校课表页面未提供教学周历，开学日期已按学期推算为 ' + firstDay + '，请在「学期管理」里核对');
    } else {
        pushWarning('学校课表页面未提供教学周历且未识别出学期代码，开学日期已按最近的周一（' + firstDay + '）推算，请在「学期管理」里核对');
    }

    if (inferredTerm) {
        pushWarning('课表页上找不到学年学期信息，已按当前日期推算学期名称为「' + shortName(termName) + '」，请在「学期管理」里核对');
    } else if (term && term.source === 'first' && Number(term.count) > 1) {
        pushWarning('课表页上的学年学期下拉框没有默认选中项，已按列表第 1 项「' + shortName(termName) + '」处理，请在「学期管理」里核对');
    }

    if (data.filtered === true) {
        pushWarning('当前页面选定了单个周次，导入的可能不是整学期课表，请在课表页把周次切回「全部」后核对');
    }

    var wantedWeeks = Math.max(FALLBACK_TOTAL_WEEKS, maxWeek);
    var totalWeeks = Math.min(wantedWeeks, MAX_WEEK);
    if (maxWeek > FALLBACK_TOTAL_WEEKS) {
        pushWarning('教务页面没有给出学期总周数，课表里有到第 ' + maxWeek + ' 周的课，已按 ' + totalWeeks +
            ' 周计，请在「学期管理」里核对');
    } else {
        pushWarning('教务页面没有给出学期总周数，已按 ' + FALLBACK_TOTAL_WEEKS + ' 周计，请在「学期管理」里核对');
    }

    if (data.headerLabels === 0) {
        pushWarning('课表顶部没有认出星期几的标题，已按课表第 2 至第 8 列推断为星期一到星期日，课表可能整体错位，请核对导入结果');
    } else if (typeof data.headerLabels === 'number' && data.headerLabels < 7) {
        pushWarning('课表顶部只认出了 ' + data.headerLabels + ' 天的星期名称，其余按列顺序推断，请核对导入结果');
    }
    if (data.mergedCells > 0) {
        pushWarning('有 ' + data.mergedCells + ' 处课占了连续几天的格子，这些课被同时放进了这几天，请核对导入结果');
    }
    if (data.unmappedCells > 0) {
        pushWarning('有 ' + data.unmappedCells + ' 个格子里有课，但超出了星期一到星期日的列范围，这些课没有导入，请核对导入结果');
    }

    if (filledByBuiltin.length) {
        pushWarning('课表用到了第 ' + filledByBuiltin[0] + (filledByBuiltin.length > 1 ? ' 至 ' + filledByBuiltin[filledByBuiltin.length - 1] : '') +
            ' 节，内置节次时间只有 ' + basePeriodCount + ' 节，已按通用节次时间补上，请在「学期管理」里核对');
    }
    if (filledBySequence.length) {
        pushWarning('课表用到了第 ' + filledBySequence[0] + (filledBySequence.length > 1 ? ' 至 ' + filledBySequence[filledBySequence.length - 1] : '') +
            ' 节，内置节次时间只有 ' + basePeriodCount + ' 节，已按上一节下课后课间 ' + EXTEND_BREAK_MINUTES +
            ' 分钟、每节 ' + EXTEND_CLASS_MINUTES + ' 分钟顺推补上，请在「学期管理」里核对');
    }
    if (uncoveredFrom) {
        pushWarning('课表用到了第 ' + uncoveredFrom + ' 节及以后，顺推的时间会越过当天 23:59，' +
            '这些节次没有补上时间（课程已导入），请在「学期管理」里补上');
    }

    var remarkText = shortName(data.remarks);
    if (remarkText) {
        pushWarning('教务课表下面还有备注「' + remarkText + '」：没排定时间的课程不会出现在导入结果里，请回教务核对后手动添加');
    }

    if (noNameBlocks > 0) {
        pushWarning('有 ' + noNameBlocks + ' 处上课安排没认出课程名称，已跳过，请回教务页面核对');
    }
    if (badDayBlocks > 0) {
        pushWarning('有 ' + badDayBlocks + ' 处上课安排的星期不在星期一到星期日范围内，已跳过，请核对导入结果');
    }
    if (noPeriodBlocks > 0) {
        pushWarning('有 ' + noPeriodBlocks + ' 处上课安排没认出节次，已跳过（例如 ' + namesText(noPeriodNames) + '），请回教务页面核对');
    }
    if (overPeriodBlocks > 0) {
        pushWarning('有 ' + overPeriodBlocks + ' 处上课安排节次超过 ' + MAX_PERIOD + ' 节，已跳过（例如 ' +
            namesText(overPeriodNames) + '），请回教务页面核对');
    }
    if (noWeekBlocks > 0) {
        pushWarning('有 ' + noWeekBlocks + ' 处上课安排没认出周次，已跳过（例如 ' + namesText(noWeekNames) + '），请回教务页面核对');
    }

    if (missingTeacherNames.length) {
        pushWarning('有 ' + missingTeacherNames.length + ' 门课没给上课教师（例如 ' + namesText(missingTeacherNames) +
            '）：已照常导入，教师暂时空着，可在「编辑课程」里补上');
    }
    if (missingRoomNames.length) {
        pushWarning('有 ' + missingRoomNames.length + ' 门课没给上课地点（例如 ' + namesText(missingRoomNames) +
            '）：已照常导入，上课地点暂时空着，可在「编辑课程」里补上');
    }

    if (serialGroups > 0) {
        pushWarning('有 ' + serialGroups + ' 处括号里只写了纯数字（如「(1)」「(1-2)」）：那是教学班序号不是周次，' +
            '已忽略，请核对这几门课的周次');
    }
    if (noteGroups > 0) {
        pushWarning('有 ' + noteGroups + ' 处周次里的括号备注（如「' + shortName(noteSample) + '」）不是周次，' +
            '已忽略，请核对这几门课的周次');
    }
    if (droppedWeeks > 0) {
        pushWarning('有 ' + droppedWeeks + ' 个周次超出 1-' + MAX_WEEK + ' 周，已丢弃（教务给出的周次不正常）');
    }
    if (orphanMarkers > 0) {
        pushWarning('有 ' + orphanMarkers + ' 处「单/双」标记找不到对应的周次（教务数据写得不完整），这些标记已忽略');
    }
    if (ambiguousMarks > 0) {
        var marks = ambiguousSamples.length ? '（' + ambiguousSamples.map(shortName).join('、') + '）' : '';
        pushWarning('有 ' + ambiguousMarks + ' 处周次里的单双 / 隔周标记认不出来' + marks +
            '，这些周次已按「每周都上」处理，请核对导入结果');
    }

    return JSON.stringify({
        specVersion: 1,
        kind: 'schedule',
        ocrAssisted: false,
        warnings: finalWarnings(),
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
