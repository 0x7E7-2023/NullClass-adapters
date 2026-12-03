(function () {
    // 重庆工程学院教务系统课表解析 —— 第二步：纯转换。
    //
    // 移植自 shiguang_warehouse 的 CQIE/cqie_01.js（430 行）
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 haha12358）
    //   上游快照 30a1a15（2026-12-01），本校脚本提交 e78acad（2026-08-30）。
    // 输入为 extract.js 产出的 { semester, maxWeek, timeSlotsFailed, timeSlots, items, now }；
    //   纯转换函数，不碰页面、不碰本地存储也不发网络请求。
    //
    // 移植改动：
    //   1. 改为 ES5 纯函数；周次优先解析 teachingWeekFormat（支持区间、逗号/顿号、全角数字、
    //      单双周前后缀、裸单双、整串末尾全局单双、共 N 周与学分/序号剥离、防 3-204 数字教室误吞），
    //      无有效说明时回落 teachingWeek 二进制串（0 基：下标 index 对应第 index + 1 周）；
    //      超 30 周部分截断并提醒，全超或无效单条跳过并提醒。
    //   2. periodFormat 支持 "1-2"、"3"、逆序 "4-3" 与非连续 "1,2,5,6" 拆段；weekDay 校验 1..7。
    //   3. 教师按 [;,，；] 拆分，逐项去 [...] 标签与末尾 -工号，过滤占位词并保序去重以「、」拼接，
    //      全空置 null 并汇总提醒；不同教师绝不合并。地点先洗 position 再回落 roomName，全空置 null。
    //   4. timeSlots 先过滤非正整数休息行再校验连续 1..N、HH:mm、start < end、prevEnd <= curStart
    //      （任一正整数行非法或冲突整表回退）；缺失或整表回退且 maxPeriod <= 12 时省略 periodTimes 并提醒，
    //      maxPeriod > N（或省略时 > 12）按内置 12 节与 H3 顺推至 23:59 截停并提醒。
    //   5. 开学日校验 beginDate 后回退对齐周一，缺失/非法按学期锚点或 now 推算周一并提醒；
    //      总周数优先取 maxWeek（超 30 截 30 提醒），否则基准 20 周并在课表最晚周更晚时抬高至最多 30 周。

    var data = JSON.parse(typeof __ncInput === 'undefined' ? '{}' : __ncInput);
    var semester = (data && data.semester && typeof data.semester === 'object' && !Array.isArray(data.semester)) ? data.semester : {};
    var rawItems = Array.isArray(data && data.items) ? data.items : [];
    var rawTimeSlots = Array.isArray(data && data.timeSlots) ? data.timeSlots : [];

    var MAX_WEEK = 30;
    var DEFAULT_WEEKS = 20;
    var MAX_PERIOD = 20;
    var EXTEND_BREAK_MINUTES = 5;
    var EXTEND_CLASS_MINUTES = 45;
    var DAY_END_MINUTES = 23 * 60 + 59;
    var MAX_WARNINGS = 20;
    var MAX_WARNING_TEXT = 200;
    var NAME_LIMIT = 20;

    // 空课内置 12 节时间表，缺失且超 12 节或 H3 顺推衔接时使用
    var BUILTIN_12 = [
        ['08:00', '08:45'], ['08:55', '09:40'], ['10:00', '10:45'], ['10:55', '11:40'],
        ['14:00', '14:45'], ['14:55', '15:40'], ['16:00', '16:45'], ['16:55', '17:40'],
        ['18:30', '19:15'], ['19:25', '20:10'], ['20:20', '21:05'], ['21:15', '22:00']
    ];

    var CN_NUM_MAP = {
        '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8,
        '春': 2, '夏': 3, '秋': 1, '冬': 1
    };

    var EMPTY_WORD = {
        '未知': true, '未知教师': true, '未知老师': true, '未知地点': true, '未知教室': true, '未知课程': true,
        '待定': true, '待定教师': true, '待定老师': true, '待定地点': true, '待定教室': true, '待定课程': true,
        '暂无': true, '暂无教师': true, '暂无老师': true, '暂无教室': true, '暂无地点': true, '暂无课程': true,
        '未指定': true, '未指定教师': true, '未指定地点': true, '未指定教室': true,
        '未安排': true, '未定': true, '无': true, '无教师': true, '无老师': true, '无地点': true, '无教室': true,
        '空': true, 'none': true, 'nil': true, '--': true
    };
    var PLACEHOLDER_WRAP = /^[<(\[（【]?\s*(?:未知|待定|暂无|未指定|未安排|未定|无|空)(?:上课)?(?:教师|老师|教室|地点|课程)?\s*[>)\]）】]?$/;

    function has(dict, key) {
        return Object.prototype.hasOwnProperty.call(dict, key);
    }

    function text(value) {
        if (value === null || value === undefined) return '';
        return String(value).replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/[\u00a0\u3000\s]+/g, ' ').replace(/^\s+|\s+$/g, '');
    }

    function toHalfDigits(value) {
        return String(value).replace(/[０-９]/g, function (ch) {
            return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0);
        });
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
        var lower = s.toLowerCase();
        if (lower === 'null' || lower === 'undefined' || lower === 'nan') return true;
        return has(EMPTY_WORD, lower) || has(EMPTY_WORD, s) || PLACEHOLDER_WRAP.test(s);
    }

    function realOrNull(value) {
        var s = text(value);
        return isPlaceholder(s) ? null : s;
    }

    function isPendingSlotValue(value) {
        var s = text(value);
        return s === '<待定>' || s === '待定' || s === '（待定）' || s === '(待定)';
    }

    function pad2(n) {
        return (n < 10 ? '0' : '') + n;
    }

    function parseStrictPosInt(value) {
        var s = toHalfDigits(text(value));
        if (!/^\d+$/.test(s)) return null;
        var n = parseInt(s, 10);
        return isFinite(n) && n >= 1 ? n : null;
    }

    function parseValidHhmm(value) {
        var s = toHalfDigits(text(value));
        var m = /^([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/.exec(s);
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
            parts.push(list[i] === list[j] ? String(list[i]) : list[i] + '~' + list[j]);
            i = j + 1;
        }
        return '第 ' + parts.join('、') + ' 节';
    }

    function numericAsc(a, b) {
        return a - b;
    }

    function cmpText(a, b) {
        return a < b ? -1 : (a > b ? 1 : 0);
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
        out.sort(numericAsc);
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
        shown.push('另有 ' + (allWarnings.length - (MAX_WARNINGS - 1)) + ' 条核对提示没有显示，请以教务系统为准核对');
        return shown;
    }

    // ---------- 周次、节次与教师清洗 ----------
    function parseExplicitWeeksText(rawWeeks) {
        var raw = text(rawWeeks);
        if (!raw) return { weeks: [], dropped: 0, allOver30: false, invalid: true, raw: '' };

        var norm = toHalfDigits(raw)
            .replace(/[（]/g, '(').replace(/[）]/g, ')')
            .replace(/[～~—－–至到]/g, '-')
            .replace(/[，、；;]/g, ',')
            .replace(/共\s*[0-9]+\s*周?/g, ' ')
            .replace(/第?\s*[0-9]+(?:\s*-\s*[0-9]+)?\s*节/g, ' ')
            .replace(/\(\s*([单双])\s*周?\s*\)/g, '($1)')
            .replace(/\(\s*[0-9]+(?:\s*-\s*[0-9]+)?\s*\)/g, ' ')
            .replace(/\([^)]*\)/g, function (seg) {
                return /^\([单双]\)$/.test(seg) ? seg : ' ';
            })
            .replace(/第/g, '')
            .replace(/\s*-\s*/g, '-');
        norm = text(norm).replace(/\s*,\s*/g, ',');

        // 裸单双周前后缀规整须先于整串末尾全局单双识别
        norm = norm.replace(/(^|[,\s)])([单双])周?\s*(?=[0-9])/g, '$1($2)');
        norm = norm.replace(/([0-9])\s*周?\s*([单双])周?(?=$|[,\s(])/g, '$1($2)');
        norm = norm.replace(/\s+(\([单双]\))(?=\s*[0-9])/g, ',$1');

        var globalTag = '';
        var trailingAll = /^([0-9\s,周-]+)\(([单双])\)$/.exec(norm);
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

    function parseBinaryWeeksText(rawBinary) {
        var s = text(rawBinary);
        if (!s || !/^[01]+$/.test(s)) {
            return { status: 'invalid', raw: s };
        }
        var weeks = [];
        var dropped = 0;
        for (var i = 0; i < s.length; i++) {
            if (s.charAt(i) === '1') {
                var wk = i + 1;
                if (wk > MAX_WEEK) dropped++;
                else weeks.push(wk);
            }
        }
        if (!weeks.length && dropped > 0) {
            return { status: 'allOver30', raw: s };
        }
        if (!weeks.length) {
            return { status: 'invalid', raw: s };
        }
        return { status: 'ok', weeks: weeks, dropped: dropped };
    }

    function parseWeeksOfItem(item) {
        var rawFmt = text(item.teachingWeekFormat);
        var rawBin = text(item.teachingWeek);
        if (isPendingSlotValue(rawFmt) && (!rawBin || isPendingSlotValue(rawBin))) {
            return { status: 'pending', raw: rawFmt };
        }
        if (!rawFmt && isPendingSlotValue(rawBin)) {
            return { status: 'pending', raw: rawBin };
        }
        var cleanFmt = realOrNull(rawFmt);
        if (cleanFmt) {
            var res = parseExplicitWeeksText(cleanFmt);
            if (res.allOver30) return { status: 'allOver30', raw: res.raw };
            if (res.invalid) return { status: 'invalid', raw: res.raw };
            return { status: 'ok', weeks: res.weeks, dropped: res.dropped };
        }
        if (!rawBin || isPlaceholder(rawBin)) {
            return { status: 'invalid', raw: rawFmt || rawBin };
        }
        return parseBinaryWeeksText(rawBin);
    }

    function parsePeriodFormat(rawPeriod) {
        var raw = text(rawPeriod);
        if (!raw) return null;
        var s = toHalfDigits(raw)
            .replace(/[第节]/g, '')
            .replace(/[～~—－–至到]/g, '-')
            .replace(/[，、；;\s]+/g, ',')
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
                var from = a <= b ? a : b;
                var to = a <= b ? b : a;
                if (!(from >= 1 && to <= MAX_PERIOD)) return null;
                for (var p = from; p <= to; p++) nums.push(p);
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

    function cleanTeachers(rawInstructor) {
        var s = text(rawInstructor);
        if (!s || isPlaceholder(s)) return null;
        var parts = s.split(/[;,，；]/);
        var seen = {};
        var ordered = [];
        for (var i = 0; i < parts.length; i++) {
            var part = text(parts[i])
                .replace(/\[[^\]]*\]/g, '')
                .replace(/^\s+|\s+$/g, '')
                .replace(/-\d+$/, '')
                .replace(/\[[^\]]*\]/g, '')
                .replace(/^\s+|\s+$/g, '');
            if (!part || isPlaceholder(part)) continue;
            if (!has(seen, 't' + part)) {
                seen['t' + part] = true;
                ordered.push(part);
            }
        }
        return ordered.length ? ordered.join('、') : null;
    }

    // ---------- 遍历解析课表 ----------
    var badRecordCount = 0;
    var missingNameCount = 0;
    var pendingCount = 0;
    var pendingSamples = [];
    var badDayCount = 0;
    var badDaySamples = [];
    var badPeriodCount = 0;
    var badPeriodSamples = [];
    var badWeekCount = 0;
    var badWeekSamples = [];
    var allOver30Count = 0;
    var allOver30Samples = [];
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

    function touchCourse(cname) {
        if (!has(seenCourseDict, 'n' + cname)) {
            seenCourseDict['n' + cname] = true;
            seenCourseOrder.push(cname);
            validCountByCourse['n' + cname] = 0;
            skippedCountByCourse['n' + cname] = 0;
        }
    }

    for (var ri = 0; ri < rawItems.length; ri++) {
        var item = rawItems[ri];
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
            badRecordCount++;
            continue;
        }
        var cname = realOrNull(item.courseName);
        if (!cname) {
            missingNameCount++;
            continue;
        }
        touchCourse(cname);

        if (isPendingSlotValue(item.weekDay) || isPendingSlotValue(item.periodFormat)) {
            pendingCount++;
            addUniqueSample(pendingSamples, cname);
            skippedCountByCourse['n' + cname]++;
            continue;
        }

        var day = parseStrictPosInt(item.weekDay);
        if (day === null || day > 7) {
            badDayCount++;
            addUniqueSample(badDaySamples, cname);
            skippedCountByCourse['n' + cname]++;
            continue;
        }

        var segs = parsePeriodFormat(item.periodFormat);
        if (!segs) {
            badPeriodCount++;
            addUniqueSample(badPeriodSamples, cname);
            skippedCountByCourse['n' + cname]++;
            continue;
        }

        var weekRes = parseWeeksOfItem(item);
        if (weekRes.status === 'pending') {
            pendingCount++;
            addUniqueSample(pendingSamples, cname);
            skippedCountByCourse['n' + cname]++;
            continue;
        }
        if (weekRes.status === 'allOver30') {
            allOver30Count++;
            addUniqueSample(allOver30Samples, cname);
            skippedCountByCourse['n' + cname]++;
            continue;
        }
        if (weekRes.status === 'invalid') {
            badWeekCount++;
            addUniqueSample(badWeekSamples, weekRes.raw || cname);
            skippedCountByCourse['n' + cname]++;
            continue;
        }

        droppedWeeks += weekRes.dropped;

        var teacher = cleanTeachers(item.instructorName);
        var location = realOrNull(item.position) || realOrNull(item.roomName);
        if (!teacher) {
            missingTeacherCourses['n' + cname] = true;
            addUniqueSample(missingTeacherSamples, cname);
        }
        if (!location) {
            missingLocationCourses['n' + cname] = true;
            addUniqueSample(missingLocationSamples, cname);
        }

        for (var si = 0; si < segs.length; si++) {
            entries.push({
                name: cname,
                teacher: teacher,
                location: location,
                day: day,
                start: segs[si].start,
                end: segs[si].end,
                weeks: weekRes.weeks
            });
        }
        validCountByCourse['n' + cname]++;
    }

    var droppedCourses = [];
    for (var sc = 0; sc < seenCourseOrder.length; sc++) {
        var kn = seenCourseOrder[sc];
        if (validCountByCourse['n' + kn] === 0 && skippedCountByCourse['n' + kn] > 0) {
            droppedCourses.push({ name: kn, skipped: skippedCountByCourse['n' + kn] });
        }
    }

    // ---------- 同 (name, teacher, location, day) 按周合并，不同教师绝不合并 ----------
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
        throw new Error('当前学期没有查询到可导入的课程，请确认当前学期后再试');
    }

    slots.sort(function (a, b) {
        return (a.day - b.day) || (a.start - b.start) || cmpText(a.name, b.name) ||
            (a.end - b.end) || cmpText(a.location || '', b.location || '') ||
            cmpText(a.teacher || '', b.teacher || '');
    });

    var courses = [];
    var courseByKey = {};
    var maxWeek = 0;
    var maxPeriod = 0;

    for (var sIdx = 0; sIdx < slots.length; sIdx++) {
        var slotItem = slots[sIdx];
        var ckey = 'c' + JSON.stringify([slotItem.name, slotItem.teacher || '']);
        var courseOut = courseByKey[ckey];
        if (!courseOut) {
            courseOut = { name: slotItem.name, teacher: slotItem.teacher, note: null, blocks: [] };
            courseByKey[ckey] = courseOut;
            courses.push(courseOut);
        }
        if (slotItem.end > maxPeriod) maxPeriod = slotItem.end;
        var runs = runsOf(slotItem.weeks);
        for (var runIdx = 0; runIdx < runs.length; runIdx++) {
            if (runs[runIdx].end > maxWeek) maxWeek = runs[runIdx].end;
            courseOut.blocks.push({
                dayOfWeek: slotItem.day,
                startPeriod: slotItem.start,
                endPeriod: slotItem.end,
                startWeek: runs[runIdx].start,
                endWeek: runs[runIdx].end,
                weekType: runs[runIdx].weekType,
                location: slotItem.location
            });
        }
    }

    for (var bi = 0; bi < courses.length; bi++) {
        courses[bi].blocks.sort(function (a, b) {
            return (a.dayOfWeek - b.dayOfWeek) || (a.startPeriod - b.startPeriod) ||
                (a.endPeriod - b.endPeriod) || (a.startWeek - b.startWeek) ||
                (a.endWeek - b.endWeek) || cmpText(a.weekType, b.weekType) ||
                cmpText(a.location || '', b.location || '');
        });
    }

    // ---------- 学期名、开学日与总周数 ----------
    function parseTermAnchor(nameStr) {
        var s = text(nameStr);
        if (!s) return null;
        var spanM = /(\d{4})\s*-\s*(\d{4})/.exec(s);
        if (spanM) {
            var y1 = parseInt(spanM[1], 10);
            var y2 = parseInt(spanM[2], 10);
            var tm = /第([一二三四\d]+)学期|([春夏秋冬])/.exec(s);
            var no = 1;
            if (tm) {
                var key = tm[1] !== undefined ? tm[1] : tm[2];
                if (has(CN_NUM_MAP, key)) no = CN_NUM_MAP[key];
                else no = parseInt(key, 10) || 1;
            }
            return { y1: y1, y2: y2, termNo: no };
        }
        var singleM = /(\d{4})/.exec(s);
        if (singleM) {
            var sy = parseInt(singleM[1], 10);
            var isSpring = /春|第[二2]学期/.test(s);
            return {
                y1: isSpring ? sy - 1 : sy,
                y2: isSpring ? sy : sy + 1,
                termNo: /夏/.test(s) ? 3 : (isSpring ? 2 : 1)
            };
        }
        return null;
    }

    var todayIso = parseValidIso(data.now) || localTodayIso();
    var rawTermName = realOrNull(semester.name);
    var termNameMissing = !rawTermName;
    var termInferred = !!semester.termInferred;
    var detailFailed = !!semester.detailFailed;
    var termName = '';

    if (rawTermName) {
        termName = rawTermName.length > 40 ? rawTermName.substring(0, 40) : rawTermName;
    } else {
        var curY = parseInt(todayIso.substring(0, 4), 10);
        var curM = parseInt(todayIso.substring(5, 7), 10);
        var ay = curM >= 8 ? curY : curY - 1;
        var tn = (curM >= 2 && curM <= 7) ? 2 : 1;
        termName = ay + '-' + (ay + 1) + ' 学年第' + (tn === 1 ? '一' : '二') + '学期';
    }

    var anchorMeta = parseTermAnchor(rawTermName || termName);
    var rawBeginDate = text(semester.beginDate);
    var validBeginDate = parseValidIso(rawBeginDate);
    var beginReasonable = false;
    if (validBeginDate) {
        var bYear = parseInt(validBeginDate.substring(0, 4), 10);
        if (!anchorMeta || (bYear >= anchorMeta.y1 && bYear <= anchorMeta.y2)) {
            beginReasonable = true;
        }
    }

    var firstDay = '';
    var startState = 'exact'; // exact | aligned | invalid | missing | detailFailed
    if (validBeginDate && beginReasonable) {
        firstDay = mondayOf(validBeginDate);
        if (firstDay !== validBeginDate) startState = 'aligned';
    } else if (anchorMeta) {
        var anchorDate = anchorMeta.termNo === 1
            ? (anchorMeta.y1 + '-09-01')
            : (anchorMeta.termNo === 2 ? (anchorMeta.y2 + '-02-20') : (anchorMeta.y2 + '-07-01'));
        firstDay = mondayOf(anchorDate);
        startState = rawBeginDate ? 'invalid' : (detailFailed ? 'detailFailed' : 'missing');
    } else {
        firstDay = mondayOf(todayIso);
        startState = rawBeginDate ? 'invalid' : (detailFailed ? 'detailFailed' : 'missing');
    }

    var rawMaxWeekNum = parseStrictPosInt(data.maxWeek);
    var maxWeekOver30 = false;
    var maxWeekMissing = false;
    var baseWeeks = DEFAULT_WEEKS;
    if (rawMaxWeekNum !== null) {
        if (rawMaxWeekNum > MAX_WEEK) {
            maxWeekOver30 = true;
            baseWeeks = MAX_WEEK;
        } else {
            baseWeeks = rawMaxWeekNum;
        }
    } else {
        maxWeekMissing = true;
    }

    var totalWeeks = baseWeeks;
    var raisedBySchedule = false;
    if (maxWeek > totalWeeks) {
        raisedBySchedule = true;
        totalWeeks = maxWeek;
    }

    // ---------- 节次时间校验与 H3 顺推 ----------
    var timeSlotsFailed = !!data.timeSlotsFailed;
    var validRows = [];
    var seenSlotNum = {};
    var timeTableInvalid = false;

    for (var ti = 0; ti < rawTimeSlots.length; ti++) {
        var row = rawTimeSlots[ti];
        if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
        var pNum = parseStrictPosInt(row.smallPeriod);
        // 非正整数编号（如 0 或「午休」）视为休息行跳过，不触发整表回退
        if (pNum === null) continue;
        var sTime = parseValidHhmm(row.startTime);
        var eTime = parseValidHhmm(row.endTime);
        if (sTime === null || eTime === null || minutesOf(sTime) >= minutesOf(eTime) || has(seenSlotNum, 'p' + pNum)) {
            timeTableInvalid = true;
            break;
        }
        seenSlotNum['p' + pNum] = true;
        validRows.push({ periodIndex: pNum, start: sTime, end: eTime });
    }

    if (!timeTableInvalid && validRows.length > 0) {
        validRows.sort(function (a, b) { return a.periodIndex - b.periodIndex; });
        var prevEndMin = -1;
        for (var vi = 0; vi < validRows.length; vi++) {
            if (validRows[vi].periodIndex !== vi + 1) {
                timeTableInvalid = true;
                break;
            }
            var curStartMin = minutesOf(validRows[vi].start);
            if (vi > 0 && prevEndMin > curStartMin) {
                timeTableInvalid = true;
                break;
            }
            prevEndMin = minutesOf(validRows[vi].end);
        }
    }

    var hasValidSchoolTable = !timeSlotsFailed && !timeTableInvalid && validRows.length > 0;
    var periodTimes = null;
    var extendedPeriods = [];
    var uncoveredFrom = 0;

    if (hasValidSchoolTable) {
        periodTimes = validRows.slice(0);
    } else if (maxPeriod > BUILTIN_12.length) {
        periodTimes = [];
        for (var bi0 = 0; bi0 < BUILTIN_12.length; bi0++) {
            periodTimes.push({
                periodIndex: bi0 + 1,
                start: BUILTIN_12[bi0][0],
                end: BUILTIN_12[bi0][1]
            });
        }
    }

    if (periodTimes !== null && maxPeriod > periodTimes.length) {
        for (var pIdx = periodTimes.length + 1; pIdx <= maxPeriod; pIdx++) {
            var prevEnd = minutesOf(periodTimes[periodTimes.length - 1].end);
            var builtin = pIdx <= BUILTIN_12.length ? BUILTIN_12[pIdx - 1] : null;
            var nextStart;
            var nextEnd;
            if (builtin && minutesOf(builtin[0]) >= prevEnd) {
                nextStart = minutesOf(builtin[0]);
                nextEnd = minutesOf(builtin[1]);
            } else {
                nextStart = prevEnd + EXTEND_BREAK_MINUTES;
                nextEnd = nextStart + EXTEND_CLASS_MINUTES;
            }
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
    if (termNameMissing) {
        warn('教务系统没有给出学期名称，已按当前日期记为「' + shownTermName + '」，请在「学期管理」里核对');
    } else if (termInferred) {
        warn('教务系统没有标明当前学期，已自动选择最新学期「' + shownTermName + '」，请在「学期管理」里核对');
    }

    if (startState === 'aligned') {
        warn('教务系统给出的开学日期是 ' + validBeginDate + '，第 1 周已回退到同一周的周一 ' + firstDay + '，请在「学期管理」里核对');
    } else if (startState === 'invalid') {
        warn('教务系统给出的开学日期异常（' + shortName(rawBeginDate) + '），第 1 周已推算为 ' + firstDay + '，请在「学期管理」里核对');
    } else if (startState === 'detailFailed') {
        warn('没能读取到开学日期，第 1 周已推算为 ' + firstDay + '，请在「学期管理」里核对');
    } else if (startState === 'missing') {
        warn('教务系统没有给出开学日期，第 1 周已推算为 ' + firstDay + '，请在「学期管理」里核对');
    }

    if (maxWeekOver30) {
        warn('教务系统给出的学期总周数为 ' + rawMaxWeekNum + ' 周，超过上限 ' + MAX_WEEK + ' 周，已按 ' + MAX_WEEK + ' 周导入，请在「学期管理」里核对');
    } else if (maxWeekMissing) {
        warn('没能读取到学期总周数，已按默认 ' + DEFAULT_WEEKS + ' 周导入，请在「学期管理」里核对');
    }
    if (raisedBySchedule) {
        warn('课表里有第 ' + maxWeek + ' 周的课，超过 ' + baseWeeks + ' 周，学期总周数已按 ' + totalWeeks + ' 周导入，请在「学期管理」里核对');
    }

    if (!hasValidSchoolTable) {
        if (timeTableInvalid) {
            warn('教务系统给出的节次时间格式有误或存在冲突，已改用空课默认 12 节时间，请在「学期管理」里核对');
        } else if (timeSlotsFailed) {
            warn('没能读取到学校节次时间，已改用空课默认 12 节时间，请在「学期管理」里核对');
        } else {
            warn('教务系统没有给出节次时间，已改用空课默认 12 节时间，请在「学期管理」里核对');
        }
    }

    if (extendedPeriods.length) {
        warn('课表用到了' + sectionsText(extendedPeriods) + '，学校节次时间没有覆盖到，已按课间 ' + EXTEND_BREAK_MINUTES + ' 分钟、每节 ' + EXTEND_CLASS_MINUTES + ' 分钟补上时间，请在「学期管理」里核对');
    }
    if (uncoveredFrom) {
        warn('课表用到了第 ' + uncoveredFrom + ' 节及以后，顺推时间会越过当天 23:59，这些节次没有补上时间（课程已导入），请在「学期管理」里补上');
    }

    if (badRecordCount > 0) {
        warn('有 ' + badRecordCount + ' 条课程记录格式异常，已跳过，请对照教务核对');
    }
    if (missingNameCount > 0) {
        warn('有 ' + missingNameCount + ' 条课程缺少课程名称，已跳过：如发现少课请反馈');
    }
    if (pendingCount > 0) {
        warn('有 ' + pendingCount + ' 条上课安排的节次或周次为待定（例如 ' + sampleText(pendingSamples) + '），已跳过，可在教务确定后到「编辑课程」里补上');
    }
    if (badDayCount > 0) {
        warn('有 ' + badDayCount + ' 条上课安排的星期无效或不在 1~7（例如 ' + sampleText(badDaySamples) + '），已跳过，请对照教务核对');
    }
    if (badPeriodCount > 0) {
        warn('有 ' + badPeriodCount + ' 条上课安排的节次无效或超出 1~' + MAX_PERIOD + ' 节（例如 ' + sampleText(badPeriodSamples) + '），已跳过，请对照教务核对');
    }
    if (badWeekCount > 0) {
        warn('有 ' + badWeekCount + ' 条上课安排的周次无效或起止写反（例如 ' + sampleText(badWeekSamples) + '），已跳过，请对照教务核对');
    }
    if (allOver30Count > 0) {
        warn('有 ' + allOver30Count + ' 条上课安排的周次全部超过第 ' + MAX_WEEK + ' 周（例如 ' + sampleText(allOver30Samples) + '），已跳过，请对照教务核对');
    }
    if (droppedWeeks > 0) {
        warn('有 ' + droppedWeeks + ' 个周次超过第 ' + MAX_WEEK + ' 周，超出的部分没有导入，请在「编辑课程」里核对');
    }

    for (var dci = 0; dci < droppedCourses.length; dci++) {
        warn('课程「' + shortName(droppedCourses[dci].name) + '」没有可导入的上课安排（共 ' + droppedCourses[dci].skipped + ' 条未识别或待定），已跳过，请对照教务核对');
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
        totalWeeks: totalWeeks
    };
    if (periodTimes !== null) {
        termOut.periodTimes = periodTimes;
    }
    termOut.courses = courses;

    return JSON.stringify({
        specVersion: 1,
        kind: 'schedule',
        ocrAssisted: false,
        warnings: warningsOut(),
        terms: [termOut]
    });
})()
