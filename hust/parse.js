(function () {
    // 华中科技大学 HUB 系统课表适配器 —— 第二步：纯转换。
    //
    // 移植自 shiguang_warehouse 的 HUST/hust.js
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 Lucas04-nhr）
    //   上游快照 30a1a15（2026-12-01 拉取），本校脚本提交 1fe584c（2026-08-23）。
    // 输入是 extract.js 交出的 { academicYear, semester, termCode, today, courses }；
    //   纯转换函数，不碰页面也不发网络请求。
    //
    // 移植改动：
    //   1. 学期与开学日：按 academicYear / semester 生成「<year> 年秋季学期」或「<year> 年春季学期」，
    //      按锚点（秋季 09-01、春季 02-20）回退到当周周一推算 firstDay；缺失学年学期时按 today 推算学期与周一并提醒。
    //   2. 总周数：默认 20 周，课表最晚周更晚则抬高至最多 30 周并提醒；单条时段周次全超 30 周跳过并提醒，部分超 30 周截断至 30 并提醒。
    //   3. 节次时间：最大节次 <= 12 时省略 periodTimes 交应用默认 12 节表；> 12 时以空课内置 12 节表（08:00-22:00）为底，
    //      按 H3（课间 5 分钟、每节 45 分钟，越过 23:59 停止）顺推补齐并提醒。
    //   4. 时段校验与占位词：上游静默跳过的 <待定> 时段改为跳过并汇总提醒；缺课名、空安排、非正整数或越界按原因计数跳过并提醒；
    //      教师 XM 与教室 JSMC 清洗后排除占位词（<待定>/未知/暂无/无/未指定等）转 null 并汇总提醒。
    //   5. 合并与切段：不同教师不合并；同课同师同地同星期按周合并相邻或重叠节次，再按节次段归并周次并切分 ALL/ODD/EVEN。
    //   6. 提醒规范：动态原文进提醒前经 shortName 截到 20 字，单条最多 200 字，最多 20 条（溢出在第 20 条写实际未显示条数）。

    var data = JSON.parse(typeof __ncInput === 'undefined' ? '{}' : __ncInput);
    var rawCourses = Array.isArray(data.courses) ? data.courses : [];

    var MAX_WEEK = 30;
    var DEFAULT_WEEKS = 20;
    var MAX_PERIOD = 20;
    var EXTEND_BREAK_MINUTES = 5;
    var EXTEND_CLASS_MINUTES = 45;
    var DAY_END_MINUTES = 23 * 60 + 59;
    var MAX_WARNINGS = 20;
    var MAX_WARNING_TEXT = 200;
    var NAME_LIMIT = 20;

    // 空课内置 12 节默认表（与 DefaultPeriodTimes.kt 一致，08:00-22:00）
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
        return /^<?(未知|待定|暂无|无|未指定)>?(?:上课)?(?:教师|老师|教室|地点|课程)?$/.test(s);
    }

    function realOrNull(value) {
        var s = text(value);
        return !s || isPlaceholder(s) ? null : s;
    }

    function isPendingSlotValue(value) {
        var s = text(value);
        return s === '<待定>' || s === '待定';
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
        var m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text(value));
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
        if (list.length < 3 && list.indexOf(value) < 0) {
            list.push(value);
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
        shown.push('另有 ' + (allWarnings.length - (MAX_WARNINGS - 1)) + ' 条核对提示没有显示，请以教务为准核对');
        return shown;
    }

    // ---------- 逐门课与 tr 时段解析 ----------
    var missing = { name: 0, emptyTr: 0, day: 0, period: 0, week: 0 };
    var emptyTrSamples = [];
    var pendingCount = 0;
    var pendingSamples = [];
    var allOver30Count = 0;
    var allOver30Samples = [];
    var droppedWeeks = 0;
    var droppedCourses = [];
    var missingTeacherCourses = {};
    var missingTeacherSamples = [];
    var missingLocationCourses = {};
    var missingLocationSamples = [];
    var entries = [];
    var maxPeriod = 0;

    for (var ci = 0; ci < rawCourses.length; ci++) {
        var item = rawCourses[ci] || {};
        var cname = text(item.KCMC);
        if (!cname || isPlaceholder(cname)) {
            missing.name++;
            continue;
        }
        if (!Array.isArray(item.tr) || item.tr.length === 0) {
            missing.emptyTr++;
            addUniqueSample(emptyTrSamples, cname);
            continue;
        }

        var validInCourse = 0;
        var skippedInCourse = 0;

        for (var si = 0; si < item.tr.length; si++) {
            var slot = item.tr[si];
            if (!slot || typeof slot !== 'object') {
                missing.period++;
                skippedInCourse++;
                continue;
            }
            if (isPendingSlotValue(slot.XQS) ||
                isPendingSlotValue(slot.QSJC) ||
                isPendingSlotValue(slot.JSJC) ||
                isPendingSlotValue(slot.QSZC) ||
                isPendingSlotValue(slot.JSZC)) {
                pendingCount++;
                addUniqueSample(pendingSamples, cname);
                skippedInCourse++;
                continue;
            }

            var day = parsePositiveInt(slot.XQS);
            if (day === null || day > 7) {
                missing.day++;
                skippedInCourse++;
                continue;
            }

            var startPeriod = parsePositiveInt(slot.QSJC);
            var endPeriod = parsePositiveInt(slot.JSJC);
            if (startPeriod === null || endPeriod === null || endPeriod < startPeriod || endPeriod > MAX_PERIOD) {
                missing.period++;
                skippedInCourse++;
                continue;
            }

            var startWeek = parsePositiveInt(slot.QSZC);
            var endWeek = parsePositiveInt(slot.JSZC);
            if (startWeek === null || endWeek === null || endWeek < startWeek) {
                missing.week++;
                skippedInCourse++;
                continue;
            }

            if (startWeek > MAX_WEEK) {
                allOver30Count++;
                addUniqueSample(allOver30Samples, cname);
                skippedInCourse++;
                continue;
            }
            if (endWeek > MAX_WEEK) {
                droppedWeeks += (endWeek - MAX_WEEK);
                endWeek = MAX_WEEK;
            }

            var weeks = [];
            for (var wk = startWeek; wk <= endWeek; wk++) {
                weeks.push(wk);
            }

            var teacher = realOrNull(slot.XM);
            var location = realOrNull(slot.JSMC);
            if (!teacher) {
                missingTeacherCourses['n' + cname] = true;
                addUniqueSample(missingTeacherSamples, cname);
            }
            if (!location) {
                missingLocationCourses['n' + cname] = true;
                addUniqueSample(missingLocationSamples, cname);
            }

            if (endPeriod > maxPeriod) maxPeriod = endPeriod;
            entries.push({
                name: cname,
                teacher: teacher,
                location: location,
                day: day,
                start: startPeriod,
                end: endPeriod,
                weeks: weeks
            });
            validInCourse++;
        }

        if (validInCourse === 0 && skippedInCourse > 0) {
            droppedCourses.push({ name: cname, skipped: skippedInCourse });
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

    function numericAsc(a, b) {
        return a - b;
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
        throw new Error('这个学期没有查询到有效课程：请确认已登录华中科技大学 HUB 系统并核对当前学期后再试');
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
    var ay = parsePositiveInt(data.academicYear);
    var sem = parsePositiveInt(data.semester);
    var hasMeta = ay !== null && ay >= 2000 && ay <= 2100 && (sem === 1 || sem === 2);

    var termName = '';
    var anchorDate = '';
    var firstDay = '';
    var todayIso = parseValidIso(data.today) || localTodayIso();

    if (hasMeta) {
        termName = ay + ' 年' + (sem === 1 ? '秋季' : '春季') + '学期';
        anchorDate = sem === 1 ? (ay + '-09-01') : (ay + '-02-20');
        firstDay = mondayOf(anchorDate);
    } else {
        var curYear = parseInt(todayIso.substring(0, 4), 10);
        var curMonth = parseInt(todayIso.substring(5, 7), 10) - 1;
        var inferredYear = curMonth === 0 ? curYear - 1 : curYear;
        var inferredSem = (curMonth >= 1 && curMonth <= 6) ? 2 : 1;
        termName = inferredYear + ' 年' + (inferredSem === 1 ? '秋季' : '春季') + '学期';
        firstDay = mondayOf(todayIso);
    }

    var totalWeeks = DEFAULT_WEEKS;
    var raisedBySchedule = false;
    if (maxWeek > totalWeeks) {
        raisedBySchedule = true;
        totalWeeks = maxWeek;
    }

    // ---------- 节次时间表（<=12 省略，>12 基于内置 12 节 H3 顺推） ----------
    var periodTimes = null;
    var extendedPeriods = [];
    var uncoveredFrom = 0;
    if (maxPeriod > DEFAULT_PERIOD_TIMES.length) {
        periodTimes = [];
        for (var d = 0; d < DEFAULT_PERIOD_TIMES.length; d++) {
            periodTimes.push({
                periodIndex: DEFAULT_PERIOD_TIMES[d].periodIndex,
                start: DEFAULT_PERIOD_TIMES[d].start,
                end: DEFAULT_PERIOD_TIMES[d].end
            });
        }
        for (var p = DEFAULT_PERIOD_TIMES.length + 1; p <= maxPeriod; p++) {
            var prevEnd = minutesOf(periodTimes[periodTimes.length - 1].end);
            var nextStart = prevEnd + EXTEND_BREAK_MINUTES;
            var nextEnd = nextStart + EXTEND_CLASS_MINUTES;
            if (nextEnd > DAY_END_MINUTES) {
                uncoveredFrom = p;
                break;
            }
            periodTimes.push({
                periodIndex: p,
                start: hhmmOf(nextStart),
                end: hhmmOf(nextEnd)
            });
            extendedPeriods.push(p);
        }
    }

    // ---------- 统一整理提醒 ----------
    var shownTermName = shortName(termName);
    if (hasMeta) {
        warn('已按当前时间自动选择 ' + shownTermName + ' 导入；如需导入其他学期，请在学期管理里核对');
        if (firstDay !== anchorDate) {
            warn('教务系统没有给出开学日期，已按 ' + anchorDate + ' 所在周的周一推算为 ' + firstDay + '，请在学期管理里核对');
        } else {
            warn('教务系统没有给出开学日期，已按 ' + anchorDate + ' 推算为 ' + firstDay + '，请在学期管理里核对');
        }
    } else {
        warn('没能读到学年学期信息，已按当前日期记为 ' + shownTermName + '，请在学期管理里核对');
        warn('教务系统没有给出开学日期，已按当前日期所在周的周一推算为 ' + firstDay + '，请在学期管理里核对');
    }

    warn('教务系统没有给出学期总周数，已按 ' + DEFAULT_WEEKS + ' 周导入，请在学期管理里核对');
    if (raisedBySchedule) {
        warn('课表里有第 ' + maxWeek + ' 周的课，超过默认的 ' + DEFAULT_WEEKS + ' 周，学期总周数已按 ' + totalWeeks + ' 周导入，请在学期管理里核对');
    }

    if (periodTimes === null) {
        warn('教务系统没有给出节次时间，将使用空课默认 12 节节次时间，请在学期管理里核对');
    } else {
        warn('教务系统没有给出节次时间，课表用到了第 ' + maxPeriod + ' 节，已按默认 12 节为基础顺推导入，请在学期管理里核对');
    }
    if (extendedPeriods.length) {
        warn('课表用到了' + sectionsText(extendedPeriods) + '，已按上一节下课后课间 ' + EXTEND_BREAK_MINUTES + ' 分钟、每节 ' + EXTEND_CLASS_MINUTES + ' 分钟补上时间，请在学期管理里核对');
    }
    if (uncoveredFrom) {
        warn('课表用到了第 ' + uncoveredFrom + ' 节及以后，顺推时间会越过当天 23:59，这些节次没有补上时间（课程已导入），请在学期管理里补上');
    }

    if (pendingCount > 0) {
        warn('有 ' + pendingCount + ' 条上课安排的时间或星期为待定（例如 ' + sampleText(pendingSamples) + '），已跳过，请待教务确定后在「编辑课程」里补上');
    }
    if (missing.name > 0) {
        warn('有 ' + missing.name + ' 条课程缺少课程名称，已跳过：如发现少课请反馈');
    }
    if (missing.emptyTr > 0) {
        warn('有 ' + missing.emptyTr + ' 门课程没有上课安排信息（例如 ' + sampleText(emptyTrSamples) + '），已跳过，请对照教务核对');
    }
    if (missing.day > 0) {
        warn('有 ' + missing.day + ' 条上课安排的星期无效或不在 1-7，已跳过，请对照教务核对');
    }
    if (missing.period > 0) {
        warn('有 ' + missing.period + ' 条上课安排的节次无效、起止写反或超出 1-' + MAX_PERIOD + ' 节，已跳过，请对照教务核对');
    }
    if (missing.week > 0) {
        warn('有 ' + missing.week + ' 条上课安排的周次无效或起止写反，已跳过，请对照教务核对');
    }
    if (allOver30Count > 0) {
        warn('有 ' + allOver30Count + ' 条上课安排的周次全部超过第 ' + MAX_WEEK + ' 周（例如 ' + sampleText(allOver30Samples) + '），已跳过，请对照教务核对');
    }
    if (droppedWeeks > 0) {
        warn('有 ' + droppedWeeks + ' 个周次超过第 ' + MAX_WEEK + ' 周，超出的部分没有导入，请在「编辑课程」里核对');
    }

    for (var dc = 0; dc < droppedCourses.length; dc++) {
        warn('课程「' + shortName(droppedCourses[dc].name) + '」没有可导入的上课安排（共 ' + droppedCourses[dc].skipped + ' 条未识别或待定），已跳过，请对照教务核对');
    }

    var missingTeacherCount = countKeys(missingTeacherCourses);
    if (missingTeacherCount > 0) {
        warn('有 ' + missingTeacherCount + ' 门课没给上课教师（例如 ' + sampleText(missingTeacherSamples) + '）：已照常导入，教师暂时空着，可在「编辑课程」里补上');
    }
    var missingLocationCount = countKeys(missingLocationCourses);
    if (missingLocationCount > 0) {
        warn('有 ' + missingLocationCount + ' 门课没给上课地点（例如 ' + sampleText(missingLocationSamples) + '）：已照常导入，上课地点暂时空着，可在「编辑课程」里补上');
    }

    var termPayload = {
        name: termName,
        firstDay: firstDay,
        totalWeeks: totalWeeks
    };
    if (periodTimes !== null) {
        termPayload.periodTimes = periodTimes;
    }
    termPayload.courses = courses;

    return JSON.stringify({
        specVersion: 1,
        kind: 'schedule',
        ocrAssisted: false,
        warnings: warningsOut(),
        terms: [termPayload]
    });
})()
