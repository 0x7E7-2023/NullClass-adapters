(function () {
    // 湖北汽车工业学院教务适配器（neweas.huat.edu.cn X-Token 同源 POST 两接口）—— 第二步：纯转换。
    //
    // 移植自 shiguang_warehouse 的 HUAT/HUAT.js（592 行）
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 老考滤一下）
    //   上游快照 30a1a15（2026-12-01 拉取），本校脚本提交 e7d24a3（2026-08-23）。
    // 输入是 extract.js 交出的 { semester, items, now }；
    //   纯转换函数，不碰页面也不发网络请求。
    //
    // 移植改动：
    //   1. 学期与开学日：学期名取 yearTermName，为空则按 yearTermID 或 now 推导并提醒；
    //      校验 beginDate 合法性后回退对齐到周一，彻底删除上游硬编码 2026-09-07，缺失或非法时按学期号/学期名/now 推算周一并提醒。
    //   2. 总周数：由 beginWeek..endWeek 计算（非法或缺失默认 20 周，超过 30 周截顶并提醒；课表最晚周更晚时抬高至最多 30 周并提醒）。
    //   3. 夏/秋季 11 节表自动切换（无弹窗，参照 xyafu）：按学期名、yearTermID 末位或开学月份自动选用夏季或秋季 11 节时间，
    //      并附季节提醒；maxPeriod 超过 11 时先接空课内置 12 节表同号节次，接不上按课间 5 分钟、每节 45 分钟顺推至 23:59 截停并提醒。
    //   4. 课程与占位词：缺课名跳过并计数（不写未知课程）；非法星期/节次/周次或逆序计数跳过并提醒；教师与 roomId 过滤占位词转 null 并汇总提醒；
    //      lessType 支持全周/单周/双周/单/双（未知值按全周并提醒）；超过 30 周部分截断、全超跳过；同课同师同地同星期按周合并相邻或重叠节次，不同教师不合并。
    //   5. 提醒规范：所有动态原文进提醒前经 shortName 截到 20 字，单条最多 200 字，最多 20 条（溢出在第 20 条写实际未显示条数）。

    var data = JSON.parse(typeof __ncInput === 'undefined' ? '{}' : __ncInput);
    var semester = (data && data.semester && typeof data.semester === 'object') ? data.semester : {};
    var rawItems = Array.isArray(data && data.items) ? data.items : [];

    var MAX_WEEK = 30;
    var DEFAULT_WEEKS = 20;
    var MAX_PERIOD = 20;
    var EXTEND_BREAK_MINUTES = 5;
    var EXTEND_CLASS_MINUTES = 45;
    var DAY_END_MINUTES = 23 * 60 + 59;
    var MAX_WARNINGS = 20;
    var MAX_WARNING_TEXT = 200;
    var NAME_LIMIT = 20;

    // 逐节照抄上游 HUAT/HUAT.js（第 254-281 行）夏季与秋季 11 节时间
    var SUMMER_PERIOD_TIMES = [
        { periodIndex: 1, start: '08:10', end: '08:55' },
        { periodIndex: 2, start: '09:00', end: '09:45' },
        { periodIndex: 3, start: '10:05', end: '10:50' },
        { periodIndex: 4, start: '10:55', end: '11:40' },
        { periodIndex: 5, start: '14:30', end: '15:15' },
        { periodIndex: 6, start: '15:20', end: '16:05' },
        { periodIndex: 7, start: '16:25', end: '17:10' },
        { periodIndex: 8, start: '17:15', end: '18:00' },
        { periodIndex: 9, start: '18:45', end: '19:30' },
        { periodIndex: 10, start: '19:35', end: '20:20' },
        { periodIndex: 11, start: '20:25', end: '21:10' }
    ];

    var AUTUMN_PERIOD_TIMES = [
        { periodIndex: 1, start: '08:10', end: '08:55' },
        { periodIndex: 2, start: '09:00', end: '09:45' },
        { periodIndex: 3, start: '10:05', end: '10:50' },
        { periodIndex: 4, start: '10:55', end: '11:40' },
        { periodIndex: 5, start: '14:00', end: '14:45' },
        { periodIndex: 6, start: '14:50', end: '15:35' },
        { periodIndex: 7, start: '15:55', end: '16:40' },
        { periodIndex: 8, start: '16:45', end: '17:30' },
        { periodIndex: 9, start: '18:15', end: '19:00' },
        { periodIndex: 10, start: '19:05', end: '19:50' },
        { periodIndex: 11, start: '19:55', end: '20:40' }
    ];

    // 空课内置默认 12 节时间表（超出 11 节时优先对照同号节次）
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

    function has(dict, key) {
        return Object.prototype.hasOwnProperty.call(dict, key);
    }

    function text(value) {
        if (value === null || value === undefined) return '';
        return String(value).replace(/[\u00a0\u3000\s]+/g, ' ').replace(/^\s+|\s+$/g, '');
    }

    function clipText(value, max) {
        var one = String(value);
        if (one.length <= max) return one;
        var head = one.substring(0, max - 1);
        var last = head.charCodeAt(head.length - 1);
        if (last >= 0xD800 && last <= 0xDBFF) head = head.substring(0, head.length - 1);
        return head + '…';
    }

    function shortName(value) {
        return clipText(text(value), NAME_LIMIT);
    }

    function isPlaceholder(value) {
        var s = text(value);
        if (!s) return false;
        if (/^(none|nil|--|null|undefined)$/i.test(s)) return true;
        return /^<?(未知|待定|暂无|无|未指定|未安排|空)>?(?:上课)?(?:教师|老师|教室|地点|课程)?$/.test(s);
    }

    function realOrNull(value) {
        var s = text(value);
        return !s || isPlaceholder(s) ? null : s;
    }

    function parsePositiveInt(value) {
        var s = text(value);
        if (!/^\d+$/.test(s)) return null;
        var n = parseInt(s, 10);
        return isFinite(n) && n > 0 ? n : null;
    }

    function pad2(n) {
        return (n < 10 ? '0' : '') + n;
    }

    function isoOf(date) {
        return date.getUTCFullYear() + '-' + pad2(date.getUTCMonth() + 1) + '-' + pad2(date.getUTCDate());
    }

    function parseValidIso(value) {
        var m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s].*)?$/.exec(text(value));
        if (!m) return null;
        var y = parseInt(m[1], 10);
        var mon = parseInt(m[2], 10);
        var day = parseInt(m[3], 10);
        if (y < 2000 || y > 2100 || mon < 1 || mon > 12 || day < 1 || day > 31) return null;
        var d = new Date(Date.UTC(y, mon - 1, day));
        if (isNaN(d.getTime())) return null;
        if (d.getUTCFullYear() !== y || d.getUTCMonth() !== mon - 1 || d.getUTCDate() !== day) return null;
        return y + '-' + pad2(mon) + '-' + pad2(day);
    }

    function mondayOf(iso) {
        if (!iso) return null;
        var date = new Date(Date.UTC(
            parseInt(iso.substring(0, 4), 10),
            parseInt(iso.substring(5, 7), 10) - 1,
            parseInt(iso.substring(8, 10), 10)
        ));
        var back = (date.getUTCDay() + 6) % 7;
        return isoOf(new Date(date.getTime() - back * 86400000));
    }

    function localTodayIso() {
        var now = new Date();
        return now.getFullYear() + '-' + pad2(now.getMonth() + 1) + '-' + pad2(now.getDate());
    }

    function minutesOf(hhmm) {
        return parseInt(hhmm.substring(0, 2), 10) * 60 + parseInt(hhmm.substring(3, 5), 10);
    }

    function hhmmOf(total) {
        return pad2(Math.floor(total / 60)) + ':' + pad2(total % 60);
    }

    function countKeys(dict) {
        var n = 0;
        for (var k in dict) {
            if (has(dict, k)) n++;
        }
        return n;
    }

    function addUniqueSample(list, value) {
        var s = text(value);
        if (!s) return;
        if (list.length < 3 && list.indexOf(s) < 0) {
            list.push(s);
        }
    }

    function sampleText(list) {
        var out = [];
        for (var i = 0; i < list.length && i < 3; i++) {
            out.push(shortName(list[i]));
        }
        return out.join('、');
    }

    function sectionsText(list) {
        var parts = [];
        var i = 0;
        while (i < list.length) {
            var j = i;
            while (j + 1 < list.length && list[j + 1] === list[j] + 1) j++;
            parts.push(list[i] === list[j] ? String(list[i]) : list[i] + '-' + list[j]);
            i = j + 1;
        }
        return '第 ' + parts.join('、') + ' 节';
    }

    function numericAsc(a, b) {
        return a - b;
    }

    function runsOf(weeks) {
        var runs = [];
        var i = 0;
        while (i < weeks.length) {
            var step = (i + 1 < weeks.length && weeks[i + 1] - weeks[i] === 2) ? 2 : 1;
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

    // ---------- warnings ----------
    var allWarnings = [];

    function warn(message) {
        var line = text(message);
        if (!line) return;
        allWarnings.push(clipText(line, MAX_WARNING_TEXT));
    }

    function warningsOut() {
        if (allWarnings.length <= MAX_WARNINGS) return allWarnings.slice(0);
        var shown = allWarnings.slice(0, MAX_WARNINGS - 1);
        shown.push('另有 ' + (allWarnings.length - (MAX_WARNINGS - 1)) + ' 条核对提示没有显示，请以教务系统为准核对');
        return shown;
    }

    // ---------- 逐条教学任务解析 ----------
    var missing = { name: 0, day: 0, period: 0, week: 0 };
    var badDaySamples = [];
    var badPeriodSamples = [];
    var badWeekSamples = [];
    var allOver30Count = 0;
    var allOver30Samples = [];
    var droppedWeeks = 0;
    var unknownLessTypeCount = 0;
    var unknownLessTypeCourseSamples = [];
    var unknownLessTypeValSamples = [];
    var droppedCourses = [];
    var droppedCourseIndex = {};
    var validCourseMap = {};
    var missingTeacherCourses = {};
    var missingTeacherSamples = [];
    var missingLocationCourses = {};
    var missingLocationSamples = [];
    var entries = [];
    var maxPeriod = 0;

    function cleanTeachers(rawTeachers) {
        var arr = Array.isArray(rawTeachers) ? rawTeachers : (rawTeachers !== undefined && rawTeachers !== null ? [rawTeachers] : []);
        var list = [];
        for (var i = 0; i < arr.length; i++) {
            var t = realOrNull(arr[i]);
            if (t && list.indexOf(t) < 0) {
                list.push(t);
            }
        }
        return list.length ? list.join('、') : null;
    }

    function markDroppedCourse(cname) {
        validCourseMap['c' + cname] = validCourseMap['c' + cname] || false;
        if (!has(droppedCourseIndex, 'c' + cname)) {
            droppedCourseIndex['c' + cname] = droppedCourses.length;
            droppedCourses.push({ name: cname, skipped: 1 });
        } else {
            droppedCourses[droppedCourseIndex['c' + cname]].skipped++;
        }
    }

    for (var ii = 0; ii < rawItems.length; ii++) {
        var item = rawItems[ii] || {};
        var cname = text(item.courName);
        if (!cname || isPlaceholder(cname)) {
            missing.name++;
            continue;
        }

        var day = parsePositiveInt(item.weekDay);
        if (day === null || day > 7) {
            missing.day++;
            addUniqueSample(badDaySamples, cname);
            markDroppedCourse(cname);
            continue;
        }

        var startPeriod = parsePositiveInt(item.startSection);
        var endPeriod = parsePositiveInt(item.endSection);
        if (startPeriod === null || endPeriod === null || endPeriod < startPeriod || endPeriod > MAX_PERIOD) {
            missing.period++;
            addUniqueSample(badPeriodSamples, cname);
            markDroppedCourse(cname);
            continue;
        }

        var startWeek = parsePositiveInt(item.weekBegin);
        var endWeek = parsePositiveInt(item.weekEnd);
        if (startWeek === null || endWeek === null || endWeek < startWeek) {
            missing.week++;
            addUniqueSample(badWeekSamples, cname);
            markDroppedCourse(cname);
            continue;
        }

        if (startWeek > MAX_WEEK) {
            allOver30Count++;
            addUniqueSample(allOver30Samples, cname);
            markDroppedCourse(cname);
            continue;
        }
        if (endWeek > MAX_WEEK) {
            droppedWeeks += (endWeek - MAX_WEEK);
            endWeek = MAX_WEEK;
        }

        var lt = text(item.lessType);
        var weekMode = 'ALL';
        if (!lt || lt === '全周') {
            weekMode = 'ALL';
        } else if (lt === '单周' || lt === '单') {
            weekMode = 'ODD';
        } else if (lt === '双周' || lt === '双') {
            weekMode = 'EVEN';
        } else {
            weekMode = 'ALL';
            unknownLessTypeCount++;
            addUniqueSample(unknownLessTypeCourseSamples, cname);
            addUniqueSample(unknownLessTypeValSamples, lt);
        }

        var weeks = [];
        for (var wk = startWeek; wk <= endWeek; wk++) {
            if (weekMode === 'ODD' && wk % 2 === 0) continue;
            if (weekMode === 'EVEN' && wk % 2 === 1) continue;
            weeks.push(wk);
        }
        if (!weeks.length) {
            missing.week++;
            addUniqueSample(badWeekSamples, cname);
            markDroppedCourse(cname);
            continue;
        }

        var teacher = cleanTeachers(item.teachers);
        var location = realOrNull(item.roomId);
        if (!teacher) {
            missingTeacherCourses['n' + cname] = true;
            addUniqueSample(missingTeacherSamples, cname);
        }
        if (!location) {
            missingLocationCourses['n' + cname] = true;
            addUniqueSample(missingLocationSamples, cname);
        }

        if (endPeriod > maxPeriod) maxPeriod = endPeriod;
        validCourseMap['c' + cname] = true;
        entries.push({
            name: cname,
            teacher: teacher,
            location: location,
            day: day,
            start: startPeriod,
            end: endPeriod,
            weeks: weeks
        });
    }

    var finalDroppedCourses = [];
    for (var di = 0; di < droppedCourses.length; di++) {
        if (!validCourseMap['c' + droppedCourses[di].name]) {
            finalDroppedCourses.push(droppedCourses[di]);
        }
    }

    // ---------- 同 (name, teacher, location, day) 按周合并，再按节次段归并周次 ----------
    var groups = {};
    var groupList = [];
    for (var ei = 0; ei < entries.length; ei++) {
        var entry = entries[ei];
        var gkey = 'g' + JSON.stringify([entry.name, entry.teacher || '', entry.location || '', entry.day]);
        var grp = groups[gkey];
        if (!grp) {
            grp = { name: entry.name, teacher: entry.teacher, location: entry.location, day: entry.day, weeksMap: {} };
            groups[gkey] = grp;
            groupList.push(grp);
        }
        for (var wi = 0; wi < entry.weeks.length; wi++) {
            var wnum = entry.weeks[wi];
            if (!grp.weeksMap[wnum]) grp.weeksMap[wnum] = [];
            grp.weeksMap[wnum].push({ start: entry.start, end: entry.end });
        }
    }

    var slots = [];
    for (var gi = 0; gi < groupList.length; gi++) {
        var g = groupList[gi];
        var weekKeys = [];
        for (var wkKey in g.weeksMap) {
            if (has(g.weeksMap, wkKey)) weekKeys.push(parseInt(wkKey, 10));
        }
        weekKeys.sort(numericAsc);
        var segMap = {};
        var segList = [];
        for (var q = 0; q < weekKeys.length; q++) {
            var w = weekKeys[q];
            var parts = g.weeksMap[w].slice(0).sort(function (a, b) {
                return (a.start - b.start) || (a.end - b.end);
            });
            var merged = [];
            var cur = { start: parts[0].start, end: parts[0].end };
            for (var pi = 1; pi < parts.length; pi++) {
                if (cur.end + 1 >= parts[pi].start) {
                    if (parts[pi].end > cur.end) cur.end = parts[pi].end;
                } else {
                    merged.push(cur);
                    cur = { start: parts[pi].start, end: parts[pi].end };
                }
            }
            merged.push(cur);
            for (var mi = 0; mi < merged.length; mi++) {
                var skey = merged[mi].start + '-' + merged[mi].end;
                if (!has(segMap, skey)) {
                    segMap[skey] = { start: merged[mi].start, end: merged[mi].end, weeks: [] };
                    segList.push(segMap[skey]);
                }
                segMap[skey].weeks.push(w);
            }
        }
        for (var sl = 0; sl < segList.length; sl++) {
            slots.push({
                name: g.name,
                teacher: g.teacher,
                location: g.location,
                day: g.day,
                start: segList[sl].start,
                end: segList[sl].end,
                weeks: segList[sl].weeks
            });
        }
    }

    if (!slots.length) {
        throw new Error('这个学期没有查询到有效课程，请确认已登录湖北汽车工业学院教务系统并核对当前学期后再试');
    }

    function cmpText(a, b) {
        return a < b ? -1 : (a > b ? 1 : 0);
    }

    slots.sort(function (a, b) {
        return (a.day - b.day) || (a.start - b.start) || cmpText(a.name, b.name) ||
            (a.end - b.end) || cmpText(a.location || '', b.location || '') ||
            cmpText(a.teacher || '', b.teacher || '');
    });

    var courses = [];
    var courseByKey = {};
    var maxWeek = 0;

    for (var sIdx = 0; sIdx < slots.length; sIdx++) {
        var slotItem = slots[sIdx];
        var ckey = 'c' + JSON.stringify([slotItem.name, slotItem.teacher || '']);
        var course = courseByKey[ckey];
        if (!course) {
            course = { name: slotItem.name, teacher: slotItem.teacher, note: null, blocks: [] };
            courseByKey[ckey] = course;
            courses.push(course);
        }
        var runs = runsOf(slotItem.weeks);
        for (var ri = 0; ri < runs.length; ri++) {
            if (runs[ri].end > maxWeek) maxWeek = runs[ri].end;
            course.blocks.push({
                dayOfWeek: slotItem.day,
                startPeriod: slotItem.start,
                endPeriod: slotItem.end,
                startWeek: runs[ri].start,
                endWeek: runs[ri].end,
                weekType: runs[ri].weekType,
                location: slotItem.location
            });
        }
    }

    // ---------- 学期名、开学日与总周数 ----------
    function parseTermIdMeta(rawId) {
        var s = text(rawId);
        var m = /^(\d{4})([12])$/.exec(s) || /^(\d{4})-(\d{4})-([12])$/.exec(s) || /^(\d{4})-([12])$/.exec(s);
        if (!m) return null;
        var y = parseInt(m[1], 10);
        var t = parseInt(m[m.length - 1], 10);
        if (y < 2000 || y > 2100) return null;
        return { ay: y, termNo: t };
    }

    function parseTermNameMeta(nameStr) {
        var s = text(nameStr);
        if (!s) return null;
        var seasonNo = /[春夏二]/.test(s) ? 2 : (/[秋冬一]/.test(s) ? 1 : 0);
        var spanMatch = /(\d{4})\s*-\s*(\d{4})/.exec(s);
        if (spanMatch) {
            var y1 = parseInt(spanMatch[1], 10);
            if (y1 >= 2000 && y1 <= 2100 && (seasonNo === 1 || seasonNo === 2)) {
                return { ay: y1, termNo: seasonNo };
            }
        }
        var singleMatch = /(\d{4})/.exec(s);
        if (singleMatch && (seasonNo === 1 || seasonNo === 2)) {
            var sy = parseInt(singleMatch[1], 10);
            if (sy >= 2000 && sy <= 2100) {
                return { ay: seasonNo === 2 ? sy - 1 : sy, termNo: seasonNo };
            }
        }
        return null;
    }

    var todayIso = parseValidIso(data.now) || localTodayIso();
    var rawTermId = text(semester.yearTermID);
    var idMeta = parseTermIdMeta(rawTermId);
    var rawTermName = realOrNull(semester.yearTermName);
    var nameMeta = parseTermNameMeta(rawTermName);

    var termName = '';
    var termNameSource = 'api';
    if (rawTermName) {
        termName = rawTermName.length > 40 ? rawTermName.substring(0, 40) : rawTermName;
    } else if (idMeta) {
        termName = idMeta.ay + '-' + (idMeta.ay + 1) + ' 学年第' + (idMeta.termNo === 1 ? '一' : '二') + '学期';
        termNameSource = 'id';
    } else {
        var nowYear = parseInt(todayIso.substring(0, 4), 10);
        var nowMonth = parseInt(todayIso.substring(5, 7), 10);
        var nowAy = nowMonth === 1 ? nowYear - 1 : (nowMonth <= 7 ? nowYear - 1 : nowYear);
        var nowTermNo = (nowMonth >= 2 && nowMonth <= 7) ? 2 : 1;
        termName = nowAy + '-' + (nowAy + 1) + ' 学年第' + (nowTermNo === 1 ? '一' : '二') + '学期';
        termNameSource = 'now';
    }

    var parsedBeginDate = parseValidIso(semester.beginDate);
    var anchorMeta = idMeta || nameMeta;
    var firstDay = '';
    var firstDayMode = '';
    if (parsedBeginDate) {
        firstDay = mondayOf(parsedBeginDate);
        firstDayMode = firstDay !== parsedBeginDate ? 'aligned' : 'exact';
    } else if (anchorMeta) {
        var anchorIso = anchorMeta.termNo === 1 ? (anchorMeta.ay + '-09-01') : ((anchorMeta.ay + 1) + '-02-20');
        firstDay = mondayOf(anchorIso);
        firstDayMode = 'term';
    } else {
        firstDay = mondayOf(todayIso);
        firstDayMode = 'now';
    }

    var bw = parsePositiveInt(semester.beginWeek);
    var ew = parsePositiveInt(semester.endWeek);
    var totalWeeks = DEFAULT_WEEKS;
    var rawSpanWeeks = 0;
    var spanStatus = 'missing';
    if (bw !== null && ew !== null && ew >= bw) {
        rawSpanWeeks = ew - bw + 1;
        if (rawSpanWeeks > MAX_WEEK) {
            totalWeeks = MAX_WEEK;
            spanStatus = 'clamped';
        } else {
            totalWeeks = rawSpanWeeks;
            spanStatus = 'valid';
        }
    }

    var prevTotalWeeks = totalWeeks;
    var raisedBySchedule = false;
    if (maxWeek > totalWeeks) {
        totalWeeks = maxWeek;
        raisedBySchedule = true;
    }

    // ---------- 节次时间（夏季 / 秋季 11 节自动切换 + H3 顺推） ----------
    function detectSeason() {
        var checkName = rawTermName || termName;
        if (/[秋冬一]/.test(checkName)) return 'autumn';
        if (/[春夏二]/.test(checkName)) return 'summer';
        if (idMeta) return idMeta.termNo === 1 ? 'autumn' : 'summer';
        if (/1$/.test(rawTermId)) return 'autumn';
        if (/2$/.test(rawTermId)) return 'summer';
        var mon = parseInt(firstDay.substring(5, 7), 10);
        if (mon >= 8 || mon === 1) return 'autumn';
        return 'summer';
    }

    var season = detectSeason();
    var baseTable = season === 'autumn' ? AUTUMN_PERIOD_TIMES : SUMMER_PERIOD_TIMES;
    var periodTimes = [];
    for (var bi = 0; bi < baseTable.length; bi++) {
        periodTimes.push({
            periodIndex: baseTable[bi].periodIndex,
            start: baseTable[bi].start,
            end: baseTable[bi].end
        });
    }

    var fromDefault = [];
    var bySequence = [];
    var uncoveredFrom = 0;
    if (maxPeriod > periodTimes.length) {
        for (var p = periodTimes.length + 1; p <= maxPeriod; p++) {
            var prevEnd = minutesOf(periodTimes[periodTimes.length - 1].end);
            var defSlot = p <= DEFAULT_PERIOD_TIMES.length ? DEFAULT_PERIOD_TIMES[p - 1] : null;
            if (defSlot && minutesOf(defSlot.start) >= prevEnd) {
                periodTimes.push({ periodIndex: p, start: defSlot.start, end: defSlot.end });
                fromDefault.push(p);
            } else {
                var nextStart = prevEnd + EXTEND_BREAK_MINUTES;
                var nextEnd = nextStart + EXTEND_CLASS_MINUTES;
                if (nextEnd > DAY_END_MINUTES) {
                    uncoveredFrom = p;
                    break;
                }
                periodTimes.push({ periodIndex: p, start: hhmmOf(nextStart), end: hhmmOf(nextEnd) });
                bySequence.push(p);
            }
        }
    }

    // ---------- 统一整理提醒 ----------
    var shownTermName = shortName(termName);
    if (termNameSource === 'id') {
        warn('教务系统没有给出学期名称，已根据学期编号记为 ' + shownTermName + '，请在学期管理里核对');
    } else if (termNameSource === 'now') {
        warn('没能读到学期名称，已按当前日期记为 ' + shownTermName + '，请在学期管理里核对');
    }

    if (firstDayMode === 'aligned') {
        warn('教务系统给出的开学日期（' + parsedBeginDate + '）不是周一，已对齐到当周周一 ' + firstDay + '，请在学期管理里核对');
    } else if (firstDayMode === 'term') {
        warn('教务系统没有给出有效开学日期，已按学期推算当周周一为 ' + firstDay + '，请在学期管理里核对');
    } else if (firstDayMode === 'now') {
        warn('教务系统没有给出有效开学日期，已按当前日期所在周的周一推算为 ' + firstDay + '，请在学期管理里核对');
    }

    if (spanStatus === 'missing') {
        warn('教务系统没有给出有效学期周数，已按 ' + DEFAULT_WEEKS + ' 周导入，请在学期管理里核对');
    } else if (spanStatus === 'clamped') {
        warn('教务系统给出的学期总周数（' + rawSpanWeeks + ' 周）超过 ' + MAX_WEEK + ' 周，已按 ' + MAX_WEEK + ' 周导入，请在学期管理里核对');
    }
    if (raisedBySchedule) {
        warn('课表里有第 ' + maxWeek + ' 周的课，超过当前设置的 ' + prevTotalWeeks + ' 周，学期总周数已按 ' + totalWeeks + ' 周导入，请在学期管理里核对');
    }

    if (season === 'autumn') {
        warn('节次时间已按秋季时间（下午第 5 至 8 节 14:00 至 17:30）导入，如有偏差请在学期管理里调整');
    } else {
        warn('节次时间已按夏季时间（下午第 5 至 8 节 14:30 至 18:00）导入，如有偏差请在学期管理里调整');
    }

    if (fromDefault.length || bySequence.length) {
        var fillParts = [];
        if (fromDefault.length) {
            fillParts.push(sectionsText(fromDefault) + '沿用空课默认节次时间');
        }
        if (bySequence.length) {
            fillParts.push(sectionsText(bySequence) + '按上一节下课后课间 ' + EXTEND_BREAK_MINUTES + ' 分钟、每节 ' + EXTEND_CLASS_MINUTES + ' 分钟顺推');
        }
        var filledAll = fromDefault.concat(bySequence).sort(numericAsc);
        warn('课表用到了' + sectionsText(filledAll) + '，学校节次时间没有覆盖，已补上：' + fillParts.join('，') + '，请在学期管理里核对');
    }
    if (uncoveredFrom) {
        warn('课表用到了第 ' + uncoveredFrom + ' 节及以后，顺推时间会越过当天 23:59，这些节次没有补上时间（课程已导入），请在学期管理里补上');
    }

    if (missing.name > 0) {
        warn('有 ' + missing.name + ' 条课程缺少课程名称，已跳过：如发现少课请反馈');
    }
    if (missing.day > 0) {
        warn('有 ' + missing.day + ' 条上课安排的星期无效或不在 1-7（例如 ' + sampleText(badDaySamples) + '），已跳过，请对照教务系统核对');
    }
    if (missing.period > 0) {
        warn('有 ' + missing.period + ' 条上课安排的节次无效、起止写反或超过 1-' + MAX_PERIOD + ' 节（例如 ' + sampleText(badPeriodSamples) + '），已跳过，请对照教务系统核对');
    }
    if (missing.week > 0) {
        warn('有 ' + missing.week + ' 条上课安排的周次无效或起止写反（例如 ' + sampleText(badWeekSamples) + '），已跳过，请对照教务系统核对');
    }
    if (allOver30Count > 0) {
        warn('有 ' + allOver30Count + ' 条上课安排的周次全部超过第 ' + MAX_WEEK + ' 周（例如 ' + sampleText(allOver30Samples) + '），已跳过，请对照教务系统核对');
    }
    if (droppedWeeks > 0) {
        warn('有 ' + droppedWeeks + ' 个周次超过第 ' + MAX_WEEK + ' 周，超出的部分没有导入，请在「编辑课程」里核对');
    }
    if (unknownLessTypeCount > 0) {
        warn('有 ' + unknownLessTypeCount + ' 条上课安排的单双周说明无法识别（例如 ' + sampleText(unknownLessTypeCourseSamples) + '：' + sampleText(unknownLessTypeValSamples) + '），已按每周都上导入，请在「编辑课程」里核对');
    }

    for (var dc = 0; dc < finalDroppedCourses.length; dc++) {
        warn('课程「' + shortName(finalDroppedCourses[dc].name) + '」没有可导入的上课安排（共 ' + finalDroppedCourses[dc].skipped + ' 条无效），已跳过，请对照教务系统核对');
    }

    var missingTeacherCount = countKeys(missingTeacherCourses);
    if (missingTeacherCount > 0) {
        warn('有 ' + missingTeacherCount + ' 门课没给上课教师（例如 ' + sampleText(missingTeacherSamples) + '）：已照常导入，教师暂时空着，可在「编辑课程」里补上');
    }
    var missingLocationCount = countKeys(missingLocationCourses);
    if (missingLocationCount > 0) {
        warn('有 ' + missingLocationCount + ' 门课没给上课地点（例如 ' + sampleText(missingLocationSamples) + '）：已照常导入，上课地点暂时空着，可在「编辑课程」里补上');
    }

    return JSON.stringify({
        specVersion: 1,
        kind: 'schedule',
        ocrAssisted: false,
        warnings: warningsOut(),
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
