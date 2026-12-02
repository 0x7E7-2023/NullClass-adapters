(function () {
    // 燕山大学（研究生）管理系统课表解析 —— 第二步：纯转换。
    //
    // 移植自 shiguang_warehouse 的 YSU/ysu_yjs.js
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 Haooz）
    //   上游快照 30a1a15（2026-12-01），本校脚本提交 4142b75（2026-10-07）。
    // 输入为 extract.js 产出的 { term, inferredTerm, settingFailed, timeSlots, items, now }；
    //   纯转换函数，不碰页面也不发网络请求。
    //
    // 移植改动：
    //   1. 去重键扩展为 courseName + teacher + classroomName + classTimeRange，修复上游未带教师和教室的隐患。
    //   2. classTimeRange 按分号拆段，解析周X/星期X、a-b/a/不连续 1,2,5,6 节次拆段、完整周次形态
    //      （逗号/顿号、单双周前后缀与裸单双含周字、整串末尾单双全局生效、共 N 周与学分/序号剥离、
    //      3-204 数字教室防吞并、超 30 周截断/全超跳过），单段无法解析时汇总提醒。
    //   3. 同课同师同地同星期按周合并相邻或重叠节次，不同教师保持独立不合并；教师与教室过滤占位词转 null 并提醒。
    //   4. lessonConfig 逐条校验（lessonNumber 从 1 连续、start < end、prevEnd <= curStart），
    //      合法时输出 periodTimes（超出最大节次按 H3 顺推至 23:59 截停）；降级/空/非法时 <=12 节省略、>12 节按内置 12 节表顺推。
    //   5. YYYY-YYYY-N 格式化为「YYYY-YYYY学年 第N学期」；无校历日期时必定按锚点（09-01 / 02-20）或 now 推算周一 firstDay 并提醒；
    //      总周数默认 20 周，最晚周 > 20 抬高至最多 30 周并提醒；动态原文经 shortName 截到 20 字，最多保留 20 条提醒。

    var data = JSON.parse(typeof __ncInput === 'undefined' ? '{}' : __ncInput);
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

    var DAY_CN_MAP = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '日': 7, '天': 7 };

    // 空课内置 12 节表（08:00-22:00），仅用于无有效节次时间且 >12 节或 H3 顺推时尝试衔接
    var BUILTIN_12 = [
        ['08:00', '08:45'], ['08:55', '09:40'], ['10:00', '10:45'], ['10:55', '11:40'],
        ['14:00', '14:45'], ['14:55', '15:40'], ['16:00', '16:45'], ['16:55', '17:40'],
        ['18:30', '19:15'], ['19:25', '20:10'], ['20:20', '21:05'], ['21:15', '22:00']
    ];

    var EMPTY_WORD = {
        '未知': true, '未知教师': true, '未知老师': true, '未知地点': true, '未知教室': true, '未知课程': true,
        '待定': true, '待定教师': true, '待定老师': true, '待定地点': true, '待定教室': true,
        '暂无': true, '暂无教师': true, '暂无老师': true, '暂无教室': true, '暂无地点': true,
        '未指定': true, '未定': true, '未安排': true, '无': true, '空': true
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

    function isPendingSlotValue(value) {
        var s = text(value);
        return s === '<待定>' || s === '待定' || s === '时间待定' || s === '未安排';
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

    function parseHhmm(value) {
        var s = text(value);
        if (!s) return null;
        var dtMatch = /^\d{4}-\d{2}-\d{2}[T\s](\d{2}):(\d{2})(?::\d{2})?/.exec(s);
        if (dtMatch) {
            s = dtMatch[1] + ':' + dtMatch[2];
        }
        var m = /^([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/.exec(s);
        if (!m) return null;
        return pad2(parseInt(m[1], 10)) + ':' + m[2];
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
    function parseTimeNumbers(rawPart) {
        var s = text(rawPart)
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
        return nums.length ? nums : null;
    }

    function toContiguousSegments(nums) {
        var sorted = uniqueSorted(nums);
        if (!sorted.length) return null;
        var segs = [];
        var start = sorted[0];
        var end = sorted[0];
        for (var i = 1; i < sorted.length; i++) {
            if (sorted[i] === end + 1) {
                end = sorted[i];
            } else {
                segs.push({ start: start, end: end });
                start = sorted[i];
                end = sorted[i];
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
            .replace(/第\s*[0-9]+(?:\s*[-,]\s*[0-9]+)*\s*节/g, ' ')
            .replace(/\(\s*([单双])\s*周?\s*\)/g, '($1)')
            .replace(/\(\s*[0-9]+(?:\s*-\s*[0-9]+)?\s*\)/g, ' ')
            .replace(/\([^)]*\)/g, function (seg) {
                return /^\([单双]\)$/.test(seg) ? seg : ' ';
            })
            .replace(/第/g, '')
            .replace(/\s*-\s*/g, '-');
        norm = text(norm).replace(/\s*,\s*/g, ',').replace(/^,+|,+$/g, '');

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

    function normalizeTeachers(rawTeachers) {
        if (!Array.isArray(rawTeachers)) {
            return realOrNull(rawTeachers);
        }
        var seen = {};
        var names = [];
        for (var i = 0; i < rawTeachers.length; i++) {
            var item = rawTeachers[i];
            var rawName = (item && typeof item === 'object') ? item.name : item;
            var cleaned = realOrNull(rawName);
            if (cleaned && !has(seen, 't' + cleaned)) {
                seen['t' + cleaned] = true;
                names.push(cleaned);
            }
        }
        return names.length ? names.join('、') : null;
    }

    // ---------- 逐条去重与 classTimeRange 分段解析 ----------
    var missing = { name: 0, emptyRange: 0, day: 0, period: 0, week: 0 };
    var emptyRangeSamples = [];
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

    var seenItems = {};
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
        var cname = text(item.courseName);
        if (!cname || isPlaceholder(cname)) {
            missing.name++;
            continue;
        }

        var teacher = normalizeTeachers(item.teachers);
        var location = realOrNull(item.classroomName);
        var rawRange = text(item.classTimeRange);

        var dedupKey = 'd' + JSON.stringify([cname, teacher || '', location || '', rawRange]);
        if (has(seenItems, dedupKey)) continue;
        seenItems[dedupKey] = true;

        touchCourse(cname);

        if (!rawRange) {
            missing.emptyRange++;
            addUniqueSample(emptyRangeSamples, cname);
            skippedCountByCourse['n' + cname]++;
            continue;
        }

        if (isPendingSlotValue(rawRange)) {
            pendingCount++;
            addUniqueSample(pendingSamples, cname);
            skippedCountByCourse['n' + cname]++;
            continue;
        }

        var rawSegs = rawRange.split(/[；;]/);
        var nonEmptySegs = [];
        for (var rs = 0; rs < rawSegs.length; rs++) {
            var segText = text(rawSegs[rs]);
            if (segText) nonEmptySegs.push(segText);
        }

        if (!nonEmptySegs.length) {
            missing.emptyRange++;
            addUniqueSample(emptyRangeSamples, cname);
            skippedCountByCourse['n' + cname]++;
            continue;
        }

        for (var si = 0; si < nonEmptySegs.length; si++) {
            var seg = nonEmptySegs[si]
                .replace(/[０-９]/g, function (ch) {
                    return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0);
                });

            if (isPendingSlotValue(seg)) {
                pendingCount++;
                addUniqueSample(pendingSamples, cname);
                skippedCountByCourse['n' + cname]++;
                continue;
            }

            var dayMatch = /(?:星期|周)([一二三四五六日天])/.exec(seg);
            if (!dayMatch) {
                if (/待定/.test(seg)) {
                    pendingCount++;
                    addUniqueSample(pendingSamples, cname);
                } else {
                    missing.day++;
                }
                skippedCountByCourse['n' + cname]++;
                continue;
            }
            var day = DAY_CN_MAP[dayMatch[1]];
            var withoutDay = seg.replace(dayMatch[0], ' ');

            var periodRe = /(?:第\s*)?([0-9]+(?:\s*[-～~—－–至到,，、]\s*[0-9]+)*)\s*节/g;
            var periodNums = [];
            var periodInvalid = false;
            var matchedAnyPeriod = false;
            var pm;
            while ((pm = periodRe.exec(withoutDay)) !== null) {
                matchedAnyPeriod = true;
                var parsedNums = parseTimeNumbers(pm[1]);
                if (!parsedNums) {
                    periodInvalid = true;
                } else {
                    for (var pn = 0; pn < parsedNums.length; pn++) {
                        periodNums.push(parsedNums[pn]);
                    }
                }
            }

            if (!matchedAnyPeriod || periodInvalid) {
                if (/待定/.test(seg)) {
                    pendingCount++;
                    addUniqueSample(pendingSamples, cname);
                } else {
                    missing.period++;
                }
                skippedCountByCourse['n' + cname]++;
                continue;
            }

            var timeSegs = toContiguousSegments(periodNums);
            if (!timeSegs) {
                missing.period++;
                skippedCountByCourse['n' + cname]++;
                continue;
            }

            var remForWeeks = withoutDay.replace(/(?:第\s*)?[0-9]+(?:\s*[-～~—－–至到,，、]\s*[0-9]+)*\s*节/g, ' ');
            var weekRes = parseWeeksText(remForWeeks);
            if (weekRes.allOver30) {
                allOver30Count++;
                addUniqueSample(allOver30Samples, cname);
                skippedCountByCourse['n' + cname]++;
                continue;
            }
            if (weekRes.invalid) {
                if (/待定/.test(seg)) {
                    pendingCount++;
                    addUniqueSample(pendingSamples, cname);
                } else {
                    missing.week++;
                    if (weekRes.raw) addUniqueSample(badWeekSamples, weekRes.raw);
                }
                skippedCountByCourse['n' + cname]++;
                continue;
            }
            droppedWeeks += weekRes.dropped;

            if (!teacher) {
                missingTeacherCourses['n' + cname] = true;
                addUniqueSample(missingTeacherSamples, cname);
            }
            if (!location) {
                missingLocationCourses['n' + cname] = true;
                addUniqueSample(missingLocationSamples, cname);
            }

            for (var ts = 0; ts < timeSegs.length; ts++) {
                var segPeriod = timeSegs[ts];
                if (segPeriod.end > maxPeriod) maxPeriod = segPeriod.end;
                entries.push({
                    name: cname,
                    teacher: teacher,
                    location: location,
                    day: day,
                    start: segPeriod.start,
                    end: segPeriod.end,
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
        throw new Error('这个学期没有查询到有效课程：请确认已登录燕山大学研究生管理系统并核对当前学期后再试');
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
    var rawTerm = text(data.term);
    var inferredTerm = text(data.inferredTerm);
    var todayIso = parseValidIso(data.now) || localTodayIso();
    var termMatch = /^(\d{4})-(\d{4})-(\d+)$/.exec(rawTerm);

    var termName = '';
    var termSourceState = 'normal'; // normal | nonstandard | missing
    var anchorDate = '';
    var firstDay = '';

    if (termMatch) {
        var y1 = parseInt(termMatch[1], 10);
        var y2 = parseInt(termMatch[2], 10);
        var semNum = parseInt(termMatch[3], 10);
        termName = termMatch[1] + '-' + termMatch[2] + '学年 第' + termMatch[3] + '学期';
        if (semNum === 1) {
            anchorDate = y1 + '-09-01';
            firstDay = mondayOf(anchorDate);
        } else if (semNum === 2) {
            anchorDate = y2 + '-02-20';
            firstDay = mondayOf(anchorDate);
        } else {
            anchorDate = '';
            firstDay = mondayOf(todayIso);
        }
    } else if (rawTerm) {
        termSourceState = 'nonstandard';
        termName = rawTerm;
        anchorDate = '';
        firstDay = mondayOf(todayIso);
    } else {
        termSourceState = 'missing';
        var curY = parseInt(todayIso.substring(0, 4), 10);
        var curM = parseInt(todayIso.substring(5, 7), 10);
        var infY1 = 0;
        var infY2 = 0;
        var infSem = 1;
        if (curM >= 9) {
            infY1 = curY;
            infY2 = curY + 1;
            infSem = 1;
        } else if (curM <= 1) {
            infY1 = curY - 1;
            infY2 = curY;
            infSem = 1;
        } else {
            infY1 = curY - 1;
            infY2 = curY;
            infSem = 2;
        }
        termName = infY1 + '-' + infY2 + '学年 第' + infSem + '学期';
        anchorDate = '';
        firstDay = mondayOf(todayIso);
    }

    var totalWeeks = DEFAULT_WEEKS;
    var raisedBySchedule = false;
    if (maxWeek > totalWeeks) {
        raisedBySchedule = true;
        totalWeeks = maxWeek;
    }

    // ---------- 节次时间校验与 H3 补齐 ----------
    function validateTimeSlots(rawSlots) {
        if (!Array.isArray(rawSlots) || rawSlots.length === 0) return null;
        var parsed = [];
        for (var i = 0; i < rawSlots.length; i++) {
            var slt = rawSlots[i];
            if (!slt || typeof slt !== 'object') return null;
            var num = parsePositiveInt(slt.lessonNumber);
            var st = parseHhmm(slt.startTime);
            var ed = parseHhmm(slt.endTime);
            if (num === null || st === null || ed === null) return null;
            if (minutesOf(st) >= minutesOf(ed)) return null;
            parsed.push({ periodIndex: num, start: st, end: ed });
        }
        parsed.sort(function (a, b) { return a.periodIndex - b.periodIndex; });
        for (var j = 0; j < parsed.length; j++) {
            if (parsed[j].periodIndex !== j + 1) return null;
            if (j > 0 && minutesOf(parsed[j - 1].end) > minutesOf(parsed[j].start)) return null;
        }
        return parsed;
    }

    var settingFailed = !!data.settingFailed;
    var rawTimeSlots = data.timeSlots;
    var validTimeSlots = settingFailed ? null : validateTimeSlots(rawTimeSlots);
    var slotState = 'valid'; // valid | failed | empty | invalid
    if (settingFailed) {
        slotState = 'failed';
    } else if (!Array.isArray(rawTimeSlots) || rawTimeSlots.length === 0) {
        slotState = 'empty';
    } else if (validTimeSlots === null) {
        slotState = 'invalid';
    }

    var periodTimes = null;
    var basePeriodCount = 0;
    var extendedPeriods = [];
    var uncoveredFrom = 0;

    if (validTimeSlots !== null) {
        periodTimes = validTimeSlots.slice(0);
        basePeriodCount = periodTimes.length;
        if (maxPeriod > basePeriodCount) {
            for (var pIdx = basePeriodCount + 1; pIdx <= maxPeriod; pIdx++) {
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
    } else if (maxPeriod > BUILTIN_12.length) {
        periodTimes = [];
        for (var bIdx = 0; bIdx < BUILTIN_12.length; bIdx++) {
            periodTimes.push({
                periodIndex: bIdx + 1,
                start: BUILTIN_12[bIdx][0],
                end: BUILTIN_12[bIdx][1]
            });
        }
        basePeriodCount = BUILTIN_12.length;
        for (var exIdx = BUILTIN_12.length + 1; exIdx <= maxPeriod; exIdx++) {
            var prevEndB = minutesOf(periodTimes[periodTimes.length - 1].end);
            var nextStartB = prevEndB + EXTEND_BREAK_MINUTES;
            var nextEndB = nextStartB + EXTEND_CLASS_MINUTES;
            if (nextEndB > DAY_END_MINUTES) {
                uncoveredFrom = exIdx;
                break;
            }
            periodTimes.push({
                periodIndex: exIdx,
                start: hhmmOf(nextStartB),
                end: hhmmOf(nextEndB)
            });
            extendedPeriods.push(exIdx);
        }
    }

    // ---------- 统一整理提醒 ----------
    var shownTermName = shortName(termName);
    if (termSourceState === 'missing') {
        warn('没能读到学年学期信息，已按当前日期记为「' + shownTermName + '」，请在「学期管理」里核对');
    } else if (settingFailed) {
        warn('没能从教务系统读取学期列表，已按当前时间推算为「' + shownTermName + '」，请在「学期管理」里核对');
    } else if (inferredTerm && rawTerm && rawTerm !== inferredTerm) {
        warn('教务学期列表没有当前推算学期，已自动选择列表第一项「' + shownTermName + '」导入，请在「学期管理」里核对');
    }

    if (anchorDate) {
        if (firstDay !== anchorDate) {
            warn('教务系统没有给出开学日期，已按 ' + anchorDate + ' 所在周的周一推算为 ' + firstDay + '，请在「学期管理」里核对');
        } else {
            warn('教务系统没有给出开学日期，已按 ' + anchorDate + ' 推算为 ' + firstDay + '，请在「学期管理」里核对');
        }
    } else {
        warn('教务系统没有给出开学日期，已按当前日期所在周的周一推算为 ' + firstDay + '，请在「学期管理」里核对');
    }

    warn('教务系统没有给出学期总周数，已按 ' + DEFAULT_WEEKS + ' 周导入，请在「学期管理」里核对');
    if (raisedBySchedule) {
        warn('课表里有第 ' + maxWeek + ' 周的课，超过默认的 ' + DEFAULT_WEEKS + ' 周，学期总周数已按 ' + totalWeeks + ' 周导入，请在「学期管理」里核对');
    }

    if (slotState === 'failed') {
        if (periodTimes === null) {
            warn('没能从教务系统读取节次时间，将使用空课默认 12 节节次时间，请在「学期管理」里核对');
        } else {
            warn('没能从教务系统读取节次时间，课表用到了第 ' + maxPeriod + ' 节，已按默认 12 节为基础顺推导入，请在「学期管理」里核对');
        }
    } else if (slotState === 'empty') {
        if (periodTimes === null) {
            warn('教务系统没有给出节次时间，将使用空课默认 12 节节次时间，请在「学期管理」里核对');
        } else {
            warn('教务系统没有给出节次时间，课表用到了第 ' + maxPeriod + ' 节，已按默认 12 节为基础顺推导入，请在「学期管理」里核对');
        }
    } else if (slotState === 'invalid') {
        if (periodTimes === null) {
            warn('教务系统返回的节次时间存在异常，将使用空课默认 12 节节次时间，请在「学期管理」里核对');
        } else {
            warn('教务系统返回的节次时间存在异常，课表用到了第 ' + maxPeriod + ' 节，已按默认 12 节为基础顺推导入，请在「学期管理」里核对');
        }
    }

    if (extendedPeriods.length) {
        warn('课表用到了' + sectionsText(extendedPeriods) + '，已按上一节下课后课间 ' + EXTEND_BREAK_MINUTES + ' 分钟、每节 ' + EXTEND_CLASS_MINUTES + ' 分钟补上时间，请在「学期管理」里核对');
    }
    if (uncoveredFrom) {
        warn('课表用到了第 ' + uncoveredFrom + ' 节及以后，顺推时间会越过当天 23:59，这些节次没有补上时间（课程已导入），请在「学期管理」里补上');
    }

    if (pendingCount > 0) {
        warn('有 ' + pendingCount + ' 条上课安排的时间或星期为待定（例如 ' + sampleText(pendingSamples) + '），已跳过，请待教务确定后在「编辑课程」里补上');
    }
    if (missing.name > 0) {
        warn('有 ' + missing.name + ' 条课程缺少课程名称，已跳过：如发现少课请反馈');
    }
    if (missing.emptyRange > 0) {
        warn('有 ' + missing.emptyRange + ' 门课程没有上课安排信息（例如 ' + sampleText(emptyRangeSamples) + '），已跳过，请对照教务核对');
    }
    if (missing.day > 0) {
        warn('有 ' + missing.day + ' 条上课安排的星期无效或没有写出星期，已跳过，请对照教务核对');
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
