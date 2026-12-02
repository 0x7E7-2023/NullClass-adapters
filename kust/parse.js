(function () {
    // 昆明理工大学课表解析（树维 for-std 平台，datum + print 双路径）—— extract.js 原始数据 -> 空课课表载荷。
    // 移植自 shiguang_warehouse 的 KUST/kust.js（MIT，作者 ZGxudQ）
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse
    //   上游快照：30a1a15（2026-12-01），本校脚本最后一次修改 056ca0a（2026-11-21）
    //
    // 解析规则：
    //   1. 节次时间：逐行校验在线 courseUnitList，先跳过 indexNo <= 0 或非正整数的休息行并记入提醒；
    //      剩余行按 indexNo 升序须从 1..N 连续、起止时间合法且 prevEnd <= curStart。
    //      在线节次不合法或短于课程最大节次时回落到上游 13 节默认表并提醒；超出 13 节按课间 5 分钟、每节 45 分钟顺推（越过 23:59 即停）并提醒。
    //   2. 路径 A（datum）：仅处理已公开教学班（publishedIds）；按 (lessonId, day, week, startPeriod, endPeriod) 合并多教师（排序顿号拼接，缺时回落 lesson.teacherNames）
    //      与多教室（排序斜杠拼接）；节次匹配先包含、再最接近（<= 60 分钟，算近似并提醒）、超 60 分钟跳过并提醒；课程分组键含教师（同课不同师分开保留）。
    //   3. 路径 B（print）：用 indexLessons 核对 lessonId 或唯一 lessonCode 且须在 publishedIds 内，核对不上跳过并提醒；
    //      教师剥末尾数字工号并顿号拼接，地点 [campus, room] 空格拼接；课程分组键含教师。
    //   4. 教师/地点占位词（未知/待定/暂无/无 及带教师/老师/教室/地点后缀）回落或转 null；开学日按 weekStartOnSunday 对齐周日或周一，
    //      缺失按 today 所在周起始日推算并提醒；总周数有 endDate 按校历，否则 20 周并提醒，课表更晚抬高，上限 30 周。
    //   5. 提醒每条 <= 200 字（所有动态原文先截到 20 字），超过 20 条时前 19 条照常展示，第 20 条替换为准确的剩余条数汇总。

    var data = JSON.parse(typeof __ncInput !== 'undefined' ? __ncInput : '{}');
    var mode = data.mode === 'print' ? 'print' : 'datum';
    var term = data.term || {};
    var meta = data.semesterMeta || {};
    var semesterCount = (data.semesters || []).length;
    var courseUnitList = Array.isArray(data.courseUnitList) ? data.courseUnitList : [];

    var SCHOOL_NAME = '昆明理工大学';
    var MAX_WEEKS = 30;
    var DEFAULT_TOTAL_WEEKS = 20;
    var NEAREST_MINUTES = 60;
    var MAX_WARNINGS = 20;
    var MAX_WARNING_TEXT = 200;
    var MAX_NAME_TEXT = 20;
    var SEP = String.fromCharCode(0);
    var DAY_NAMES = ['', '一', '二', '三', '四', '五', '六', '日'];

    // 上游 KUST/kust.js lines 12-26 的 13 节默认节次时间
    var DEFAULT_PERIODS = [
        { periodIndex: 1, start: '08:00', end: '08:45' },
        { periodIndex: 2, start: '08:50', end: '09:35' },
        { periodIndex: 3, start: '09:50', end: '10:35' },
        { periodIndex: 4, start: '10:40', end: '11:25' },
        { periodIndex: 5, start: '11:30', end: '12:15' },
        { periodIndex: 6, start: '13:30', end: '14:15' },
        { periodIndex: 7, start: '14:20', end: '15:05' },
        { periodIndex: 8, start: '15:10', end: '15:55' },
        { periodIndex: 9, start: '16:10', end: '16:55' },
        { periodIndex: 10, start: '17:00', end: '17:45' },
        { periodIndex: 11, start: '17:50', end: '18:35' },
        { periodIndex: 12, start: '19:30', end: '20:15' },
        { periodIndex: 13, start: '20:20', end: '21:05' }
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
        return /^(未知|暂无|待定|无)(教师|老师|教室|地点)?$/.test(s);
    }

    function cleanTeacher(value) {
        var s = text(value);
        if (!s || isPlaceholder(s)) return null;
        while (/\s*[（(][0-9]+[）)]\s*$/.test(s)) {
            s = text(s.replace(/\s*[（(][0-9]+[）)]\s*$/, ''));
        }
        if (!s || isPlaceholder(s)) return null;
        return s;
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

    // 兼容 "800" / "0800" / "8:00" / "08:00" / "8:00:00" / "08:00:00"
    function fmtTime(value) {
        var raw = text(value);
        if (!raw) return null;
        var m = /^(\d{1,2}):([0-5]\d)(?::[0-5]\d)?$/.exec(raw);
        var hour, minute;
        if (m) {
            hour = intOf(m[1]);
            minute = intOf(m[2]);
        } else if (/^\d{1,4}$/.test(raw)) {
            var padded = ('0000' + raw).slice(-4);
            hour = intOf(padded.slice(0, 2));
            minute = intOf(padded.slice(2, 4));
        } else {
            return null;
        }
        if (hour === null || minute === null || hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
        return pad2(hour) + ':' + pad2(minute);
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

    // ---------- 在线节次表校验 ----------
    var onlineRows = [];
    var restRowsCount = 0;
    var layoutCorrupt = false;
    for (var ui = 0; ui < courseUnitList.length; ui++) {
        var unit = courseUnitList[ui] || {};
        var uIdx = positiveInt(unit.indexNo);
        if (uIdx <= 0) {
            restRowsCount++;
            continue;
        }
        var uStart = fmtTime(unit.startTime);
        var uEnd = fmtTime(unit.endTime);
        if (!uStart || !uEnd || minutesOf(uStart) >= minutesOf(uEnd)) {
            layoutCorrupt = true;
            continue;
        }
        onlineRows.push({ periodIndex: uIdx, start: uStart, end: uEnd });
    }
    var onlineValid = !layoutCorrupt && onlineRows.length > 0;
    if (onlineValid) {
        onlineRows.sort(function (a, b) { return a.periodIndex - b.periodIndex; });
        for (var uk = 0; uk < onlineRows.length; uk++) {
            if (onlineRows[uk].periodIndex !== uk + 1) {
                onlineValid = false;
                break;
            }
            if (uk > 0 && minutesOf(onlineRows[uk - 1].end) > minutesOf(onlineRows[uk].start)) {
                onlineValid = false;
                break;
            }
        }
    }
    var layoutHadEntries = courseUnitList.length > 0;

    // ---------- 解析前置准备（print 先定 maxPeriod 与节次表）----------
    var periodTimes;
    var usedDefaultTable = false;
    var layoutRejectReason = '';
    var h3ExtendedRange = null;
    var h3StoppedAt = 0;

    var unpublishedCount = positiveInt(data.unpublishedCount);
    var courses = [];
    var maxWeek = 0;
    var noTeacherNames = [];
    var noRoomNames = [];
    var trimmedNames = [];

    // datum 专属统计
    var skipDatum = { lesson: 0, name: 0, day: 0, time: 0, weeks: 0 };
    var timeDropped = { count: 0, names: [] };
    var approx = { count: 0, first: null };
    var unscheduled = [];

    // print 专属统计
    var unverifiedCount = 0;
    var ambiguousCodeCount = 0;
    var skipPrint = { name: 0, day: 0, unit: 0, weeks: 0 };
    var printUnitOutSkipped = 0;
    var printUnitClamped = 0;

    if (mode === 'print') {
        var indexedIds = Array.isArray(data.indexedIds) ? data.indexedIds : [];
        var publishedIds = Array.isArray(data.publishedIds) ? data.publishedIds : [];
        var indexLessons = Array.isArray(data.indexLessons) ? data.indexLessons : [];
        var activities = Array.isArray(data.activities) ? data.activities : [];

        if (!activities.length) {
            throw new Error('教务没有返回任何排课记录：这个学期可能还没排课，或者教务系统换了页面内容。');
        }

        var indexedSet = {};
        for (var ii = 0; ii < indexedIds.length; ii++) {
            indexedSet[String(indexedIds[ii])] = true;
        }
        var publishedSet = {};
        for (var pi = 0; pi < publishedIds.length; pi++) {
            publishedSet[String(publishedIds[pi])] = true;
        }
        var idsByCode = {};
        for (var ili = 0; ili < indexLessons.length; ili++) {
            var il = indexLessons[ili] || {};
            var ilId = il.id !== undefined && il.id !== null ? String(il.id) : '';
            var ilCode = text(il.code);
            if (!ilId || !ilCode) continue;
            if (!indexedIds.length) indexedSet[ilId] = true;
            if (!indexedSet[ilId]) continue;
            if (idsByCode[ilCode] === undefined) {
                idsByCode[ilCode] = ilId;
            } else if (idsByCode[ilCode] !== ilId) {
                idsByCode[ilCode] = false;
            }
        }

        // 先核对与清洗每条 activity，以得到真实的 maxCoursePeriod
        var validActivities = [];
        var maxCoursePeriod = 0;
        var seenPrintUnpub = {};
        for (var ai = 0; ai < activities.length; ai++) {
            var act = activities[ai] || {};
            var rawActId = act.lessonId !== undefined && act.lessonId !== null ? String(act.lessonId) : '';
            var rawActCode = text(act.lessonCode);
            var resolvedId = null;
            if (rawActId && indexedSet[rawActId]) {
                resolvedId = rawActId;
            } else if (rawActCode && typeof idsByCode[rawActCode] === 'string') {
                resolvedId = idsByCode[rawActCode];
            } else if (rawActCode && idsByCode[rawActCode] === false) {
                ambiguousCodeCount++;
                continue;
            }
            if (!resolvedId) {
                unverifiedCount++;
                continue;
            }
            if (!publishedSet[resolvedId]) {
                if (!seenPrintUnpub[resolvedId]) seenPrintUnpub[resolvedId] = true;
                continue;
            }
            var actName = text(act.courseName);
            if (!actName) {
                skipPrint.name++;
                continue;
            }
            var actDay = positiveInt(act.weekday);
            if (!(actDay >= 1 && actDay <= 7)) {
                skipPrint.day++;
                continue;
            }
            var actStart = positiveInt(act.startUnit);
            var actEnd = positiveInt(act.endUnit);
            if (!actStart || actEnd < actStart) {
                skipPrint.unit++;
                continue;
            }
            var rawWks = Array.isArray(act.weekIndexes) ? act.weekIndexes : [];
            var actWeeks = [];
            for (var wi = 0; wi < rawWks.length; wi++) {
                var wNum = positiveInt(rawWks[wi]);
                if (wNum > 0) addUnique(actWeeks, wNum);
            }
            if (!actWeeks.length) {
                skipPrint.weeks++;
                continue;
            }

            if (actEnd > maxCoursePeriod) maxCoursePeriod = actEnd;

            var rawTeachers = Array.isArray(act.teachers) ? act.teachers : [];
            var cleanTeachers = [];
            for (var ti = 0; ti < rawTeachers.length; ti++) {
                var ct = cleanTeacher(rawTeachers[ti]);
                if (ct) addUnique(cleanTeachers, ct);
            }
            var actTeacher = cleanTeachers.length ? cleanTeachers.join('、') : null;

            var campusPart = cleanPlace(act.campus);
            var roomPart = cleanPlace(act.room);
            var placeParts = [];
            if (campusPart) placeParts.push(campusPart);
            if (roomPart) placeParts.push(roomPart);
            var actPlace = placeParts.length ? placeParts.join(' ') : null;

            validActivities.push({
                lessonId: resolvedId,
                name: actName,
                teacher: actTeacher,
                location: actPlace,
                day: actDay,
                startUnit: actStart,
                endUnit: actEnd,
                weeks: actWeeks
            });
        }

        if (!validActivities.length) {
            throw new Error('教务返回了 ' + activities.length + ' 条排课记录，但都没有可导入的课程安排，请到教务页面核对后再提取。');
        }

        if (onlineValid && onlineRows.length >= maxCoursePeriod) {
            periodTimes = onlineRows;
        } else {
            usedDefaultTable = true;
            if (layoutHadEntries) {
                if (!onlineValid) {
                    layoutRejectReason = 'invalid';
                } else {
                    layoutRejectReason = 'short';
                }
            }
            periodTimes = copyDefaultPeriods();
        }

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

        var printCourseMap = {};
        var printCourseOrder = [];
        for (var vai = 0; vai < validActivities.length; vai++) {
            var va = validActivities[vai];
            var su = va.startUnit;
            var eu = va.endUnit;
            if (su > periodTimes.length) {
                printUnitOutSkipped++;
                continue;
            }
            if (eu > periodTimes.length) {
                eu = periodTimes.length;
                printUnitClamped++;
            }
            var pCourseKey = va.lessonId + SEP + (va.teacher || '');
            if (!printCourseMap[pCourseKey]) {
                printCourseMap[pCourseKey] = {
                    name: va.name,
                    teacher: va.teacher,
                    slots: {},
                    slotOrder: []
                };
                printCourseOrder.push(pCourseKey);
            }
            var pCourse = printCourseMap[pCourseKey];
            var pSlotKey = [va.day, su, eu, va.location || ''].join(SEP);
            if (!pCourse.slots[pSlotKey]) {
                pCourse.slots[pSlotKey] = {
                    day: va.day,
                    startPeriod: su,
                    endPeriod: eu,
                    location: va.location,
                    weeks: []
                };
                pCourse.slotOrder.push(pSlotKey);
            }
            var pSlotWeeks = pCourse.slots[pSlotKey].weeks;
            for (var pwi = 0; pwi < va.weeks.length; pwi++) {
                addUnique(pSlotWeeks, va.weeks[pwi]);
            }
        }

        for (var pci = 0; pci < printCourseOrder.length; pci++) {
            var pcKey = printCourseOrder[pci];
            var pcObj = printCourseMap[pcKey];
            var pBlocks = [];
            var pTrimmed = false;
            var pMissingRoom = false;
            for (var psi = 0; psi < pcObj.slotOrder.length; psi++) {
                var pSlot = pcObj.slots[pcObj.slotOrder[psi]];
                pSlot.weeks.sort(function (a, b) { return a - b; });
                var pKept = [];
                for (var pwk = 0; pwk < pSlot.weeks.length; pwk++) {
                    if (pSlot.weeks[pwk] <= MAX_WEEKS) pKept.push(pSlot.weeks[pwk]);
                    else pTrimmed = true;
                }
                var pRuns = runsOf(pKept);
                for (var pri = 0; pri < pRuns.length; pri++) {
                    var pRun = pRuns[pri];
                    if (pRun.end > maxWeek) maxWeek = pRun.end;
                    if (!pSlot.location) pMissingRoom = true;
                    pBlocks.push({
                        dayOfWeek: pSlot.day,
                        startPeriod: pSlot.startPeriod,
                        endPeriod: pSlot.endPeriod,
                        startWeek: pRun.start,
                        endWeek: pRun.end,
                        weekType: pRun.weekType,
                        location: pSlot.location
                    });
                }
            }
            if (pTrimmed) addUnique(trimmedNames, pcObj.name);
            if (!pBlocks.length) continue;
            pBlocks.sort(function (a, b) {
                if (a.dayOfWeek !== b.dayOfWeek) return a.dayOfWeek - b.dayOfWeek;
                if (a.startPeriod !== b.startPeriod) return a.startPeriod - b.startPeriod;
                if (a.endPeriod !== b.endPeriod) return a.endPeriod - b.endPeriod;
                return a.startWeek - b.startWeek;
            });
            if (!pcObj.teacher) addUnique(noTeacherNames, pcObj.name);
            if (pMissingRoom) addUnique(noRoomNames, pcObj.name);
            courses.push({
                name: pcObj.name,
                teacher: pcObj.teacher,
                note: null,
                blocks: pBlocks
            });
        }
    } else {
        // ---------- 路径 A：datum ----------
        var lessonList = Array.isArray(data.lessonList) ? data.lessonList : [];
        var scheduleList = Array.isArray(data.scheduleList) ? data.scheduleList : [];
        var dPublishedIds = Array.isArray(data.publishedIds) ? data.publishedIds : [];

        if (!scheduleList.length) {
            throw new Error('教务没有返回任何排课记录：这个学期可能还没排课，或者教务系统换了页面内容。');
        }

        if (onlineValid) {
            periodTimes = onlineRows;
        } else {
            usedDefaultTable = true;
            if (layoutHadEntries) layoutRejectReason = 'invalid';
            periodTimes = copyDefaultPeriods();
        }

        var dPublishedSet = {};
        for (var dpi = 0; dpi < dPublishedIds.length; dpi++) {
            dPublishedSet[String(dPublishedIds[dpi])] = true;
        }
        var hasExplicitPublished = dPublishedIds.length > 0;

        var lessonById = {};
        var unnamedLessonIds = {};
        var lessonOrder = [];
        for (var dli = 0; dli < lessonList.length; dli++) {
            var dl = lessonList[dli] || {};
            var dlId = dl.id !== undefined && dl.id !== null ? String(dl.id) : '';
            if (!dlId) continue;
            if (hasExplicitPublished && !dPublishedSet[dlId]) continue;
            var dlName = text(dl.courseName) || text(dl.name);
            if (!dlName) {
                unnamedLessonIds[dlId] = true;
                continue;
            }
            var rawT = Array.isArray(dl.teacherNames) ? dl.teacherNames : [];
            var cleanT = [];
            for (var dti = 0; dti < rawT.length; dti++) {
                var ctn = cleanTeacher(rawT[dti]);
                if (ctn) addUnique(cleanT, ctn);
            }
            lessonById[dlId] = { name: dlName, teachers: cleanT };
            lessonOrder.push(dlId);
        }

        var units = [];
        for (var pui = 0; pui < periodTimes.length; pui++) {
            units.push({
                periodIndex: periodTimes[pui].periodIndex,
                start: minutesOf(periodTimes[pui].start),
                end: minutesOf(periodTimes[pui].end)
            });
        }

        function sectionsOf(startMin, endMin) {
            var first = null;
            var last = null;
            for (var i = 0; i < units.length; i++) {
                if (units[i].start >= startMin && units[i].end <= endMin) {
                    if (first === null) first = units[i];
                    last = units[i];
                }
            }
            if (first !== null) {
                var exact = first.start === startMin && last.end === endMin;
                return { start: first.periodIndex, end: last.periodIndex, approx: !exact };
            }
            var best = null;
            var bestGap = Infinity;
            for (var j = 0; j < units.length; j++) {
                var gap = Math.abs(units[j].start - startMin);
                if (gap < bestGap) {
                    bestGap = gap;
                    best = units[j];
                }
            }
            if (best && bestGap <= NEAREST_MINUTES) {
                return { start: best.periodIndex, end: best.periodIndex, approx: true };
            }
            return null;
        }

        var scheduledLessons = {};
        var sessions = {};
        var sessionOrder = [];
        for (var si = 0; si < scheduleList.length; si++) {
            var s = scheduleList[si] || {};
            var sId = s.lessonId !== undefined && s.lessonId !== null ? String(s.lessonId) : '';
            if (hasExplicitPublished && !dPublishedSet[sId]) continue;
            var lInfo = lessonById[sId];
            if (!lInfo) {
                if (unnamedLessonIds[sId]) skipDatum.name++;
                else skipDatum.lesson++;
                continue;
            }
            scheduledLessons[sId] = true;
            if (!lInfo.name) {
                skipDatum.name++;
                continue;
            }
            var sDay = positiveInt(s.weekday);
            if (!(sDay >= 1 && sDay <= 7)) {
                skipDatum.day++;
                continue;
            }
            var sStartHM = fmtTime(s.startTime);
            var sEndHM = fmtTime(s.endTime);
            if (!sStartHM || !sEndHM || minutesOf(sStartHM) >= minutesOf(sEndHM)) {
                skipDatum.time++;
                continue;
            }
            var sWeek = positiveInt(s.weekIndex);
            if (!(sWeek >= 1)) {
                skipDatum.weeks++;
                continue;
            }
            var secs = sectionsOf(minutesOf(sStartHM), minutesOf(sEndHM));
            if (!secs) {
                timeDropped.count++;
                addUnique(timeDropped.names, lInfo.name);
                continue;
            }
            if (secs.approx) {
                approx.count++;
                if (!approx.first) {
                    approx.first = {
                        name: lInfo.name,
                        day: sDay,
                        startHM: sStartHM,
                        endHM: sEndHM,
                        section: secs.start === secs.end
                            ? ('第 ' + secs.start + ' 节')
                            : ('第 ' + secs.start + '~' + secs.end + ' 节')
                    };
                }
            }

            // 同 (lessonId, day, week, startPeriod, endPeriod) 合并多教师与多教室
            var sessKey = [sId, sDay, sWeek, secs.start, secs.end].join(SEP);
            if (!sessions[sessKey]) {
                sessions[sessKey] = {
                    lessonId: sId,
                    name: lInfo.name,
                    day: sDay,
                    week: sWeek,
                    startPeriod: secs.start,
                    endPeriod: secs.end,
                    teachers: [],
                    rooms: []
                };
                sessionOrder.push(sessKey);
            }
            var sess = sessions[sessKey];
            var stName = cleanTeacher(s.personName);
            if (stName) addUnique(sess.teachers, stName);
            var srName = cleanPlace(s.roomName);
            if (srName) addUnique(sess.rooms, srName);
        }

        // 会话 -> 按 (lessonId, teacher) 分组（分组键含教师）
        var dCourseMap = {};
        var dCourseOrder = [];
        for (var soi = 0; soi < sessionOrder.length; soi++) {
            var ss = sessions[sessionOrder[soi]];
            var mergedTeachers = ss.teachers.length
                ? ss.teachers.slice().sort()
                : (lessonById[ss.lessonId].teachers.length ? lessonById[ss.lessonId].teachers.slice().sort() : []);
            var finalTeacher = mergedTeachers.length ? mergedTeachers.join('、') : null;
            var mergedRooms = ss.rooms.length ? ss.rooms.slice().sort() : [];
            var finalRoom = mergedRooms.length ? mergedRooms.join(' / ') : null;

            var dCourseKey = ss.lessonId + SEP + (finalTeacher || '');
            if (!dCourseMap[dCourseKey]) {
                dCourseMap[dCourseKey] = {
                    name: ss.name,
                    teacher: finalTeacher,
                    slots: {},
                    slotOrder: []
                };
                dCourseOrder.push(dCourseKey);
            }
            var dCourse = dCourseMap[dCourseKey];
            var dSlotKey = [ss.day, ss.startPeriod, ss.endPeriod, finalRoom || ''].join(SEP);
            if (!dCourse.slots[dSlotKey]) {
                dCourse.slots[dSlotKey] = {
                    day: ss.day,
                    startPeriod: ss.startPeriod,
                    endPeriod: ss.endPeriod,
                    location: finalRoom,
                    weeks: []
                };
                dCourse.slotOrder.push(dSlotKey);
            }
            addUnique(dCourse.slots[dSlotKey].weeks, ss.week);
        }

        for (var dci = 0; dci < dCourseOrder.length; dci++) {
            var dcKey = dCourseOrder[dci];
            var dcObj = dCourseMap[dcKey];
            var dBlocks = [];
            var dTrimmed = false;
            var dMissingRoom = false;
            for (var dsi = 0; dsi < dcObj.slotOrder.length; dsi++) {
                var dSlot = dcObj.slots[dcObj.slotOrder[dsi]];
                dSlot.weeks.sort(function (a, b) { return a - b; });
                var dKept = [];
                for (var dwk = 0; dwk < dSlot.weeks.length; dwk++) {
                    if (dSlot.weeks[dwk] <= MAX_WEEKS) dKept.push(dSlot.weeks[dwk]);
                    else dTrimmed = true;
                }
                var dRuns = runsOf(dKept);
                for (var dri = 0; dri < dRuns.length; dri++) {
                    var dRun = dRuns[dri];
                    if (dRun.end > maxWeek) maxWeek = dRun.end;
                    if (!dSlot.location) dMissingRoom = true;
                    dBlocks.push({
                        dayOfWeek: dSlot.day,
                        startPeriod: dSlot.startPeriod,
                        endPeriod: dSlot.endPeriod,
                        startWeek: dRun.start,
                        endWeek: dRun.end,
                        weekType: dRun.weekType,
                        location: dSlot.location
                    });
                }
            }
            if (dTrimmed) addUnique(trimmedNames, dcObj.name);
            if (!dBlocks.length) continue;
            dBlocks.sort(function (a, b) {
                if (a.dayOfWeek !== b.dayOfWeek) return a.dayOfWeek - b.dayOfWeek;
                if (a.startPeriod !== b.startPeriod) return a.startPeriod - b.startPeriod;
                if (a.endPeriod !== b.endPeriod) return a.endPeriod - b.endPeriod;
                return a.startWeek - b.startWeek;
            });
            if (!dcObj.teacher) addUnique(noTeacherNames, dcObj.name);
            if (dMissingRoom) addUnique(noRoomNames, dcObj.name);
            courses.push({
                name: dcObj.name,
                teacher: dcObj.teacher,
                note: null,
                blocks: dBlocks
            });
        }

        for (var uli = 0; uli < lessonOrder.length; uli++) {
            if (scheduledLessons[lessonOrder[uli]] !== true) {
                unscheduled.push(lessonById[lessonOrder[uli]].name);
            }
        }
    }

    if (!courses.length) {
        throw new Error('教务返回了排课记录，但没有一条能导入（可能时间对不上节次或全部超出 30 周），请到教务页面核对原课表。');
    }

    // ---------- 总周数 ----------
    var hasCalendar = startDay !== null && endDay !== null && endDay >= firstDay;
    var calendarWeeks = hasCalendar ? Math.ceil((endDay - firstDay + 1) / 7) : 0;
    var totalWeeks = hasCalendar ? calendarWeeks : DEFAULT_TOTAL_WEEKS;
    var raised = maxWeek > totalWeeks;
    if (raised) totalWeeks = maxWeek;
    var clampedFrom = 0;
    if (totalWeeks > MAX_WEEKS) {
        clampedFrom = totalWeeks;
        totalWeeks = MAX_WEEKS;
    }

    // ---------- 核对提示 ----------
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
        pushWarning('教务没有给出开学日期，已按今天所在这一周（从 ' + isoOfDay(firstDay) +
            ' 起）作为第 1 周，请在学期管理里改成学校实际开学日。');
    } else if (startAligned) {
        pushWarning('教务给的开学日期（' + isoOfDay(startDay) + '）不是' + (sundayFirst ? '周日' : '周一') +
            '，已对齐到当周' + (sundayFirst ? '周日' : '周一') + ' ' + isoOfDay(firstDay) + ' 作为第 1 周起点，请在学期管理里核对。');
    }

    if (!usedDefaultTable && onlineValid && restRowsCount > 0) {
        pushWarning('教务节次时间里包含 ' + restRowsCount + ' 条休息或非编号行，已自动跳过，其余节次照常使用。');
    }
    if (usedDefaultTable) {
        if (layoutRejectReason === 'invalid') {
            pushWarning('教务给的节次时间格式不对或有冲突，未能直接采用，请在学期管理里核对。');
            pushWarning('已改用昆明理工大学默认的 13 节节次时间导入，请在学期管理里核对。');
        } else if (layoutRejectReason === 'short') {
            pushWarning('教务给的节次时间只有 ' + onlineRows.length + ' 节，不够课表里用到的节次，未能直接采用。');
            pushWarning('已改用昆明理工大学默认的 13 节节次时间导入，请在学期管理里核对。');
        } else {
            pushWarning('教务没有给出节次时间，已按昆明理工大学默认的 13 节节次时间导入，请在学期管理里核对。');
        }
    }
    if (h3ExtendedRange) {
        var rangeLabel = h3ExtendedRange.from === h3ExtendedRange.to
            ? ('第 ' + h3ExtendedRange.from + ' 节')
            : ('第 ' + h3ExtendedRange.from + '~' + h3ExtendedRange.to + ' 节');
        pushWarning('课表用到了超出已有节次表的' + rangeLabel + '，已按课间 5 分钟、每节 45 分钟顺推补齐，请在学期管理里核对节次时间。');
    }
    if (h3StoppedAt) {
        pushWarning('第 ' + (h3StoppedAt + 1) + ' 节起顺推时间已超过当天 23:59，已停止继续顺推，请在学期管理里手动补齐晚间节次。');
    }
    if (printUnitClamped > 0) {
        pushWarning('有 ' + printUnitClamped + ' 条课程安排的结束节次超出了可用节次范围，已按最后一节截断导入，请核对原课表。');
    }
    if (printUnitOutSkipped > 0) {
        pushWarning('有 ' + printUnitOutSkipped + ' 条课程安排的开始节次超出了当天可用节次范围，已跳过，请核对原课表。');
    }

    if (unpublishedCount > 0) {
        pushWarning('另有 ' + unpublishedCount + ' 门课教务未公开安排，没有导入。');
    }
    if (unverifiedCount > 0) {
        pushWarning('有 ' + unverifiedCount + ' 条课程安排缺少可核对的教学班编号，已跳过，请到教务页面核对原课表。');
    }
    if (ambiguousCodeCount > 0) {
        pushWarning('有 ' + ambiguousCodeCount + ' 条课程安排的教学班编号对应多个课程，无法确认归属，已跳过，请到教务页面核对原课表。');
    }

    if (mode === 'datum') {
        if (skipDatum.lesson > 0) {
            pushWarning('有 ' + skipDatum.lesson + ' 条排课记录找不到对应的课程信息，已跳过，如发现少课请核对原课表。');
        }
        if (skipDatum.name > 0) {
            pushWarning('有 ' + skipDatum.name + ' 条排课记录缺少课程名称，已跳过，如发现少课请核对原课表。');
        }
        if (skipDatum.day > 0) {
            pushWarning('有 ' + skipDatum.day + ' 条排课记录星期不在 1~7 内，已跳过，如发现少课请核对原课表。');
        }
        if (skipDatum.time > 0) {
            pushWarning('有 ' + skipDatum.time + ' 条排课记录上课时间无法识别或结束早于开始，已跳过，如发现少课请核对原课表。');
        }
        if (skipDatum.weeks > 0) {
            pushWarning('有 ' + skipDatum.weeks + ' 条排课记录缺少有效周次，已跳过，如发现少课请核对原课表。');
        }
        if (timeDropped.count > 0) {
            pushWarning('有 ' + timeDropped.count + ' 个上课时段离所有节次都超过 ' + NEAREST_MINUTES +
                ' 分钟，已跳过（涉及' + namesPhrase(timeDropped.names) + '），请到教务页面核对原课表。');
        }
        if (approx.count > 0) {
            pushWarning('有 ' + approx.count + ' 个上课时段与节次时间不完全对齐，已按最接近的节次放入（例如「' +
                clipName(approx.first.name) + '」周' + DAY_NAMES[approx.first.day] + ' ' + approx.first.startHM +
                '-' + approx.first.endHM + ' 放入' + approx.first.section + '），请在课表里核对。');
        }
        if (unscheduled.length > 0) {
            pushWarning('另有 ' + unscheduled.length + ' 门课教务没有排上课时间（例如' + namesPhrase(unscheduled) +
                '），这些课没有导入。');
        }
    } else {
        if (skipPrint.name > 0) {
            pushWarning('有 ' + skipPrint.name + ' 条课程安排缺少课程名称，已跳过，如发现少课请核对原课表。');
        }
        if (skipPrint.day > 0) {
            pushWarning('有 ' + skipPrint.day + ' 条课程安排星期不在 1~7 内，已跳过，如发现少课请核对原课表。');
        }
        if (skipPrint.unit > 0) {
            pushWarning('有 ' + skipPrint.unit + ' 条课程安排节次不合法，已跳过，如发现少课请核对原课表。');
        }
        if (skipPrint.weeks > 0) {
            pushWarning('有 ' + skipPrint.weeks + ' 条课程安排缺少有效周次，已跳过，如发现少课请核对原课表。');
        }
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

    // 溢出截断：前 19 条正常展示，第 20 条替换为剩余条数汇总（含被替换的第 20 条）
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
