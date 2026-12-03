(function () {
    // 淮南师范学院教务适配器（xxmh.hnnu.edu.cn X-Access-Token 分批 GET 接口）—— 第二步：纯转换。
    //
    // 移植自 shiguang_warehouse 的 HNNU/hnnu_01.js（190 行）
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 Haooz）
    //   上游快照 30a1a15（2026-12-01），本校脚本提交 943eac2（2026-09-02）。
    //
    // 移植改动：
    //   1. 改为 ES5 纯函数，不碰页面也不发网络请求，直接读取 extract.js 的白名单输出并生成空课载荷。
    //   2. 学期名拼为「<schoolYearKey> 学年第一学期」（autumn）或「第二学期」（spring），缺失时按 nowDate/now 推导；
    //      termCodeInferred 为 true 时出提醒；failedWeeks 非空时出漏周提醒。
    //   3. 开学日按学期锚点（autumn 09-01、spring 02-20，兜底 nowDate/now）回退对齐周一并必出提醒指向「学期管理」；
    //      总周数默认 20 周，仅当课表最晚周更晚时抬高至最多 30 周并提醒。
    //   4. 修复上游 mergeCourses 仅用 day-startSection-name 作键误并不同教师/教室/节次长度的缺陷：
    //      改为按 (name, teacher) 分组（不同教师绝不合并），按 (name, teacher, location, dayOfWeek) 合并连续/重叠节次与跨周次。
    //   5. 完整周次解析（单双前后缀、裸单双含周字、末尾全局、共 N 周与学分/序号剥离、数字教室防吞并、空串回落 [queryWeek]、超 30 周截断/全超跳过），
    //      内置上游 11 节时间表（08:00-21:05），maxPeriod > 11 按 H3 顺推（第 12-14 节，第 15 节越 23:59 截停并提醒），
    //      动态原文经 shortName 截到 20 字，提醒满 20 条于第 20 条准确汇总。

    var data = JSON.parse(typeof __ncInput === 'undefined' ? '{}' : __ncInput);
    var semester = (data && data.semester && typeof data.semester === 'object') ? data.semester : {};
    var rawItems = Array.isArray(data && data.items) ? data.items : [];

    var MAX_WEEK = 30;
    var DEFAULT_WEEKS = 20;
    var MAX_PERIOD = 20;
    var CLASS_MINUTES = 45;
    var BREAK_MINUTES = 5;
    var DAY_END_MINUTES = 23 * 60 + 59;
    var MAX_WARNINGS = 20;
    var MAX_WARNING_TEXT = 200;
    var NAME_LIMIT = 20;

    // 精确照抄上游 HNNU/hnnu_01.js（第 52-64 行）内置 11 节表
    var PRESET_11 = [
        ['08:00', '08:45'], ['08:55', '09:40'], ['10:00', '10:45'], ['10:55', '11:40'],
        ['14:00', '14:45'], ['14:55', '15:40'], ['16:00', '16:45'], ['16:55', '17:40'],
        ['18:30', '19:15'], ['19:25', '20:10'], ['20:20', '21:05']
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
        var m = /^([0-9]{4})[-/]([0-9]{1,2})[-/]([0-9]{1,2})$/.exec(head);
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
        var s = text(value);
        if (!s) return;
        if (list.length < 3 && list.indexOf(s) < 0) list.push(s);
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

    // ---------- 周次解析 ----------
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

        // 裸单双周前后缀规整须先于末尾全局单双识别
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

        weeks = uniqueSortedInts(weeks);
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

    // ---------- 逐条课表解析 ----------
    var missing = { name: 0, day: 0, period: 0, week: 0 };
    var badDaySamples = [];
    var badPeriodSamples = [];
    var badWeekSamples = [];
    var allOver30Count = 0;
    var allOver30Samples = [];
    var droppedWeeks = 0;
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

    for (var ii = 0; ii < rawItems.length; ii++) {
        var item = rawItems[ii] || {};
        var cname = realOrNull(item.courseName);
        if (!cname) {
            missing.name++;
            continue;
        }

        var day = integerOf(item.WEEK);
        if (day === null || day < 1 || day > 7) {
            missing.day++;
            addUniqueSample(badDaySamples, cname);
            recordCourseStat(cname, false);
            continue;
        }

        var startSection = integerOf(item.SESSION);
        var hasContinued = item.continuedSession !== null && item.continuedSession !== undefined && text(item.continuedSession) !== '';
        var continued = hasContinued ? integerOf(item.continuedSession) : 1;
        if (startSection === null || startSection < 1 || continued === null || continued < 1) {
            missing.period++;
            addUniqueSample(badPeriodSamples, cname);
            recordCourseStat(cname, false);
            continue;
        }
        var endSection = startSection + continued - 1;
        if (endSection > MAX_PERIOD) {
            missing.period++;
            addUniqueSample(badPeriodSamples, cname);
            recordCourseStat(cname, false);
            continue;
        }

        var rawCount = text(item.count);
        var validWeeks = [];
        if (rawCount) {
            var weekRes = parseWeeksText(rawCount);
            if (weekRes.allOver30) {
                allOver30Count++;
                addUniqueSample(allOver30Samples, cname);
                recordCourseStat(cname, false);
                continue;
            }
            if (weekRes.invalid) {
                missing.week++;
                addUniqueSample(badWeekSamples, rawCount);
                recordCourseStat(cname, false);
                continue;
            }
            if (weekRes.dropped > 0) {
                droppedWeeks += weekRes.dropped;
                addUniqueSample(over30Samples, cname);
            }
            validWeeks = weekRes.weeks;
        } else {
            var qw = integerOf(item.queryWeek);
            if (qw === null || qw < 1) {
                missing.week++;
                addUniqueSample(badWeekSamples, cname);
                recordCourseStat(cname, false);
                continue;
            }
            if (qw > MAX_WEEK) {
                allOver30Count++;
                addUniqueSample(allOver30Samples, cname);
                recordCourseStat(cname, false);
                continue;
            }
            validWeeks = [qw];
        }

        var teacher = realOrNull(item.teacherName);
        var location = realOrNull(item.address);
        if (!teacher) {
            missingTeacherCourses['n' + cname] = true;
            addUniqueSample(missingTeacherSamples, cname);
        }
        if (!location) {
            missingLocationCourses['n' + cname] = true;
            addUniqueSample(missingLocationSamples, cname);
        }

        if (endSection > maxPeriod) maxPeriod = endSection;
        validEntries.push({
            name: cname,
            teacher: teacher,
            location: location,
            day: day,
            start: startSection,
            end: endSection,
            weeks: validWeeks
        });
        recordCourseStat(cname, true);
    }

    // ---------- 按 (name, teacher, location, day) 合并相邻/重叠节次，再按 (name, teacher) 分组（不同教师绝不合并） ----------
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
    var nowDateIso = parseValidIso(semester.nowDate);
    var todayIso = nowDateIso || parseValidIso(data.now) || localTodayIso();
    var todayYear = parseInt(todayIso.substring(0, 4), 10);
    var todayMonth = parseInt(todayIso.substring(5, 7), 10);

    var rawSchoolYear = text(semester.schoolYearKey);
    var syMatch = /^([0-9]{4})-([0-9]{4})$/.exec(rawSchoolYear);
    var sySingleMatch = !syMatch ? /^([0-9]{4})$/.exec(rawSchoolYear) : null;
    var startYear = syMatch ? parseInt(syMatch[1], 10) : (sySingleMatch ? parseInt(sySingleMatch[1], 10) : null);
    var endYear = syMatch ? parseInt(syMatch[2], 10) : (sySingleMatch ? startYear + 1 : null);

    var rawTermCode = text(semester.termCode).toLowerCase();
    var termCode = (rawTermCode === 'autumn' || rawTermCode === 'spring') ? rawTermCode : '';
    var termCodeInferred = !!semester.termCodeInferred || !termCode;
    if (!termCode) {
        termCode = (todayMonth >= 2 && todayMonth <= 7) ? 'spring' : 'autumn';
    }

    var schoolYearMissing = !rawSchoolYear;
    if (!rawSchoolYear) {
        var ay = todayMonth >= 8 ? todayYear : (todayYear - 1);
        startYear = ay;
        endYear = ay + 1;
        rawSchoolYear = ay + '-' + (ay + 1);
    }

    var termName = rawSchoolYear + ' 学年第' + (termCode === 'spring' ? '二' : '一') + '学期';
    if (schoolYearMissing) {
        warn('没能从教务读到学年信息，已按当前日期记为「' + shortName(termName) + '」，请在「学期管理」里核对');
    } else if (termCodeInferred) {
        warn('教务没有给出当前学期标识，已按当前日期推算为「' + shortName(termName) + '」，请在「学期管理」里核对');
    }

    var firstDay = '';
    var anchorDate = '';
    if (!schoolYearMissing && startYear && endYear) {
        anchorDate = termCode === 'spring' ? (endYear + '-02-20') : (startYear + '-09-01');
        firstDay = mondayOf(anchorDate);
        if (firstDay === anchorDate) {
            warn('没能从教务读到开学日期，第 1 周已按学期默认日期推算为 ' + firstDay + '，请在「学期管理」里核对');
        } else {
            warn('没能从教务读到开学日期，第 1 周已按学期默认日期所在周的周一推算为 ' + firstDay + '，请在「学期管理」里核对');
        }
    } else {
        firstDay = mondayOf(todayIso);
        if (!firstDay) throw new Error('没能确定开学日期：当前日期无法识别');
        warn('没能从教务读到开学日期，第 1 周已按当前日期所在周的周一推算为 ' + firstDay + '，请在「学期管理」里核对');
    }

    var totalWeeks = DEFAULT_WEEKS;
    if (maxWeek > totalWeeks) {
        warn('课表里有第 ' + maxWeek + ' 周的课，超过默认的 ' + DEFAULT_WEEKS + ' 周，学期总周数已按 ' + maxWeek + ' 周导入，请在「学期管理」里核对');
        totalWeeks = maxWeek;
    }

    var periodTimes = [];
    for (var pi = 0; pi < PRESET_11.length; pi++) {
        periodTimes.push({
            periodIndex: pi + 1,
            start: PRESET_11[pi][0],
            end: PRESET_11[pi][1]
        });
    }

    if (maxPeriod > PRESET_11.length) {
        var filled = [];
        var uncoveredFrom = 0;
        var lastPeriod = periodTimes[periodTimes.length - 1];
        for (var pIdx = PRESET_11.length + 1; pIdx <= maxPeriod; pIdx++) {
            var nextStart = minutesOf(lastPeriod.end) + BREAK_MINUTES;
            var nextEnd = nextStart + CLASS_MINUTES;
            if (nextEnd > DAY_END_MINUTES) {
                uncoveredFrom = pIdx;
                break;
            }
            lastPeriod = { periodIndex: pIdx, start: hhmmOf(nextStart), end: hhmmOf(nextEnd) };
            periodTimes.push(lastPeriod);
            filled.push(pIdx);
        }
        if (filled.length) {
            warn('课表用到了' + sectionsText(filled) + '，学校节次时间没有覆盖，已按课间 ' + BREAK_MINUTES + ' 分钟、每节 ' + CLASS_MINUTES + ' 分钟顺推补上，请在「学期管理」里核对');
        }
        if (uncoveredFrom) {
            warn('课表用到了第 ' + uncoveredFrom + ' 节及以后，顺推时间会越过当天 23:59，这些节次没有补上时间（课程已导入），请在「学期管理」里补上');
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
        if (missing.period) reasons.push('节次无效或超出 1 至 ' + MAX_PERIOD + ' 节 ' + missing.period + ' 条');
        if (missing.week) {
            var wkTip = badWeekSamples.length ? '（例如 ' + sampleText(badWeekSamples) + '）' : '';
            reasons.push('周次无法识别 ' + missing.week + ' 条' + wkTip);
        }
        warn('有 ' + skippedCount + ' 条课表安排数据不全（' + reasons.join('、') + '），已跳过，如发现少课请反馈');
    }

    if (droppedWeeks > 0) {
        warn('有 ' + droppedWeeks + ' 个周次超过第 ' + MAX_WEEK + ' 周（例如 ' + sampleText(over30Samples) + '），超出的部分没有导入');
    }
    if (allOver30Count > 0) {
        warn('有 ' + allOver30Count + ' 条上课安排的周次全部超过第 ' + MAX_WEEK + ' 周（例如 ' + sampleText(allOver30Samples) + '），已跳过，请对照教务核对');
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
