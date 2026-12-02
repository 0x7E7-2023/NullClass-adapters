(function () {
    // 重庆理工大学教务适配器（/api/courseSchedule/* 同源 POST 数据接口）—— 第二步：纯转换。
    //
    // 移植自 shiguang_warehouse 的 CQUT/cqut_01.js（518 行）
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 Dawn Drizzle）
    //   上游快照 30a1a15（2026-12-01），本校脚本提交 ff4ef8d（2026-08-23）。
    //
    // 移植改动：
    //   1. 改为 ES5 纯函数，不碰页面也不发网络请求，直接读取 extract.js 的白名单输出并生成空课载荷。
    //   2. 学期名将 YYYY-YYYY-N 格式化为「YYYY-YYYY学年 第N学期」（非标准串保留，空时按 now 推导并提醒）；
    //      开学日将 firstWeekDate（MM/DD）结合 yearTerm 推算年份并回退对齐到周一，缺失或非法时按学期锚点或 now 推算周一并提醒。
    //   3. 节次时间按 sessionNum 去重排序并校验从 1 起连续、HH:mm 合法、start < end、prevEnd <= curStart；
    //      失败、空或校验非法时提醒，<=12 节省略 periodTimes，>12 节基于内置 12 节表（08:00-22:00）按 H3 顺推（越 23:59 截停）。
    //   4. 事件按 sessionList 连续整数段拆段（无 sessionList 时回退 sessionStart + sessionLast），weekList 过滤 1..30（超 30 丢弃提醒），
    //      过滤教师/地点占位词为 null 并汇总提醒，同课同师同地同星期按周合并相邻/重叠节次并切分极大 ALL/ODD/EVEN 段（不同教师不合并）。
    //   5. 总周数优先取 semester.weekList 最大周（超 30 截顶），否则默认 20，若课表最晚周更晚则抬高至最多 30 并提醒；
    //      动态原文过 shortName（20 字），提醒上限 20 条并在溢出时于第 20 条准确汇总。

    var data = JSON.parse(typeof __ncInput === 'undefined' ? '{}' : __ncInput);

    var MAX_WEEK = 30;
    var DEFAULT_WEEKS = 20;
    var MAX_PERIOD = 20;
    var CLASS_MINUTES = 45;
    var BREAK_MINUTES = 5;
    var DAY_END_MINUTES = 23 * 60 + 59;
    var MAX_WARNINGS = 20;
    var MAX_WARNING_TEXT = 200;
    var NAME_LIMIT = 20;
    var TIME_PATTERN = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

    var BUILTIN_12 = [
        ['08:00', '08:45'], ['08:55', '09:40'], ['10:00', '10:45'], ['10:55', '11:40'],
        ['14:00', '14:45'], ['14:55', '15:40'], ['16:00', '16:45'], ['16:55', '17:40'],
        ['18:30', '19:15'], ['19:25', '20:10'], ['20:20', '21:05'], ['21:15', '22:00']
    ];

    var EMPTY_WORD = {
        '未知': true, '未知教师': true, '未知老师': true, '未知地点': true, '未知教室': true, '未知课程': true,
        '待定': true, '待定教师': true, '待定老师': true, '待定地点': true, '待定教室': true,
        '暂无': true, '暂无教师': true, '暂无老师': true, '暂无教室': true, '暂无地点': true,
        '未指定': true, '未定': true, '未安排': true, '无': true, '空': true,
        '无教师': true, '无老师': true, '无教室': true, '无地点': true
    };
    var PLACEHOLDER_WRAP = /^[<(\[（【]?\s*(?:未知|待定|暂无|未指定|未定|未安排|无|空)(?:上课)?(?:教师|老师|教室|地点|课程)?\s*[>)\]）】]?$/;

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

    function realOrNull(value) {
        var s = text(value);
        return isPlaceholder(s) ? null : s;
    }

    function integerOf(value) {
        if (value === null || value === undefined || text(value) === '') return null;
        var n = Number(value);
        if (!isFinite(n) || Math.floor(n) !== n) return null;
        return n;
    }

    function pad2(n) {
        return (n < 10 ? '0' : '') + n;
    }

    function clock(value) {
        var s = text(value);
        if (!s) return null;
        if (/^[0-9]{3,4}$/.test(s)) {
            if (s.length === 3) s = '0' + s;
            s = s.substring(0, 2) + ':' + s.substring(2, 4);
        }
        var m = /^([0-9]{1,2}):([0-9]{2})(?::[0-9]{2})?$/.exec(s);
        if (!m) return null;
        var h = parseInt(m[1], 10);
        var mi = parseInt(m[2], 10);
        if (h > 23 || mi > 59) return null;
        return pad2(h) + ':' + pad2(mi);
    }

    function minutesOf(hhmm) {
        return parseInt(hhmm.substring(0, 2), 10) * 60 + parseInt(hhmm.substring(3, 5), 10);
    }

    function hhmmOf(total) {
        return pad2(Math.floor(total / 60)) + ':' + pad2(total % 60);
    }

    function isoOf(date) {
        return date.getUTCFullYear() + '-' + pad2(date.getUTCMonth() + 1) + '-' + pad2(date.getUTCDate());
    }

    function validateYmd(y, mon, d) {
        if (y < 2000 || y > 2100 || mon < 1 || mon > 12 || d < 1 || d > 31) return null;
        var date = new Date(Date.UTC(y, mon - 1, d));
        if (isNaN(date.getTime())) return null;
        if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mon - 1 || date.getUTCDate() !== d) return null;
        return y + '-' + pad2(mon) + '-' + pad2(d);
    }

    function parseValidIso(value) {
        var head = text(value).split(' ')[0].split('T')[0];
        var m = /^([0-9]{4})-([0-9]{1,2})-([0-9]{1,2})$/.exec(head);
        if (!m) return null;
        return validateYmd(parseInt(m[1], 10), parseInt(m[2], 10), parseInt(m[3], 10));
    }

    function mondayOf(iso) {
        if (!iso) return null;
        var date = new Date(Date.UTC(
            parseInt(iso.substring(0, 4), 10),
            parseInt(iso.substring(5, 7), 10) - 1,
            parseInt(iso.substring(8, 10), 10)
        ));
        var offset = (date.getUTCDay() + 6) % 7;
        return isoOf(new Date(date.getTime() - offset * 86400000));
    }

    function localTodayIso() {
        var now = new Date();
        return now.getFullYear() + '-' + pad2(now.getMonth() + 1) + '-' + pad2(now.getDate());
    }

    function countKeys(dict) {
        var n = 0;
        for (var k in dict) {
            if (has(dict, k)) n++;
        }
        return n;
    }

    function addUniqueSample(list, value) {
        if (list.length < 3 && list.indexOf(value) < 0) list.push(value);
    }

    function sampleText(list) {
        var out = [];
        for (var i = 0; i < list.length && i < 3; i++) out.push(shortName(list[i]));
        return out.join('、');
    }

    function numericAsc(a, b) {
        return a - b;
    }

    function uniqueSortedInts(arr) {
        var seen = {};
        var out = [];
        for (var i = 0; i < arr.length; i++) {
            var v = integerOf(arr[i]);
            if (v !== null && v >= 1 && !has(seen, 'n' + v)) {
                seen['n' + v] = true;
                out.push(v);
            }
        }
        out.sort(numericAsc);
        return out;
    }

    function sectionsText(list) {
        var parts = [];
        var i = 0;
        while (i < list.length) {
            var j = i;
            while (j + 1 < list.length && list[j + 1] === list[j] + 1) j++;
            parts.push(list[i] === list[j] ? String(list[i]) : list[i] + ' 至 ' + list[j]);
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

    // ---------- 节次时间校验 ----------
    function parseTimeSlots(raw) {
        if (!Array.isArray(raw) || !raw.length) {
            return { slots: null, reason: 'missing' };
        }
        var byNum = {};
        var items = [];
        for (var i = 0; i < raw.length; i++) {
            var row = raw[i] || {};
            var num = integerOf(row.sessionNum);
            var start = clock(row.startTime);
            var end = clock(row.endTime);
            if (num === null || num < 1 || !start || !end) {
                return { slots: null, reason: 'invalid' };
            }
            if (!TIME_PATTERN.test(start) || !TIME_PATTERN.test(end)) {
                return { slots: null, reason: 'invalid' };
            }
            if (minutesOf(end) <= minutesOf(start)) {
                return { slots: null, reason: 'invalid' };
            }
            if (!has(byNum, 'p' + num)) {
                var slot = { periodIndex: num, start: start, end: end };
                byNum['p' + num] = slot;
                items.push(slot);
            }
        }
        if (!items.length) return { slots: null, reason: 'missing' };
        items.sort(function (a, b) { return a.periodIndex - b.periodIndex; });
        for (var j = 0; j < items.length; j++) {
            if (items[j].periodIndex !== j + 1) {
                return { slots: null, reason: 'invalid' };
            }
            if (j > 0 && minutesOf(items[j - 1].end) > minutesOf(items[j].start)) {
                return { slots: null, reason: 'invalid' };
            }
        }
        return { slots: items, reason: '' };
    }

    var semester = (data.semester && typeof data.semester === 'object') ? data.semester : {};
    var timeSlotsFailed = !!(semester.timeSlotsFailed || data.timeSlotsFailed);
    var slotResult = timeSlotsFailed
        ? { slots: null, reason: 'failed' }
        : parseTimeSlots(data.timeSlots);
    var onlinePeriods = slotResult.slots;

    // ---------- 事件解析、非连续节次拆段与周次过滤 ----------
    function extractSessionRanges(ev) {
        var rawList = ev.sessionList;
        if (Array.isArray(rawList) && rawList.length > 0) {
            var seen = {};
            var nums = [];
            for (var i = 0; i < rawList.length; i++) {
                var n = integerOf(rawList[i]);
                if (n === null || n < 1 || n > MAX_PERIOD) return null;
                if (!has(seen, 's' + n)) {
                    seen['s' + n] = true;
                    nums.push(n);
                }
            }
            if (!nums.length) return null;
            nums.sort(numericAsc);
            var ranges = [];
            var segStart = nums[0];
            var segEnd = nums[0];
            for (var j = 1; j < nums.length; j++) {
                if (nums[j] === segEnd + 1) {
                    segEnd = nums[j];
                } else {
                    ranges.push({ start: segStart, end: segEnd });
                    segStart = nums[j];
                    segEnd = nums[j];
                }
            }
            ranges.push({ start: segStart, end: segEnd });
            return ranges;
        }

        var sStart = integerOf(ev.sessionStart);
        if (sStart === null || sStart < 1) return null;
        var hasLast = ev.sessionLast !== null && ev.sessionLast !== undefined && text(ev.sessionLast) !== '';
        var sLast = hasLast ? integerOf(ev.sessionLast) : 1;
        if (sLast === null || sLast < 1) return null;
        var sEnd = sStart + sLast - 1;
        if (sEnd < sStart || sEnd > MAX_PERIOD) return null;
        return [{ start: sStart, end: sEnd }];
    }

    var rawEvents = Array.isArray(data.events) ? data.events
        : (Array.isArray(data.eventList) ? data.eventList : []);
    var missing = { name: 0, day: 0, period: 0, week: 0 };
    var over30Count = 0;
    var over30Samples = [];
    var missingTeacherCourses = {};
    var missingTeacherSamples = [];
    var missingLocationCourses = {};
    var missingLocationSamples = [];
    var courseStats = {};
    var courseOrder = [];
    var validEntries = [];
    var maxPeriod = 0;

    function recordCourseStat(cname, isValid) {
        if (!has(courseStats, 'c' + cname)) {
            courseStats['c' + cname] = { name: cname, valid: 0, skipped: 0 };
            courseOrder.push(courseStats['c' + cname]);
        }
        if (isValid) courseStats['c' + cname].valid++;
        else courseStats['c' + cname].skipped++;
    }

    for (var ei = 0; ei < rawEvents.length; ei++) {
        var ev = rawEvents[ei] || {};
        var cname = realOrNull(ev.eventName);
        if (!cname) {
            missing.name++;
            continue;
        }
        var day = integerOf(ev.weekDay);
        if (day === null || day < 1 || day > 7) {
            missing.day++;
            recordCourseStat(cname, false);
            continue;
        }
        var sessionRanges = extractSessionRanges(ev);
        if (!sessionRanges || !sessionRanges.length) {
            missing.period++;
            recordCourseStat(cname, false);
            continue;
        }

        var rawWeeks = Array.isArray(ev.weekList) ? ev.weekList : [];
        var validWeeksSeen = {};
        var validWeeks = [];
        var eventOver30 = 0;
        var hasInvalidWeek = false;
        for (var wi = 0; wi < rawWeeks.length; wi++) {
            var wk = integerOf(rawWeeks[wi]);
            if (wk === null || wk < 1) {
                hasInvalidWeek = true;
                continue;
            }
            if (wk > MAX_WEEK) {
                eventOver30++;
                continue;
            }
            if (!has(validWeeksSeen, 'w' + wk)) {
                validWeeksSeen['w' + wk] = true;
                validWeeks.push(wk);
            }
        }
        if (eventOver30 > 0) {
            over30Count += eventOver30;
            addUniqueSample(over30Samples, cname);
        }
        if (!validWeeks.length) {
            if (eventOver30 === 0 && (rawWeeks.length === 0 || hasInvalidWeek)) {
                missing.week++;
            }
            recordCourseStat(cname, false);
            continue;
        }
        validWeeks.sort(numericAsc);

        var teacher = realOrNull(ev.memberName);
        var location = realOrNull(ev.address);
        if (!teacher) {
            missingTeacherCourses['n' + cname] = true;
            addUniqueSample(missingTeacherSamples, cname);
        }
        if (!location) {
            missingLocationCourses['n' + cname] = true;
            addUniqueSample(missingLocationSamples, cname);
        }

        for (var sr = 0; sr < sessionRanges.length; sr++) {
            var seg = sessionRanges[sr];
            if (seg.end > maxPeriod) maxPeriod = seg.end;
            validEntries.push({
                name: cname,
                teacher: teacher,
                location: location,
                day: day,
                start: seg.start,
                end: seg.end,
                weeks: validWeeks
            });
        }
        recordCourseStat(cname, true);
    }

    // ---------- 同 (name, teacher, location, day) 按周合并相邻或重叠节次，再切极大周段（不同教师不合并） ----------
    var groups = {};
    var groupList = [];
    for (var vi = 0; vi < validEntries.length; vi++) {
        var entry = validEntries[vi];
        var gkey = 'g' + JSON.stringify([entry.name, entry.teacher || '', entry.location || '', entry.day]);
        var grp = groups[gkey];
        if (!grp) {
            grp = { name: entry.name, teacher: entry.teacher, location: entry.location, day: entry.day, weeksMap: {} };
            groups[gkey] = grp;
            groupList.push(grp);
        }
        for (var ew = 0; ew < entry.weeks.length; ew++) {
            var wNum = entry.weeks[ew];
            if (!grp.weeksMap[wNum]) grp.weeksMap[wNum] = [];
            grp.weeksMap[wNum].push({ start: entry.start, end: entry.end });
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
                weeks: uniqueSortedInts(segList[sl].weeks)
            });
        }
    }

    if (!slots.length) {
        throw new Error('这个学期没有解析到任何课程：请确认教务系统个人课表已排课，再重新提取');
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

    // ---------- 学期名、开学日、总周数与节次时间 ----------
    var todayIso = parseValidIso(data.now) || localTodayIso();
    var todayYear = parseInt(todayIso.substring(0, 4), 10);
    var todayMonth = parseInt(todayIso.substring(5, 7), 10);

    var rawYearTerm = text(semester.yearTerm);
    var ytMatch = /^([0-9]{4})-([0-9]{4})-([0-9]+)$/.exec(rawYearTerm);
    var startYear = ytMatch ? parseInt(ytMatch[1], 10) : null;
    var endYear = ytMatch ? parseInt(ytMatch[2], 10) : null;
    var termPart = ytMatch ? ytMatch[3] : '';

    var termName = '';
    if (ytMatch) {
        termName = ytMatch[1] + '-' + ytMatch[2] + '学年 第' + ytMatch[3] + '学期';
    } else if (rawYearTerm) {
        termName = rawYearTerm;
    } else {
        var ay = todayMonth >= 8 ? todayYear : (todayYear - 1);
        var semIdx = (todayMonth >= 2 && todayMonth <= 7) ? '2' : '1';
        termName = ay + '-' + (ay + 1) + '学年 第' + semIdx + '学期';
        warn('没能从教务读到学期名称，已按当前日期记为「' + shortName(termName) + '」，请在「学期管理」里核对');
    }

    function resolveFirstWeekIso(rawDate) {
        var s = text(rawDate);
        if (!s) return null;
        var direct = parseValidIso(s);
        if (direct) return direct;
        var md = /^([0-9]{1,2})\/([0-9]{1,2})$/.exec(s);
        if (!md) return null;
        var month = parseInt(md[1], 10);
        var day = parseInt(md[2], 10);
        var year;
        if (termPart === '1' && startYear) {
            year = startYear;
        } else if (termPart === '2' && endYear) {
            year = endYear;
        } else if (startYear && endYear) {
            year = month >= 8 ? startYear : endYear;
        } else {
            if (todayMonth >= 8 && month < 8) year = todayYear + 1;
            else if (todayMonth < 8 && month >= 8) year = todayYear - 1;
            else year = todayYear;
        }
        return validateYmd(year, month, day);
    }

    var suppliedStart = resolveFirstWeekIso(semester.firstWeekDate);
    var firstDay = suppliedStart ? mondayOf(suppliedStart) : null;
    if (firstDay) {
        if (firstDay !== suppliedStart) {
            warn('教务给出的开学日期是 ' + suppliedStart + '，第 1 周已回退到同一周的周一 ' + firstDay + '，请在「学期管理」里核对');
        }
    } else {
        if (termPart === '1' && startYear) {
            firstDay = mondayOf(startYear + '-09-01');
            warn('没能从教务读到开学日期，第 1 周已按学期默认日期所在周的周一推算为 ' + firstDay + '，请在「学期管理」里核对');
        } else if (termPart === '2' && endYear) {
            firstDay = mondayOf(endYear + '-02-20');
            warn('没能从教务读到开学日期，第 1 周已按学期默认日期所在周的周一推算为 ' + firstDay + '，请在「学期管理」里核对');
        } else {
            firstDay = mondayOf(todayIso);
            if (!firstDay) throw new Error('没能确定开学日期：教务给出的日期和当前日期都无法识别');
            warn('没能从教务读到开学日期，第 1 周已按当前日期所在周的周一推算为 ' + firstDay + '，请在「学期管理」里核对');
        }
    }

    var semWeekList = uniqueSortedInts(Array.isArray(semester.weekList) ? semester.weekList : []);
    var rawConfigWeeks = semWeekList.length > 0 ? semWeekList[semWeekList.length - 1] : null;
    var totalWeeks;
    if (rawConfigWeeks === null || rawConfigWeeks < 1) {
        totalWeeks = DEFAULT_WEEKS;
        warn('教务没有给出学期总周数，已按 ' + DEFAULT_WEEKS + ' 周导入，请在「学期管理」里核对');
    } else if (rawConfigWeeks > MAX_WEEK) {
        totalWeeks = MAX_WEEK;
        warn('教务给出的学期总周数超过 ' + MAX_WEEK + ' 周（共 ' + rawConfigWeeks + ' 周），已按 ' + MAX_WEEK + ' 周导入，请在「学期管理」里核对');
    } else {
        totalWeeks = rawConfigWeeks;
    }
    if (maxWeek > totalWeeks) {
        warn('课表里有第 ' + maxWeek + ' 周的课，超过原定的 ' + totalWeeks + ' 周，学期总周数已按 ' + maxWeek + ' 周导入，请在「学期管理」里核对');
        totalWeeks = maxWeek;
    }

    var periodTimes = onlinePeriods ? onlinePeriods.slice(0) : null;
    if (timeSlotsFailed || slotResult.reason === 'missing') {
        warn('没能从教务读到节次时间，将使用默认节次时间导入，请在「学期管理」里核对');
    } else if (slotResult.reason === 'invalid') {
        warn('教务给出的节次时间不完整或有冲突，已改用默认节次时间导入，请在「学期管理」里核对');
    }

    if (!periodTimes && maxPeriod > BUILTIN_12.length) {
        periodTimes = [];
        for (var bi = 0; bi < BUILTIN_12.length; bi++) {
            periodTimes.push({ periodIndex: bi + 1, start: BUILTIN_12[bi][0], end: BUILTIN_12[bi][1] });
        }
    }

    if (periodTimes) {
        var filled = [];
        var uncoveredFrom = 0;
        var lastPeriod = periodTimes[periodTimes.length - 1];
        for (var pIdx = periodTimes.length + 1; pIdx <= maxPeriod; pIdx++) {
            var prevEndMin = minutesOf(lastPeriod.end);
            var builtin = pIdx <= BUILTIN_12.length ? BUILTIN_12[pIdx - 1] : null;
            if (builtin && minutesOf(builtin[0]) >= prevEndMin) {
                lastPeriod = { periodIndex: pIdx, start: builtin[0], end: builtin[1] };
                periodTimes.push(lastPeriod);
                filled.push(pIdx);
            } else {
                var nextStart = prevEndMin + BREAK_MINUTES;
                var nextEnd = nextStart + CLASS_MINUTES;
                if (nextEnd > DAY_END_MINUTES) {
                    uncoveredFrom = pIdx;
                    break;
                }
                lastPeriod = { periodIndex: pIdx, start: hhmmOf(nextStart), end: hhmmOf(nextEnd) };
                periodTimes.push(lastPeriod);
                filled.push(pIdx);
            }
        }
        if (filled.length) {
            warn('课表用到了' + sectionsText(filled) + '，节次时间没有覆盖，已自动顺推补上，请在「学期管理」里核对');
        }
        if (uncoveredFrom) {
            warn('课表用到了第 ' + uncoveredFrom + ' 节及以后，顺推的时间会越过当天 23:59，这些节次没有补上时间（课程已导入），请在「学期管理」里补上');
        }
    }

    // ---------- 提醒汇总 ----------
    var failedWeeks = uniqueSortedInts(
        Array.isArray(semester.failedWeeks) ? semester.failedWeeks
            : (Array.isArray(data.failedWeeks) ? data.failedWeeks : [])
    );
    if (failedWeeks.length > 0) {
        var wkLabels = [];
        for (var fw = 0; fw < failedWeeks.length && fw < 6; fw++) wkLabels.push(String(failedWeeks[fw]));
        var wkDesc = wkLabels.join('、') + (failedWeeks.length > 6 ? ' 等共 ' + failedWeeks.length + ' 周' : '');
        warn('第 ' + wkDesc + ' 周课表读取失败或超时，这些周次的排课可能不完整，请以教务为准核对');
    }

    var skippedCount = missing.name + missing.day + missing.period + missing.week;
    if (skippedCount > 0) {
        var reasons = [];
        if (missing.name) reasons.push('缺课程名 ' + missing.name + ' 条');
        if (missing.day) reasons.push('缺星期或星期不在 1 至 7 ' + missing.day + ' 条');
        if (missing.period) reasons.push('缺节次或节次超出 1 至 ' + MAX_PERIOD + ' 节 ' + missing.period + ' 条');
        if (missing.week) reasons.push('缺周次或周次无效 ' + missing.week + ' 条');
        warn('有 ' + skippedCount + ' 条课表安排数据不全（' + reasons.join('、') + '），已跳过，如发现少课请反馈');
    }

    if (over30Count > 0) {
        warn('有 ' + over30Count + ' 个周次超过第 ' + MAX_WEEK + ' 周（例如 ' + sampleText(over30Samples) + '），超出的部分没有导入');
    }

    for (var ci = 0; ci < courseOrder.length; ci++) {
        var cs = courseOrder[ci];
        if (cs.valid === 0 && cs.skipped > 0) {
            warn('课程「' + shortName(cs.name) + '」没有可导入的上课安排（共 ' + cs.skipped + ' 条无效或超出第 ' + MAX_WEEK + ' 周），已跳过，请对照教务核对');
        }
    }

    var missingTeacherCount = countKeys(missingTeacherCourses);
    if (missingTeacherCount > 0) {
        warn('有 ' + missingTeacherCount + ' 门课没给上课教师（例如 ' + sampleText(missingTeacherSamples) + '）：已照常导入，教师暂时空着，可在「编辑课程」里补上');
    }
    var missingLocationCount = countKeys(missingLocationCourses);
    if (missingLocationCount > 0) {
        warn('有 ' + missingLocationCount + ' 门课没给上课地点（例如 ' + sampleText(missingLocationSamples) + '）：已照常导入，上课地点暂时空着，可在「编辑课程」里补上');
    }

    var termOut = {
        name: termName,
        firstDay: firstDay,
        totalWeeks: totalWeeks,
        courses: courses
    };
    if (periodTimes && periodTimes.length) {
        termOut.periodTimes = periodTimes;
    }

    return JSON.stringify({
        specVersion: 1,
        kind: 'schedule',
        ocrAssisted: false,
        warnings: warningsOut(),
        terms: [termOut]
    });
})()
