(function () {
    // 四川师范大学课表解析（树维 for-std get-data scheduleText）—— extract.js 原始数据 -> 空课课表载荷。
    // 移植自 shiguang_warehouse 的 SICNU/school.js（MIT，作者 llingqing）
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse
    //   上游快照：30a1a15（2026-12-01），本校脚本最后一次修改 1fe584c（2026-08-23）
    //
    // 解析规则：
    //   1. 开学日与总周数：startDate / endDate 同时兼容 { year, monthOfYear, dayOfMonth } 对象与 yyyy-MM-dd 字符串；
    //      firstDay 按 weekStartOnSunday 回退对齐周日或周一，缺 startDate 时推算本周起始日并提醒；
    //      totalWeeks 按 Math.ceil((endUtc - startUtc) / 86400000 / 7)（1..30，超 30 截断并提醒；缺日期默认 20，若课表更晚则抬高至最多 30）。
    //   2. 节次时间：内置上游 15 节表（08:10~21:35，第 7 节 13:30-14:10 与第 8 节 14:10-14:55 零课间），
    //      超过 15 节按课间 5 分钟、每节 45 分钟顺推补齐（越过 23:59 截停并提醒）。
    //   3. 排课行解析：按 /;\s*(?:\r?\n|\r|$)|\r?\n/ 拆分 scheduleText；解析周次（~/-/逗号/顿号/单双前缀后缀/裸单双/整串末尾单双/共 N 周/超 30 周丢弃）、
    //      星期X/周X、单节或范围节次与完整剩余地点（保留全部剩余非空词，无教室时 location 置 null）；
    //      占位词（未知/待定/暂无/无/未指定及教师/地点后缀）转 null 并提醒；无法解析行与无安排课程记入提醒；
    //      按 (课程名, 教师) 分组（同课不同师不合并），去重周次并合并同日同地点同周的相邻或重叠节次。
    //   4. 提醒文本限长：所有动态原文进提醒前先截至 20 字，单条 <= 200 字，超过 20 条时前 19 条正常展示，第 20 条替换为准确的剩余条数汇总。

    var data = JSON.parse(typeof __ncInput !== 'undefined' ? __ncInput : '{}');
    var term = data.term || {};
    var meta = data.semesterMeta || {};
    var semesterCount = Array.isArray(data.semesters) ? data.semesters.length : 0;
    var lessons = Array.isArray(data.lessons) ? data.lessons : [];

    var SCHOOL_NAME = '四川师范大学';
    var MAX_WEEKS = 30;
    var DEFAULT_TOTAL_WEEKS = 20;
    var MAX_WARNINGS = 20;
    var MAX_WARNING_TEXT = 200;
    var MAX_NAME_TEXT = 20;
    var SEP = String.fromCharCode(0);

    var DAY_MAP = {
        '星期一': 1, '周一': 1,
        '星期二': 2, '周二': 2,
        '星期三': 3, '周三': 3,
        '星期四': 4, '周四': 4,
        '星期五': 5, '周五': 5,
        '星期六': 6, '周六': 6,
        '星期日': 7, '星期天': 7, '周日': 7, '周天': 7
    };

    // 上游 SICNU/school.js lines 262-278 的 15 节默认节次时间（狮子山 / 成龙校区）
    var DEFAULT_PERIODS = [
        { periodIndex: 1,  start: '08:10', end: '08:55' },
        { periodIndex: 2,  start: '09:00', end: '09:45' },
        { periodIndex: 3,  start: '10:10', end: '10:55' },
        { periodIndex: 4,  start: '11:05', end: '11:45' },
        { periodIndex: 5,  start: '11:50', end: '12:35' },
        { periodIndex: 6,  start: '12:40', end: '13:25' },
        { periodIndex: 7,  start: '13:30', end: '14:10' },
        { periodIndex: 8,  start: '14:10', end: '14:55' },
        { periodIndex: 9,  start: '15:00', end: '15:45' },
        { periodIndex: 10, start: '16:10', end: '16:55' },
        { periodIndex: 11, start: '17:00', end: '17:45' },
        { periodIndex: 12, start: '18:00', end: '18:45' },
        { periodIndex: 13, start: '19:10', end: '19:55' },
        { periodIndex: 14, start: '20:00', end: '20:45' },
        { periodIndex: 15, start: '20:50', end: '21:35' }
    ];

    var warnings = [];

    function clipText(value, max) {
        var one = String(value);
        if (one.length <= max) return one;
        var head = one.substring(0, max - 1);
        var last = head.charCodeAt(head.length - 1);
        if (last >= 0xD800 && last <= 0xDBFF) head = head.substring(0, head.length - 1);
        return head + '…';
    }

    function clipName(name) {
        return clipText(name, MAX_NAME_TEXT);
    }

    function pushWarning(message) {
        var warning = clipText(message, MAX_WARNING_TEXT);
        if (warnings.indexOf(warning) >= 0) return;
        warnings.push(warning);
    }

    function text(value) {
        if (value === null || value === undefined) return '';
        return String(value).replace(/\s+/g, ' ').trim();
    }

    function intOf(value) {
        var s = text(value);
        if (!/^-?[0-9]+$/.test(s)) return null;
        var n = parseInt(s, 10);
        return isNaN(n) ? null : n;
    }

    function positiveInt(value) {
        var s = text(value);
        if (!/^[1-9][0-9]*$/.test(s)) return 0;
        var n = Number(s);
        return Math.floor(n) === n && n > 0 && n <= 2147483647 ? n : 0;
    }

    function pad2(n) {
        return (n < 10 ? '0' : '') + n;
    }

    function addUnique(list, item) {
        if (list.indexOf(item) === -1) list.push(item);
    }

    function isPlaceholder(value) {
        var s = text(value);
        if (!s || s === 'null' || s === 'undefined') return true;
        var bare = s.replace(/^[<＜\[【(（]+|[>＞\]】)）]+$/g, '').trim();
        if (!bare) return true;
        return /^(未知|待定|暂无|无|未指定)(教师|老师|教室|地点|课程|课名)?$/.test(bare);
    }

    function cleanTeacher(value) {
        var raw = text(value);
        if (!raw || isPlaceholder(raw)) return null;
        var parts = raw.split(/[,，、;；]+/);
        var kept = [];
        for (var i = 0; i < parts.length; i++) {
            var p = text(parts[i]);
            if (!p || isPlaceholder(p)) continue;
            addUnique(kept, p);
        }
        return kept.length ? kept.join('、') : null;
    }

    function cleanPlace(value) {
        var s = text(value);
        if (!s || isPlaceholder(s)) return null;
        return s;
    }

    function namesPhrase(names) {
        var limit = names.length < 3 ? names.length : 3;
        var parts = [];
        for (var i = 0; i < limit; i++) parts.push('「' + clipName(names[i]) + '」');
        var res = parts.join('、');
        if (names.length > limit) res += '等 ' + names.length + ' 门';
        return res;
    }

    function isoOf(value) {
        if (value && typeof value === 'object') {
            var oy = positiveInt(value.year);
            var om = positiveInt(value.monthOfYear);
            var od = positiveInt(value.dayOfMonth);
            if (!oy || !om || !od) return null;
            return oy + '-' + pad2(om) + '-' + pad2(od);
        }
        var m = /^(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})/.exec(text(value));
        if (!m) return null;
        return m[1] + '-' + pad2(intOf(m[2])) + '-' + pad2(intOf(m[3]));
    }

    function dayOf(value) {
        var iso = isoOf(value);
        if (!iso) return null;
        var y = intOf(iso.slice(0, 4));
        var mo = intOf(iso.slice(5, 7));
        var d = intOf(iso.slice(8, 10));
        var millis = Date.UTC(y, mo - 1, d);
        var check = new Date(millis);
        if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return null;
        return Math.round(millis / 86400000);
    }

    function isoOfDay(day) {
        var date = new Date(day * 86400000);
        return date.getUTCFullYear() + '-' + pad2(date.getUTCMonth() + 1) + '-' + pad2(date.getUTCDate());
    }

    function weekdayOfDay(day) {
        return ((new Date(day * 86400000).getUTCDay() + 6) % 7) + 1;
    }

    function weekStartOf(day, sundayFirst) {
        var wd = weekdayOfDay(day);
        return sundayFirst ? day - (wd % 7) : day - (wd - 1);
    }

    function todayDay() {
        var pinned = dayOf(data.today);
        if (pinned !== null) return pinned;
        var now = new Date();
        return dayOf(now.getFullYear() + '-' + pad2(now.getMonth() + 1) + '-' + pad2(now.getDate()));
    }

    function minutesOf(hhmm) {
        return intOf(hhmm.slice(0, 2)) * 60 + intOf(hhmm.slice(3, 5));
    }

    function hhmmOfMinutes(total) {
        return pad2(Math.floor(total / 60)) + ':' + pad2(total % 60);
    }

    function copyDefaultPeriods() {
        var out = [];
        for (var i = 0; i < DEFAULT_PERIODS.length; i++) {
            out.push({
                periodIndex: DEFAULT_PERIODS[i].periodIndex,
                start: DEFAULT_PERIODS[i].start,
                end: DEFAULT_PERIODS[i].end
            });
        }
        return out;
    }

    function runsOf(weeks) {
        var runs = [];
        var i = 0;
        while (i < weeks.length) {
            var step = 1;
            if (i + 1 < weeks.length && weeks[i + 1] - weeks[i] === 2) step = 2;
            var j = i;
            while (j + 1 < weeks.length && weeks[j + 1] - weeks[j] === step) j++;
            var run = { start: weeks[i], end: weeks[j] };
            if (run.start === run.end || step === 1) {
                run.weekType = 'ALL';
            } else {
                run.weekType = run.start % 2 === 1 ? 'ODD' : 'EVEN';
            }
            runs.push(run);
            i = j + 1;
        }
        return runs;
    }

    function inferTermName(day) {
        var iso = isoOfDay(day);
        var year = intOf(iso.slice(0, 4));
        var month = intOf(iso.slice(5, 7));
        if (month >= 8) return year + '-' + (year + 1) + '学年第一学期';
        if (month >= 2) return (year - 1) + '-' + year + '学年第二学期';
        return (year - 1) + '-' + year + '学年第一学期';
    }

    function fullWidthToHalf(source) {
        return String(source || '')
            .replace(/[０-９]/g, function (ch) {
                return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0);
            })
            .replace(/（/g, '(')
            .replace(/）/g, ')')
            .replace(/[，、；;]/g, ',')
            .replace(/[～~—－–−至到]/g, '-');
    }

    function parseWeeks(source, st) {
        var cleaned = text(source);
        if (!cleaned) return [];
        cleaned = cleaned.replace(/[（(]\s*共\s*[0-9]+\s*周?\s*[）)]/g, ' ');
        cleaned = cleaned.replace(/共\s*[0-9]+\s*周?/g, ' ');
        cleaned = cleaned.replace(/\s*[-～－−–—~至到]\s*/g, '-');
        cleaned = text(fullWidthToHalf(cleaned));

        var globalMark = '';
        var trailingAll = /^([0-9\s,-]+)(?:\s*周)?\s*\((单|双)周?\)$/.exec(cleaned);
        if (trailingAll) {
            globalMark = trailingAll[2];
            cleaned = trailingAll[1];
        }

        // 裸前置单/双（如 "单 1-8周" -> "单1-8周"）
        cleaned = cleaned.replace(/(^|,)\s*([单双])周?\s+(?=第?\s*[0-9])/g, '$1$2');
        // 括号单/双在数字之前时判断是后一段的前缀还是前一段的后缀
        cleaned = cleaned.replace(/\(([单双])(?:周)?\)\s*(?=第?\s*[0-9])/g, function (all, mark, offset, whole) {
            var before = whole.substring(0, offset);
            if (!/[0-9周]\s*$/.test(before)) return mark;
            var segmentHead = before.substring(before.lastIndexOf(',') + 1);
            if (/^\s*\(?[单双]/.test(segmentHead)) return ',' + mark;
            return all;
        });
        // 后缀括号单/双粘合到前段，若后面紧跟数字则补分隔逗号
        cleaned = cleaned.replace(/([0-9])\s*周?\s*\(([单双])(?:周)?\)/g, function (all, digit, mark, offset, whole) {
            var glue = /^\s*第?\s*[0-9]/.test(whole.substring(offset + all.length)) ? ',' : '';
            return digit + mark + glue;
        });
        // 处理其余括号：纯数字序号剥除并计数，非周次备注剥除并计数
        cleaned = cleaned.replace(/\(([^()]*)\)/g, function (all, inner) {
            if (/^[0-9\s,-]+$/.test(inner) && /[0-9]/.test(inner)) {
                st.serial++;
                return ',';
            }
            if (/[^0-9\s,单双周第-]/.test(inner)) {
                st.notes++;
                if (!st.noteSample) st.noteSample = all;
                return ',';
            }
            return ',' + inner + ',';
        });
        cleaned = cleaned.replace(/[()]/g, ',');
        cleaned = cleaned.replace(/周/g, '');
        cleaned = cleaned.replace(/第/g, '');

        var tokens = cleaned.replace(/\s+/g, ',').split(/[,]+/);
        var segments = [];
        var i;
        for (i = 0; i < tokens.length; i++) {
            var tok = text(tokens[i]);
            if (tok) segments.push(tok);
        }
        // 游离的「单」/「双」标记优先粘回相邻数字段
        for (i = 0; i < segments.length; i++) {
            if (/[0-9]/.test(segments[i])) continue;
            if (segments[i].indexOf('单') < 0 && segments[i].indexOf('双') < 0) continue;
            var into = -1;
            var near;
            for (near = i - 1; near >= 0; near--) {
                if (/[0-9]/.test(segments[near])) { into = near; break; }
            }
            for (near = i + 1; into < 0 && near < segments.length; near++) {
                if (/[0-9]/.test(segments[near])) { into = near; break; }
            }
            if (into < 0) {
                st.orphan++;
                continue;
            }
            segments[into] = segments[into] + segments[i];
            segments[i] = '';
        }

        var seen = {};
        var weeks = [];
        for (i = 0; i < segments.length; i++) {
            var seg = segments[i];
            if (!seg || !/[0-9]/.test(seg)) continue;
            var onlyOdd = seg.indexOf('单') >= 0 || globalMark === '单';
            var onlyEven = seg.indexOf('双') >= 0 || globalMark === '双';
            if (onlyOdd && onlyEven) {
                st.ambiguous++;
                if (!st.ambiguousSample) st.ambiguousSample = seg;
                onlyOdd = false;
                onlyEven = false;
            }
            var found = seg.match(/[0-9]+(?:-[0-9]+)?/g) || [];
            for (var f = 0; f < found.length; f++) {
                var bounds = found[f].split('-');
                var start = parseInt(bounds[0], 10);
                var end = bounds.length > 1 ? parseInt(bounds[1], 10) : start;
                if (isNaN(start) || isNaN(end)) continue;
                if (end < start) {
                    var swap = start;
                    start = end;
                    end = swap;
                }
                for (var w = start; w <= end; w++) {
                    if (onlyOdd && w % 2 === 0) continue;
                    if (onlyEven && w % 2 === 1) continue;
                    if (w < 1) continue;
                    if (w > MAX_WEEKS) {
                        st.dropped++;
                        continue;
                    }
                    if (!seen[w]) {
                        seen[w] = true;
                        weeks.push(w);
                    }
                }
            }
        }
        weeks.sort(function (a, b) { return a - b; });
        return weeks;
    }

    function rawTextOfLesson(lesson) {
        var st = lesson && lesson.scheduleText;
        if (!st || typeof st !== 'object') return '';
        if (st.dateTimePlaceText && st.dateTimePlaceText.text) return String(st.dateTimePlaceText.text);
        if (st.dateTimePlacePersonText && st.dateTimePlacePersonText.text) return String(st.dateTimePlacePersonText.text);
        if (st.dateTimeText && st.dateTimeText.text) return String(st.dateTimeText.text);
        return '';
    }

    function mergeIntervals(intervals) {
        intervals.sort(function (a, b) {
            if (a.start !== b.start) return a.start - b.start;
            return a.end - b.end;
        });
        var merged = [];
        for (var i = 0; i < intervals.length; i++) {
            var cur = intervals[i];
            if (!merged.length || cur.start > merged[merged.length - 1].end + 1) {
                merged.push({ start: cur.start, end: cur.end });
            } else if (cur.end > merged[merged.length - 1].end) {
                merged[merged.length - 1].end = cur.end;
            }
        }
        return merged;
    }

    // ---------- 开学日 ----------
    var sunVal = meta.weekStartOnSunday;
    var sundayFirst = sunVal === true || sunVal === 'true' || sunVal === 1 || sunVal === '1';
    var startDay = dayOf(meta.startDate);
    var endDay = dayOf(meta.endDate);
    var firstDay;
    var firstSource;
    var startAligned = false;
    if (startDay !== null) {
        firstDay = weekStartOf(startDay, sundayFirst);
        firstSource = 'meta';
        startAligned = firstDay !== startDay;
    } else {
        firstDay = weekStartOf(todayDay(), sundayFirst);
        firstSource = 'today';
    }

    // ---------- 学期名 ----------
    var rawTermLabel = text(term.label);
    var termName = rawTermLabel;
    var nameEstimated = false;
    if (!termName) {
        termName = SCHOOL_NAME + ' ' + inferTermName(firstDay);
        nameEstimated = true;
    }
    var termShown = nameEstimated ? termName : clipName(termName);

    // ---------- 第一遍：解析所有排课文本行 ----------
    var missingNameCount = 0;
    var unscheduledNames = [];
    var unparsedEntries = [];
    var trimmedNames = [];
    var allTrimmedNames = [];
    var placeholderRoomNames = [];
    var placeholderTeacherNames = [];
    var weekStats = { serial: 0, notes: 0, noteSample: '', orphan: 0, ambiguous: 0, ambiguousSample: '', dropped: 0 };

    var parsedItems = [];
    var maxCoursePeriod = 0;
    var reAnchor = /(星期[一二三四五六日天]|周[一二三四五六日天])\s+(?:第\s*)?([0-9]{1,2})(?:\s*[-~～－—–−至到]\s*(?:第\s*)?([0-9]{1,2}))?\s*节(?:\s+(.*))?$/;

    for (var li = 0; li < lessons.length; li++) {
        var lesson = lessons[li] || {};
        var rawCourseName = text(lesson.courseName);
        if (!rawCourseName || isPlaceholder(rawCourseName)) {
            missingNameCount++;
            continue;
        }
        var rawTeacher = text(lesson.teacher);
        var teacher = cleanTeacher(rawTeacher);
        var isPlaceholderTeacher = !!(rawTeacher && !teacher);

        var rawText = rawTextOfLesson(lesson);
        var splitLines = rawText ? rawText.split(/;\s*(?:\r?\n|\r|$)|\r?\n/) : [];
        var lines = [];
        for (var sli = 0; sli < splitLines.length; sli++) {
            var trimmedLine = text(splitLines[sli]);
            if (trimmedLine) lines.push(trimmedLine);
        }
        if (!lines.length) {
            addUnique(unscheduledNames, rawCourseName);
            continue;
        }

        var lessonItemCount = 0;
        var lessonDroppedCount = 0;
        var lessonUnparsedCount = 0;
        for (var lni = 0; lni < lines.length; lni++) {
            var line = lines[lni];
            var normalized = fullWidthToHalf(line);
            var m = reAnchor.exec(normalized);
            if (!m) {
                unparsedEntries.push({ course: rawCourseName, line: line });
                lessonUnparsedCount++;
                continue;
            }
            var weekPart = text(normalized.substring(0, m.index));
            var dayNum = DAY_MAP[m[1]] || 0;
            var sp = intOf(m[2]);
            var ep = m[3] ? intOf(m[3]) : sp;
            if (!weekPart || !(dayNum >= 1 && dayNum <= 7) || !sp || sp < 1 || !ep || ep < sp) {
                unparsedEntries.push({ course: rawCourseName, line: line });
                lessonUnparsedCount++;
                continue;
            }

            var lineSt = { serial: 0, notes: 0, noteSample: '', orphan: 0, ambiguous: 0, ambiguousSample: '', dropped: 0 };
            var weeks = parseWeeks(weekPart, lineSt);
            weekStats.serial += lineSt.serial;
            weekStats.notes += lineSt.notes;
            if (!weekStats.noteSample && lineSt.noteSample) weekStats.noteSample = lineSt.noteSample;
            weekStats.orphan += lineSt.orphan;
            weekStats.ambiguous += lineSt.ambiguous;
            if (!weekStats.ambiguousSample && lineSt.ambiguousSample) weekStats.ambiguousSample = lineSt.ambiguousSample;
            weekStats.dropped += lineSt.dropped;

            if (lineSt.dropped > 0) {
                addUnique(trimmedNames, rawCourseName);
                lessonDroppedCount += lineSt.dropped;
            }
            if (!weeks.length) {
                if (lineSt.dropped > 0) {
                    addUnique(allTrimmedNames, rawCourseName);
                } else {
                    unparsedEntries.push({ course: rawCourseName, line: line });
                    lessonUnparsedCount++;
                }
                continue;
            }

            var rawLoc = m[4] ? text(m[4]) : '';
            var location = cleanPlace(rawLoc);
            var isPlaceholderRoom = !!(rawLoc && !location);

            if (ep > maxCoursePeriod) maxCoursePeriod = ep;
            parsedItems.push({
                name: rawCourseName,
                teacher: teacher,
                isPlaceholderTeacher: isPlaceholderTeacher,
                day: dayNum,
                startPeriod: sp,
                endPeriod: ep,
                location: location,
                isPlaceholderRoom: isPlaceholderRoom,
                weeks: weeks
            });
            lessonItemCount++;
        }
        if (lessonItemCount === 0 && lessonUnparsedCount === 0 && lessonDroppedCount === 0) {
            addUnique(unscheduledNames, rawCourseName);
        }
    }

    if (!parsedItems.length) {
        throw new Error('教务系统返回的课程信息里没有可导入的上课安排，请到教务页面核对原课表。');
    }

    // ---------- 节次时间（内置 15 节表 + H3 顺推）----------
    var periodTimes = copyDefaultPeriods();
    var h3ExtendedRange = null;
    var h3StoppedAt = 0;
    if (maxCoursePeriod > periodTimes.length) {
        var extStart = periodTimes.length + 1;
        var prevEndMin = minutesOf(periodTimes[periodTimes.length - 1].end);
        for (var p = extStart; p <= maxCoursePeriod; p++) {
            var sMin = prevEndMin + 5;
            var eMin = sMin + 45;
            if (eMin > 1439) {
                h3StoppedAt = p - 1;
                break;
            }
            periodTimes.push({
                periodIndex: p,
                start: hhmmOfMinutes(sMin),
                end: hhmmOfMinutes(eMin)
            });
            prevEndMin = eMin;
        }
        if (periodTimes.length >= extStart) {
            h3ExtendedRange = { from: extStart, to: periodTimes.length };
        }
    }

    // ---------- 第二遍：按 (课程名, 教师) 分组，同周合并相邻/重叠节次，再按周次切极大段 ----------
    var periodOutSkippedCount = 0;
    var periodClampedCount = 0;
    var courseMap = {};
    var courseOrder = [];

    for (var pi = 0; pi < parsedItems.length; pi++) {
        var item = parsedItems[pi];
        var su = item.startPeriod;
        var eu = item.endPeriod;
        if (su > periodTimes.length) {
            periodOutSkippedCount++;
            continue;
        }
        if (eu > periodTimes.length) {
            eu = periodTimes.length;
            periodClampedCount++;
        }

        var cKey = item.name + SEP + (item.teacher || '');
        if (!courseMap[cKey]) {
            courseMap[cKey] = {
                name: item.name,
                teacher: item.teacher,
                isPlaceholderTeacher: false,
                isPlaceholderRoom: false,
                dayWeekMap: {},
                dayWeekOrder: []
            };
            courseOrder.push(cKey);
        }
        var cObj = courseMap[cKey];
        if (item.isPlaceholderTeacher) cObj.isPlaceholderTeacher = true;
        if (item.isPlaceholderRoom) cObj.isPlaceholderRoom = true;
        for (var wi = 0; wi < item.weeks.length; wi++) {
            var wk = item.weeks[wi];
            var dwKey = [item.day, item.location || '', wk].join(SEP);
            if (!cObj.dayWeekMap[dwKey]) {
                cObj.dayWeekMap[dwKey] = {
                    day: item.day,
                    location: item.location,
                    week: wk,
                    intervals: []
                };
                cObj.dayWeekOrder.push(dwKey);
            }
            cObj.dayWeekMap[dwKey].intervals.push({ start: su, end: eu });
        }
    }

    var courses = [];
    var maxWeek = 0;
    var noTeacherNames = [];
    var noRoomNames = [];

    for (var ci = 0; ci < courseOrder.length; ci++) {
        var course = courseMap[courseOrder[ci]];
        var slotMap = {};
        var slotOrder = [];

        for (var dwi = 0; dwi < course.dayWeekOrder.length; dwi++) {
            var dw = course.dayWeekMap[course.dayWeekOrder[dwi]];
            var merged = mergeIntervals(dw.intervals);
            for (var mi = 0; mi < merged.length; mi++) {
                var iv = merged[mi];
                var sKey = [dw.day, iv.start, iv.end, dw.location || ''].join(SEP);
                if (!slotMap[sKey]) {
                    slotMap[sKey] = {
                        day: dw.day,
                        startPeriod: iv.start,
                        endPeriod: iv.end,
                        location: dw.location,
                        weeks: []
                    };
                    slotOrder.push(sKey);
                }
                addUnique(slotMap[sKey].weeks, dw.week);
            }
        }

        var blocks = [];
        var missingRoom = false;
        for (var si = 0; si < slotOrder.length; si++) {
            var slot = slotMap[slotOrder[si]];
            slot.weeks.sort(function (a, b) { return a - b; });
            var runs = runsOf(slot.weeks);
            for (var ri = 0; ri < runs.length; ri++) {
                var run = runs[ri];
                if (run.end > maxWeek) maxWeek = run.end;
                if (!slot.location) missingRoom = true;
                blocks.push({
                    dayOfWeek: slot.day,
                    startPeriod: slot.startPeriod,
                    endPeriod: slot.endPeriod,
                    startWeek: run.start,
                    endWeek: run.end,
                    weekType: run.weekType,
                    location: slot.location
                });
            }
        }
        if (!blocks.length) continue;

        blocks.sort(function (a, b) {
            if (a.dayOfWeek !== b.dayOfWeek) return a.dayOfWeek - b.dayOfWeek;
            if (a.startPeriod !== b.startPeriod) return a.startPeriod - b.startPeriod;
            if (a.endPeriod !== b.endPeriod) return a.endPeriod - b.endPeriod;
            return a.startWeek - b.startWeek;
        });

        if (course.isPlaceholderTeacher) {
            addUnique(placeholderTeacherNames, course.name);
        } else if (!course.teacher) {
            addUnique(noTeacherNames, course.name);
        }
        if (course.isPlaceholderRoom) {
            addUnique(placeholderRoomNames, course.name);
        } else if (missingRoom) {
            addUnique(noRoomNames, course.name);
        }
        courses.push({
            name: course.name,
            teacher: course.teacher,
            note: null,
            blocks: blocks
        });
    }

    if (!courses.length) {
        throw new Error('教务系统返回的课程信息里没有可导入的上课安排（可能全部超过第 30 周或可用节次范围），请到教务页面核对原课表。');
    }

    // ---------- 总周数 ----------
    var hasCalendar = startDay !== null && endDay !== null && endDay >= startDay;
    var calendarWeeks = hasCalendar ? Math.max(1, Math.ceil((endDay - startDay) / 7)) : 0;
    var totalWeeks = hasCalendar ? calendarWeeks : DEFAULT_TOTAL_WEEKS;
    var clampedFrom = 0;
    if (totalWeeks > MAX_WEEKS) {
        clampedFrom = totalWeeks;
        totalWeeks = MAX_WEEKS;
    }
    var raised = maxWeek > totalWeeks;
    if (raised) totalWeeks = maxWeek;

    // ---------- 核对提醒 ----------
    if (term.pickedBy === 'first') {
        pushWarning('教务页面没有标出当前学期，已取学期列表里的第一个「' + termShown +
            '」；如果不对，请在教务页面切到目标学期后重新提取。');
    }
    if (semesterCount > 1) {
        pushWarning('本次只导入了「' + termShown + '」；学期列表里还有 ' + (semesterCount - 1) +
            ' 个学期，需要导入别的学期请在教务页面切过去再点「提取课表」。');
    }
    if (nameEstimated) {
        pushWarning('教务没有给出学期名称，已写成「' + termName + '」，可在学期管理里改成学校实际学期名。');
    }
    if (firstSource === 'today') {
        pushWarning('教务没有给出开学日期，已按今天所在这一周的' + (sundayFirst ? '周日' : '周一') +
            '（' + isoOfDay(firstDay) + '）作为第 1 周，请在学期管理里改成学校实际开学日。');
    } else if (startAligned) {
        pushWarning('教务给的开学日期（' + isoOfDay(startDay) + '）不是' + (sundayFirst ? '周日' : '周一') +
            '，已对齐到当周' + (sundayFirst ? '周日' : '周一') + ' ' + isoOfDay(firstDay) + ' 作为第 1 周起点，请在学期管理里核对。');
    }

    if (h3ExtendedRange) {
        var rangeLabel = h3ExtendedRange.from === h3ExtendedRange.to
            ? ('第 ' + h3ExtendedRange.from + ' 节')
            : ('第 ' + h3ExtendedRange.from + '~' + h3ExtendedRange.to + ' 节');
        pushWarning('课表用到了超出 15 节默认节次时间的' + rangeLabel + '，已按课间 5 分钟、每节 45 分钟顺推补齐，请在学期管理里核对节次时间。');
    }
    if (h3StoppedAt) {
        pushWarning('第 ' + (h3StoppedAt + 1) + ' 节起顺推时间已超过当天 23:59，已停止继续顺推，请在学期管理里手动补齐晚间节次。');
    }
    if (periodClampedCount > 0) {
        pushWarning('有 ' + periodClampedCount + ' 条上课安排的结束节次超出了可用节次范围，已按最后一节截断导入，请核对原课表。');
    }
    if (periodOutSkippedCount > 0) {
        pushWarning('有 ' + periodOutSkippedCount + ' 条上课安排的开始节次超出了当天可用节次范围，已跳过，请核对原课表。');
    }

    if (missingNameCount > 0) {
        pushWarning('有 ' + missingNameCount + ' 门课缺少课程名称，已跳过，如发现少课请核对原课表。');
    }
    if (unscheduledNames.length > 0) {
        pushWarning('另有 ' + unscheduledNames.length + ' 门课教务没有提供上课安排（例如' + namesPhrase(unscheduledNames) +
            '），这些课没有导入。');
    }
    for (var ui = 0; ui < unparsedEntries.length; ui++) {
        var ue = unparsedEntries[ui];
        pushWarning('课程「' + clipName(ue.course) + '」有一行上课安排无法识别（原文「' + clipName(ue.line) + '」），已跳过，请到教务页面核对原课表。');
    }

    if (weekStats.serial > 0) {
        pushWarning('有 ' + weekStats.serial + ' 处周次里的纯数字括号（如教学班序号）已忽略，请核对相关课程周次。');
    }
    if (weekStats.notes > 0) {
        pushWarning('有 ' + weekStats.notes + ' 处周次里的括号备注（如「' + clipName(weekStats.noteSample) + '」）已忽略，请核对相关课程周次。');
    }
    if (weekStats.orphan > 0) {
        pushWarning('有 ' + weekStats.orphan + ' 处单双周标记找不到对应的周次数字，已忽略，请核对相关课程周次。');
    }
    if (weekStats.ambiguous > 0) {
        pushWarning('有 ' + weekStats.ambiguous + ' 处周次里的单双周标记互相冲突（如「' + clipName(weekStats.ambiguousSample) +
            '」），已按每周都上处理，请核对导入结果。');
    }

    if (placeholderTeacherNames.length > 0) {
        pushWarning('有 ' + placeholderTeacherNames.length + ' 门课的教师为占位文字（例如' + namesPhrase(placeholderTeacherNames) +
            '），已留空，可在「编辑课程」里补上。');
    }
    if (placeholderRoomNames.length > 0) {
        pushWarning('有 ' + placeholderRoomNames.length + ' 门课的教室为占位文字（例如' + namesPhrase(placeholderRoomNames) +
            '），已留空，可在「编辑课程」里补上。');
    }
    if (noTeacherNames.length > 0) {
        pushWarning('有 ' + noTeacherNames.length + ' 门课没有教师信息，已留空（例如' + namesPhrase(noTeacherNames) +
            '），可在「编辑课程」里补上。');
    }
    if (noRoomNames.length > 0) {
        pushWarning('有 ' + noRoomNames.length + ' 门课没有教室信息，已留空（例如' + namesPhrase(noRoomNames) +
            '），可在「编辑课程」里补上。');
    }

    if (trimmedNames.length > 0) {
        pushWarning('有 ' + trimmedNames.length + ' 门课在第 ' + MAX_WEEKS + ' 周以后有安排，超出部分没有导入（例如' +
            namesPhrase(trimmedNames) + '）。');
    }
    if (allTrimmedNames.length > 0) {
        pushWarning('另有 ' + allTrimmedNames.length + ' 门课的部分或全部安排都在第 ' + MAX_WEEKS + ' 周以后，这些安排没有导入（例如' +
            namesPhrase(allTrimmedNames) + '）。');
    }

    if (!hasCalendar && !raised) {
        pushWarning('教务没有给出完整的学期起止日期，学期总周数暂按 20 周导入（课表最晚排到第 ' + maxWeek +
            ' 周），请在学期管理里核对。');
    } else if (raised) {
        var why = hasCalendar
            ? ('教务给的学期起止日期只能数出 ' + calendarWeeks + ' 周')
            : '教务没有给出完整的学期起止日期，原本按 20 周算';
        pushWarning(why + '，但课表有安排落在第 ' + maxWeek + ' 周，学期总周数已按 ' + maxWeek + ' 周导入，请在学期管理里核对。');
    }
    if (clampedFrom) {
        pushWarning('教务给的学期跨了 ' + clampedFrom + ' 周，超过本应用 ' + MAX_WEEKS +
            ' 周上限，学期总周数按 ' + MAX_WEEKS + ' 周导入，请在学期管理里核对。');
    }

    var finalWarnings = warnings;
    if (warnings.length > MAX_WARNINGS) {
        finalWarnings = warnings.slice(0, MAX_WARNINGS - 1);
        finalWarnings.push('另有 ' + (warnings.length - (MAX_WARNINGS - 1)) + ' 条提醒没有显示，请到教务页面核对原课表。');
    }

    return JSON.stringify({
        specVersion: 1,
        kind: 'schedule',
        ocrAssisted: false,
        warnings: finalWarnings,
        terms: [
            {
                name: termName,
                firstDay: isoOfDay(firstDay),
                totalWeeks: totalWeeks,
                periodTimes: periodTimes,
                courses: courses
            }
        ]
    });
})()
