(function () {
    // 铜仁学院联奕教务系统（17232 端口）课表解析 —— 第二步：纯转换。
    //
    // 移植自 shiguang_warehouse 的 GZTRC/gztrc.js
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 Daoguan-king）
    //   上游快照 30a1a15（2026-12-01），本校脚本提交 1fe584c（2026-08-23）。
    // 输入为 extract.js 产出的 { semester: { code, ksrq, source }, items, now }；
    //   纯转换函数，不碰页面也不发网络请求。
    //
    // 移植改动：
    //   1. 保留联奕 weekCode 映射（'1'->7, '2'->1 ... '7'->6），非法 weekCode 跳过并计数提醒。
    //   2. 节次拆分支持 "1,2" / "1,2,3" / "1,2,5,6"（按连续段拆为多个区间）及 "1-2" / "3"，缺省或非法跳过并计数提醒。
    //   3. 周次解析兼容分号/逗号/顿号分隔、单双周前后缀与裸单双、整串末尾单双、共 N 周与学分/序号剥离、
    //      防 3-204 数字教室误吞以及超 30 周部分截断 / 全超跳过提醒。
    //   4. 内置本校 10 节表（08:00-20:40）；若最大节次超过 10 节，按 H3 补齐（尝试衔接内置 12 节表后按课间 5 分钟、
    //      每节 45 分钟顺推，第 14 节越过 23:59 截停并提醒）。
    //   5. 学期名由 YYYY-YYYY-S 生成；开学日取 ksrq 对齐周一并做合理性校验，缺失或异常按学期/日期推算周一并提醒；
    //      总周数默认 20 周，课表更晚抬高至最多 30 周；占位词转 null 并汇总提醒；不同教师不合并。

    var data = JSON.parse(typeof __ncInput === 'undefined' ? '{}' : __ncInput);
    var semesterInfo = data.semester || {};
    var rawItems = Array.isArray(data.items) ? data.items : [];

    var SCHOOL = '铜仁学院';
    var MAX_WEEK = 30;
    var DEFAULT_WEEKS = 20;
    var MAX_PERIOD = 20;
    var EXTEND_BREAK_MINUTES = 5;
    var EXTEND_CLASS_MINUTES = 45;
    var DAY_END_MINUTES = 23 * 60 + 59;
    var MAX_WARNINGS = 20;
    var MAX_WARNING_TEXT = 200;
    var NAME_LIMIT = 20;

    var WEEK_CODE_MAP = { '1': 7, '2': 1, '3': 2, '4': 3, '5': 4, '6': 5, '7': 6 };
    var XQ_CN = { '1': '一', '2': '二', '3': '三' };

    // 铜仁学院本校 10 节预设表（08:00-20:40）
    var SCHOOL_PERIOD_TIMES = [
        { periodIndex: 1,  start: '08:00', end: '08:45' },
        { periodIndex: 2,  start: '08:55', end: '09:40' },
        { periodIndex: 3,  start: '10:00', end: '10:45' },
        { periodIndex: 4,  start: '10:55', end: '11:40' },
        { periodIndex: 5,  start: '14:00', end: '14:45' },
        { periodIndex: 6,  start: '14:55', end: '15:40' },
        { periodIndex: 7,  start: '16:00', end: '16:45' },
        { periodIndex: 8,  start: '16:55', end: '17:40' },
        { periodIndex: 9,  start: '19:00', end: '19:45' },
        { periodIndex: 10, start: '19:55', end: '20:40' }
    ];

    // 空课内置 12 节表，仅用于 H3 顺推时尝试衔接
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
    var PLACEHOLDER_WRAP = /^[<(\[（【]?\s*(?:未知|待定|暂无|未指定|未定|无)(?:教师|老师|教室|地点|课程)?\s*[>)\]）】]?$/;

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

    function isPendingSlotValue(value) {
        var s = text(value);
        return s === '<待定>' || s === '待定';
    }

    function pad2(n) {
        return (n < 10 ? '0' : '') + n;
    }

    function isoOf(date) {
        return date.getUTCFullYear() + '-' + pad2(date.getUTCMonth() + 1) + '-' + pad2(date.getUTCDate());
    }

    function parseValidIso(value) {
        var m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(text(value));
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

    function uniqueSorted(nums) {
        var seen = {};
        var out = [];
        for (var i = 0; i < nums.length; i++) {
            var n = nums[i];
            if (!seen['n' + n]) {
                seen['n' + n] = true;
                out.push(n);
            }
        }
        out.sort(function (a, b) { return a - b; });
        return out;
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

    // ---------- 节次与周次解析 ----------
    function parseTimeSegments(rawTime) {
        var s = text(rawTime)
            .replace(/[０-９]/g, function (ch) {
                return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0);
            })
            .replace(/[～~—－–至到]/g, '-')
            .replace(/[，、；;\s]+/g, ',')
            .replace(/第/g, '')
            .replace(/节/g, '')
            .replace(/^,+|,+$/g, '');
        if (!s) return null;

        var tokens = s.split(',');
        var nums = [];
        for (var i = 0; i < tokens.length; i++) {
            var tok = tokens[i];
            if (!tok) continue;
            var singleM = /^(\d+)$/.exec(tok);
            if (singleM) {
                var n = parseInt(singleM[1], 10);
                if (!(n >= 1 && n <= MAX_PERIOD)) return null;
                nums.push(n);
                continue;
            }
            var rangeM = /^(\d+)-(\d+)$/.exec(tok);
            if (rangeM) {
                var a = parseInt(rangeM[1], 10);
                var b = parseInt(rangeM[2], 10);
                if (!(a >= 1 && b >= a && b <= MAX_PERIOD)) return null;
                for (var p = a; p <= b; p++) nums.push(p);
                continue;
            }
            return null;
        }

        nums = uniqueSorted(nums);
        if (!nums.length) return null;

        var segs = [];
        var start = nums[0];
        var end = nums[0];
        for (var j = 1; j < nums.length; j++) {
            if (nums[j] === end + 1) {
                end = nums[j];
            } else {
                segs.push({ start: start, end: end });
                start = nums[j];
                end = nums[j];
            }
        }
        segs.push({ start: start, end: end });
        return segs;
    }

    function parseWeeksText(rawWeeks) {
        var raw = text(rawWeeks);
        if (!raw) return { weeks: [], dropped: 0, allOver30: false, invalid: true, raw: '' };

        var norm = raw
            .replace(/[０-９]/g, function (ch) {
                return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0);
            })
            .replace(/[（]/g, '(').replace(/[）]/g, ')')
            .replace(/[～~—－–至到]/g, '-')
            .replace(/[，、；;]/g, ',')
            .replace(/共\s*[0-9]+\s*周?/g, ' ')
            .replace(/第\s*[0-9]+(?:\s*-\s*[0-9]+)?\s*节/g, ' ')
            .replace(/\(\s*([单双])\s*周?\s*\)/g, '($1)')
            .replace(/\(\s*[0-9]+(?:\s*-\s*[0-9]+)?\s*\)/g, ' ')
            .replace(/\([^)]*\)/g, function (seg) {
                return /^\([单双]\)$/.test(seg) ? seg : ' ';
            })
            .replace(/第/g, '')
            .replace(/\s*-\s*/g, '-');
        norm = text(norm).replace(/\s*,\s*/g, ',');

        norm = norm.replace(/(^|[,\s)])([单双])周?\s*(?=[0-9])/g, '$1($2)');
        norm = norm.replace(/([0-9])\s*周?\s*([单双])周?(?=$|[,\s(])/g, '$1($2)');
        norm = norm.replace(/\s+(\([单双]\))(?=\s*[0-9])/g, ',$1');

        var globalTag = '';
        var trailingAll = /^([0-9\s,-]+)\(([单双])\)$/.exec(norm);
        if (trailingAll) {
            globalTag = '(' + trailingAll[2] + ')';
            norm = text(trailingAll[1]);
        }

        var re = /(\([单双]\))\s*([0-9]+(?:-[0-9]+)?)\s*(周)?|([0-9]+(?:-[0-9]+)?)\s*(周)?\s*(\([单双]\))?/g;
        var weeks = [];
        var dropped = 0;
        var hasValidRange = false;
        var hasRangeSyntaxError = false;
        var m;
        while ((m = re.exec(norm)) !== null) {
            var tag = m[1] || m[6] || globalTag || '';
            var hasAnchor = !!(m[1] || m[3] || m[5] || m[6] || globalTag);
            var rangeStr = m[2] || m[4] || '';
            var parts = rangeStr.split('-');
            var start = parseInt(parts[0], 10);
            var end = parts.length > 1 ? parseInt(parts[1], 10) : start;

            // 无 [周单双] 锚点且终点超过 52（如 1-101、3-204）视为数字教室而非周次
            if (parts.length > 1 && !hasAnchor && end > 52) {
                continue;
            }
            if (!(start >= 1 && end >= start)) {
                hasRangeSyntaxError = true;
                continue;
            }
            hasValidRange = true;
            for (var w = start; w <= end; w++) {
                if (tag === '(单)' && w % 2 === 0) continue;
                if (tag === '(双)' && w % 2 !== 0) continue;
                if (w > MAX_WEEK) dropped++;
                else weeks.push(w);
            }
        }

        weeks = uniqueSorted(weeks);
        var allOver30 = hasValidRange && !weeks.length && dropped > 0;
        var invalid = !hasValidRange || (!weeks.length && !allOver30) || (hasRangeSyntaxError && !weeks.length);
        return {
            weeks: weeks,
            dropped: dropped,
            allOver30: allOver30,
            invalid: invalid,
            raw: raw
        };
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

    var entries = [];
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
        var rawCourses = Array.isArray(item.courses) ? item.courses : [];
        if (!rawCourses.length) continue;

        var wkStr = text(item.weekCode);
        var day = has(WEEK_CODE_MAP, wkStr) ? WEEK_CODE_MAP[wkStr] : null;
        if (day === null) {
            for (var dc0 = 0; dc0 < rawCourses.length; dc0++) {
                var c0 = rawCourses[dc0] || {};
                var cn0 = text(c0.courseName);
                if (cn0 && !isPlaceholder(cn0)) {
                    touchCourse(cn0);
                    skippedCountByCourse['n' + cn0]++;
                }
                missing.day++;
            }
            continue;
        }

        for (var ci = 0; ci < rawCourses.length; ci++) {
            var course = rawCourses[ci] || {};
            var cname = text(course.courseName);
            if (!cname || isPlaceholder(cname)) {
                missing.name++;
                continue;
            }
            touchCourse(cname);

            if (isPendingSlotValue(course.time) || isPendingSlotValue(course.weeks)) {
                pendingCount++;
                addUniqueSample(pendingSamples, cname);
                skippedCountByCourse['n' + cname]++;
                continue;
            }

            var timeSegs = parseTimeSegments(course.time);
            if (!timeSegs) {
                missing.period++;
                skippedCountByCourse['n' + cname]++;
                continue;
            }

            var weekRes = parseWeeksText(course.weeks);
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

            var teacher = realOrNull(course.teacherName);
            var location = realOrNull(course.classroomName);
            if (!teacher) {
                missingTeacherCourses['n' + cname] = true;
                addUniqueSample(missingTeacherSamples, cname);
            }
            if (!location) {
                missingLocationCourses['n' + cname] = true;
                addUniqueSample(missingLocationSamples, cname);
            }

            for (var ts = 0; ts < timeSegs.length; ts++) {
                var seg = timeSegs[ts];
                if (seg.end > maxPeriod) maxPeriod = seg.end;
                entries.push({
                    name: cname,
                    teacher: teacher,
                    location: location,
                    day: day,
                    start: seg.start,
                    end: seg.end,
                    weeks: weekRes.weeks
                });
            }
            validCountByCourse['n' + cname]++;
        }
    }

    var droppedCourses = [];
    for (var sc = 0; sc < seenCourseOrder.length; sc++) {
        var kname = seenCourseOrder[sc];
        if (validCountByCourse['n' + kname] === 0 && skippedCountByCourse['n' + kname] > 0) {
            droppedCourses.push({ name: kname, skipped: skippedCountByCourse['n' + kname] });
        }
    }

    // ---------- 同 (name, teacher, location, day) 按周合并相邻/重叠节次，不同教师不合并 ----------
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
        throw new Error('这个学期没有查询到有效课程：请确认已登录铜仁学院教务系统并核对当前学期后再试');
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
    var semCode = text(semesterInfo.code);
    var semMatch = /^(\d{4})-(\d{4})-(\d+)$/.exec(semCode);
    var todayIso = parseValidIso(data.now) || localTodayIso();

    var termName = '';
    var hasSemCode = false;
    var semY1 = 0;
    var semY2 = 0;
    var semNum = 0;

    if (semMatch) {
        hasSemCode = true;
        semY1 = parseInt(semMatch[1], 10);
        semY2 = parseInt(semMatch[2], 10);
        semNum = parseInt(semMatch[3], 10);
        var semLabel = has(XQ_CN, semMatch[3]) ? '第' + XQ_CN[semMatch[3]] + '学期' : '第' + semMatch[3] + '学期';
        termName = semMatch[1] + '-' + semMatch[2] + ' 学年' + semLabel;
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
        termName = semY1 + '-' + semY2 + ' 学年第' + (semNum === 1 ? '一' : '二') + '学期';
    }

    var rawKsrq = text(semesterInfo.ksrq);
    var validKsrq = parseValidIso(rawKsrq);
    var ksrqReasonable = false;
    if (validKsrq) {
        var kYear = parseInt(validKsrq.substring(0, 4), 10);
        if (!hasSemCode || (kYear >= semY1 && kYear <= semY2)) {
            ksrqReasonable = true;
        }
    }

    var firstDay = '';
    var ksrqState = 'exact'; // exact | aligned | invalid | missing
    if (validKsrq && ksrqReasonable) {
        firstDay = mondayOf(validKsrq);
        if (firstDay !== validKsrq) ksrqState = 'aligned';
    } else if (hasSemCode) {
        var anchor = semNum === 1 ? (semY1 + '-09-01') : (semNum === 2 ? (semY2 + '-02-20') : (semY2 + '-07-01'));
        firstDay = mondayOf(anchor);
        ksrqState = rawKsrq ? 'invalid' : 'missing';
    } else {
        firstDay = mondayOf(todayIso);
        ksrqState = rawKsrq ? 'invalid' : 'missing';
    }

    var totalWeeks = DEFAULT_WEEKS;
    var raisedBySchedule = false;
    if (maxWeek > totalWeeks) {
        raisedBySchedule = true;
        totalWeeks = maxWeek;
    }

    // ---------- 节次时间表（10 节本校表，超 10 节按 H3 顺推） ----------
    var periodTimes = [];
    for (var p0 = 0; p0 < SCHOOL_PERIOD_TIMES.length; p0++) {
        periodTimes.push({
            periodIndex: SCHOOL_PERIOD_TIMES[p0].periodIndex,
            start: SCHOOL_PERIOD_TIMES[p0].start,
            end: SCHOOL_PERIOD_TIMES[p0].end
        });
    }

    var extendedPeriods = [];
    var uncoveredFrom = 0;
    if (maxPeriod > periodTimes.length) {
        for (var pIdx = periodTimes.length + 1; pIdx <= maxPeriod; pIdx++) {
            var prevEnd = minutesOf(periodTimes[periodTimes.length - 1].end);
            var builtin = pIdx <= BUILTIN_12.length ? BUILTIN_12[pIdx - 1] : null;
            if (builtin && minutesOf(builtin[0]) >= prevEnd) {
                periodTimes.push({
                    periodIndex: pIdx,
                    start: builtin[0],
                    end: builtin[1]
                });
                extendedPeriods.push(pIdx);
            } else {
                var nextStart = prevEnd + EXTEND_BREAK_MINUTES;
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
    }

    // ---------- 统一整理提醒 ----------
    var shownTermName = shortName(termName);
    if (!hasSemCode) {
        warn('没能读到学年学期信息，已按当前日期记为 ' + shownTermName + '，请在「学期管理」里核对');
    } else if (semesterInfo.source === 'list') {
        warn('没能读取教务系统的当前学期，已自动选择列表中的最新学期「' + shownTermName + '」，请在「学期管理」里核对');
    }

    if (ksrqState === 'aligned') {
        warn('教务系统给出的开学日期是 ' + validKsrq + '，第 1 周已回退到同一周的周一 ' + firstDay + '，请在「学期管理」里核对');
    } else if (ksrqState === 'invalid') {
        warn('教务系统给出的开学日期异常（' + shortName(rawKsrq) + '），第 1 周已推算为 ' + firstDay + '，请在「学期管理」里核对');
    } else if (ksrqState === 'missing') {
        warn('教务系统没有给出开学日期，第 1 周已按学期推算为 ' + firstDay + '，请在「学期管理」里核对');
    }

    warn('教务系统没有给出学期总周数，已按 ' + DEFAULT_WEEKS + ' 周导入，请在「学期管理」里核对');
    if (raisedBySchedule) {
        warn('课表里有第 ' + maxWeek + ' 周的课，超过默认的 ' + DEFAULT_WEEKS + ' 周，学期总周数已按 ' + totalWeeks + ' 周导入，请在「学期管理」里核对');
    }

    if (extendedPeriods.length) {
        warn('课表用到了' + sectionsText(extendedPeriods) + '，学校节次时间只到第 10 节，已按课间 ' + EXTEND_BREAK_MINUTES + ' 分钟、每节 ' + EXTEND_CLASS_MINUTES + ' 分钟补上时间，请在「学期管理」里核对');
    }
    if (uncoveredFrom) {
        warn('课表用到了第 ' + uncoveredFrom + ' 节及以后，顺推时间会越过当天 23:59，这些节次没有补上时间（课程已导入），请在「学期管理」里补上');
    }

    if (pendingCount > 0) {
        warn('有 ' + pendingCount + ' 条上课安排的节次或周次为待定（例如 ' + sampleText(pendingSamples) + '），已跳过，请待教务确定后在「编辑课程」里补上');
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
        warn('有 ' + missing.week + ' 条上课安排的周次无效或起止写反' + wkTip + '，已跳过，请对照教务核对');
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
