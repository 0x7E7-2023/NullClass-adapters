(function () {
    // 福建信息职业技术学院教务适配器（福信智慧教务 jw-api.fjpit.com/api）—— 第二步：纯转换。
    //
    // 移植自 shiguang_warehouse 的 FJPIT/fjpit_01.js（444 行）
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 Panda君）
    //   上游快照 30a1a15（2026-12-01），本校脚本提交 cc23003（2026-11-20）。
    //
    // 移植改动：
    //   1. 改为 ES5 纯函数，不碰页面也不发网络请求，直接消费 extract.js 的白名单输出并生成空课载荷。
    //   2. 节次时间校验与重编号：按 jcdm 排序，过滤 /中午|午休|午间|晚休|休息/（全滤光则保留全量）并重编号
    //      nodeMap[rawJcdm] = 1..M，逐条校验 00:00-23:59、start < end、prevEnd <= curStart、同节无冲突与从 1 起步；
    //      若 scheduleTimeFailed 或为空或校验失败，禁用 nodeMap 折算按原节次号导入并提醒（<=12 省略，>12 基于内置 12 节 H3 顺推）；
    //      校验通过但课表最大节次超过 M 时，先接内置 12 节再按 H3（课间 5 分钟、每节 45 分钟）顺推至越 23:59 截停。
    //   3. 课表记录与聚合：校验课程名、星期 1 至 7、正整数节次（<=20）、正整数周次，第 30 周以上丢弃并提醒；
    //      按原因计数跳过不静默丢课，整门课全被跳过时单条提醒；教师与教室过滤占位词转 null 并汇总提醒；
    //      不同教师不合并，同课同师同教室同星期同周次合并相邻或重叠节次并切分 ALL/ODD/EVEN 极大周段。
    //   4. 学期名优先 semester.label，次选 semester.value，再按 now 推算并提醒；开学日对齐周一（缺失按 now 推算并提醒）；
    //      总周数超 30 截断并提醒，若最晚课表周更晚则抬高至最多 30 并提醒；动态原文过 shortName（20 字），提醒上限 20 条溢出汇总。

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
    var BREAK_RE = /中午|午休|午间|晚休|休息/;
    var XQ_CN = { '1': '一', '2': '二', '3': '三' };

    var BUILTIN_12 = [
        ['08:00', '08:45'], ['08:55', '09:40'], ['10:00', '10:45'], ['10:55', '11:40'],
        ['14:00', '14:45'], ['14:55', '15:40'], ['16:00', '16:45'], ['16:55', '17:40'],
        ['18:30', '19:15'], ['19:25', '20:10'], ['20:20', '21:05'], ['21:15', '22:00']
    ];

    var EMPTY_WORD = {
        '未知': true, '未知教师': true, '未知老师': true, '未知地点': true, '未知教室': true, '未知课程': true,
        '待定': true, '待定教师': true, '待定老师': true, '待定地点': true, '待定教室': true,
        '暂无': true, '暂无教师': true, '暂无老师': true, '暂无教室': true, '暂无地点': true,
        '未指定': true, '未定': true, '无': true
    };
    var PLACEHOLDER_WRAP = /^[<(\[（【]?\s*(?:未知|待定|暂无|未指定|未定|无)(?:上课)?(?:教师|老师|教室|地点|课程)?\s*[>)\]）】]?$/;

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

    function parseValidIso(value) {
        var head = text(value).split(' ')[0].split('T')[0];
        var m = /^([0-9]{4})-([0-9]{1,2})-([0-9]{1,2})$/.exec(head);
        if (!m) return null;
        var y = parseInt(m[1], 10);
        var mon = parseInt(m[2], 10);
        var d = parseInt(m[3], 10);
        if (y < 2000 || y > 2100 || mon < 1 || mon > 12 || d < 1 || d > 31) return null;
        var date = new Date(Date.UTC(y, mon - 1, d));
        if (isNaN(date.getTime())) return null;
        if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mon - 1 || date.getUTCDate() !== d) return null;
        return y + '-' + pad2(mon) + '-' + pad2(d);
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
        out.sort(function (a, b) { return a - b; });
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

    // ---------- 节次时间解析、休息行剔除、重编号与校验 ----------
    function parseTimeSlots(raw) {
        if (!raw || typeof raw !== 'object') return { slots: null, nodeMap: null, reason: 'missing' };
        var arr = [];
        if (Array.isArray(raw)) {
            arr = raw;
        } else {
            var keys = Object.keys(raw);
            for (var k = 0; k < keys.length; k++) arr.push(raw[keys[k]]);
        }
        if (!arr.length) return { slots: null, nodeMap: null, reason: 'missing' };

        var all = [];
        for (var i = 0; i < arr.length; i++) {
            var item = arr[i] || {};
            var rawNode = integerOf(item.jcdm);
            var jcmc = text(item.jcmc);
            var start = clock(item.jcskkssj);
            var end = clock(item.jcskjssj);
            if (rawNode === 0 && (BREAK_RE.test(jcmc) || !jcmc)) {
                continue;
            }
            all.push({
                rawNode: rawNode,
                name: jcmc,
                start: start,
                end: end
            });
        }
        if (!all.length) return { slots: null, nodeMap: null, reason: 'missing' };

        // 先过滤休息行（若全被滤光则保留全量避免误伤），再按 jcdm 数值排序
        var kept = [];
        for (var ki = 0; ki < all.length; ki++) {
            if (!BREAK_RE.test(all[ki].name)) kept.push(all[ki]);
        }
        if (!kept.length) kept = all.slice(0);

        for (var vi = 0; vi < kept.length; vi++) {
            var cur = kept[vi];
            if (cur.rawNode === null || cur.rawNode < 1 || !cur.start || !cur.end) {
                return { slots: null, nodeMap: null, reason: 'invalid' };
            }
            if (!TIME_PATTERN.test(cur.start) || !TIME_PATTERN.test(cur.end)) {
                return { slots: null, nodeMap: null, reason: 'invalid' };
            }
            if (minutesOf(cur.end) <= minutesOf(cur.start)) {
                return { slots: null, nodeMap: null, reason: 'invalid' };
            }
        }

        kept.sort(function (a, b) { return a.rawNode - b.rawNode; });
        if (kept[0].rawNode !== 1) {
            return { slots: null, nodeMap: null, reason: 'invalid' };
        }
        for (var j = 0; j < kept.length; j++) {
            if (j > 0) {
                if (kept[j].rawNode === kept[j - 1].rawNode) {
                    return { slots: null, nodeMap: null, reason: 'invalid' };
                }
                if (minutesOf(kept[j - 1].end) > minutesOf(kept[j].start)) {
                    return { slots: null, nodeMap: null, reason: 'invalid' };
                }
            }
        }

        var nodeMap = {};
        var slots = [];
        for (var s = 0; s < kept.length; s++) {
            var periodIdx = s + 1;
            nodeMap[String(kept[s].rawNode)] = periodIdx;
            slots.push({
                periodIndex: periodIdx,
                start: kept[s].start,
                end: kept[s].end
            });
        }
        return { slots: slots, nodeMap: nodeMap, reason: '' };
    }

    var scheduleTimeFailed = !!data.scheduleTimeFailed;
    var slotResult = scheduleTimeFailed
        ? { slots: null, nodeMap: null, reason: 'failed' }
        : parseTimeSlots(data.timeSlots);
    var onlinePeriods = slotResult.slots;
    var nodeMap = slotResult.nodeMap;

    // ---------- 课程条目解析与校验 ----------
    var rawEntries = Array.isArray(data.entries) ? data.entries : [];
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

    for (var ei = 0; ei < rawEntries.length; ei++) {
        var rec = rawEntries[ei] || {};
        var cname = realOrNull(rec.course);
        if (!cname) {
            missing.name++;
            continue;
        }
        var day = integerOf(rec.day);
        if (day === null || day < 1 || day > 7) {
            missing.day++;
            recordCourseStat(cname, false);
            continue;
        }
        var rawStart = integerOf(rec.startNode);
        var rawEnd = integerOf(rec.endNode);
        if (rawStart === null || rawEnd === null || rawStart < 1 || rawEnd < rawStart) {
            missing.period++;
            recordCourseStat(cname, false);
            continue;
        }
        var startPeriod = (nodeMap && has(nodeMap, String(rawStart))) ? nodeMap[String(rawStart)] : rawStart;
        var endPeriod = (nodeMap && has(nodeMap, String(rawEnd))) ? nodeMap[String(rawEnd)] : rawEnd;
        if (startPeriod < 1 || endPeriod < startPeriod || endPeriod > MAX_PERIOD) {
            missing.period++;
            recordCourseStat(cname, false);
            continue;
        }
        var week = integerOf(rec.week);
        if (week === null || week < 1) {
            missing.week++;
            recordCourseStat(cname, false);
            continue;
        }
        if (week > MAX_WEEK) {
            over30Count++;
            addUniqueSample(over30Samples, cname);
            recordCourseStat(cname, false);
            continue;
        }

        var teacher = realOrNull(rec.teacherName);
        var location = realOrNull(rec.spaceName);
        if (!teacher) {
            missingTeacherCourses['n' + cname] = true;
            addUniqueSample(missingTeacherSamples, cname);
        }
        if (!location) {
            missingLocationCourses['n' + cname] = true;
            addUniqueSample(missingLocationSamples, cname);
        }

        if (endPeriod > maxPeriod) maxPeriod = endPeriod;
        validEntries.push({
            name: cname,
            teacher: teacher,
            location: location,
            day: day,
            start: startPeriod,
            end: endPeriod,
            week: week
        });
        recordCourseStat(cname, true);
    }

    // ---------- 同 (name, teacher, location, day) 按周合并相邻或重叠节次，再切极大周段 ----------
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
        if (!grp.weeksMap[entry.week]) grp.weeksMap[entry.week] = [];
        grp.weeksMap[entry.week].push({ start: entry.start, end: entry.end });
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
    var semesterObj = (data.semester && typeof data.semester === 'object') ? data.semester : {};
    var configObj = (data.config && typeof data.config === 'object') ? data.config : {};
    var todayIso = parseValidIso(data.now !== undefined ? data.now : data.today) || localTodayIso();

    function deriveTermFromValue(val) {
        var m = /^([0-9]{4}-[0-9]{4})-([0-9]+)$/.exec(val);
        if (m) {
            var idx = m[2];
            var suffix = has(XQ_CN, idx) ? '第' + XQ_CN[idx] + '学期' : '第' + idx + '学期';
            return m[1] + ' 学年' + suffix;
        }
        if (/^[0-9]{4}-[0-9]{4}$/.test(val)) return val + ' 学年';
        return val;
    }

    var semLabel = text(semesterObj.label);
    var semValue = text(semesterObj.value);
    var termName = '';
    var inferredTermFromNow = false;
    if (semLabel) {
        termName = semLabel;
    } else if (semValue) {
        termName = deriveTermFromValue(semValue);
    } else {
        inferredTermFromNow = true;
        var curYear = parseInt(todayIso.substring(0, 4), 10);
        var curMonth = parseInt(todayIso.substring(5, 7), 10) - 1;
        var ay = curMonth === 0 ? curYear - 1 : curYear;
        var semIdx = (curMonth >= 1 && curMonth <= 6) ? '二' : '一';
        termName = ay + '-' + (ay + 1) + ' 学年第' + semIdx + '学期';
    }
    if (inferredTermFromNow) {
        warn('没能从教务读到学期名称，已按当前日期记为「' + shortName(termName) + '」，请在「学期管理」里核对');
    }

    var suppliedStart = parseValidIso(configObj.startDate);
    var firstDay = suppliedStart ? mondayOf(suppliedStart) : null;
    if (firstDay) {
        if (firstDay !== suppliedStart) {
            warn('教务给出的开学日期是 ' + suppliedStart + '，第 1 周已回退到同一周的周一 ' + firstDay + '，请在「学期管理」里核对');
        }
    } else {
        firstDay = mondayOf(todayIso);
        if (!firstDay) throw new Error('没能确定开学日期：教务给出的日期和本机日期都无法识别');
        warn('没能从教务读到开学日期，第 1 周已按本机日期所在周的周一推算为 ' + firstDay + '，请在「学期管理」里核对');
    }

    var rawConfigWeeks = integerOf(data.rawTotalWeeks !== undefined ? data.rawTotalWeeks : configObj.totalWeeks);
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
    if (scheduleTimeFailed || slotResult.reason === 'missing') {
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
    var failedWeeks = uniqueSortedInts(Array.isArray(data.failedWeeks) ? data.failedWeeks : []);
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
        if (missing.period) reasons.push('缺节次、起止写反或超出 1 至 ' + MAX_PERIOD + ' 节 ' + missing.period + ' 条');
        if (missing.week) reasons.push('缺周次或周次无效 ' + missing.week + ' 条');
        warn('有 ' + skippedCount + ' 条课表安排数据不全（' + reasons.join('、') + '），已跳过，如发现少课请反馈');
    }

    if (over30Count > 0) {
        warn('有 ' + over30Count + ' 条上课安排超过第 ' + MAX_WEEK + ' 周（例如 ' + sampleText(over30Samples) + '），超出的部分没有导入');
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
