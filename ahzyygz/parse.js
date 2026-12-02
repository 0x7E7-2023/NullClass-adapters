(function () {
    // 安徽中医药高等专科学校教务适配器（青果教务 v2）—— 第二步：原始提取数据 -> 空课课表载荷。
    //
    // 移植自 shiguang_warehouse 的 AHZYYGZ/AHZYYGZ.js（423 行）
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 glxgo）
    //   上游快照 30a1a15（2026-12-01）
    //   本校脚本最后一次修改 1fe584c（2026-08-23）
    //
    // 上游在同一段脚本里查找 #xnxq 与 #mytable 或请求 xkjg.wdkb.jsp / wsxk.xskcb10319.jsp，
    // 拆解课程 div 与文本回落、合并周次节次、连同硬编码 12 节表通过桥保存。
    // 这里只做纯转换（不碰页面、不发请求，CI 用 Rhino 实跑）。
    // extract.js 交来的数据格式：
    //   { term: { xn, xq, name?, source?, count? }, hasTable,
    //     cells: [ { d, courses?: [ [逐行文字...] ... ], rawLines?: [ ... ], stray?: '...' } ... ] }
    //
    // 移植改动（逐条对应 AUDIT.md 第 5 节）：
    //   1. 课程块与 rawLines 文本回落：支持 courses 块与 rawLines 多行/单行回落（[1-2]、[01-02节]、[5]）；
    //      rawLines 按 timeIndices 扫描含周次[节次]的行，前最多 2 行为课名与教师、后至下一条前为地点，
    //      若前行为空（缺课名）必须跳过并计数提醒，严禁写成上游的「未知课程」；同时兼容单行格式
    //   2. 占位词清洗：未知/待定/暂无/无等占位词转为空值（交出 null）并按类别提醒，数字教室如 1-101 保留
    //   3. 周次：完整支持单双前后缀、裸单双、无逗号连写、空格与全角逗号、段首带第、「共 N 周」仅剥备注、
    //      混入节次整段摘除、教学班序号括号、备注括号、逆序区间、单双同写、超 1-30 周丢弃
    //   4. 合并：同课名、教师、地点、星期按周合并节次集合，连续节次切段，按「课名 + 教师」归档排序
    //   5. 节次时间：逐节照抄本校 12 节表（第 10-11 节零课间 20:00 -> 20:00，校验 prevEnd <= curStart）；
    //      超过 12 节按 H3（课间 5 分钟、每节 45 分钟）顺推到第 13 节（22:35-23:20），第 14 节越 23:59 截停并提醒
    //   6. 开学日与总周数：按学期锚点推算开学日（xq=0 -> xn-09-01 周一，xq=1 -> (xn+1)-02-20 周一，否则今天周一）
    //      并必定提醒；总周数默认 20，课表更晚时抬高（上限 30）
    //   7. 提醒收口：所有动态原文先经 shortName 截到 20 字，单条上限 200 字，超过 20 条时第 20 条准确汇总剩余条数

    var data = JSON.parse(typeof __ncInput === 'undefined' ? '{}' : __ncInput);
    var term = data.term || {};
    var cells = Array.isArray(data.cells) ? data.cells : [];

    var MAX_WEEK = 30;
    var MAX_PERIOD = 20;
    var SCHOOL_NAME = '安徽中医药高等专科学校';
    var SCHOOL_TOTAL_WEEKS = 20;
    var MAX_WARNINGS = 20;
    var MAX_WARNING_TEXT = 200;
    var NAME_TEXT_LIMIT = 20;
    var EXTEND_BREAK_MINUTES = 5;
    var EXTEND_CLASS_MINUTES = 45;

    // 逐节照抄上游 AHZYYGZ/AHZYYGZ.js lines 4-17（注意第 10-11 节零课间 20:00 -> 20:00）
    var PERIOD_TIMES = [
        { periodIndex: 1, start: '08:00', end: '08:40' },
        { periodIndex: 2, start: '08:50', end: '09:30' },
        { periodIndex: 3, start: '09:45', end: '10:25' },
        { periodIndex: 4, start: '10:35', end: '11:15' },
        { periodIndex: 5, start: '11:25', end: '12:05' },
        { periodIndex: 6, start: '14:00', end: '14:40' },
        { periodIndex: 7, start: '14:50', end: '15:30' },
        { periodIndex: 8, start: '15:45', end: '16:25' },
        { periodIndex: 9, start: '16:35', end: '17:15' },
        { periodIndex: 10, start: '19:00', end: '20:00' },
        { periodIndex: 11, start: '20:00', end: '21:00' },
        { periodIndex: 12, start: '21:40', end: '22:30' }
    ];

    var PLACEHOLDER_RE = /^(未知|待定|暂无|无|none|--|未知教师|未知老师|暂无教师|暂无老师|待定教师|待定老师|无教师|无老师|未知地点|未知教室|暂无地点|暂无教室|待定地点|待定教室|无地点|无教室)$/i;

    var KIND_CN = { first: '一', second: '二' };
    var KIND_ANCHOR = {
        first: { month: 9, day: 1, yearShift: 0, rule: '第一学期 = 9 月 1 日所在周的周一' },
        second: { month: 2, day: 20, yearShift: 1, rule: '第二学期 = 2 月 20 日所在周的周一' }
    };

    function text(value) {
        if (value === null || value === undefined) return '';
        return String(value)
            .replace(/[\u200B-\u200D\uFEFF]/g, '')
            .replace(/\s+/g, ' ')
            .trim();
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
        if (given && !/^[0-9]{4}-[01]$/.test(given)) {
            return given.length > 40 ? given.substring(0, 40) : given;
        }
        if (!termMatch) return SCHOOL_NAME + ' 当前学期';
        return termYear + '-' + (termYear + 1) + '学年第' + KIND_CN[termKind] + '学期';
    }

    // ---------- 开学日推算 ----------
    function estimateStart() {
        if (termMatch) {
            var anchor = KIND_ANCHOR[termKind];
            return {
                iso: isoOf(mondayOnOrBefore(termYear + anchor.yearShift, anchor.month, anchor.day)),
                rule: anchor.rule
            };
        }
        var now = new Date();
        return {
            iso: isoOf(mondayOnOrBefore(now.getUTCFullYear(), now.getUTCMonth() + 1, now.getUTCDate())),
            rule: '当前日期所在周的周一'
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
        // 其余括号：纯数字当作教学班序号摘掉；仅含单/双/周当作相邻单双标记保留在同一逗号组；含非周次字当作备注摘掉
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
            if (!/[0-9]/.test(inner) && /[单双]/.test(inner)) {
                return ' ' + inner + ' ';
            }
            return ',' + inner + ',';
        });
        cleaned = cleaned.replace(/[()]/g, ',');
        cleaned = cleaned.replace(/周/g, '');
        cleaned = cleaned.replace(/-\s*第\s*/g, '-');

        // 先按逗号切开，保证逗号两侧的裸单/双标记不跨逗号误粘
        var commaGroups = cleaned.split(/[,]+/);
        var segments = [];
        var gIdx;
        var i;
        for (gIdx = 0; gIdx < commaGroups.length; gIdx++) {
            var tokens = text(commaGroups[gIdx]).replace(/\s+/g, ',').split(/[,]+/);
            var groupSegs = [];
            for (i = 0; i < tokens.length; i++) {
                var tok = text(tokens[i]);
                if (tok) groupSegs.push(tok);
            }
            for (i = 0; i < groupSegs.length; i++) {
                if (/[0-9]/.test(groupSegs[i])) continue;
                if (groupSegs[i].indexOf('单') < 0 && groupSegs[i].indexOf('双') < 0) continue;
                var into = -1;
                var near;
                for (near = i - 1; near >= 0; near--) {
                    if (/[0-9]/.test(groupSegs[near])) { into = near; break; }
                }
                for (near = i + 1; into < 0 && near < groupSegs.length; near++) {
                    if (/[0-9]/.test(groupSegs[near])) { into = near; break; }
                }
                if (into < 0) { orphanMarkers++; continue; }
                groupSegs[into] = groupSegs[into] + groupSegs[i];
                groupSegs[i] = '';
            }
            for (i = 0; i < groupSegs.length; i++) {
                if (groupSegs[i]) segments.push(groupSegs[i]);
            }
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

    function matchBracketLine(line) {
        var normalized = String(line || '').replace(/［/g, '[').replace(/］/g, ']');
        var m = /^(.*)\[([^\[\]]*)\](.*)$/.exec(normalized);
        if (m && (/[0-9]/.test(m[2]) || (/[0-9]/.test(m[1]) && text(m[2]).length > 0))) {
            return { before: text(m[1]), sections: m[2], trailing: text(m[3]) };
        }
        return null;
    }

    function isPureWeekText(s) {
        var t = text(s);
        if (!t) return true;
        return /^[0-9０-９\s,，、;；\-～－−–—~至到第周单双共()（）]+$/.test(t);
    }

    // 单行格式拆分：课名 周次[起-止] 地点
    function splitNameAndWeeks(beforeText) {
        var s = text(beforeText);
        if (!s || isPureWeekText(s)) return { name: '', weeks: s };
        var reSpaced = /^(.+?)\s+((?:\([单双周]+\)\s*|（[单双周]+）\s*|第\s*)?[0-9０-９\-～－−–—~至到第周单双共()（）]+(?:\s*[,，、;；]\s*[0-9０-９\-～－−–—~至到第周单双共()（）]+|\s+(?:[单双周]|\([单双周]+\)))*)$/;
        var m = reSpaced.exec(s);
        if (m && !isPureWeekText(m[1])) {
            return { name: text(m[1]), weeks: text(m[2]) };
        }
        var reCompact = /^(.*?)((?:\([单双周]+\)|（[单双周]+）|第)?[0-9０-９][0-9０-９\s,，、;；\-～－−–—~至到第周单双共()（）]*)$/;
        m = reCompact.exec(s);
        if (m && text(m[1]) && !isPureWeekText(m[1])) {
            return { name: text(m[1]), weeks: text(m[2]) };
        }
        return { name: s, weeks: '' };
    }

    // ---------- 节次表校验 ----------
    function validatePeriodTable(list) {
        var out = [];
        for (var i = 0; i < list.length; i++) {
            var item = list[i];
            if (item.periodIndex !== i + 1) return null;
            if (minutesOf(item.end) <= minutesOf(item.start)) return null;
            if (i > 0 && minutesOf(item.start) < minutesOf(list[i - 1].end)) return null;
            out.push({ periodIndex: item.periodIndex, start: item.start, end: item.end });
        }
        return out;
    }

    // ---------- 逐格转换 ----------
    var missingTeacherCourses = {};
    var missingTeacherSamples = [];
    var missingLocationCourses = {};
    var missingLocationSamples = [];
    var missingNameCount = 0;
    var missingNameSample = '';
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

    function recordCourseItem(day, courseName, teacherParts, weeksText, sectionsTextVal, locationCandidate, extraText) {
        var nameCleaned = text(courseName);
        if (!nameCleaned || nameCleaned === '未知课程') {
            missingNameCount++;
            if (!missingNameSample) missingNameSample = shortName(weeksText || sectionsTextVal || '空课名');
            return;
        }
        if (!(day >= 1 && day <= 7)) { badDayCourses++; return; }

        var weeks = weeksOf(weeksText);
        if (!weeks.length) {
            unreadableWeekCount++;
            if (!unreadableWeekSample) unreadableWeekSample = shortName(nameCleaned);
            return;
        }
        var ranges = periodRangesOf(sectionsTextVal);
        if (!ranges) {
            unreadableSectionCount++;
            if (!unreadableSectionSample) unreadableSectionSample = shortName(nameCleaned);
            return;
        }

        var cleanTeachers = [];
        for (var ti = 0; ti < teacherParts.length; ti++) {
            var tp = cleanField(teacherParts[ti]);
            if (tp) cleanTeachers.push(tp);
        }
        var teacher = cleanTeachers.join('、');
        var location = cleanField(locationCandidate);
        var extra = text(extraText);
        if (extra) {
            trailingCount++;
            if (!trailingSample) trailingSample = shortName(extra);
        }

        if (!teacher) {
            missingTeacherCourses['n' + nameCleaned] = true;
            var snT = shortName(nameCleaned);
            if (missingTeacherSamples.length < 3 && missingTeacherSamples.indexOf(snT) < 0) {
                missingTeacherSamples.push(snT);
            }
        }
        if (!location) {
            missingLocationCourses['n' + nameCleaned] = true;
            var snL = shortName(nameCleaned);
            if (missingLocationSamples.length < 3 && missingLocationSamples.indexOf(snL) < 0) {
                missingLocationSamples.push(snL);
            }
        }

        var group = groupOf(nameCleaned, teacher, location, day);
        for (var rg = 0; rg < ranges.length; rg++) {
            for (var w = 0; w < weeks.length; w++) {
                var perWeek = group.matrix[weeks[w]];
                if (!perWeek) { perWeek = {}; group.matrix[weeks[w]] = perWeek; }
                for (var s = ranges[rg].start; s <= ranges[rg].end; s++) perWeek[s] = true;
            }
        }
    }

    function processCourseBlock(day, rawLines) {
        var lines = [];
        for (var rl = 0; rl < rawLines.length; rl++) {
            var one = text(rawLines[rl]);
            if (one) lines.push(one);
        }
        if (!lines.length) return;

        var matches = [];
        for (var i = 0; i < lines.length; i++) {
            var hit = matchBracketLine(lines[i]);
            if (hit) matches.push({ index: i, parsed: hit });
        }
        if (!matches.length) {
            if (!(day >= 1 && day <= 7)) { badDayCourses++; return; }
            unreadableTimeCount++;
            if (!unreadableTimeSample) unreadableTimeSample = shortName(lines[0]);
            return;
        }
        if (matches.length === 1) {
            var idx = matches[0].index;
            var hit0 = matches[0].parsed;
            var split0 = splitNameAndWeeks(hit0.before);
            if (idx === 0 && split0.name) {
                // 单行格式：课名 周次[节次] 地点
                var afterSingle = lines.slice(1);
                var locSingle = hit0.trailing || (afterSingle.length ? afterSingle[0] : '');
                var extraSingle = hit0.trailing ? afterSingle.join(' ') : (afterSingle.length > 1 ? afterSingle.slice(1).join(' ') : '');
                recordCourseItem(day, split0.name, [], split0.weeks, hit0.sections, locSingle, extraSingle);
                return;
            }
            if (idx === 0) {
                // 第一行就是周次[节次]且没有课名
                var afterNoName = lines.slice(1);
                var locNoName = hit0.trailing || (afterNoName.length ? afterNoName[0] : '');
                recordCourseItem(day, '', [], hit0.before, hit0.sections, locNoName, '');
                return;
            }
            var after0 = lines.slice(idx + 1);
            var loc0 = after0.length ? after0[0] : '';
            var extra0 = hit0.trailing || (after0.length > 1 ? after0.slice(1).join(' ') : '');
            recordCourseItem(day, lines[0], lines.slice(1, idx), hit0.before, hit0.sections, loc0, extra0);
            return;
        }
        // 多条同格（一个未分 div 的格子里多条时间行）转交 timeIndices 扫描
        processRawLines(day, lines);
    }

    function processRawLines(day, rawLines) {
        var lines = [];
        for (var rl = 0; rl < rawLines.length; rl++) {
            var one = text(rawLines[rl]);
            if (one) lines.push(one);
        }
        if (!lines.length) return;

        var entries = [];
        for (var i = 0; i < lines.length; i++) {
            var hit = matchBracketLine(lines[i]);
            if (hit) {
                entries.push({
                    index: i,
                    parsed: hit,
                    inline: splitNameAndWeeks(hit.before)
                });
            }
        }
        if (!entries.length) {
            if (!(day >= 1 && day <= 7)) { badDayCourses++; return; }
            unreadableTimeCount++;
            if (!unreadableTimeSample) unreadableTimeSample = shortName(lines[0]);
            return;
        }

        // 先计算每条记录前后占用的边界行，避免相邻课程把下一条课名吃成上一条地点
        var consumedBefore = [];
        var eIdx;
        for (eIdx = 0; eIdx < entries.length; eIdx++) {
            var prevEnd = eIdx === 0 ? 0 : entries[eIdx - 1].index + 1;
            var avail = entries[eIdx].index - prevEnd;
            if (entries[eIdx].inline.name) {
                consumedBefore.push(0);
            } else {
                consumedBefore.push(avail > 2 ? 2 : avail);
            }
        }

        for (eIdx = 0; eIdx < entries.length; eIdx++) {
            var cur = entries[eIdx];
            var prevBound = eIdx === 0 ? 0 : entries[eIdx - 1].index + 1;
            var rawBefore = lines.slice(prevBound, cur.index);
            var beforeLines = rawBefore.length > 2 ? rawBefore.slice(rawBefore.length - 2) : rawBefore;

            var nextBound = eIdx + 1 < entries.length ? entries[eIdx + 1].index - consumedBefore[eIdx + 1] : lines.length;
            if (nextBound < cur.index + 1) nextBound = cur.index + 1;
            var afterLines = lines.slice(cur.index + 1, nextBound);

            if (cur.inline.name) {
                var locInline = cur.parsed.trailing || (afterLines.length ? afterLines[0] : '');
                var extraInline = cur.parsed.trailing ? afterLines.join(' ') : (afterLines.length > 1 ? afterLines.slice(1).join(' ') : '');
                recordCourseItem(day, cur.inline.name, [], cur.inline.weeks, cur.parsed.sections, locInline, extraInline);
            } else {
                var cName = beforeLines.length ? beforeLines[0] : '';
                var cTeachers = beforeLines.length >= 2 ? [beforeLines[1]] : [];
                var cLoc = afterLines.length ? afterLines[0] : '';
                var cExtra = cur.parsed.trailing || (afterLines.length > 1 ? afterLines.slice(1).join(' ') : '');
                recordCourseItem(day, cName, cTeachers, cur.parsed.before, cur.parsed.sections, cLoc, cExtra);
            }
        }
    }

    for (var c0 = 0; c0 < cells.length; c0++) {
        var cell = cells[c0] || {};
        var courseLines = Array.isArray(cell.courses) ? cell.courses : [];
        var fallbackLines = Array.isArray(cell.rawLines) ? cell.rawLines : [];
        var day = parseInt(cell.d, 10);
        if (courseLines.length) {
            anyContent = true;
            for (var k = 0; k < courseLines.length; k++) {
                processCourseBlock(day, Array.isArray(courseLines[k]) ? courseLines[k] : []);
            }
        } else if (fallbackLines.length) {
            anyContent = true;
            processRawLines(day, fallbackLines);
        } else if (text(cell.stray)) {
            anyContent = true;
            strayCells++;
            if (!straySample) straySample = shortName(cell.stray);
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
    var estimated = estimateStart();
    var firstDay = estimated.iso;

    var totalWeeks = SCHOOL_TOTAL_WEEKS;
    var raisedBySchedule = false;
    var clamped = false;
    if (maxWeek > totalWeeks) { totalWeeks = maxWeek; raisedBySchedule = true; }
    if (totalWeeks > MAX_WEEK) { totalWeeks = MAX_WEEK; clamped = true; }

    // ---------- 节次时间：12 节固定表 + H3 顺推 ----------
    var periodTimes = validatePeriodTable(PERIOD_TIMES);
    var bySequence = [];
    var uncoveredFrom = 0;
    for (var p = periodTimes.length + 1; p <= maxPeriod; p++) {
        var prevEnd = minutesOf(periodTimes[periodTimes.length - 1].end);
        var nextStart = prevEnd + EXTEND_BREAK_MINUTES;
        var nextEnd = nextStart + EXTEND_CLASS_MINUTES;
        if (nextEnd > 23 * 60 + 59) { uncoveredFrom = p; break; }
        periodTimes.push({ periodIndex: p, start: hhmmOf(nextStart), end: hhmmOf(nextEnd) });
        bySequence.push(p);
    }

    // ---------- warnings ----------
    var source = text(term.source);
    var termCount = parseInt(term.count, 10) || 0;
    if (source === 'page') {
        warn(
            '已按教务页面上选中的学期（' + shownTermName +
            '）导入；要导入别的学期，请在教务系统里切到那个学期再点「提取课表」'
        );
    } else if (source === 'first') {
        warn(
            '教务页面没有标明当前学期，已按列表第一项（' + shownTermName +
            '）导入；要导入别的学期，请在教务系统里切到那个学期再点「提取课表」'
        );
    } else if (termCount > 1) {
        warn(
            '只导入了教务系统当前选中的学期（' + shownTermName + '，共 ' + termCount +
            ' 个学期）；要导入别的学期，请在教务系统里切到那个学期再点「提取课表」'
        );
    } else {
        warn(
            '只导入了教务系统当前的学期（' + shownTermName +
            '）；要导入别的学期，请在教务系统里切到那个学期再点「提取课表」'
        );
    }

    warn(
        '教务系统没有给出开学日期，第 1 周按「' + estimated.rule +
        '」推算为 ' + firstDay + '，请在学期管理里核对成学校实际开学日'
    );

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

    warn(
        '学校各节的上下课时间未从页面读取，已按学校常规 12 节节次时间导入（第 10 节与第 11 节之间无课间），请在学期管理里核对'
    );

    if (bySequence.length) {
        warn(
            '课表用到了' + sectionsText(bySequence) + '，学校公布的节次时间没有覆盖，已补上：按上一节下课后课间 ' +
            EXTEND_BREAK_MINUTES + ' 分钟、每节 ' + EXTEND_CLASS_MINUTES + ' 分钟顺推，请在学期管理里核对'
        );
    }
    if (uncoveredFrom) {
        warn(
            '课表用到了第 ' + uncoveredFrom + ' 节及以后，顺推的时间会越过当天 23:59，这些节次没有补上时间（课程已导入），请在学期管理里补上'
        );
    }

    if (missingNameCount > 0) {
        warn('有 ' + missingNameCount + ' 条课程缺少课程名称（如「' + missingNameSample + '」），已跳过：如发现少课请反馈');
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

    return JSON.stringify({
        specVersion: 1,
        kind: 'schedule',
        ocrAssisted: false,
        warnings: warnings,
        terms: [
            {
                name: name0,
                firstDay: firstDay,
                totalWeeks: totalWeeks,
                periodTimes: periodTimes,
                courses: payloadCourses
            }
        ]
    });
})()
