(function () {
    // 南昌科技职业大学教务适配器（联奕科技教务 19995 端口同源 3 接口）—— 第二步：纯转换。
    //
    // 移植自 shiguang_warehouse 的 THDM/THDM_01.js
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 HOLLOWDREAM）
    //   上游快照 30a1a15（2026-12-01），本校脚本提交 80ba8f4（2026-08-31）。
    //
    // 移植改动：
    //   1. 改为 ES5 纯函数，不碰页面或网络，读取 extract.js 输出的 { semester, queryWeeks, over30QueryWeeks, failedWeeks, slots, now } 并输出空课载荷。
    //   2. 修复上游用 timeCode.split('_')[0] 保存节次时间导致 1_2/3_4 块级编号缺偶数节的问题：
    //      仅当单节（start === end）时间覆盖 1..N 连续、格式合法、start < end、prevEnd <= curStart 且无同节冲突时输出 periodTimes；
    //      若仅为块级编号、缺失或冲突则省略（maxPeriod > 12 按内置 12 节表 H3 顺推）并提醒。
    //   3. weekCode 按 1 转 7、2..7 转 weekCode-1 映射；完整解析 c.weeks（逗号/顿号/分号/单双前缀后缀/裸单双/整串末尾单双/共N周/超30周截断），
    //      空周次或未识别周次回落为 queryWeek。
    //   4. semester.code 转可读学期名；ksrq 截取日期部分对齐周一并校验合理性，不合理或缺失时按当前日期推算周一并提醒；
    //      总周数取 queryWeeks 最大值（缺省 20），课表最晚周更晚时抬高至最多 30 并提醒。
    //   5. 同课同师同地同星期按周合并相邻或重叠节次，再按节次段归并周次并切 ALL/ODD/EVEN；不同教师不合并；占位词转 null；
    //      动态原文进提醒经 shortName 截到 20 字，单条最多 200 字，最多 20 条并准确汇总未显示条数。
    var data = JSON.parse(typeof __ncInput === 'undefined' ? '{}' : __ncInput);
    var semester = data.semester && typeof data.semester === 'object' ? data.semester : {};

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

    // 空课内置 12 节默认表（与 DefaultPeriodTimes.kt 一致，08:00-22:00）
    var BUILTIN_12 = [
        ['08:00', '08:45'], ['08:55', '09:40'], ['10:00', '10:45'], ['10:55', '11:40'],
        ['14:00', '14:45'], ['14:55', '15:40'], ['16:00', '16:45'], ['16:55', '17:40'],
        ['18:30', '19:15'], ['19:25', '20:10'], ['20:20', '21:05'], ['21:15', '22:00']
    ];

    var EMPTY_WORD = {
        '未知': true, '未知教师': true, '未知老师': true, '未知地点': true, '未知教室': true, '未知课程': true,
        '待定': true, '待定教师': true, '待定地点': true, '待定教室': true, '待定老师': true,
        '暂无': true, '暂无教师': true, '暂无老师': true, '暂无教室': true, '暂无地点': true,
        '未指定': true, '未定': true, '无': true
    };
    var PLACEHOLDER_WRAP = /^[<(\[（【]?\s*(?:未知|待定|暂无|未指定|未定|无)(?:上课)?(?:教师|老师|教室|地点|课程)?\s*[>)\]）】]?$/;
    var XQ_CN = { '1': '一', '2': '二', '3': '三' };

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

    function parsePositiveInt(value) {
        if (typeof value === 'number') {
            return isFinite(value) && Math.floor(value) === value && value >= 1 ? value : null;
        }
        var s = text(value);
        if (!/^[0-9]+$/.test(s)) return null;
        var n = parseInt(s, 10);
        return isFinite(n) && n >= 1 ? n : null;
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

    function parseValidDatePrefix(value) {
        var m = /^([0-9]{4})-([0-9]{1,2})-([0-9]{1,2})/.exec(text(value));
        if (!m) return null;
        var y = parseInt(m[1], 10);
        var mo = parseInt(m[2], 10);
        var d = parseInt(m[3], 10);
        if (y < 2000 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
        var dt = new Date(Date.UTC(y, mo - 1, d));
        if (isNaN(dt.getTime())) return null;
        if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
        return { iso: y + '-' + pad2(mo) + '-' + pad2(d), ms: dt.getTime(), year: y };
    }

    function mondayOf(iso) {
        var parsed = parseValidDatePrefix(iso);
        if (!parsed) return null;
        var offset = (new Date(parsed.ms).getUTCDay() + 6) % 7;
        return isoOf(new Date(parsed.ms - offset * 86400000));
    }

    function localTodayIso() {
        var now = new Date();
        return now.getFullYear() + '-' + pad2(now.getMonth() + 1) + '-' + pad2(now.getDate());
    }

    function inferCodeFromIso(iso) {
        var parsed = parseValidDatePrefix(iso);
        if (!parsed) return '2026-2027-1';
        var y = parsed.year;
        var m = parseInt(parsed.iso.substring(5, 7), 10);
        var startYear = m === 1 ? y - 1 : (m <= 7 ? y - 1 : y);
        var idx = (m >= 2 && m <= 7) ? 2 : 1;
        return String(startYear) + '-' + String(startYear + 1) + '-' + String(idx);
    }

    function formatTermName(code) {
        var c = text(code);
        var m = /^([0-9]{4})-([0-9]{4})-([0-9]+)$/.exec(c);
        if (m) {
            var idx = m[3];
            var label = has(XQ_CN, idx) ? '第' + XQ_CN[idx] + '学期' : '第' + idx + '学期';
            return m[1] + '-' + m[2] + ' 学年' + label;
        }
        return c;
    }

    function isReasonableStartDate(parsed, semCode, todayParsed) {
        if (!parsed) return false;
        var m = /^([0-9]{4})-([0-9]{4})-([123])$/.exec(text(semCode));
        if (m) {
            var y1 = parseInt(m[1], 10);
            var y2 = parseInt(m[2], 10);
            var idx = m[3];
            var anchor = idx === '1'
                ? Date.UTC(y1, 8, 1)
                : (idx === '2' ? Date.UTC(y2, 1, 20) : Date.UTC(y2, 6, 1));
            var diffDays = Math.abs(parsed.ms - anchor) / 86400000;
            return diffDays <= 180;
        }
        if (todayParsed) {
            return Math.abs(parsed.ms - todayParsed.ms) / 86400000 <= 366;
        }
        return true;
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

    function uniqueSorted(weeks) {
        var seen = {};
        var out = [];
        for (var i = 0; i < weeks.length; i++) {
            var w = weeks[i];
            if (w >= 1 && !seen['w' + w]) {
                seen['w' + w] = true;
                out.push(w);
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
            parts.push(list[i] === list[j] ? String(list[i]) : list[i] + '~' + list[j]);
            i = j + 1;
        }
        return '第 ' + parts.join('、') + ' 节';
    }

    function runsOf(weeks) {
        var runs = [];
        var i = 0;
        while (i < weeks.length) {
            var step = i + 1 < weeks.length && weeks[i + 1] - weeks[i] === 2 ? 2 : 1;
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

    function parseTimeCode(rawTimeCode) {
        var s = text(rawTimeCode);
        if (!s) return null;
        var parts = s.split(/[_\-,]/);
        if (parts.length !== 2) return null;
        var sp = parsePositiveInt(parts[0]);
        var ep = parsePositiveInt(parts[1]);
        if (sp === null || ep === null || ep < sp || ep > MAX_PERIOD) return null;
        return { start: sp, end: ep };
    }

    function parseWeekCode(rawWeekCode) {
        var wc = parsePositiveInt(rawWeekCode);
        if (wc === null || wc > 7) return null;
        return wc === 1 ? 7 : wc - 1;
    }

    function readWeekDescription(description) {
        var raw = text(description);
        if (!raw) return { weeks: [], dropped: 0, bad: '' };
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

        norm = norm.replace(/(^|[,\s)])([单双])\s*周?\s*(?=[0-9])/g, '$1($2)');
        norm = norm.replace(/([0-9])\s*周?\s*([单双])\s*周?(?=$|[,\s(])/g, '$1($2)');
        norm = norm.replace(/\s+(\([单双]\))(?=\s*[0-9])/g, ',$1');

        var globalTag = '';
        var trailingAll = /^([0-9\s,-]+)周?\(([单双])\)$/.exec(norm);
        if (trailingAll) {
            globalTag = '(' + trailingAll[2] + ')';
            norm = text(trailingAll[1]);
        }

        var re = /(\([单双]\))\s*([0-9]+(?:-[0-9]+)?)\s*周?|([0-9]+(?:-[0-9]+)?)\s*周?\s*(\([单双]\))?/g;
        var weeks = [];
        var dropped = 0;
        var m;
        while ((m = re.exec(norm)) !== null) {
            var tag = m[1] || m[4] || globalTag || '';
            var rangeStr = m[2] || m[3] || '';
            var parts = rangeStr.split('-');
            var start = parseInt(parts[0], 10);
            var end = parts.length > 1 ? parseInt(parts[1], 10) : start;
            if (start >= 1 && end >= start) {
                for (var w = start; w <= end; w++) {
                    if (tag === '(单)' && w % 2 === 0) continue;
                    if (tag === '(双)' && w % 2 !== 0) continue;
                    if (w > MAX_WEEK) dropped++;
                    else weeks.push(w);
                }
            }
        }
        var leftover = norm.replace(re, ' ').replace(/[,\/\s周]+/g, '');
        return {
            weeks: uniqueSorted(weeks),
            dropped: dropped,
            bad: leftover.length > 0 ? raw : ''
        };
    }

    function collectPeriodTable(slots) {
        var byIndex = {};
        var hasBlock = false;
        var invalidTime = false;
        var conflict = false;
        for (var i = 0; i < slots.length; i++) {
            var slot = slots[i] || {};
            var tc = parseTimeCode(slot.timeCode);
            if (!tc) continue;
            var rawS = text(slot.startTime);
            var rawE = text(slot.endTime);
            if (tc.start !== tc.end) {
                if (rawS || rawE) hasBlock = true;
                continue;
            }
            if (!rawS && !rawE) continue;
            var sc = clock(rawS);
            var ec = clock(rawE);
            if (!sc || !ec || !TIME_PATTERN.test(sc) || !TIME_PATTERN.test(ec) || minutesOf(ec) <= minutesOf(sc)) {
                invalidTime = true;
                continue;
            }
            var key = 'p' + tc.start;
            if (has(byIndex, key)) {
                if (byIndex[key].start !== sc || byIndex[key].end !== ec) {
                    conflict = true;
                }
            } else {
                byIndex[key] = { periodIndex: tc.start, start: sc, end: ec };
            }
        }

        var items = [];
        for (var k in byIndex) {
            if (has(byIndex, k)) items.push(byIndex[k]);
        }
        if (!items.length) {
            return { slots: null, reason: hasBlock ? 'block' : 'missing' };
        }
        if (invalidTime || conflict) {
            return { slots: null, reason: 'invalid' };
        }
        items.sort(function (a, b) { return a.periodIndex - b.periodIndex; });
        for (var j = 0; j < items.length; j++) {
            if (items[j].periodIndex !== j + 1) return { slots: null, reason: 'invalid' };
            if (j > 0 && minutesOf(items[j - 1].end) > minutesOf(items[j].start)) {
                return { slots: null, reason: 'invalid' };
            }
        }
        return { slots: items, reason: '' };
    }

    var rawSlots = Array.isArray(data.slots) ? data.slots : [];
    var periodResult = collectPeriodTable(rawSlots);
    var onlinePeriods = periodResult.slots;

    var seenRecords = {};
    var missing = { name: 0, day: 0, period: 0, week: 0 };
    var droppedWeeks = 0;
    var badWeekFallback = [];
    var badWeekPartial = [];
    var entries = [];
    var maxPeriod = 0;

    function pushUniqueText(list, raw) {
        var s = text(raw);
        if (!s) return;
        for (var i = 0; i < list.length; i++) {
            if (list[i] === s) return;
        }
        list.push(s);
    }

    for (var si = 0; si < rawSlots.length; si++) {
        var slot = rawSlots[si] || {};
        var slotCourses = Array.isArray(slot.courses) ? slot.courses : [];
        var periodRange = parseTimeCode(slot.timeCode);
        var day = parseWeekCode(slot.weekCode);
        var qw = parsePositiveInt(slot.queryWeek);

        for (var ci = 0; ci < slotCourses.length; ci++) {
            var c = slotCourses[ci] || {};
            var cname = realOrNull(c.courseName);
            var rawTeacher = text(c.teacherName);
            var rawClassroom = text(c.classroomName);
            var rawWeeks = text(c.weeks);

            var dedupKey = JSON.stringify([
                slot.queryWeek === undefined || slot.queryWeek === null ? '' : String(slot.queryWeek),
                text(slot.timeCode),
                slot.weekCode === undefined || slot.weekCode === null ? '' : String(slot.weekCode),
                text(c.courseName),
                rawTeacher,
                rawClassroom,
                rawWeeks
            ]);
            if (has(seenRecords, dedupKey)) continue;
            seenRecords[dedupKey] = true;

            if (!cname) {
                missing.name++;
                continue;
            }
            if (day === null) {
                missing.day++;
                continue;
            }
            if (!periodRange) {
                missing.period++;
                continue;
            }

            var weeks = [];
            if (!rawWeeks) {
                if (qw !== null) {
                    if (qw > MAX_WEEK) {
                        droppedWeeks++;
                        missing.week++;
                        continue;
                    }
                    weeks = [qw];
                } else {
                    missing.week++;
                    continue;
                }
            } else {
                var desc = readWeekDescription(rawWeeks);
                droppedWeeks += desc.dropped;
                weeks = desc.weeks;
                if (desc.bad) {
                    if (!weeks.length && qw !== null && qw <= MAX_WEEK) {
                        weeks = [qw];
                        pushUniqueText(badWeekFallback, desc.bad);
                    } else if (weeks.length > 0) {
                        pushUniqueText(badWeekPartial, desc.bad);
                    }
                }
                if (!weeks.length) {
                    missing.week++;
                    continue;
                }
            }

            if (periodRange.end > maxPeriod) maxPeriod = periodRange.end;
            entries.push({
                name: cname,
                teacher: realOrNull(rawTeacher),
                location: realOrNull(rawClassroom),
                day: day,
                start: periodRange.start,
                end: periodRange.end,
                weeks: weeks
            });
        }
    }

    // ---- 同 (name, teacher, location, day) 按周合并相邻/重叠节次，再按节次段归并周次 ----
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

    var mergedSlots = [];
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
            mergedSlots.push({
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

    if (!mergedSlots.length) {
        throw new Error('这个学期没有解析到任何课程：请确认教务系统个人课表已排课，再重新提取');
    }

    function cmpText(a, b) {
        return a < b ? -1 : (a > b ? 1 : 0);
    }

    mergedSlots.sort(function (a, b) {
        return (a.day - b.day) || (a.start - b.start) || cmpText(a.name, b.name) ||
            (a.end - b.end) || cmpText(a.location || '', b.location || '') ||
            cmpText(a.teacher || '', b.teacher || '');
    });

    var courses = [];
    var courseByKey = {};
    var maxWeek = 0;
    var missingTeacherNames = {};
    var missingLocationNames = {};
    var sampleNames = [];

    for (var s2 = 0; s2 < mergedSlots.length; s2++) {
        var item = mergedSlots[s2];
        var ckey = 'c' + JSON.stringify([item.name, item.teacher || '']);
        var course = courseByKey[ckey];
        if (!course) {
            course = { name: item.name, teacher: item.teacher, note: null, blocks: [] };
            courseByKey[ckey] = course;
            courses.push(course);
        }
        var runs = runsOf(item.weeks);
        for (var rr = 0; rr < runs.length; rr++) {
            if (runs[rr].end > maxWeek) maxWeek = runs[rr].end;
            course.blocks.push({
                dayOfWeek: item.day,
                startPeriod: item.start,
                endPeriod: item.end,
                startWeek: runs[rr].start,
                endWeek: runs[rr].end,
                weekType: runs[rr].weekType,
                location: item.location
            });
        }
        if (!item.teacher) missingTeacherNames['n' + item.name] = true;
        if (!item.location) missingLocationNames['n' + item.name] = true;
        if ((!item.teacher || !item.location) && sampleNames.length < 3 && sampleNames.indexOf(item.name) < 0) {
            sampleNames.push(item.name);
        }
    }

    // ---- 学期名、开学日、总周数与节次时间 ----
    var nowParsed = parseValidDatePrefix(data.now) || parseValidDatePrefix(localTodayIso());
    var semCode = text(semester.code);
    var semInferred = semester.source === 'inferred' || !semCode;
    if (!semCode) semCode = inferCodeFromIso(nowParsed.iso);
    var termTitle = formatTermName(semCode);
    if (semInferred) {
        warn('没能从教务读到当前学期，已按当前日期推算为 ' + shortName(termTitle) + '，请在「学期管理」里核对');
    }

    var rawKsrq = text(semester.ksrq);
    var ksrqParsed = rawKsrq ? parseValidDatePrefix(rawKsrq) : null;
    var firstDay = null;
    if (ksrqParsed && isReasonableStartDate(ksrqParsed, semCode, nowParsed)) {
        firstDay = mondayOf(ksrqParsed.iso);
        if (firstDay !== ksrqParsed.iso) {
            warn('教务给出的开学日期是 ' + ksrqParsed.iso + '，第 1 周已回退到同一周的周一 ' + firstDay + '，请在「学期管理」里核对');
        }
    } else {
        firstDay = mondayOf(nowParsed.iso);
        if (!firstDay) throw new Error('没能确定开学日期：教务给出的日期和当前日期都无法识别');
        if (rawKsrq) {
            warn('教务给出的开学日期「' + shortName(rawKsrq) + '」无法识别或与当前学期不符，第 1 周已按当前日期所在周的周一推算为 ' + firstDay + '，请在「学期管理」里核对');
        } else {
            warn('没能从教务读到开学日期，第 1 周已按当前日期所在周的周一推算为 ' + firstDay + '，请在「学期管理」里核对');
        }
    }

    var rawQueryWeeks = Array.isArray(data.queryWeeks) ? data.queryWeeks : [];
    var maxQueryWeek = 0;
    for (var qwi = 0; qwi < rawQueryWeeks.length; qwi++) {
        var qwn = parsePositiveInt(rawQueryWeeks[qwi]);
        if (qwn !== null && qwn <= MAX_WEEK && qwn > maxQueryWeek) {
            maxQueryWeek = qwn;
        }
    }
    var usedDefaultWeeks = maxQueryWeek < 1;
    var totalWeeks = usedDefaultWeeks ? DEFAULT_WEEKS : maxQueryWeek;
    if (usedDefaultWeeks) {
        warn('教务没有给出学期总周数，已按 20 周导入，请在「学期管理」里核对');
    }
    if (data.over30QueryWeeks) {
        warn('教务给出的教学周次里有超过第 30 周的周次，超出的部分没有导入，请在「学期管理」里核对');
    }
    if (maxWeek > totalWeeks) {
        warn('课表里有第 ' + maxWeek + ' 周的课，超过原定的 ' + totalWeeks + ' 周，学期总周数已按 ' + maxWeek + ' 周导入，请在「学期管理」里核对');
        totalWeeks = maxWeek;
    }

    var periodTimes = onlinePeriods ? onlinePeriods.slice(0) : null;
    if (periodResult.reason === 'block') {
        warn('教务给出的节次时间是按多节合并标注的，无法直接拆出每节时间，已改用默认节次时间导入，请在「学期管理」里核对');
    } else if (periodResult.reason === 'missing') {
        warn('没能从教务读到节次时间，将使用默认节次时间导入，请在「学期管理」里核对');
    } else if (periodResult.reason === 'invalid') {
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

    // ---- 提醒汇总 ----
    var failedWeeks = Array.isArray(data.failedWeeks) ? data.failedWeeks : [];
    if (failedWeeks.length > 0) {
        var fwLabels = [];
        for (var fw = 0; fw < failedWeeks.length && fw < 6; fw++) fwLabels.push(String(failedWeeks[fw]));
        var fwDesc = fwLabels.join('、') + (failedWeeks.length > 6 ? ' 等共 ' + failedWeeks.length + ' 周' : '');
        warn('第 ' + fwDesc + ' 周课表读取失败或超时，这些周次的排课可能不完整，请以教务为准核对');
    }
    for (var bw = 0; bw < badWeekFallback.length; bw++) {
        warn('课程周次「' + shortName(badWeekFallback[bw]) + '」没能完全认出，已按当前查询周次兜底，请在「编辑课程」里核对');
    }
    for (var bp = 0; bp < badWeekPartial.length; bp++) {
        warn('课程周次「' + shortName(badWeekPartial[bp]) + '」只认出部分周次，请在「编辑课程」里核对');
    }

    var skippedCount = missing.name + missing.day + missing.period + missing.week;
    if (skippedCount > 0) {
        var reasons = [];
        if (missing.name) reasons.push('缺课程名 ' + missing.name + ' 条');
        if (missing.day) reasons.push('缺星期或星期不在 1~7 ' + missing.day + ' 条');
        if (missing.period) reasons.push('缺节次或节次超出 1~' + MAX_PERIOD + ' 节 ' + missing.period + ' 条');
        if (missing.week) reasons.push('缺周次或周次全超出 1~' + MAX_WEEK + ' 周 ' + missing.week + ' 条');
        warn('有 ' + skippedCount + ' 条课表安排数据不全（' + reasons.join('、') + '），已跳过，如发现少课请反馈');
    }

    var missingTeacher = countKeys(missingTeacherNames);
    var missingLocation = countKeys(missingLocationNames);
    if (missingTeacher > 0 || missingLocation > 0) {
        var fieldParts = [];
        if (missingTeacher > 0) fieldParts.push(missingTeacher + ' 门课没给上课教师');
        if (missingLocation > 0) fieldParts.push(missingLocation + ' 门课没给上课地点');
        var shown = [];
        for (var sn = 0; sn < sampleNames.length; sn++) shown.push(shortName(sampleNames[sn]));
        warn('有 ' + fieldParts.join('、') + '（例如 ' + shown.join('、') + '）：已照常导入，空着的项可在「编辑课程」里补上');
    }
    if (droppedWeeks > 0) {
        warn('有 ' + droppedWeeks + ' 个周次超过第 30 周，超出的部分没有导入');
    }

    var warningsOut = allWarnings;
    if (allWarnings.length > MAX_WARNINGS) {
        var hidden = allWarnings.length - (MAX_WARNINGS - 1);
        warningsOut = allWarnings.slice(0, MAX_WARNINGS - 1);
        warningsOut.push('另有 ' + hidden + ' 条核对提示没有显示，请以教务为准核对');
    }

    var termOut = {
        name: termTitle,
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
        warnings: warningsOut,
        terms: [termOut]
    });
})()
