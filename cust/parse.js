(function () {
    // 长春理工大学（朝阳校区）融合课表 kbpro 适配器 —— 第二步：纯转换。
    //
    // 移植自 shiguang_warehouse 的 CUST/cust_chaoyang.js
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 itdong）
    //   上游快照 30a1a15（2026-12-01），本校脚本提交 b8c3b4b（2026-10-13）。
    // 输入为 extract.js 产出的 { infoFailed, info, items, now }；
    //   纯转换函数，不碰页面也不发网络请求。
    //
    // 移植改动：
    //   1. 周次编码 weekDescription 保留第 0 位开学前周忽略、下标 i >= 1 对应第 i 周的约定，
    //      非 0/1 字符、长度不足 2 或无有效周次时跳过并计数提醒，超 30 周部分截断、全超跳过并提醒。
    //   2. 教师按空白拆分去重并过滤占位词，展示保留首次出现顺序并用「、」连接，合并比较键使用排序后的教师集合，
    //      全为空置 null 并汇总提醒；地点按 [campus, buildingName, classroomName] 清洗过滤占位词后空格拼接，全空置 null。
    //   3. 节次合并同课同教师集合同地点同星期内相邻或重叠节次，再按节次段归并周次并切分 ALL/ODD/EVEN；不同教师绝不合并。
    //   4. 内置朝阳校区 12 节时间表（08:00-21:20，含 9-10、11-12 零课间），支持合法 beginTime/endTime 覆盖起止边界并在冲突或越界时回退内置值并提醒；
    //      maxPeriod > 12 按 H3（课间 5 分钟、每节 45 分钟，越过 23:59 截停）补齐并提醒。
    //   5. 开学日取 schoolStartTime 对齐周一并做合理性校验，缺失/非法/infoFailed 时推算周一并必出提醒；
    //      总周数优先取 dateList 最大正整数 weekOrder（超 30 截顶），否则默认 20 周并在课表更晚时抬高至最多 30 周。

    var data = JSON.parse(typeof __ncInput === 'undefined' ? '{}' : __ncInput);
    var infoFailed = !!data.infoFailed;
    var info = (!infoFailed && data.info && typeof data.info === 'object') ? data.info : null;
    var rawItems = Array.isArray(data.items) ? data.items : [];

    var MAX_WEEK = 30;
    var DEFAULT_WEEKS = 20;
    var MAX_PERIOD = 20;
    var EXTEND_BREAK_MINUTES = 5;
    var EXTEND_CLASS_MINUTES = 45;
    var DAY_END_MINUTES = 23 * 60 + 59;
    var MAX_WARNINGS = 20;
    var MAX_WARNING_TEXT = 200;
    var NAME_LIMIT = 20;

    var XQ_CN = { '1': '一', '2': '二', '3': '三' };

    // 长春理工大学朝阳校区 12 节预设表（08:00-21:20，9-10 与 11-12 为零课间）
    var SCHOOL_PERIOD_TIMES = [
        { periodIndex: 1,  start: '08:00', end: '08:45' },
        { periodIndex: 2,  start: '08:55', end: '09:35' },
        { periodIndex: 3,  start: '10:05', end: '10:50' },
        { periodIndex: 4,  start: '11:00', end: '11:40' },
        { periodIndex: 5,  start: '13:30', end: '14:15' },
        { periodIndex: 6,  start: '14:25', end: '15:05' },
        { periodIndex: 7,  start: '15:35', end: '16:20' },
        { periodIndex: 8,  start: '16:30', end: '17:10' },
        { periodIndex: 9,  start: '18:00', end: '18:45' },
        { periodIndex: 10, start: '18:45', end: '19:35' },
        { periodIndex: 11, start: '19:45', end: '20:30' },
        { periodIndex: 12, start: '20:30', end: '21:20' }
    ];

    var EMPTY_WORD = {
        '未知': true, '未知教师': true, '未知老师': true, '未知地点': true, '未知教室': true, '未知课程': true,
        '待定': true, '待定教师': true, '待定老师': true, '待定地点': true, '待定教室': true,
        '暂无': true, '暂无教师': true, '暂无老师': true, '暂无教室': true, '暂无地点': true,
        '未指定': true, '未定': true, '无': true, '未安排': true, '空': true
    };
    var PLACEHOLDER_WRAP = /^[<(\[（【]?\s*(?:未知|待定|暂无|未指定|未定|无|未安排|空)(?:教师|老师|教室|地点|课程)?\s*[>)\]）】]?$/;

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
        if (!s) return true;
        return has(EMPTY_WORD, s) || PLACEHOLDER_WRAP.test(s);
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

    function parseValidHhmm(value) {
        var s = text(value);
        var m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(s);
        if (!m) return null;
        return pad2(parseInt(m[1], 10)) + ':' + m[2];
    }

    function parseValidIso(value) {
        var m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:$|[T\s].*)$/.exec(text(value));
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

    function isoOf(date) {
        return date.getUTCFullYear() + '-' + pad2(date.getUTCMonth() + 1) + '-' + pad2(date.getUTCDate());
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

    function cmpText(a, b) {
        return a < b ? -1 : (a > b ? 1 : 0);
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

    // ---------- 教师、地点与周次编码 ----------
    function parseTeacherInfo(rawTeacher) {
        var s = text(rawTeacher);
        if (!s || isPlaceholder(s)) {
            return { display: null, key: '' };
        }
        var tokens = s.split(/\s+/);
        var seen = {};
        var ordered = [];
        for (var i = 0; i < tokens.length; i++) {
            var tok = text(tokens[i]);
            if (!tok || isPlaceholder(tok)) continue;
            if (!has(seen, 't' + tok)) {
                seen['t' + tok] = true;
                ordered.push(tok);
            }
        }
        if (!ordered.length) {
            return { display: null, key: '' };
        }
        var sorted = ordered.slice(0).sort(cmpText);
        return {
            display: ordered.join('、'),
            key: sorted.join('、')
        };
    }

    function buildLocation(item) {
        var rawParts = [item.campus, item.buildingName, item.classroomName];
        var parts = [];
        for (var i = 0; i < rawParts.length; i++) {
            var s = text(rawParts[i]);
            if (!s || isPlaceholder(s)) continue;
            parts.push(s);
        }
        return parts.length ? parts.join(' ') : null;
    }

    function parseWeekDescription(rawDesc) {
        var s = text(rawDesc);
        if (!s || s.length < 2 || !/^[01]+$/.test(s)) {
            return { weeks: [], dropped: 0, allOver30: false, invalid: true, raw: s };
        }
        var weeks = [];
        var dropped = 0;
        for (var i = 1; i < s.length; i++) {
            if (s.charAt(i) === '1') {
                if (i > MAX_WEEK) {
                    dropped++;
                } else {
                    weeks.push(i);
                }
            }
        }
        if (!weeks.length && dropped > 0) {
            return { weeks: [], dropped: dropped, allOver30: true, invalid: false, raw: s };
        }
        if (!weeks.length) {
            return { weeks: [], dropped: 0, allOver30: false, invalid: true, raw: s };
        }
        return { weeks: weeks, dropped: dropped, allOver30: false, invalid: false, raw: s };
    }

    // ---------- 遍历解析课表项 ----------
    var missing = { name: 0, day: 0, period: 0, week: 0 };
    var pendingCount = 0;
    var pendingSamples = [];
    var allOver30Count = 0;
    var allOver30Samples = [];
    var badWeekSamples = [];
    var droppedWeeks = 0;
    var missingTeacherCourses = {};
    var missingTeacherSamples = [];
    var missingLocationCourses = {};
    var missingLocationSamples = [];

    var seenCourseOrder = [];
    var seenCourseDict = {};
    var validCountByCourse = {};
    var skippedCountByCourse = {};
    var firstTeacherDisplayByCourseKey = {};

    var entries = [];
    var timeOverrides = [];
    var invalidTimeFormatFound = false;
    var maxPeriod = 0;

    function touchCourse(cname) {
        if (!has(seenCourseDict, 'n' + cname)) {
            seenCourseDict['n' + cname] = true;
            seenCourseOrder.push(cname);
            validCountByCourse['n' + cname] = 0;
            skippedCountByCourse['n' + cname] = 0;
        }
    }

    for (var ii = 0; ii < rawItems.length; ii++) {
        var item = rawItems[ii] || {};
        var cname = text(item.courseName);
        if (!cname || isPlaceholder(cname)) {
            missing.name++;
            continue;
        }
        touchCourse(cname);

        if (isPendingSlotValue(item.dayOfWeek) ||
            isPendingSlotValue(item.beginSection) ||
            isPendingSlotValue(item.endSection) ||
            isPendingSlotValue(item.weekDescription)) {
            pendingCount++;
            addUniqueSample(pendingSamples, cname);
            skippedCountByCourse['n' + cname]++;
            continue;
        }

        var day = parsePositiveInt(item.dayOfWeek);
        if (day === null || day > 7) {
            missing.day++;
            skippedCountByCourse['n' + cname]++;
            continue;
        }

        var beginSection = parsePositiveInt(item.beginSection);
        var endSection = parsePositiveInt(item.endSection);
        if (beginSection === null || endSection === null || endSection < beginSection || endSection > MAX_PERIOD) {
            missing.period++;
            skippedCountByCourse['n' + cname]++;
            continue;
        }

        var weekRes = parseWeekDescription(item.weekDescription);
        if (weekRes.allOver30) {
            allOver30Count++;
            addUniqueSample(allOver30Samples, cname);
            skippedCountByCourse['n' + cname]++;
            continue;
        }
        if (weekRes.invalid) {
            missing.week++;
            if (weekRes.raw) addUniqueSample(badWeekSamples, weekRes.raw);
            skippedCountByCourse['n' + cname]++;
            continue;
        }
        droppedWeeks += weekRes.dropped;

        var teacherInfo = parseTeacherInfo(item.teacherName);
        var location = buildLocation(item);
        if (!teacherInfo.display) {
            missingTeacherCourses['n' + cname] = true;
            addUniqueSample(missingTeacherSamples, cname);
        }
        if (!location) {
            missingLocationCourses['n' + cname] = true;
            addUniqueSample(missingLocationSamples, cname);
        }

        var tdKey = 'td' + JSON.stringify([cname, teacherInfo.key]);
        if (!has(firstTeacherDisplayByCourseKey, tdKey)) {
            firstTeacherDisplayByCourseKey[tdKey] = teacherInfo.display;
        }

        if (endSection > maxPeriod) maxPeriod = endSection;
        entries.push({
            name: cname,
            teacherKey: teacherInfo.key,
            location: location,
            day: day,
            start: beginSection,
            end: endSection,
            weeks: weekRes.weeks
        });
        validCountByCourse['n' + cname]++;

        var rawBeginTime = text(item.beginTime);
        var rawEndTime = text(item.endTime);
        var parsedBeginTime = rawBeginTime && !isPlaceholder(rawBeginTime) ? parseValidHhmm(rawBeginTime) : null;
        var parsedEndTime = rawEndTime && !isPlaceholder(rawEndTime) ? parseValidHhmm(rawEndTime) : null;
        if (rawBeginTime && !isPlaceholder(rawBeginTime) && parsedBeginTime === null) {
            invalidTimeFormatFound = true;
        }
        if (rawEndTime && !isPlaceholder(rawEndTime) && parsedEndTime === null) {
            invalidTimeFormatFound = true;
        }
        if (parsedBeginTime !== null || parsedEndTime !== null) {
            timeOverrides.push({
                startSection: beginSection,
                endSection: endSection,
                startTime: parsedBeginTime,
                endTime: parsedEndTime
            });
        }
    }

    var droppedCourses = [];
    for (var sc = 0; sc < seenCourseOrder.length; sc++) {
        var kname = seenCourseOrder[sc];
        if (validCountByCourse['n' + kname] === 0 && skippedCountByCourse['n' + kname] > 0) {
            droppedCourses.push({ name: kname, skipped: skippedCountByCourse['n' + kname] });
        }
    }

    // ---------- 同 (name, teacherKey, location, day) 按周合并相邻/重叠节次，不同教师不合并 ----------
    var groups = {};
    var groupList = [];
    for (var ei = 0; ei < entries.length; ei++) {
        var entry = entries[ei];
        var gkey = 'g' + JSON.stringify([entry.name, entry.teacherKey, entry.location || '', entry.day]);
        var grp = groups[gkey];
        if (!grp) {
            grp = { name: entry.name, teacherKey: entry.teacherKey, location: entry.location, day: entry.day, weeksMap: {} };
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
        var displayTeacher = firstTeacherDisplayByCourseKey['td' + JSON.stringify([g.name, g.teacherKey])];
        for (var sl = 0; sl < segList.length; sl++) {
            slots.push({
                name: g.name,
                teacher: displayTeacher,
                teacherKey: g.teacherKey,
                location: g.location,
                day: g.day,
                start: segList[sl].start,
                end: segList[sl].end,
                weeks: segList[sl].weeks
            });
        }
    }

    if (!slots.length) {
        throw new Error('这个学期没有查询到有效课程：请确认已登录长春理工大学融合课表并核对当前学期后再试');
    }

    slots.sort(function (a, b) {
        return (a.day - b.day) || (a.start - b.start) || cmpText(a.name, b.name) ||
            (a.end - b.end) || cmpText(a.location || '', b.location || '') ||
            cmpText(a.teacherKey, b.teacherKey);
    });

    var courses = [];
    var courseByKey = {};
    var maxWeek = 0;

    for (var sIdx = 0; sIdx < slots.length; sIdx++) {
        var slotItem = slots[sIdx];
        var ckey = 'c' + JSON.stringify([slotItem.name, slotItem.teacherKey]);
        var courseOut = courseByKey[ckey];
        if (!courseOut) {
            courseOut = { name: slotItem.name, teacher: slotItem.teacher, note: null, blocks: [] };
            courseByKey[ckey] = courseOut;
            courses.push(courseOut);
        }
        var runs = runsOf(slotItem.weeks);
        for (var ri = 0; ri < runs.length; ri++) {
            if (runs[ri].end > maxWeek) maxWeek = runs[ri].end;
            courseOut.blocks.push({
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
    var todayIso = parseValidIso(data.now) || localTodayIso();
    var rawTermName = info ? text(info.termName) : '';
    var hasTermName = !infoFailed && !!rawTermName && !isPlaceholder(rawTermName);
    var termName = '';
    var hasSemYears = false;
    var semY1 = 0;
    var semY2 = 0;
    var semNum = 0;

    if (hasTermName) {
        var codeM = /^(\d{4})-(\d{4})-(\d+)$/.exec(rawTermName);
        if (codeM) {
            semY1 = parseInt(codeM[1], 10);
            semY2 = parseInt(codeM[2], 10);
            semNum = parseInt(codeM[3], 10);
            hasSemYears = true;
            var cnLabel = has(XQ_CN, codeM[3]) ? '第' + XQ_CN[codeM[3]] + '学期' : '第' + codeM[3] + '学期';
            termName = codeM[1] + '-' + codeM[2] + ' 学年' + cnLabel;
        } else {
            termName = rawTermName;
            var yearPairM = /(\d{4})\s*-\s*(\d{4})/.exec(rawTermName);
            if (yearPairM) {
                semY1 = parseInt(yearPairM[1], 10);
                semY2 = parseInt(yearPairM[2], 10);
                hasSemYears = true;
                if (/[二2春]/.test(rawTermName)) semNum = 2;
                else if (/[三3夏]/.test(rawTermName)) semNum = 3;
                else semNum = 1;
            } else {
                var singleYearM = /(\d{4})\s*年/.exec(rawTermName);
                if (singleYearM) {
                    var sy = parseInt(singleYearM[1], 10);
                    hasSemYears = true;
                    if (/春|二/.test(rawTermName)) {
                        semY1 = sy - 1;
                        semY2 = sy;
                        semNum = 2;
                    } else {
                        semY1 = sy;
                        semY2 = sy + 1;
                        semNum = 1;
                    }
                }
            }
        }
    } else {
        var curY = parseInt(todayIso.substring(0, 4), 10);
        var curM = parseInt(todayIso.substring(5, 7), 10);
        if (curM >= 8) {
            semY1 = curY;
            semY2 = curY + 1;
            semNum = 1;
        } else if (curM === 1) {
            semY1 = curY - 1;
            semY2 = curY;
            semNum = 1;
        } else {
            semY1 = curY - 1;
            semY2 = curY;
            semNum = 2;
        }
        hasSemYears = true;
        termName = semY1 + '-' + semY2 + ' 学年第' + (semNum === 1 ? '一' : '二') + '学期';
    }

    var rawStart = info ? text(info.schoolStartTime) : '';
    var validStart = parseValidIso(rawStart);
    var startReasonable = false;
    if (validStart) {
        var sYear = parseInt(validStart.substring(0, 4), 10);
        if (!hasSemYears || (sYear >= semY1 && sYear <= semY2)) {
            startReasonable = true;
        }
    }

    var firstDay = '';
    var startState = 'exact'; // exact | aligned | invalid | missing | infoFailed
    if (infoFailed) {
        firstDay = mondayOf(todayIso);
        startState = 'infoFailed';
    } else if (validStart && startReasonable) {
        firstDay = mondayOf(validStart);
        if (firstDay !== validStart) startState = 'aligned';
    } else if (hasSemYears) {
        var anchor = semNum === 1 ? (semY1 + '-09-01') : (semNum === 2 ? (semY2 + '-02-20') : (semY2 + '-07-01'));
        firstDay = mondayOf(anchor);
        startState = rawStart ? 'invalid' : 'missing';
    } else {
        firstDay = mondayOf(todayIso);
        startState = rawStart ? 'invalid' : 'missing';
    }

    var rawDateListMaxWeek = 0;
    if (info && Array.isArray(info.dateList)) {
        for (var dl = 0; dl < info.dateList.length; dl++) {
            var dlItem = info.dateList[dl];
            if (!dlItem || typeof dlItem !== 'object') continue;
            var wo = parsePositiveInt(dlItem.weekOrder);
            if (wo !== null && wo > rawDateListMaxWeek) {
                rawDateListMaxWeek = wo;
            }
        }
    }

    var totalWeeks = DEFAULT_WEEKS;
    var dateListOver30 = false;
    var raisedBySchedule = false;
    if (rawDateListMaxWeek > MAX_WEEK) {
        totalWeeks = MAX_WEEK;
        dateListOver30 = true;
    } else if (rawDateListMaxWeek > 0) {
        totalWeeks = rawDateListMaxWeek;
    }
    if (maxWeek > totalWeeks) {
        raisedBySchedule = true;
        totalWeeks = maxWeek;
    }

    // ---------- 节次时间表（朝阳校区 12 节表 + 边界覆盖校验 + 超 12 节 H3 顺推） ----------
    function copyDefaultPeriods() {
        var arr = [];
        for (var p0 = 0; p0 < SCHOOL_PERIOD_TIMES.length; p0++) {
            arr.push({
                periodIndex: SCHOOL_PERIOD_TIMES[p0].periodIndex,
                start: SCHOOL_PERIOD_TIMES[p0].start,
                end: SCHOOL_PERIOD_TIMES[p0].end
            });
        }
        return arr;
    }

    function isValidPeriodTable(list) {
        var prevEnd = -1;
        for (var i = 0; i < list.length; i++) {
            var s = minutesOf(list[i].start);
            var e = minutesOf(list[i].end);
            if (!(s >= 0 && e <= DAY_END_MINUTES && s < e)) return false;
            if (i > 0 && prevEnd > s) return false;
            prevEnd = e;
        }
        return true;
    }

    var periodTimes = copyDefaultPeriods();
    var overrideRejected = invalidTimeFormatFound;
    for (var oi = 0; oi < timeOverrides.length; oi++) {
        var ov = timeOverrides[oi];
        if (ov.startTime !== null) {
            if (ov.startSection >= 1 && ov.startSection <= periodTimes.length) {
                periodTimes[ov.startSection - 1].start = ov.startTime;
            } else {
                overrideRejected = true;
            }
        }
        if (ov.endTime !== null) {
            if (ov.endSection >= 1 && ov.endSection <= periodTimes.length) {
                periodTimes[ov.endSection - 1].end = ov.endTime;
            } else {
                overrideRejected = true;
            }
        }
    }
    if (overrideRejected || !isValidPeriodTable(periodTimes)) {
        periodTimes = copyDefaultPeriods();
        overrideRejected = true;
    }

    var extendedPeriods = [];
    var uncoveredFrom = 0;
    if (maxPeriod > periodTimes.length) {
        for (var pIdx = periodTimes.length + 1; pIdx <= maxPeriod; pIdx++) {
            var prevEndMin = minutesOf(periodTimes[periodTimes.length - 1].end);
            var nextStart = prevEndMin + EXTEND_BREAK_MINUTES;
            var nextEnd = nextStart + EXTEND_CLASS_MINUTES;
            if (nextEnd > DAY_END_MINUTES) {
                uncoveredFrom = pIdx;
                break;
            }
            periodTimes.push({
                periodIndex: pIdx,
                start: hhmmOf(nextStart),
                end: hhmmOf(nextEnd)
            });
            extendedPeriods.push(pIdx);
        }
    }

    // ---------- 统一整理提醒 ----------
    var shownTermName = shortName(termName);
    if (infoFailed) {
        warn('没能读取到学期信息，已按当前日期记为 ' + shownTermName + '，请在「学期管理」里核对');
        warn('没能读取到开学日期，第 1 周已按当前日期推算为 ' + firstDay + '，请在「学期管理」里核对');
        warn('没能读取到学期总周数，已按 ' + DEFAULT_WEEKS + ' 周导入，请在「学期管理」里核对');
    } else {
        if (!hasTermName) {
            warn('教务系统没有给出学期名称，已按当前日期记为 ' + shownTermName + '，请在「学期管理」里核对');
        }
        if (startState === 'aligned') {
            warn('教务系统给出的开学日期是 ' + validStart + '，第 1 周已回退到同一周的周一 ' + firstDay + '，请在「学期管理」里核对');
        } else if (startState === 'invalid') {
            warn('教务系统给出的开学日期异常（' + shortName(rawStart) + '），第 1 周已推算为 ' + firstDay + '，请在「学期管理」里核对');
        } else if (startState === 'missing') {
            warn('教务系统没有给出开学日期，第 1 周已按学期推算为 ' + firstDay + '，请在「学期管理」里核对');
        }
        if (dateListOver30) {
            warn('教务系统给出的学期总周数为 ' + rawDateListMaxWeek + ' 周，超过上限 ' + MAX_WEEK + ' 周，已按 ' + MAX_WEEK + ' 周导入，请在「学期管理」里核对');
        } else if (rawDateListMaxWeek === 0) {
            warn('教务系统没有给出学期总周数，已按 ' + DEFAULT_WEEKS + ' 周导入，请在「学期管理」里核对');
        }
    }

    if (raisedBySchedule) {
        var baseWeeks = rawDateListMaxWeek > 0 ? ('教务标注的 ' + rawDateListMaxWeek) : ('默认的 ' + DEFAULT_WEEKS);
        warn('课表里有第 ' + maxWeek + ' 周的课，超过' + baseWeeks + ' 周，学期总周数已按 ' + totalWeeks + ' 周导入，请在「学期管理」里核对');
    }

    if (overrideRejected) {
        warn('部分课程的上下课时间与朝阳校区节次时间冲突或格式异常，已回退为默认 12 节时间，请在「学期管理」里核对');
    }
    if (extendedPeriods.length) {
        warn('课表用到了' + sectionsText(extendedPeriods) + '，学校节次时间只到第 12 节，已按课间 ' + EXTEND_BREAK_MINUTES + ' 分钟、每节 ' + EXTEND_CLASS_MINUTES + ' 分钟补上时间，请在「学期管理」里核对');
    }
    if (uncoveredFrom) {
        warn('课表用到了第 ' + uncoveredFrom + ' 节及以后，顺推时间会越过当天 23:59，这些节次没有补上时间（课程已导入），请在「学期管理」里补上');
    }

    if (pendingCount > 0) {
        warn('有 ' + pendingCount + ' 条上课安排的时间或周次为待定（例如 ' + sampleText(pendingSamples) + '），已跳过，请待教务确定后在「编辑课程」里补上');
    }
    if (missing.name > 0) {
        warn('有 ' + missing.name + ' 条课程缺少课程名称，已跳过：如发现少课请反馈');
    }
    if (missing.day > 0) {
        warn('有 ' + missing.day + ' 条上课安排的星期无效或不在 1-7，已跳过，请对照教务核对');
    }
    if (missing.period > 0) {
        warn('有 ' + missing.period + ' 条上课安排的节次无效、起止写反或超出 1-' + MAX_PERIOD + ' 节，已跳过，请对照教务核对');
    }
    if (missing.week > 0) {
        var wkTip = badWeekSamples.length ? '（例如 ' + sampleText(badWeekSamples) + '）' : '';
        warn('有 ' + missing.week + ' 条上课安排的周次信息无效' + wkTip + '，已跳过，请对照教务核对');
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
