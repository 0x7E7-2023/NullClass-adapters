(function () {
    // 福州英华职业学院教务适配器（青果教务 v2）—— 第二步：原始提取数据 -> 空课课表载荷。
    //
    // 移植自 shiguang_warehouse 的 FZACC/fzacc_01.js（315 行）
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 Panda君）
    //   上游快照 30a1a15（2026-12-01）
    //   本校脚本最后一次修改 d8ffd61（2026-11-26）
    //
    // 上游在同一段脚本里请求 showYearTerm / wsxk.xskcb10319.jsp / showLessonScheduleInfosV14 / SchoolCalendar.show.jsp，
    // 再用 DOMParser 拆课程、保存课程与节次时间。这里只做纯转换（不碰页面、不发请求，CI 用 Rhino 实跑）。
    // extract.js 交来的数据格式：
    //   { term: { xn, xq, source, name? }, hasTable, cells: [ { d, courses / stray } ... ],
    //     v14: { slots: [ { n, s, e } ... ], dates: [ 'MM-DD' ... ] },
    //     calendar: { month, days: [ ... ] } | null }
    //
    // 移植改动（逐条对应 AUDIT.md 第 5 节）：
    //   ① 课程 div 拆行：按上游 cellBlocks 定位含周次与节次方括号的行 k，支持 [1-2] 与 [01-02节]；
    //      k 前首行为课名、中间为教师（多行用「、」合并）、k 后首行为地点；占位词（未知/待定/暂无/无等）
    //      转为空值并照常导入、按类别汇总提醒，不再静默丢课
    //   ② 周次：完整支持单双前缀/后缀/无逗号/空格/全角逗号/段首带第/「共 N 周」仅剥备注/混入节次整段摘除/
    //      教学班序号括号/备注括号/逆序区间/单双同写/超 1-30 周丢弃；单写周次不受单双限制（与上游同口径）
    //   ③ 合并：同课名、教师、地点、星期按周合并节次集合，连续节次切段，再按「课名 + 教师」归档排序
    //   ④ 节次时间：上游无硬编码节次表；优先校验 V14 节次表（00:00-23:59、结束晚于开始、从 1 连续不重叠），
    //      超长时先查内置 12 节同号节次是否接得上，否则按课间 5 分钟、每节 45 分钟顺推（越过 23:59 即停）；
    //      V14 取不到或不合法时，maxPeriod <= 12 则省略 periodTimes 让应用用默认 12 节并提醒，
    //      maxPeriod > 12 则以内置 12 节为底按 H3 顺推并输出 periodTimes
    //   ⑤ 开学日与总周数：优先 V14 周一日期（合理月份校验），其次校历第 1 周首个日期回退至周一，
    //      均取不到按学期锚点推算（xq=0 第一学期 9 月 1 日所在周周一，xq=1 第二学期 2 月 20 日所在周周一）；
    //      总周数默认 20，课表更晚时抬高（上限 30）
    //   ⑥ 提醒收口：所有动态原文先截到 20 字，单条上限 200 字，超过 20 条时第 20 条替换为准确的未显示条数

    var data = JSON.parse(typeof __ncInput === 'undefined' ? '{}' : __ncInput);
    var term = data.term || {};
    var cells = Array.isArray(data.cells) ? data.cells : [];
    var v14 = data.v14 || {};
    var v14SlotsRaw = Array.isArray(v14.slots) ? v14.slots : [];
    var v14DatesRaw = Array.isArray(v14.dates) ? v14.dates : (Array.isArray(data.dates) ? data.dates : []);
    var calendarRaw = data.calendar && typeof data.calendar === 'object' ? data.calendar : null;

    var MAX_WEEK = 30;
    var MAX_PERIOD = 20;
    var SCHOOL_NAME = '福州英华职业学院';
    var SCHOOL_TOTAL_WEEKS = 20;
    var MAX_WARNINGS = 20;
    var MAX_WARNING_TEXT = 200;
    var NAME_TEXT_LIMIT = 20;
    var EXTEND_BREAK_MINUTES = 5;
    var EXTEND_CLASS_MINUTES = 45;

    // 空课内置默认 12 节时间表（与 core:model DefaultPeriodTimes 同源，无硬编码校内表时兜底或 H3 参照）
    var DEFAULT_PERIOD_TIMES = [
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

    var PLACEHOLDER_RE = /^(未知|待定|暂无|无|none|--|未知教师|未知老师|暂无教师|暂无老师|待定教师|待定老师|未知地点|未知教室|暂无地点|暂无教室|待定地点|待定教室)$/i;

    var KIND_CN = { first: '一', second: '二' };
    var KIND_ANCHOR = {
        first: { month: 9, day: 1, rule: '第一学期 = 9 月 1 日所在周的周一' },
        second: { month: 2, day: 20, rule: '第二学期 = 2 月 20 日所在周的周一' }
    };
    var KIND_WINDOW = {
        first: { fromMonth: 7, toMonth: 10, yearShift: 0 },
        second: { fromMonth: 1, toMonth: 4, yearShift: 1 }
    };

    function text(value) {
        if (value === null || value === undefined) return '';
        return String(value).replace(/\s+/g, ' ').trim();
    }

    function cleanField(value) {
        var s = text(value);
        if (!s || PLACEHOLDER_RE.test(s) || /^nil$/i.test(s)) return '';
        if (s === 'null' || s === 'undefined') return '';
        return s;
    }

    function shortName(value) {
        var line = text(value);
        return line.length > NAME_TEXT_LIMIT ? line.substring(0, NAME_TEXT_LIMIT - 1) + '…' : line;
    }

    function countKeys(dict) {
        var n = 0;
        for (var key in dict) {
            if (Object.prototype.hasOwnProperty.call(dict, key)) n++;
        }
        return n;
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

    function intOf(value) {
        var s = text(value).replace(/\s+/g, '');
        if (!/^[0-9]{1,3}$/.test(s)) return null;
        return parseInt(s, 10);
    }

    function timeOf(value) {
        var m = /^([0-9]{1,2}):([0-9]{2})(?::[0-9]{2})?$/.exec(text(value));
        if (!m) return null;
        var h = parseInt(m[1], 10);
        var mi = parseInt(m[2], 10);
        if (h < 0 || h > 23 || mi < 0 || mi > 59) return null;
        return pad2(h) + ':' + pad2(mi);
    }

    function minutesOf(hhmm) {
        return parseInt(hhmm.substring(0, 2), 10) * 60 + parseInt(hhmm.substring(3, 5), 10);
    }

    function hhmmOf(total) {
        return pad2(Math.floor(total / 60)) + ':' + pad2(total % 60);
    }

    function sectionsText(list) {
        var runs = [];
        var i = 0;
        while (i < list.length) {
            var j = i;
            while (j + 1 < list.length && list[j + 1] === list[j] + 1) j++;
            runs.push(list[i] === list[j] ? String(list[i]) : list[i] + '-' + list[j]);
            i = j + 1;
        }
        return '第 ' + runs.join('、') + ' 节';
    }

    // ---------- warnings ----------
    var warnings = [];

    function warn(message) {
        var line = text(message);
        if (!line) return;
        if (line.length > MAX_WARNING_TEXT) line = line.substring(0, MAX_WARNING_TEXT - 1) + '…';
        warnings.push(line);
    }

    // ---------- 学期名与序号 ----------
    var termYear = /^[0-9]{4}$/.test(text(term.xn)) ? parseInt(text(term.xn), 10) : 0;
    var termMatch = termYear > 0 && /^[01]$/.test(text(term.xq));
    var termKind = termMatch && text(term.xq) === '1' ? 'second' : 'first';

    function termName() {
        var given = text(term.name);
        if (given) return given.length > 40 ? given.substring(0, 40) : given;
        if (!termMatch) return SCHOOL_NAME + ' 当前学期';
        return termYear + '-' + (termYear + 1) + '学年' + '第' + KIND_CN[termKind] + '学期';
    }

    // ---------- 开学日 ----------
    function startFromV14() {
        if (!termMatch || !v14DatesRaw.length) return null;
        var win = KIND_WINDOW[termKind];
        var year = termYear + win.yearShift;
        for (var i = 0; i < v14DatesRaw.length; i++) {
            var m = /^([0-9]{1,2})-([0-9]{1,2})$/.exec(text(v14DatesRaw[i]));
            if (!m) continue;
            var month = parseInt(m[1], 10);
            var day = parseInt(m[2], 10);
            var date = new Date(Date.UTC(year, month - 1, day));
            if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) continue;
            if (date.getUTCDay() !== 1) continue;
            if (month < win.fromMonth || month > win.toMonth) return { bad: year + '-' + pad2(month) + '-' + pad2(day) };
            return { iso: isoOf(date) };
        }
        return { bad: shortName(v14DatesRaw[0]) };
    }

    function startFromCalendar() {
        if (!termMatch || !calendarRaw) return null;
        var monthStr = text(calendarRaw.month);
        var days = Array.isArray(calendarRaw.days) ? calendarRaw.days : [];
        if (!monthStr && !days.length) return null;
        var m = /^([0-9]{4})-([0-9]{1,2})$/.exec(monthStr);
        if (!m) return { bad: shortName(monthStr || '校历第 1 周') };
        var calYear = parseInt(m[1], 10);
        var calMonth = parseInt(m[2], 10);
        if (calMonth < 1 || calMonth > 12) return { bad: shortName(monthStr) };
        var firstDayNum = null;
        for (var i = 0; i < days.length; i++) {
            var ds = text(days[i]);
            if (/^[0-9]{1,2}$/.test(ds)) {
                firstDayNum = parseInt(ds, 10);
                break;
            }
        }
        if (firstDayNum === null) return { bad: shortName(monthStr) };
        var rawDate = new Date(Date.UTC(calYear, calMonth - 1, firstDayNum));
        if (rawDate.getUTCMonth() !== calMonth - 1 || rawDate.getUTCDate() !== firstDayNum) {
            return { bad: calYear + '-' + pad2(calMonth) + '-' + pad2(firstDayNum) };
        }
        var mon = mondayOnOrBefore(calYear, calMonth, firstDayNum);
        var win = KIND_WINDOW[termKind];
        var expectedYear = termYear + win.yearShift;
        var monMonth = mon.getUTCMonth() + 1;
        if (mon.getUTCFullYear() !== expectedYear || monMonth < win.fromMonth || monMonth > win.toMonth) {
            return { bad: isoOf(mon) };
        }
        return { iso: isoOf(mon) };
    }

    function estimateStart() {
        if (!termMatch) return null;
        var anchor = KIND_ANCHOR[termKind];
        return {
            iso: isoOf(mondayOnOrBefore(termYear + KIND_WINDOW[termKind].yearShift, anchor.month, anchor.day)),
            rule: anchor.rule
        };
    }

    // ---------- 周次解析 ----------
    var droppedWeeks = 0;
    var orphanMarkers = 0;
    var serialGroups = 0;
    var noteGroups = 0;
    var noteSample = '';
    var bothMarks = 0;
    var reversedRanges = 0;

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

    function weeksOf(source) {
        var cleaned = text(source);
        if (!cleaned) return [];
        cleaned = cleaned.replace(/\s*[-～－−–—~至到]\s*/g, '-');
        cleaned = fullWidthToHalf(cleaned);
        // 混入周次的节次整段摘除（如「第5-8节,1-4周」）
        cleaned = cleaned.replace(/第?\s*[0-9]+\s*(?:-\s*[0-9]+\s*)?节/g, ',');
        // 「共 N 周」只剥备注本身
        cleaned = cleaned.replace(/共\s*[0-9]+\s*周?/g, '');
        // 段首或区间前的「第」剥掉，保证「(单)第1-8周」与「第1-第8周」一致
        cleaned = cleaned.replace(/第\s*(?=[0-9])/g, '');
        // 前缀单/双括号：前面不紧挨数字或「周」时绑定到下一段数字
        cleaned = cleaned.replace(/\(([单双])(?:周)?\)\s*(?=[0-9])/g, function (all, mark, offset, whole) {
            if (/[0-9周]\s*$/.test(whole.substring(0, offset))) return all;
            return mark;
        });
        // 后缀单/双括号：若本段已有标记且后面又紧跟下一段数字，则把该标记分给下一段前缀
        cleaned = cleaned.replace(/([0-9])\s*周?\s*\(([单双])(?:周)?\)(\s*)/g, function (all, digit, mark, space, offset, whole) {
            var rest = whole.substring(offset + all.length);
            var head = whole.substring(0, offset).split(',').pop();
            if (/^[0-9]/.test(rest) && (head.indexOf('单') >= 0 || head.indexOf('双') >= 0)) {
                return digit + ',' + mark;
            }
            var glue = /^[0-9]/.test(rest) ? ',' : space;
            return digit + mark + glue;
        });
        // 其余括号：纯数字当作教学班序号摘掉；含非周次字当作备注摘掉；其余保留内容
        cleaned = cleaned.replace(/\(([^()]*)\)/g, function (all, inner) {
            if (/^[0-9\s,-]+$/.test(inner) && /[0-9]/.test(inner)) {
                serialGroups++;
                return ',';
            }
            if (/[^0-9\s,单双周第-]/.test(inner)) {
                noteGroups++;
                if (!noteSample) noteSample = shortName(all);
                return ',';
            }
            return ',' + inner + ',';
        });
        cleaned = cleaned.replace(/[()]/g, ',');
        cleaned = cleaned.replace(/周/g, '');
        cleaned = cleaned.replace(/-\s*第\s*/g, '-');

        var tokens = cleaned.replace(/\s+/g, ',').split(/[,]+/);
        var segments = [];
        var i;
        for (i = 0; i < tokens.length; i++) {
            var token = text(tokens[i]);
            if (token) segments.push(token);
        }
        // 独立成段的单/双标记就近并给相邻周次段（先向前，再向后）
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
            if (onlyOdd && onlyEven) { bothMarks++; onlyOdd = false; onlyEven = false; }
            var found = segment.match(/[0-9]+(?:[ ]*-[ ]*[0-9]+)?/g) || [];
            for (var f = 0; f < found.length; f++) {
                var bounds = found[f].split('-');
                var isRange = bounds.length > 1;
                var start = parseInt(bounds[0], 10);
                var end = isRange ? parseInt(bounds[1], 10) : start;
                if (isNaN(start) || isNaN(end)) continue;
                if (end < start) {
                    reversedRanges++;
                    var swap = start;
                    start = end;
                    end = swap;
                }
                for (var week = start; week <= end; week++) {
                    if (isRange && onlyOdd && week % 2 === 0) continue;
                    if (isRange && onlyEven && week % 2 === 1) continue;
                    if (week < 1 || week > MAX_WEEK) { droppedWeeks++; continue; }
                    if (!seen[week]) { seen[week] = true; weeks.push(week); }
                }
            }
        }
        weeks.sort(function (a, b) { return a - b; });
        return weeks;
    }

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

    // ---------- 节次解析 ----------
    function periodRangesOf(source) {
        var cleaned = fullWidthToHalf(text(source)).replace(/[第节]/g, ' ').replace(/\s*-\s*/g, '-');
        var tokens = cleaned.replace(/\s+/g, ',').split(/[,]+/);
        var ranges = [];
        for (var i = 0; i < tokens.length; i++) {
            var token = text(tokens[i]);
            if (!token) continue;
            if (!/^[0-9]+(?:-[0-9]+)*$/.test(token)) return null;
            var nums = token.split('-');
            var start = parseInt(nums[0], 10);
            var end = parseInt(nums[nums.length - 1], 10);
            if (!(start >= 1 && end >= start && end <= MAX_PERIOD)) return null;
            ranges.push({ start: start, end: end });
        }
        return ranges.length ? ranges : null;
    }

    function timeLineOf(lines) {
        for (var i = 1; i < lines.length; i++) {
            var line = lines[i].replace(/［/g, '[').replace(/］/g, ']');
            var m = /^(.*)\[([^\[\]]*)\](.*)$/.exec(line);
            if (m && /[0-9]/.test(m[2])) return { index: i, weeks: m[1], sections: m[2], trailing: text(m[3]) };
        }
        return null;
    }

    // ---------- V14 节次时间校验 ----------
    function validateServerSlots(rawList) {
        if (!rawList || !rawList.length) return null;
        var slots = [];
        for (var i = 0; i < rawList.length; i++) {
            var item = rawList[i] || {};
            var idx = intOf(item.n !== undefined ? item.n : item.number);
            var start = timeOf(item.s !== undefined ? item.s : item.startTime);
            var end = timeOf(item.e !== undefined ? item.e : item.endTime);
            if (!idx || !start || !end) return null;
            if (minutesOf(end) <= minutesOf(start)) return null;
            slots.push({ periodIndex: idx, start: start, end: end });
        }
        slots.sort(function (a, b) { return a.periodIndex - b.periodIndex; });
        for (var k = 0; k < slots.length; k++) {
            if (slots[k].periodIndex !== k + 1) return null;
            if (k > 0 && minutesOf(slots[k].start) < minutesOf(slots[k - 1].end)) return null;
        }
        return slots;
    }

    // ---------- 逐格转换 ----------
    var missingTeacherCourses = {};
    var missingTeacherSamples = [];
    var missingLocationCourses = {};
    var missingLocationSamples = [];
    var unreadableTimeCount = 0;
    var unreadableTimeSample = '';
    var unreadableWeekCount = 0;
    var unreadableWeekSample = '';
    var unreadableSectionCount = 0;
    var unreadableSectionSample = '';
    var trailingCount = 0;
    var trailingSample = '';
    var badDayCourses = 0;
    var strayCells = 0;
    var straySample = '';
    var anyContent = false;
    var maxWeek = 0;
    var maxPeriod = 0;

    var groups = [];
    var groupByKey = {};

    function groupOf(name, teacher, location, day) {
        var key = 'k' + JSON.stringify([name, teacher, location, day]);
        var found = groupByKey[key];
        if (found) return found;
        found = { name: name, teacher: teacher, location: location, day: day, matrix: {} };
        groupByKey[key] = found;
        groups.push(found);
        return found;
    }

    for (var c0 = 0; c0 < cells.length; c0++) {
        var cell = cells[c0] || {};
        var courseLines = Array.isArray(cell.courses) ? cell.courses : [];
        if (!courseLines.length) {
            if (text(cell.stray)) {
                anyContent = true;
                strayCells++;
                if (!straySample) straySample = shortName(cell.stray);
            }
            continue;
        }
        anyContent = true;
        var day = parseInt(cell.d, 10);
        for (var k = 0; k < courseLines.length; k++) {
            var lines = [];
            var rawLines = Array.isArray(courseLines[k]) ? courseLines[k] : [];
            for (var rl = 0; rl < rawLines.length; rl++) {
                var one = text(rawLines[rl]);
                if (one) lines.push(one);
            }
            if (!lines.length) continue;
            var courseName = lines[0];
            if (!(day >= 1 && day <= 7)) { badDayCourses++; continue; }
            var timeLine = timeLineOf(lines);
            if (!timeLine) {
                unreadableTimeCount++;
                if (!unreadableTimeSample) unreadableTimeSample = shortName(courseName);
                continue;
            }
            var weeks = weeksOf(timeLine.weeks);
            if (!weeks.length) {
                unreadableWeekCount++;
                if (!unreadableWeekSample) unreadableWeekSample = shortName(courseName);
                continue;
            }
            var ranges = periodRangesOf(timeLine.sections);
            if (!ranges) {
                unreadableSectionCount++;
                if (!unreadableSectionSample) unreadableSectionSample = shortName(courseName);
                continue;
            }
            var teacherParts = [];
            for (var ti = 1; ti < timeLine.index; ti++) {
                var tPart = cleanField(lines[ti]);
                if (tPart) teacherParts.push(tPart);
            }
            var teacher = teacherParts.join('、');
            var after = lines.slice(timeLine.index + 1);
            var location = after.length ? cleanField(after[0]) : '';
            var extra = timeLine.trailing || (after.length > 1 ? text(after.slice(1).join(' ')) : '');
            if (extra) {
                trailingCount++;
                if (!trailingSample) trailingSample = shortName(extra);
            }
            if (!teacher) {
                missingTeacherCourses['n' + courseName] = true;
                var snT = shortName(courseName);
                if (missingTeacherSamples.length < 3 && missingTeacherSamples.indexOf(snT) < 0) {
                    missingTeacherSamples.push(snT);
                }
            }
            if (!location) {
                missingLocationCourses['n' + courseName] = true;
                var snL = shortName(courseName);
                if (missingLocationSamples.length < 3 && missingLocationSamples.indexOf(snL) < 0) {
                    missingLocationSamples.push(snL);
                }
            }
            var group = groupOf(courseName, teacher, location, day);
            for (var rg = 0; rg < ranges.length; rg++) {
                for (var w = 0; w < weeks.length; w++) {
                    var perWeek = group.matrix[weeks[w]];
                    if (!perWeek) { perWeek = {}; group.matrix[weeks[w]] = perWeek; }
                    for (var s = ranges[rg].start; s <= ranges[rg].end; s++) perWeek[s] = true;
                }
            }
        }
    }

    // ---------- 合并与输出结构 ----------
    function numericAsc(a, b) { return a - b; }

    var courses = [];
    var courseByKey = {};

    function courseOf(name, teacher) {
        var key = 'k' + JSON.stringify([name, teacher || '']);
        var found = courseByKey[key];
        if (found) return found;
        found = { name: name, teacher: teacher || null, blocks: [] };
        courseByKey[key] = found;
        courses.push(found);
        return found;
    }

    for (var gi = 0; gi < groups.length; gi++) {
        var g = groups[gi];
        var weekKeys = [];
        for (var wk in g.matrix) {
            if (Object.prototype.hasOwnProperty.call(g.matrix, wk)) weekKeys.push(parseInt(wk, 10));
        }
        weekKeys.sort(numericAsc);
        var patterns = [];
        var patternByKey = {};
        for (var wi = 0; wi < weekKeys.length; wi++) {
            var sectionKeys = [];
            for (var sk in g.matrix[weekKeys[wi]]) {
                if (Object.prototype.hasOwnProperty.call(g.matrix[weekKeys[wi]], sk)) sectionKeys.push(parseInt(sk, 10));
            }
            sectionKeys.sort(numericAsc);
            var runStart = 0;
            for (var si = 0; si < sectionKeys.length; si++) {
                if (si === sectionKeys.length - 1 || sectionKeys[si + 1] !== sectionKeys[si] + 1) {
                    var pKey = sectionKeys[runStart] + '-' + sectionKeys[si];
                    var pattern = patternByKey[pKey];
                    if (!pattern) {
                        pattern = { start: sectionKeys[runStart], end: sectionKeys[si], weeks: [] };
                        patternByKey[pKey] = pattern;
                        patterns.push(pattern);
                    }
                    pattern.weeks.push(weekKeys[wi]);
                    runStart = si + 1;
                }
            }
        }
        var owner = courseOf(g.name, g.teacher);
        for (var pi = 0; pi < patterns.length; pi++) {
            var runs = runsOf(patterns[pi].weeks);
            for (var ri = 0; ri < runs.length; ri++) {
                if (runs[ri].end > maxWeek) maxWeek = runs[ri].end;
                if (patterns[pi].end > maxPeriod) maxPeriod = patterns[pi].end;
                owner.blocks.push({
                    dayOfWeek: g.day,
                    startPeriod: patterns[pi].start,
                    endPeriod: patterns[pi].end,
                    startWeek: runs[ri].start,
                    endWeek: runs[ri].end,
                    weekType: runs[ri].weekType,
                    location: g.location || null
                });
            }
        }
    }

    for (var ci = 0; ci < courses.length; ci++) {
        courses[ci].blocks.sort(function (a, b) {
            return (a.dayOfWeek - b.dayOfWeek) || (a.startPeriod - b.startPeriod) ||
                (a.endPeriod - b.endPeriod) || (a.startWeek - b.startWeek);
        });
    }

    var name0 = termName();
    var shownTermName = shortName(name0);

    if (!data.hasTable) {
        throw new Error(
            '教务系统没有返回这个学期（' + name0 + '）的课表页：可能这个学期还没有排课，也可能登录状态已失效；' +
            '请在教务系统里确认能看到课表后再点「提取课表」'
        );
    }
    if (!anyContent) {
        throw new Error(
            '这个学期（' + name0 + '）在教务系统里还没有课；如果要导入别的学期，' +
            '请在教务系统里切换学期后再点「提取课表」'
        );
    }
    if (!courses.length) {
        throw new Error(
            '教务系统返回了课表，但没有一门课能读成课程（课表页面的格式可能改过）：' +
            '请把这个问题反馈给空课，并附上教务系统里课表页的截图'
        );
    }

    var payloadCourses = [];
    for (var pc = 0; pc < courses.length; pc++) {
        payloadCourses.push({
            name: courses[pc].name,
            teacher: courses[pc].teacher,
            note: null,
            blocks: courses[pc].blocks
        });
    }

    // ---------- 开学日 / 总周数 ----------
    var fromV14 = startFromV14();
    var fromCalendar = (fromV14 && fromV14.iso) ? null : startFromCalendar();
    var estimated = estimateStart();
    var firstDay = (fromV14 && fromV14.iso) ? fromV14.iso :
        ((fromCalendar && fromCalendar.iso) ? fromCalendar.iso : (estimated ? estimated.iso : null));

    if (!firstDay) {
        throw new Error(
            '没能确定这个学期的开学日期，课表无法导入：请回到教务系统的课表页再点「提取课表」，' +
            '如果仍然这样，请把这个问题反馈给空课'
        );
    }

    var totalWeeks = SCHOOL_TOTAL_WEEKS;
    var raisedBySchedule = false;
    var clamped = false;
    if (maxWeek > totalWeeks) { totalWeeks = maxWeek; raisedBySchedule = true; }
    if (totalWeeks > MAX_WEEK) { totalWeeks = MAX_WEEK; clamped = true; }

    // ---------- 节次时间（V14 + H3 补齐或省略） ----------
    var v14Valid = validateServerSlots(v14SlotsRaw);
    var v14Invalid = v14SlotsRaw.length > 0 && !v14Valid;
    var periodTimes = null;
    var fromDefault = [];
    var bySequence = [];
    var uncoveredFrom = 0;
    var usedDefaultBase = false;

    if (v14Valid) {
        periodTimes = v14Valid.slice(0);
    } else if (maxPeriod > DEFAULT_PERIOD_TIMES.length) {
        periodTimes = DEFAULT_PERIOD_TIMES.slice(0);
        usedDefaultBase = true;
    }

    if (periodTimes !== null) {
        for (var p = periodTimes.length + 1; p <= maxPeriod; p++) {
            var prevEnd = minutesOf(periodTimes[periodTimes.length - 1].end);
            var defSlot = p <= DEFAULT_PERIOD_TIMES.length ? DEFAULT_PERIOD_TIMES[p - 1] : null;
            if (defSlot && minutesOf(defSlot.start) >= prevEnd) {
                periodTimes.push({ periodIndex: p, start: defSlot.start, end: defSlot.end });
                fromDefault.push(p);
            } else {
                var nextStart = prevEnd + EXTEND_BREAK_MINUTES;
                var nextEnd = nextStart + EXTEND_CLASS_MINUTES;
                if (nextEnd > 23 * 60 + 59) { uncoveredFrom = p; break; }
                periodTimes.push({ periodIndex: p, start: hhmmOf(nextStart), end: hhmmOf(nextEnd) });
                bySequence.push(p);
            }
        }
    }

    // ---------- warnings ----------
    var source = text(term.source);
    if (source === 'page') {
        warn(
            '已按教务页面上选中的学期（' + shownTermName +
            '）导入；要导入别的学期，请先在教务系统里切到那个学期再点「提取课表」'
        );
    } else {
        warn(
            '只导入了教务系统当前的学期（' + shownTermName +
            '）；要导入别的学期，请在教务系统里切到那个学期再点「提取课表」'
        );
    }

    if (fromV14 && fromV14.bad) {
        warn(
            '教务系统周课表里读到的开学日期（' + fromV14.bad + '）不是周一或不在合理的月份里，已不采用'
        );
    }
    if (fromCalendar && fromCalendar.bad) {
        warn(
            '教务系统校历里读到的开学日期（' + fromCalendar.bad + '）不在合理的范围里，已不采用'
        );
    }

    if (fromV14 && fromV14.iso) {
        warn(
            '第 1 周的开始日期（' + firstDay + '）是从教务系统第 1 周的周课表里读出来的，' +
            '请在学期管理里核对是不是学校实际的开学日'
        );
    } else if (fromCalendar && fromCalendar.iso) {
        warn(
            '第 1 周的开始日期（' + firstDay + '）是从教务系统校历第 1 周读出来的，' +
            '请在学期管理里核对是不是学校实际的开学日'
        );
    } else {
        warn(
            '教务系统没有给出开学日期，第 1 周按「' + estimated.rule +
            '」推算为 ' + firstDay + '，请在学期管理里核对成学校实际开学日'
        );
    }

    if (raisedBySchedule) {
        warn(
            '课表里有第 ' + maxWeek + ' 周的课，超过 ' + SCHOOL_TOTAL_WEEKS + ' 周，学期总周数已按 ' +
            totalWeeks + ' 周导入' + (clamped ? '（最多 ' + MAX_WEEK + ' 周）' : '') + '，如与实际不符可在学期管理里改'
        );
    } else {
        warn(
            '教务系统没有给出学期总周数，已按 ' + SCHOOL_TOTAL_WEEKS +
            ' 周导入（课表里最晚排到第 ' + maxWeek + ' 周），如与实际不符可在学期管理里改'
        );
    }

    if (v14Invalid) {
        warn('教务系统给出的节次时间不完整或有冲突，已不使用');
    }
    if (!v14Valid) {
        if (usedDefaultBase) {
            warn(
                '教务系统没有给出节次时间，课表又排到了第 ' + maxPeriod +
                ' 节，已以空课默认 12 节为基础顺推导入，请在学期管理里核对'
            );
        } else {
            warn('教务系统没有给出节次时间，将使用空课默认 12 节，请在学期管理里核对');
        }
    }

    if (fromDefault.length || bySequence.length) {
        var fillParts = [];
        if (fromDefault.length) fillParts.push(sectionsText(fromDefault) + '沿用空课默认节次时间');
        if (bySequence.length) {
            fillParts.push(
                sectionsText(bySequence) + '按上一节下课后课间 ' + EXTEND_BREAK_MINUTES +
                ' 分钟、每节 ' + EXTEND_CLASS_MINUTES + ' 分钟顺推'
            );
        }
        var filledAll = fromDefault.concat(bySequence).sort(numericAsc);
        warn('课表用到了' + sectionsText(filledAll) + '，学校节次表没有覆盖，已补上：' + fillParts.join('，') + '，请在学期管理里核对');
    }
    if (uncoveredFrom) {
        warn(
            '课表用到了第 ' + uncoveredFrom + ' 节及以后，顺推的时间会越过当天 23:59，这些节次没有补上时间（课程已导入），请在学期管理里补上'
        );
    }

    if (unreadableTimeCount > 0) {
        warn('有 ' + unreadableTimeCount + ' 条课程找不到周次和节次括号（如「' + unreadableTimeSample + '」），已跳过：如发现少课请反馈');
    }
    if (unreadableWeekCount > 0) {
        warn('有 ' + unreadableWeekCount + ' 条课程的周次认不出或全超出 1-' + MAX_WEEK + ' 周（如「' + unreadableWeekSample + '」），已跳过：如发现少课请反馈');
    }
    if (unreadableSectionCount > 0) {
        warn('有 ' + unreadableSectionCount + ' 条课程的节次认不出或超出范围（如「' + unreadableSectionSample + '」），已跳过：如发现少课请反馈');
    }
    if (badDayCourses > 0) {
        warn('有 ' + badDayCourses + ' 门课所在的格子超出了星期一到星期日的范围（认不出是星期几），这些课已跳过：如发现少课请反馈');
    }
    if (strayCells > 0) {
        warn('有 ' + strayCells + ' 个格子里有文字，但排版和预期不一样（如「' + straySample + '」），这些格子没有导入：如发现少课请反馈');
    }

    var missingTeacher = countKeys(missingTeacherCourses);
    if (missingTeacher > 0) {
        warn(
            '有 ' + missingTeacher + ' 门课没给上课教师（例如 ' + missingTeacherSamples.join('、') +
            '）：已照常导入，教师暂时空着，可在「编辑课程」里补上'
        );
    }
    var missingLocation = countKeys(missingLocationCourses);
    if (missingLocation > 0) {
        warn(
            '有 ' + missingLocation + ' 门课没给上课地点（例如 ' + missingLocationSamples.join('、') +
            '）：已照常导入，上课地点暂时空着，可在「编辑课程」里补上'
        );
    }
    if (trailingCount > 0) {
        warn('有 ' + trailingCount + ' 门课在节次或地点后面还有别的文字（如「' + trailingSample + '」），这部分没有导入');
    }
    if (serialGroups > 0) {
        warn('有 ' + serialGroups + ' 处括号里只写了纯数字（如「(1)」「(1-2)」）：那是教学班序号不是周次，已忽略，请核对这几门课的周次');
    }
    if (noteGroups > 0) {
        warn('有 ' + noteGroups + ' 处周次里的括号备注（如「' + noteSample + '」）不是周次，已忽略，请核对这几门课的周次');
    }
    if (droppedWeeks > 0) {
        warn('有 ' + droppedWeeks + ' 个周次超出 1-' + MAX_WEEK + ' 周，已丢弃（教务给出的周次不正常）');
    }
    if (orphanMarkers > 0) {
        warn('有 ' + orphanMarkers + ' 处「单/双」标记找不到对应的周次（教务数据写得不完整），这些标记已忽略');
    }
    if (bothMarks > 0) {
        warn('有 ' + bothMarks + ' 处周次里「单」「双」同时出现（如「1-16周(单双周)」），已按每周都上处理，请核对');
    }
    if (reversedRanges > 0) {
        warn('有 ' + reversedRanges + ' 处周次起止写反了（已自动按从小到大排列），请核对这几门课的周次');
    }

    if (warnings.length > MAX_WARNINGS) {
        var hiddenWarnings = warnings.length - (MAX_WARNINGS - 1);
        warnings = warnings.slice(0, MAX_WARNINGS - 1);
        warnings.push('另有 ' + hiddenWarnings + ' 条核对提示超出上限未显示，请以教务系统为准核对');
    }

    var termPayload = {
        name: name0,
        firstDay: firstDay,
        totalWeeks: totalWeeks
    };
    if (periodTimes !== null) {
        termPayload.periodTimes = periodTimes;
    }
    termPayload.courses = payloadCourses;

    return JSON.stringify({
        specVersion: 1,
        kind: 'schedule',
        ocrAssisted: false,
        warnings: warnings,
        terms: [termPayload]
    });
})()
