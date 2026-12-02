(function () {
    // 景德镇艺术职业大学教务适配器（树维 #manualArrangeCourseTable）—— 第二步：原始提取数据 -> 空课课表载荷。
    //
    // 移植自 shiguang_warehouse 的 JDZVUA/jdzvua.js（186 行）
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 Haooz）
    //   上游快照 30a1a15（2026-12-01）
    //   本校脚本最后一次修改 cd38011（2026-10-13）
    //
    // 上游在同一段脚本里查找 #manualArrangeCourseTable，解码 td[id^="TD"] 坐标与 rowspan，
    // 按分号拆解「课程名(编码) (教师);(周次,地点)」交替对、归一 (景艺 地点括号，并按楼栋多数
    // 选用 08:20 起（A 组）或 08:00 起（B 组）10 节表保存。这里只做纯转换（CI 用 Rhino 实跑）。
    // extract.js 交来的数据格式：
    //   { termName?: string, today?: string, hasTable: boolean,
    //     cells: [ { id, rowspan?, title } ... ] }
    //
    // 移植改动（逐条对应 AUDIT.md 第 4 节）：
    //   1. 格定位与分号交替对：解码 TD{n}_，day = floor(n/10)+1、startPeriod = (n%10)+1；
    //      放宽上游 endSection > 10 直接丢课的限制，支持超 10 节按 H3 顺推（安全上限 >50 跳过）；
    //      兼容半角与全角分号及括号，跳过孤立元信息行并计数提醒无法识别的块
    //   2. 周次与地点：支持空格、逗号多段、单双周前缀/后缀/裸前置粘合、共 N 周剥离、序号与备注括号、
    //      逆序区间与超 1-30 周丢弃；normalizeRoom 补全末尾 (景艺 并去除多余右括号；
    //      教师和地点经占位词清洗转 null 并汇总提醒
    //   3. 双楼栋作息组（逐节照抄上游 lines 9-41）：统计命中 A 组（08:20 起）与 B 组（08:00 起）课程记录数，
    //      countA > countB 选 A 组否则选 B 组；同时存在另一组课程时给出差时提醒；超 10 节按 H3 补齐
    //   4. 合并、开学日与总周数：同名同师同地同星期合并周次与相邻/重叠节次、不同教师分开；
    //      firstDay 按 today（当前日期）所在周周一推算并提醒；总周数默认 20，更晚抬高至最多 30
    //   5. 提醒收口：所有动态原文先经 shortName 截到 20 字，单条上限 200 字，满 20 条准确计数溢出

    var data = JSON.parse(typeof __ncInput === 'undefined' ? '{}' : __ncInput);
    var cells = Array.isArray(data.cells) ? data.cells : [];

    var MAX_WEEK = 30;
    var MAX_SAFE_PERIOD = 50;
    var SCHOOL_NAME = '景德镇艺术职业大学';
    var SCHOOL_TOTAL_WEEKS = 20;
    var MAX_WARNINGS = 20;
    var MAX_WARNING_TEXT = 200;
    var NAME_TEXT_LIMIT = 20;
    var EXTEND_BREAK_MINUTES = 5;
    var EXTEND_CLASS_MINUTES = 45;

    // 逐节照抄上游 JDZVUA/jdzvua.js lines 9-20（A 组：08:20 起）
    var TIME_SLOTS_A = [
        { periodIndex: 1, start: '08:20', end: '09:05' },
        { periodIndex: 2, start: '09:15', end: '10:00' },
        { periodIndex: 3, start: '10:35', end: '11:20' },
        { periodIndex: 4, start: '11:30', end: '12:15' },
        { periodIndex: 5, start: '14:20', end: '15:05' },
        { periodIndex: 6, start: '15:15', end: '16:00' },
        { periodIndex: 7, start: '16:35', end: '17:20' },
        { periodIndex: 8, start: '17:30', end: '18:15' },
        { periodIndex: 9, start: '19:20', end: '20:05' },
        { periodIndex: 10, start: '20:15', end: '21:00' }
    ];

    // 逐节照抄上游 JDZVUA/jdzvua.js lines 22-33（B 组：08:00 起）
    var TIME_SLOTS_B = [
        { periodIndex: 1, start: '08:00', end: '08:45' },
        { periodIndex: 2, start: '08:55', end: '09:40' },
        { periodIndex: 3, start: '10:25', end: '11:10' },
        { periodIndex: 4, start: '11:20', end: '12:05' },
        { periodIndex: 5, start: '14:00', end: '14:45' },
        { periodIndex: 6, start: '14:55', end: '15:40' },
        { periodIndex: 7, start: '16:25', end: '17:10' },
        { periodIndex: 8, start: '17:20', end: '18:05' },
        { periodIndex: 9, start: '19:20', end: '20:05' },
        { periodIndex: 10, start: '20:15', end: '21:00' }
    ];

    // 逐项照抄上游 JDZVUA/jdzvua.js lines 35-41 两组楼栋列表
    var BUILDINGS_A = [
        '上茶苑教6栋', '上茶苑教8栋', '芭蕉苑教14栋', '芭蕉苑教16栋',
        '芭蕉苑教18栋', '芭蕉苑教20栋', '长芗苑教10栋', '长芗苑教12栋',
        '香樟苑教2栋', '香樟苑教4栋'
    ];
    var BUILDINGS_B = [
        '上茶苑教7栋', '上茶苑教9栋', '体育馆', '梧桐苑', '芭蕉苑教15栋',
        '芭蕉苑教17栋', '芭蕉苑教19栋', '芭蕉苑教21栋', '长芗苑教11栋', '长芗苑教13栋',
        '香樟苑教1栋', '香樟苑教3栋', '香樟苑教5栋'
    ];

    // 空课内置默认 12 节表（H3 超出 10 节时优先查同号节次）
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

    var PLACEHOLDER_RE = /^(未知|待定|暂无|无|未指定|none|--|未知教师|未知老师|暂无教师|暂无老师|待定教师|待定老师|未指定教师|未知地点|未知教室|暂无地点|暂无教室|待定地点|待定教室|未指定地点|未指定教室|无教师|无老师|无地点|无教室)$/i;

    function text(value) {
        if (value === null || value === undefined) return '';
        return String(value).replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/\u00A0/g, ' ').replace(/\s+/g, ' ').trim();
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

    function parseIsoParts(s) {
        var m = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/.exec(text(s));
        if (!m) return null;
        var y = parseInt(m[1], 10);
        var mo = parseInt(m[2], 10);
        var d = parseInt(m[3], 10);
        var dt = new Date(Date.UTC(y, mo - 1, d));
        if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
        return { year: y, month: mo, day: d };
    }

    // ---------- warnings ----------
    var warnings = [];

    function warn(message) {
        var line = text(message);
        if (!line) return;
        if (line.length > MAX_WARNING_TEXT) line = line.substring(0, MAX_WARNING_TEXT - 1) + '…';
        warnings.push(line);
    }

    // ---------- 学期名与开学日 ----------
    var rawTermName = text(data.termName || (data.term && data.term.name) || '');
    var hasExplicitTerm = !!rawTermName;
    var termName = hasExplicitTerm ? (rawTermName.length > 40 ? rawTermName.substring(0, 40) : rawTermName) : (SCHOOL_NAME + ' 当前学期');
    var shownTermName = shortName(termName);

    function estimateStart() {
        var todayParts = parseIsoParts(data.today);
        if (!todayParts) {
            var now = new Date();
            todayParts = { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() };
        }
        return {
            iso: isoOf(mondayOnOrBefore(todayParts.year, todayParts.month, todayParts.day)),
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
        // 段首或区间前的「第」剥掉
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
        // 其余括号：纯数字当作教学班序号摘掉；仅含单/双/周当作相邻标记保留；其余当作备注摘掉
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

    // ---------- 地点归一与楼栋作息组 ----------

    // 上游 JDZVUA/jdzvua.js lines 58-63：补全末尾残缺 (景艺 并去除多余右括号 (景艺))
    function normalizeRoom(room) {
        var s = text(room).replace(/（/g, '(').replace(/）/g, ')');
        if (/\(景艺$/.test(s)) return s + ')';
        if (/\(景艺\)\)+$/.test(s)) return s.replace(/\(景艺\)\)+$/, '(景艺)');
        return s;
    }

    function groupOfLocation(location) {
        if (!location) return '';
        var i;
        for (i = 0; i < BUILDINGS_A.length; i++) {
            if (location.indexOf(BUILDINGS_A[i]) >= 0) return 'A';
        }
        for (i = 0; i < BUILDINGS_B.length; i++) {
            if (location.indexOf(BUILDINGS_B[i]) >= 0) return 'B';
        }
        return '';
    }

    function stripOuterParensIfBalanced(info) {
        var s = text(info);
        if (!s) return '';
        var first = s.charAt(0);
        if (first !== '(' && first !== '（') return s;
        var body = s.substring(1);
        var last = body.charAt(body.length - 1);
        if (last !== ')' && last !== '）') return body;
        var depth = 1;
        for (var i = 0; i < body.length; i++) {
            var ch = body.charAt(i);
            if (ch === '(' || ch === '（') depth++;
            else if (ch === ')' || ch === '）') depth--;
            if (depth === 0 && i === body.length - 1) {
                return body.substring(0, body.length - 1);
            }
            if (depth <= 0 && i < body.length - 1) {
                return body;
            }
        }
        return body;
    }

    function splitInfoBody(body) {
        var s = String(body || '');
        var idx = Math.max(s.lastIndexOf(','), s.lastIndexOf('，'));
        if (idx < 0) return null;
        return {
            weeksRaw: s.substring(0, idx),
            roomRaw: s.substring(idx + 1)
        };
    }

    function parseHeadToken(headToken) {
        var raw = text(headToken);
        var m = /^(.+?)[(（]([^()（）]+)[)）]\s*[(（]([^()（）]*)[)）]$/.exec(raw);
        if (m) {
            return {
                name: text(m[1]),
                teacherRaw: text(m[3])
            };
        }
        return {
            name: raw,
            teacherRaw: ''
        };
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

    // ---------- 逐格解析 ----------
    var badCellIdCount = 0;
    var badCellIdSample = '';
    var badCellCoordCount = 0;
    var badCellCoordSample = '';
    var orphanMetaCount = 0;
    var orphanMetaSample = '';
    var missingPairCount = 0;
    var missingPairSample = '';
    var missingNameCount = 0;
    var missingNameSample = '';
    var unreadableInfoCount = 0;
    var unreadableInfoSample = '';
    var unreadableWeekCount = 0;
    var unreadableWeekSample = '';
    var allOutOfRangeWeekCount = 0;
    var allOutOfRangeWeekSample = '';
    var missingTeacherCourses = {};
    var missingTeacherSamples = [];
    var missingLocationCourses = {};
    var missingLocationSamples = [];

    var countA = 0;
    var countB = 0;
    var samplesA = [];
    var samplesB = [];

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

    function recordCourse(day, startPeriod, endPeriod, name, teacherRaw, weeksRaw, roomRaw) {
        var cleanName = text(name);
        if (!cleanName || cleanName === '未知课程') {
            missingNameCount++;
            if (!missingNameSample) missingNameSample = shortName(weeksRaw || roomRaw || '空课名');
            return;
        }
        var droppedBefore = droppedWeeks;
        var weeks = weeksOf(weeksRaw);
        if (!weeks.length) {
            if (droppedWeeks > droppedBefore) {
                allOutOfRangeWeekCount++;
                if (!allOutOfRangeWeekSample) allOutOfRangeWeekSample = shortName(cleanName);
            } else {
                unreadableWeekCount++;
                if (!unreadableWeekSample) unreadableWeekSample = shortName(cleanName);
            }
            return;
        }

        var teacher = cleanField(teacherRaw);
        var location = cleanField(normalizeRoom(roomRaw));

        if (!teacher) {
            missingTeacherCourses['n' + cleanName] = true;
            var snT = shortName(cleanName);
            if (missingTeacherSamples.length < 3 && missingTeacherSamples.indexOf(snT) < 0) {
                missingTeacherSamples.push(snT);
            }
        }
        if (!location) {
            missingLocationCourses['n' + cleanName] = true;
            var snL = shortName(cleanName);
            if (missingLocationSamples.length < 3 && missingLocationSamples.indexOf(snL) < 0) {
                missingLocationSamples.push(snL);
            }
        }

        var bGroup = groupOfLocation(location);
        if (bGroup === 'A') {
            countA++;
            var snA = shortName(cleanName);
            if (samplesA.length < 2 && samplesA.indexOf(snA) < 0) samplesA.push(snA);
        } else if (bGroup === 'B') {
            countB++;
            var snB = shortName(cleanName);
            if (samplesB.length < 2 && samplesB.indexOf(snB) < 0) samplesB.push(snB);
        }

        var group = groupOf(cleanName, teacher, location, day);
        for (var w = 0; w < weeks.length; w++) {
            var perWeek = group.matrix[weeks[w]];
            if (!perWeek) { perWeek = {}; group.matrix[weeks[w]] = perWeek; }
            for (var s = startPeriod; s <= endPeriod; s++) perWeek[s] = true;
        }
    }

    for (var c0 = 0; c0 < cells.length; c0++) {
        var cell = cells[c0] || {};
        var rawTitle = text(cell.title);
        if (!rawTitle) continue;
        anyContent = true;

        var cellId = text(cell.id);
        var idMatch = /^TD([0-9]+)_/.exec(cellId);
        if (!idMatch) {
            badCellIdCount++;
            if (!badCellIdSample) badCellIdSample = shortName(cellId || rawTitle);
            continue;
        }
        var n = parseInt(idMatch[1], 10);
        var day = Math.floor(n / 10) + 1;
        var startPeriod = (n % 10) + 1;
        var span = parseInt(cell.rowspan, 10);
        if (isNaN(span) || span < 1) span = 1;
        var endPeriod = startPeriod + span - 1;
        if (day < 1 || day > 7 || startPeriod < 1 || endPeriod > MAX_SAFE_PERIOD) {
            badCellCoordCount++;
            if (!badCellCoordSample) badCellCoordSample = shortName(cellId + ':' + rawTitle);
            continue;
        }

        var rawParts = rawTitle.split(/[;；]/);
        var tokens = [];
        var pi;
        for (pi = 0; pi < rawParts.length; pi++) {
            var tok = text(rawParts[pi]);
            if (tok) tokens.push(tok);
        }

        for (pi = 0; pi < tokens.length; pi++) {
            var cur = tokens[pi];
            if (cur.charAt(0) === '(' || cur.charAt(0) === '（') {
                orphanMetaCount++;
                if (!orphanMetaSample) orphanMetaSample = shortName(cur);
                continue;
            }
            var info = pi + 1 < tokens.length ? tokens[pi + 1] : '';
            if (!info || (info.charAt(0) !== '(' && info.charAt(0) !== '（')) {
                missingPairCount++;
                if (!missingPairSample) missingPairSample = shortName(cur);
                continue;
            }
            pi++;

            var parsedHead = parseHeadToken(cur);
            var body = stripOuterParensIfBalanced(info);
            var split = splitInfoBody(body);
            if (!split) {
                unreadableInfoCount++;
                if (!unreadableInfoSample) unreadableInfoSample = shortName(parsedHead.name || cur);
                continue;
            }
            recordCourse(day, startPeriod, endPeriod, parsedHead.name, parsedHead.teacherRaw, split.weeksRaw, split.roomRaw);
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
        for (var pIdx = 0; pIdx < patterns.length; pIdx++) {
            var runs = runsOf(patterns[pIdx].weeks);
            for (var ri = 0; ri < runs.length; ri++) {
                if (runs[ri].end > maxWeek) maxWeek = runs[ri].end;
                if (patterns[pIdx].end > maxPeriod) maxPeriod = patterns[pIdx].end;
                owner.blocks.push({
                    dayOfWeek: g.day,
                    startPeriod: patterns[pIdx].start,
                    endPeriod: patterns[pIdx].end,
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

    if (!data.hasTable) {
        throw new Error(
            '教务系统里没有找到课表（' + shownTermName + '）：请确认已打开课表页面并切换到目标学期后，再点「提取课表」'
        );
    }
    if (!anyContent) {
        throw new Error(
            '当前学期（' + shownTermName + '）在教务系统里还没有课；如果要导入别的学期，' +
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

    // ---------- 节次时间（双楼栋 10 节表 + H3 补齐） ----------
    var useGroupA = countA > countB;
    var baseSlots = useGroupA ? TIME_SLOTS_A : TIME_SLOTS_B;
    var periodTimes = validatePeriodTable(baseSlots);
    var fromDefault = [];
    var bySequence = [];
    var uncoveredFrom = 0;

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

    // ---------- warnings ----------
    if (hasExplicitTerm) {
        warn(
            '只导入了教务页面当前显示的学期（' + shownTermName +
            '）；如果要导入别的学期，请在教务系统里切到目标学期后再点「提取课表」'
        );
    } else {
        warn(
            '教务页面没有标明当前学期，已按「' + shownTermName +
            '」导入；如果要导入别的学期，请先在教务系统里切到目标学期后再点「提取课表」'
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

    if (useGroupA) {
        if (countB > 0) {
            warn(
                '学校楼栋分「08:20 起」与「08:00 起」两套节次时间，已按多数课程选用 08:20 起节次时间；另有 ' +
                countB + ' 门课程所在楼栋上课时间相差 10~20 分钟（如 ' + samplesB.join('、') + '），请在编辑课程或学期管理里留意'
            );
        } else {
            warn(
                '学校楼栋分「08:20 起」与「08:00 起」两套节次时间，已按本课表多数课程选用 08:20 起节次时间导入，请在学期管理里核对'
            );
        }
    } else {
        if (countA > 0) {
            warn(
                '学校楼栋分「08:20 起」与「08:00 起」两套节次时间，已按多数课程选用 08:00 起节次时间；另有 ' +
                countA + ' 门课程所在楼栋上课时间相差 10~20 分钟（如 ' + samplesA.join('、') + '），请在编辑课程或学期管理里留意'
            );
        } else {
            warn(
                '学校楼栋分「08:20 起」与「08:00 起」两套节次时间，已按 08:00 起节次时间导入，请在学期管理里核对'
            );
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

    if (badCellIdCount > 0) {
        warn('有 ' + badCellIdCount + ' 个课表格子的位置编号认不出（如「' + badCellIdSample + '」），已跳过：如发现少课请反馈');
    }
    if (badCellCoordCount > 0) {
        warn('有 ' + badCellCoordCount + ' 个课表格子的星期或节次超出合理范围（如「' + badCellCoordSample + '」），已跳过：如发现少课请反馈');
    }
    if (orphanMetaCount > 0) {
        warn('有 ' + orphanMetaCount + ' 处补充说明找不到对应的课程名称（如「' + orphanMetaSample + '」），已跳过：如发现少课请反馈');
    }
    if (missingPairCount > 0) {
        warn('有 ' + missingPairCount + ' 条课程缺少周次和地点说明（如「' + missingPairSample + '」），已跳过：如发现少课请反馈');
    }
    if (missingNameCount > 0) {
        warn('有 ' + missingNameCount + ' 条课程缺少课程名称（如「' + missingNameSample + '」），已跳过：如发现少课请反馈');
    }
    if (unreadableInfoCount > 0) {
        warn('有 ' + unreadableInfoCount + ' 条课程的周次与地点无法分开（如「' + unreadableInfoSample + '」），已跳过：如发现少课请反馈');
    }
    if (unreadableWeekCount > 0) {
        warn('有 ' + unreadableWeekCount + ' 条课程的周次认不出（如「' + unreadableWeekSample + '」），已跳过：如发现少课请反馈');
    }
    if (allOutOfRangeWeekCount > 0) {
        warn('有 ' + allOutOfRangeWeekCount + ' 条课程的周次全部超出 1-' + MAX_WEEK + ' 周（如「' + allOutOfRangeWeekSample + '」），已跳过：如发现少课请反馈');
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

    if (droppedWeeks > 0) {
        warn('有 ' + droppedWeeks + ' 个周次超出 1-' + MAX_WEEK + ' 周，已丢弃（教务给出的周次不正常）');
    }
    if (serialGroups > 0) {
        warn('有 ' + serialGroups + ' 处括号里只写了纯数字（如「(1)」「(1-2)」）：那是教学班序号不是周次，已忽略，请核对这几门课的周次');
    }
    if (noteGroups > 0) {
        warn('有 ' + noteGroups + ' 处周次里的括号备注（如「' + noteSample + '」）不是周次，已忽略，请核对这几门课的周次');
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
                name: termName,
                firstDay: firstDay,
                totalWeeks: totalWeeks,
                periodTimes: periodTimes,
                courses: payloadCourses
            }
        ]
    });
})()
