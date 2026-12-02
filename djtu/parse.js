(function () {
    // 大连交通大学教务适配器（清华综合教务，jw.djtu.edu.cn/academic）—— 第二步：教务原始数据 → 空课课表载荷。
    //
    // 移植自 shiguang_warehouse 的 DJTU/djtu_01.js
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，上游作者 LoreHan64）
    //   上游快照 30a1a15（2026-12-01 拉取）
    //   本校脚本最后一次修改 6f806ec（2026-11-25）
    //
    // 上游在同一段脚本里解析 DOM、拆分周次与合并课程；这里只做纯转换（不碰页面、不发请求，CI 用 Rhino 实跑）。
    // extract.js 交过来的是学年学期、校区选择、大节映射、白名单课程列表、个人课表节次表头与周课表日期/周次信息。
    //
    // 移植改动（逐条对应 AUDIT.md）：
    //   ① 周次：上游只按逗号拆段且只认段首「数字-数字」，括号在后面的「(单)1-8周,(双)9-16周」、无逗号连写、
    //      带「第」字、「共 N 周」与混杂节次写法会读错或静默退化；这里按移植手册 §4.1 切成极大段
    //   ② 课程与大节：从 currcourse.jsdo 的白名单课程与大节表还原周次、星期、节次与地点；
    //      无时间块的教学环节不静默跳过，计数后点名提醒
    //   ③ 连堂与合周：先去完全重复，再阶段一合并同名/同教师/同地点/同星期/同周次的相邻或重叠节次，
    //      再阶段二合并同名/同教师/同地点/同星期/同节次的不同周次并取并集，与上游 mergeAndDistinctCourses 一致
    //   ④ 教师/地点：缺项或占位词（「未知」「待定」「暂无」「无」及带教师/教室后缀）交 null，分门汇总提醒
    //   ⑤ 学期：year = 1980 + Number(yearid)，termid '2' = 秋（第一学期）、'1' = 春（第二学期）；
    //      读不到时按 today 推算并提醒
    //   ⑥ 开学日：校验周课表 td0 真实日历日期（拒绝 2026-02-30 等非法日期），用 UTC 按 currentWeek 倒推第 1 周周一，
    //      并做学期月份合理性检查；取不到或不合理时按学期锚点（9 月 1 日 / 次年 3 月 2 日所在周周一）推算并提醒
    //   ⑦ 两校区节次时间：逐分照抄上游沙河口/旅顺口 11 节表；沙河口优先用个人课表连续合法表，否则回落沙河口 11 节表；
    //      旅顺口用旅顺口 11 节表；超 11 节按 H3 先试内置 12 节默认表，接不上再按课间 5 分钟、每节 45 分钟顺推
    //   ⑧ 提醒收口：所有动态原文进提醒前截到 20 字，单条 ≤200 字；超过 20 条时保留前 19 条，第 20 条写「另有 N 条…」
    var data = JSON.parse(typeof __ncInput === 'undefined' ? '{}' : __ncInput);
    var rawCourses = data.courses instanceof Array ? data.courses : [];
    var rawBigSections = data.bigSections instanceof Array ? data.bigSections : [];
    var rawSlotTexts = data.slotTexts instanceof Array ? data.slotTexts : null;
    var weekInfo = data.weekInfo && typeof data.weekInfo === 'object' ? data.weekInfo : null;

    var MAX_WEEK = 30;
    var MAX_PERIOD = 20;
    var SCHOOL_TOTAL_WEEKS = 20;
    var MAX_WARNINGS = 20;
    var MAX_WARNING_TEXT = 200;
    var NAME_TEXT_LIMIT = 20;
    var EXTEND_BREAK_MINUTES = 5;
    var EXTEND_CLASS_MINUTES = 45;

    // 沙河口校区 11 节兜底表（逐分照抄上游 DJTU/djtu_01.js）
    var SHAHEKOU_PERIOD_TIMES = [
        { periodIndex: 1, start: '08:00', end: '08:45' },
        { periodIndex: 2, start: '08:50', end: '09:35' },
        { periodIndex: 3, start: '10:00', end: '10:45' },
        { periodIndex: 4, start: '10:50', end: '11:35' },
        { periodIndex: 5, start: '13:30', end: '14:15' },
        { periodIndex: 6, start: '14:20', end: '15:05' },
        { periodIndex: 7, start: '15:25', end: '16:10' },
        { periodIndex: 8, start: '16:15', end: '17:00' },
        { periodIndex: 9, start: '18:00', end: '18:45' },
        { periodIndex: 10, start: '18:46', end: '19:30' },
        { periodIndex: 11, start: '19:35', end: '20:20' }
    ];

    // 旅顺口校区 11 节兜底表（逐分照抄上游 DJTU/djtu_01.js）
    var LUSHUNKOU_PERIOD_TIMES = [
        { periodIndex: 1, start: '08:25', end: '09:10' },
        { periodIndex: 2, start: '09:15', end: '10:00' },
        { periodIndex: 3, start: '10:25', end: '11:10' },
        { periodIndex: 4, start: '11:15', end: '12:00' },
        { periodIndex: 5, start: '13:35', end: '14:20' },
        { periodIndex: 6, start: '14:25', end: '15:10' },
        { periodIndex: 7, start: '15:25', end: '16:10' },
        { periodIndex: 8, start: '16:15', end: '17:00' },
        { periodIndex: 9, start: '18:00', end: '18:45' },
        { periodIndex: 10, start: '18:45', end: '19:30' },
        { periodIndex: 11, start: '19:35', end: '20:20' }
    ];

    // 空课内置 12 节默认表（:core:model 的 DefaultPeriodTimes）：超 11 节时先试同号节次能否接上
    var DEFAULT_PERIOD_TIMES = [
        { periodIndex: 1, start: '08:00', end: '08:45' },
        { periodIndex: 2, start: '08:55', end: '09:40' },
        { periodIndex: 3, start: '10:00', end: '10:45' },
        { periodIndex: 4, start: '10:55', end: '11:40' },
        { periodIndex: 5, start: '14:00', end: '14:45' },
        { periodIndex: 6, start: '14:55', end: '15:40' },
        { periodIndex: 7, start: '16:00', end: '16:45' },
        { periodIndex: 8, start: '16:55', end: '17:40' },
        { periodIndex: 9, start: '18:30', end: '19:15' },
        { periodIndex: 10, start: '19:25', end: '20:10' },
        { periodIndex: 11, start: '20:20', end: '21:05' },
        { periodIndex: 12, start: '21:15', end: '22:00' }
    ];

    function text(value) {
        if (value === null || value === undefined) return '';
        return String(value).replace(/[\u00a0\u3000\s]+/g, ' ').trim();
    }

    function shortName(value) {
        var line = text(value);
        return line.length > NAME_TEXT_LIMIT ? line.substring(0, NAME_TEXT_LIMIT - 1) + '…' : line;
    }

    function countKeys(dict) {
        var n = 0;
        for (var key in dict) {
            if (Object.prototype.hasOwnProperty.call(dict, key)) n++;
        }
        return n;
    }

    function sampleText(list) {
        var shown = [];
        for (var i = 0; i < list.length && i < 3; i++) shown.push(shortName(list[i]));
        return shown.join('、');
    }

    function intOf(value) {
        var s = text(value);
        if (!/^-?\d+$/.test(s)) return null;
        var n = parseInt(s, 10);
        return isNaN(n) ? null : n;
    }

    function pad2(n) {
        return (n < 10 ? '0' : '') + n;
    }

    function isoOf(date) {
        return date.getUTCFullYear() + '-' + pad2(date.getUTCMonth() + 1) + '-' + pad2(date.getUTCDate());
    }

    function utcOf(iso) {
        return new Date(Date.UTC(
            parseInt(iso.substring(0, 4), 10),
            parseInt(iso.substring(5, 7), 10) - 1,
            parseInt(iso.substring(8, 10), 10)
        ));
    }

    // 校验真实日历日期（拒绝 2026-02-30、2026-04-31 等不存在日期）
    function parseValidIso(value) {
        var m = /(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(text(value));
        if (!m) return null;
        var y = parseInt(m[1], 10);
        var month = parseInt(m[2], 10);
        var day = parseInt(m[3], 10);
        if (month < 1 || month > 12 || day < 1 || day > 31) return null;
        var d = new Date(Date.UTC(y, month - 1, day));
        if (isNaN(d.getTime())) return null;
        if (d.getUTCFullYear() !== y || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
        return y + '-' + pad2(month) + '-' + pad2(day);
    }

    function mondayOf(iso) {
        if (!iso) return null;
        var date = utcOf(iso);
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
        var h = Math.floor(total / 60);
        var mm = total % 60;
        return (h < 10 ? '0' : '') + h + ':' + (mm < 10 ? '0' : '') + mm;
    }

    function sectionsText(list) {
        var spans = [];
        var i = 0;
        while (i < list.length) {
            var j = i;
            while (j + 1 < list.length && list[j + 1] === list[j] + 1) j++;
            spans.push(list[i] === list[j] ? String(list[i]) : list[i] + '-' + list[j]);
            i = j + 1;
        }
        return '第 ' + spans.join('、') + ' 节';
    }

    // ---------- warnings ----------
    var allWarnings = [];

    function warn(message) {
        var line = text(message);
        if (!line) return;
        if (line.length > MAX_WARNING_TEXT) line = line.substring(0, MAX_WARNING_TEXT - 1) + '…';
        allWarnings.push(line);
    }

    function warningsOut() {
        if (allWarnings.length <= MAX_WARNINGS) return allWarnings.slice(0);
        var shown = allWarnings.slice(0, MAX_WARNINGS - 1);
        shown.push(
            '另有 ' + (allWarnings.length - (MAX_WARNINGS - 1)) + ' 条核对提示没有显示，请逐门核对课程的教师、地点、周次与节次'
        );
        return shown;
    }

    // ---------- 周次 ----------
    var droppedWeeks = 0;
    var orphanMarkers = 0;
    var serialGroups = 0;
    var noteGroups = 0;
    var noteSample = '';
    var bothMarks = 0;

    function fullWidthToHalf(source) {
        return source
            .replace(/[０-９]/g, function (ch) {
                return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0);
            })
            .replace(/（/g, '(')
            .replace(/）/g, ')')
            .replace(/[，、；;]/g, ',')
            .replace(/[～~—－–至]/g, '-');
    }

    function weeksOf(source) {
        var cleaned = text(source);
        if (!cleaned) return [];
        cleaned = cleaned.replace(/\s*[-～－−–—~至到]\s*/g, '-');
        cleaned = fullWidthToHalf(cleaned);
        // 混在周次里的节次（「第17-18节,1-16周」「第３-４节,５-８周」）整段摘掉
        cleaned = cleaned.replace(/第?\s*[0-9]+\s*(?:-\s*[0-9]+\s*)?节/g, ',');
        // 只剥「共N周」备注本身，不吞后面的真实周次
        cleaned = cleaned.replace(/共\s*[0-9]+\s*周?/g, '');
        // 裸前置标记如「(单)1-8周，双 9-16周」里的「双 9」粘到数字上
        cleaned = cleaned.replace(/(^|[,\s])([单双])\s+(?:第\s*)?(?=[0-9])/g, '$1$2');
        // 前缀括号标记：「(单)1-8周」「(单)第1-8周」「(单)1-8周(双) 9-16周」「单1-8周(双) 9-16周」
        cleaned = cleaned.replace(/\(([单双])(?:周)?\)\s*(?:第\s*)?(?=[0-9])/g, function (all, mark, offset, whole) {
            var before = whole.substring(0, offset);
            if (!/[0-9周]\s*$/.test(before)) return mark;
            if (/^(?:\([单双]|[单双])/.test(before.replace(/\s+$/, '').split(/[,\s]+/).pop())) return ',' + mark;
            return all;
        });
        // 后缀括号标记：「1-8周(单)」「5-15(单)周」「1-8周(单)9-16周(双)」「(单)1-8周(双)9-16周」
        cleaned = cleaned.replace(/([0-9])\s*周?\s*\(([单双])(?:周)?\)/g, function (all, digit, mark, offset, whole) {
            var rest = whole.substring(offset + all.length);
            var head = whole.substring(0, offset).split(',').pop();
            if (/^\s*(?:第\s*)?[0-9]/.test(rest) && (head.indexOf('单') >= 0 || head.indexOf('双') >= 0)) {
                return digit + ',' + mark;
            }
            var glue = /^\s*(?:第\s*)?[0-9]/.test(rest) ? ',' : '';
            return digit + mark + glue;
        });
        // 后缀转成「,单」「,双」后若与后续数字间仍有空白，再粘合一次防止孤立标记向前误并
        cleaned = cleaned.replace(/(^|[,\s])([单双])\s+(?:第\s*)?(?=[0-9])/g, '$1$2');
        // 其余括号：纯数字序号直接忽略，含非周次字眼的备注计数点名，其余仅留内容
        cleaned = cleaned.replace(/\(([^()]*)\)/g, function (all, inner) {
            if (/^[0-9\s,-]+$/.test(inner) && /[0-9]/.test(inner)) {
                serialGroups++;
                return ',';
            }
            if (/[^0-9\s,单双周第-]/.test(inner)) {
                noteGroups++;
                if (!noteSample) noteSample = all;
                return ',';
            }
            return ',' + inner + ',';
        });
        cleaned = cleaned.replace(/[()]/g, ',');
        cleaned = cleaned.replace(/周/g, '');
        cleaned = cleaned.replace(/-\s*第\s*/g, '-');
        var tokens = cleaned.replace(/\s+/g, ',').split(/[,]+/);
        var segments = [];
        var i;
        for (i = 0; i < tokens.length; i++) {
            var token = text(tokens[i]);
            if (token) segments.push(token);
        }
        // 孤立单/双标记就近合并到最近周次段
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
            if (into < 0) { orphanMarkers++; continue; }
            segments[into] = segments[into] + segments[i];
            segments[i] = '';
        }
        var seen = {};
        var weeks = [];
        for (i = 0; i < segments.length; i++) {
            var segment = segments[i];
            if (!segment || !/[0-9]/.test(segment)) continue;
            var onlyOdd = segment.indexOf('单') >= 0;
            var onlyEven = segment.indexOf('双') >= 0;
            if (onlyOdd && onlyEven) { bothMarks++; onlyOdd = false; onlyEven = false; }
            var found = segment.match(/[0-9]+(?:[ ]*-[ ]*[0-9]+)?/g) || [];
            for (var f = 0; f < found.length; f++) {
                var bounds = found[f].split('-');
                var start = parseInt(bounds[0], 10);
                var end = bounds.length > 1 ? parseInt(bounds[1], 10) : start;
                if (isNaN(start) || isNaN(end)) continue;
                if (end < start) { var swap = start; start = end; end = swap; }
                for (var week = start; week <= end; week++) {
                    if (onlyOdd && week % 2 === 0) continue;
                    if (onlyEven && week % 2 === 1) continue;
                    if (week < 1 || week > MAX_WEEK) { droppedWeeks++; continue; }
                    if (!seen[week]) { seen[week] = true; weeks.push(week); }
                }
            }
        }
        weeks.sort(function (a, b) { return a - b; });
        return weeks;
    }

    function runsOf(weeks) {
        var runs = [];
        var i = 0;
        while (i < weeks.length) {
            var step = 1;
            if (i + 1 < weeks.length && weeks[i + 1] - weeks[i] === 2) step = 2;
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

    // ---------- 大节名映射与星期/节次解析 ----------
    function parseNumericSection(sectionText) {
        var normalized = fullWidthToHalf(text(sectionText));
        var nums = normalized.match(/\d+/g);
        if (!nums || !nums.length) return null;
        var minP = MAX_PERIOD + 1;
        var maxP = 0;
        for (var i = 0; i < nums.length; i++) {
            var v = parseInt(nums[i], 10);
            if (isNaN(v)) continue;
            if (v < minP) minP = v;
            if (v > maxP) maxP = v;
        }
        if (minP < 1 || maxP > MAX_PERIOD || minP > maxP) return null;
        return { start: minP, end: maxP };
    }

    var bigSectionMap = {};
    for (var bi = 0; bi < rawBigSections.length; bi++) {
        var bItem = rawBigSections[bi] || {};
        var bKey = text(bItem.name);
        var bRange = parseNumericSection(bItem.sectionText);
        if (bKey && bRange) bigSectionMap['b' + bKey] = bRange;
    }

    function parseSection(sectionText) {
        var key = text(sectionText);
        if (key && bigSectionMap['b' + key]) return bigSectionMap['b' + key];
        var numRange = parseNumericSection(sectionText);
        if (numRange) return numRange;
        return null;
    }

    var DAY_CHAR_MAP = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '日': 7, '天': 7 };
    function parseDay(dayText) {
        var s = fullWidthToHalf(text(dayText));
        var m = /[一二三四五六日天]/.exec(s);
        if (m) return DAY_CHAR_MAP[m[0]];
        var dm = /(?:^|星期|周)([1-7])$/.exec(s);
        return dm ? parseInt(dm[1], 10) : 0;
    }

    function placeholder(value) {
        return /^(未知|待定|暂无|无)(上课)?(教师|老师|教室|地点)?$/.test(text(value));
    }

    function normalizeTeacher(rawTeachers) {
        var parts = [];
        if (rawTeachers instanceof Array) {
            for (var i = 0; i < rawTeachers.length; i++) {
                var item = text(rawTeachers[i]).replace(/[,，]+$/, '');
                if (item && !placeholder(item)) parts.push(item);
            }
        } else {
            var single = text(rawTeachers).replace(/[,，]+$/, '');
            if (single && !placeholder(single)) parts.push(single);
        }
        return parts.join('/');
    }

    // ---------- 转换与合并 ----------
    var courses = [];
    var byName = {};
    var missing = { name: 0, day: 0, period: 0, week: 0 };
    var weekSamples = [];
    var unscheduledNames = [];
    var unscheduledSeen = {};
    var missingTeacherCourses = {};
    var missingTeacherSamples = [];
    var missingLocationCourses = {};
    var missingLocationSamples = [];
    var maxWeek = 0;
    var maxPeriod = 0;

    function courseOf(name, teacher) {
        var bucket = byName['k' + name];
        if (!bucket) { bucket = {}; byName['k' + name] = bucket; }
        var key = 't' + (teacher || '');
        var found = bucket[key];
        if (found) return found;
        found = { name: name, teacher: teacher, blocks: [] };
        bucket[key] = found;
        courses.push(found);
        return found;
    }

    function addWeekSample(value) {
        var s = text(value);
        if (!s || weekSamples.length >= 3 || weekSamples.indexOf(s) >= 0) return;
        weekSamples.push(s);
    }

    var entries = [];
    for (var ci = 0; ci < rawCourses.length; ci++) {
        var rc = rawCourses[ci] || {};
        var cName = text(rc.name);
        var rawBlocks = rc.blocks instanceof Array ? rc.blocks : [];
        if (!rawBlocks.length) {
            if (cName && !unscheduledSeen['u' + cName]) {
                unscheduledSeen['u' + cName] = true;
                unscheduledNames.push(cName);
            }
            continue;
        }
        if (!cName) {
            missing.name += rawBlocks.length;
            continue;
        }
        var teacher = normalizeTeacher(rc.teachers);
        for (var bk = 0; bk < rawBlocks.length; bk++) {
            var rb = rawBlocks[bk] || {};
            var day = parseDay(rb.dayText);
            if (!(day >= 1 && day <= 7)) { missing.day++; continue; }

            var sec = parseSection(rb.sectionText);
            if (!sec) { missing.period++; continue; }

            var weeks = weeksOf(rb.weekText);
            if (!weeks.length) {
                missing.week++;
                addWeekSample(rb.weekText);
                continue;
            }

            var loc = text(rb.location);
            if (placeholder(loc)) loc = '';

            if (!teacher) {
                missingTeacherCourses['n' + cName] = true;
                if (missingTeacherSamples.length < 3 && missingTeacherSamples.indexOf(cName) < 0) {
                    missingTeacherSamples.push(cName);
                }
            }
            if (!loc) {
                missingLocationCourses['n' + cName] = true;
                if (missingLocationSamples.length < 3 && missingLocationSamples.indexOf(cName) < 0) {
                    missingLocationSamples.push(cName);
                }
            }

            entries.push({
                course: courseOf(cName, teacher || null),
                name: cName,
                teacher: teacher,
                location: loc,
                day: day,
                start: sec.start,
                end: sec.end,
                weeks: weeks
            });
        }
    }

    function dropExactDuplicates(list) {
        var ledger = {};
        var out = [];
        for (var i = 0; i < list.length; i++) {
            var entry = list[i];
            var key = 'k' + JSON.stringify([entry.name, entry.teacher, entry.location, entry.day, entry.start, entry.end, entry.weeks]);
            if (ledger[key]) continue;
            ledger[key] = true;
            out.push(entry);
        }
        return out;
    }

    function cmpText(a, b) {
        return a < b ? -1 : (a > b ? 1 : 0);
    }

    function sameSlotDay(a, b) {
        return a.name === b.name && a.teacher === b.teacher && a.location === b.location && a.day === b.day;
    }

    function weeksKey(item) {
        return item.weeks.join(',');
    }

    function orderStageOne(a, b) {
        return cmpText(a.name, b.name) || cmpText(a.teacher, b.teacher) || cmpText(a.location, b.location) ||
            (a.day - b.day) || cmpText(weeksKey(a), weeksKey(b)) || (a.start - b.start) || (a.end - b.end);
    }

    function orderStageTwo(a, b) {
        return cmpText(a.name, b.name) || cmpText(a.teacher, b.teacher) || cmpText(a.location, b.location) ||
            (a.day - b.day) || (a.start - b.start) || (a.end - b.end);
    }

    function unionWeeks(a, b) {
        var all = a.concat(b);
        var have = {};
        var out = [];
        for (var i = 0; i < all.length; i++) {
            if (have[all[i]]) continue;
            have[all[i]] = true;
            out.push(all[i]);
        }
        return out.sort(function (x, y) { return x - y; });
    }

    function mergeStageOne(list) {
        var out = [];
        var current = null;
        for (var i = 0; i < list.length; i++) {
            var next = list[i];
            if (current && sameSlotDay(current, next) && weeksKey(current) === weeksKey(next)) {
                if (next.start <= current.end + 1) {
                    if (next.end > current.end) current.end = next.end;
                    continue;
                }
            }
            if (current) out.push(current);
            current = {
                course: next.course,
                name: next.name,
                teacher: next.teacher,
                location: next.location,
                day: next.day,
                start: next.start,
                end: next.end,
                weeks: next.weeks
            };
        }
        if (current) out.push(current);
        return out;
    }

    function mergeStageTwo(list) {
        var out = [];
        var current = null;
        for (var i = 0; i < list.length; i++) {
            var next = list[i];
            if (current && sameSlotDay(current, next) && current.start === next.start && current.end === next.end) {
                current.weeks = unionWeeks(current.weeks, next.weeks);
                continue;
            }
            if (current) out.push(current);
            current = next;
        }
        if (current) out.push(current);
        return out;
    }

    entries = dropExactDuplicates(entries);
    entries.sort(orderStageOne);
    var merged = mergeStageOne(entries);
    merged.sort(orderStageTwo);
    merged = mergeStageTwo(merged);

    for (var m = 0; m < merged.length; m++) {
        var item = merged[m];
        var runs = runsOf(item.weeks);
        for (var k = 0; k < runs.length; k++) {
            var run = runs[k];
            if (run.end > maxWeek) maxWeek = run.end;
            if (item.end > maxPeriod) maxPeriod = item.end;
            item.course.blocks.push({
                dayOfWeek: item.day,
                startPeriod: item.start,
                endPeriod: item.end,
                startWeek: run.start,
                endWeek: run.end,
                weekType: run.weekType,
                location: item.location || null
            });
        }
    }

    if (!courses.length) {
        throw new Error(
            '这个学期没有解析到任何课程：可能还没排课，也可能登录状态已失效。' +
            '请重新登录、打开教务系统的课表页确认能看到课表后再试'
        );
    }

    // ---------- 学期名 / 开学日 / 总周数 ----------
    var todayIso = parseValidIso(data.today) || localTodayIso();

    // 大连交通大学学期编码：year = 年份 - 1980；termid '2' = 秋（第 1 学期），'1' = 春（第 2 学期）
    function effectiveTerm() {
        var yearId = intOf(data.year);
        var termId = intOf(data.term);
        if (yearId !== null && yearId >= 1 && (termId === 1 || termId === 2)) {
            var startYear = yearId >= 1000 ? yearId : yearId + 1980;
            return { start: startYear, kind: termId === 2 ? 1 : 2, fromPage: true };
        }
        var todayYear = parseInt(todayIso.substring(0, 4), 10);
        var month = parseInt(todayIso.substring(5, 7), 10);
        if (month >= 8) return { start: todayYear, kind: 1, fromPage: false };
        if (month <= 1) return { start: todayYear - 1, kind: 1, fromPage: false };
        return { start: todayYear - 1, kind: 2, fromPage: false };
    }

    function termName(eff) {
        return eff.start + '-' + (eff.start + 1) + '学年第' + eff.kind + '学期';
    }

    function estimateStart(eff) {
        if (eff.kind === 1) {
            return {
                iso: mondayOf(isoOf(new Date(Date.UTC(eff.start, 8, 1)))),
                rule: '第一学期 = 9 月 1 日所在周的周一'
            };
        }
        return {
            iso: mondayOf(isoOf(new Date(Date.UTC(eff.start + 1, 2, 2)))),
            rule: '第二学期 = 3 月 2 日所在周的周一'
        };
    }

    // 用 UTC 从 td0 与 currentWeek 倒推第 1 周周一，并做学期合理性检查
    function week1MondayFromInfo(eff) {
        if (!weekInfo) return { iso: null, invalidReason: '' };
        var rawTd0 = text(weekInfo.td0Text);
        if (!rawTd0) return { iso: null, invalidReason: '' };
        var validDate = parseValidIso(rawTd0);
        if (!validDate) {
            return { iso: null, invalidReason: 'invalidDate' };
        }
        var cw = intOf(weekInfo.currentWeek);
        if (cw === null || cw < 1 || cw > MAX_WEEK) {
            return { iso: null, invalidReason: 'noCurrentWeek' };
        }
        var dt = utcOf(validDate);
        var back = (dt.getUTCDay() + 6) % 7;
        var mondayMs = dt.getTime() - (back + (cw - 1) * 7) * 86400000;
        var week1Iso = isoOf(new Date(mondayMs));
        var minIso = eff.kind === 1 ? (eff.start + '-07-01') : ((eff.start + 1) + '-01-01');
        var maxIso = eff.kind === 1 ? (eff.start + '-11-30') : ((eff.start + 1) + '-05-31');
        if (week1Iso < minIso || week1Iso > maxIso) {
            return { iso: null, invalidReason: 'outOfRange' };
        }
        return { iso: week1Iso, invalidReason: '' };
    }

    var eff = effectiveTerm();
    var name0 = termName(eff);
    var derivedStart = week1MondayFromInfo(eff);
    var start = derivedStart.iso ? { iso: derivedStart.iso, rule: '' } : estimateStart(eff);

    // 总周数：优先教务周次选项最大值（1..30），课表更晚才抬高，最多 30
    var pageWeeks = 0;
    if (weekInfo && weekInfo.weekOptions instanceof Array) {
        for (var wi = 0; wi < weekInfo.weekOptions.length; wi++) {
            var wv = intOf(weekInfo.weekOptions[wi]);
            if (wv !== null && wv >= 1 && wv <= MAX_WEEK && wv > pageWeeks) pageWeeks = wv;
        }
    }
    var totalWeeks = SCHOOL_TOTAL_WEEKS;
    var weeksFromPage = false;
    var raisedBySchedule = false;
    var clamped = false;
    if (pageWeeks >= 1) { totalWeeks = pageWeeks; weeksFromPage = true; }
    if (maxWeek > totalWeeks) { totalWeeks = maxWeek; raisedBySchedule = true; }
    if (totalWeeks > MAX_WEEK) { totalWeeks = MAX_WEEK; clamped = true; }

    // ---------- 校区与节次时间 ----------
    // campusChoice: 0 = 沙河口（或 null 默认沙河口）, 1 = 旅顺口
    var campusChoice = data.campusChoice === 1 ? 1 : (data.campusChoice === 0 ? 0 : null);
    var isLushunkou = campusChoice === 1;
    var campusLabel = isLushunkou ? '旅顺口校区' : '沙河口校区';

    function parsePageSlots(texts) {
        if (!(texts instanceof Array) || !texts.length) return null;
        var parsed = [];
        var seen = {};
        for (var i = 0; i < texts.length; i++) {
            var line = fullWidthToHalf(text(texts[i]));
            var secM = /第\s*(\d+)\s*节/.exec(line);
            var times = line.match(/\d{1,2}:\d{2}/g);
            if (!secM || !times || times.length < 2) continue;
            var idx = parseInt(secM[1], 10);
            var tStart = (times[0].length === 4 ? '0' : '') + times[0];
            var tEnd = (times[1].length === 4 ? '0' : '') + times[1];
            if (!(idx >= 1 && idx <= MAX_PERIOD)) return null;
            if (!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(tStart)) return null;
            if (!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(tEnd)) return null;
            if (minutesOf(tEnd) <= minutesOf(tStart)) return null;
            if (seen['p' + idx]) return null;
            seen['p' + idx] = true;
            parsed.push({ periodIndex: idx, start: tStart, end: tEnd });
        }
        if (!parsed.length) return null;
        parsed.sort(function (a, b) { return a.periodIndex - b.periodIndex; });
        for (var j = 0; j < parsed.length; j++) {
            if (parsed[j].periodIndex !== j + 1) return null;
            if (j > 0 && minutesOf(parsed[j].start) < minutesOf(parsed[j - 1].end)) return null;
        }
        return parsed;
    }

    function copyPeriods(table) {
        var out = [];
        for (var i = 0; i < table.length; i++) {
            out.push({ periodIndex: table[i].periodIndex, start: table[i].start, end: table[i].end });
        }
        return out;
    }

    var pageSlots = isLushunkou ? null : parsePageSlots(rawSlotTexts);
    var pageSlotsRejected = !isLushunkou && rawSlotTexts !== null && rawSlotTexts.length > 0 && !pageSlots;
    var hasSlotTable = !!pageSlots;
    var periodTimes = hasSlotTable
        ? pageSlots
        : copyPeriods(isLushunkou ? LUSHUNKOU_PERIOD_TIMES : SHAHEKOU_PERIOD_TIMES);

    // H3 补节：超出当前节次表长度时，先试默认 12 节表同号节次（start >= prevEnd），接不上再按课间 5 分钟、每节 45 分钟顺推
    var fromBuiltin = [];
    var bySequence = [];
    var uncoveredFrom = 0;
    if (periodTimes.length && periodTimes[periodTimes.length - 1].periodIndex < maxPeriod) {
        var lastGiven = periodTimes[periodTimes.length - 1].periodIndex;
        for (var p = lastGiven + 1; p <= maxPeriod; p++) {
            var prev = periodTimes[periodTimes.length - 1];
            var prevEnd = minutesOf(prev.end);
            var builtinSlot = DEFAULT_PERIOD_TIMES[p - 1];
            if (builtinSlot && minutesOf(builtinSlot.start) >= prevEnd) {
                periodTimes.push({ periodIndex: p, start: builtinSlot.start, end: builtinSlot.end });
                fromBuiltin.push(p);
                continue;
            }
            var nextStart = prevEnd + EXTEND_BREAK_MINUTES;
            var nextEnd = nextStart + EXTEND_CLASS_MINUTES;
            if (nextEnd > 23 * 60 + 59) { uncoveredFrom = p; break; }
            periodTimes.push({ periodIndex: p, start: hhmmOf(nextStart), end: hhmmOf(nextEnd) });
            bySequence.push(p);
        }
    }

    // ---------- warnings ----------
    if (eff.fromPage) {
        warn(
            '只导入了教务系统里当前的学期（' + shortName(name0) +
            '）；要导入别的学期，请先在教务系统里切换到那个学期，再点「提取课表」'
        );
    } else {
        warn(
            '没有从教务系统读到当前学期，已按今天的日期推算为 ' + shortName(name0) +
            '。如果这不是你要导入的学期，请先在教务系统里切换到正确的学期，再点「提取课表」'
        );
    }

    if (campusChoice === null) {
        warn('未选择校区，节次时间暂按沙河口校区导入，如你是旅顺口校区请在学期管理里调整');
    }

    if (derivedStart.iso) {
        warn('开学日按教务系统周课表日期倒推为 ' + start.iso + '，请在学期管理里核对');
    } else {
        if (derivedStart.invalidReason) {
            warn('教务系统周课表的日期不合法或与当前学期对不上，未能用来倒推开学日，请在学期管理里核对');
        }
        warn(
            '教务系统没有给出可用的开学日期，第 1 周按「' + start.rule + '」推算为 ' + start.iso +
            '，请在学期管理里核对成学校实际开学日'
        );
    }

    if (raisedBySchedule) {
        if (weeksFromPage) {
            warn(
                '教务系统的周次列表只到第 ' + pageWeeks + ' 周，课表里有第 ' + maxWeek +
                ' 周的课，已按 ' + totalWeeks + ' 周导入' + (clamped ? '（最多 ' + MAX_WEEK + ' 周）' : '') +
                '，如与实际不符可在学期管理里改'
            );
        } else {
            warn(
                '没有读到教务系统的学期周次列表：先按 ' + SCHOOL_TOTAL_WEEKS + ' 周导入，课表里有第 ' + maxWeek +
                ' 周的课，已把总周数抬到 ' + totalWeeks + ' 周' + (clamped ? '（最多 ' + MAX_WEEK + ' 周）' : '') +
                '，如与实际不符可在学期管理里改'
            );
        }
    } else if (weeksFromPage) {
        warn('学期总周数按教务系统的周次列表导入（共 ' + totalWeeks + ' 周），如与实际不符可在学期管理里改');
    } else {
        warn(
            '没有读到教务系统的学期周次列表，已按 ' + SCHOOL_TOTAL_WEEKS + ' 周导入（课表里最晚排到第 ' + maxWeek +
            ' 周），如与实际不符可在学期管理里改'
        );
    }

    if (isLushunkou) {
        warn('已按旅顺口校区常用的 11 节节次时间导入（第 1 节 08:25-09:10），请在学期管理里核对');
    } else if (hasSlotTable) {
        var firstSlot = periodTimes[0];
        warn(
            '已按个人课表页面的沙河口校区节次时间导入（第 ' + firstSlot.periodIndex + ' 节 ' + firstSlot.start + '-' + firstSlot.end +
            '），请在学期管理里核对'
        );
    } else {
        if (pageSlotsRejected) {
            warn('个人课表页面里的节次时间不完整或有重叠，未能直接采用，请在学期管理里核对');
        }
        warn('没有从个人课表页面读到节次时间，已按' + shortName(campusLabel) + '常用的 11 节节次时间导入，请在学期管理里核对');
    }

    if (fromBuiltin.length || bySequence.length) {
        var fillTexts = [];
        if (fromBuiltin.length) fillTexts.push(sectionsText(fromBuiltin) + '用空课常用节次时间');
        if (bySequence.length) fillTexts.push(sectionsText(bySequence) + '按上一节下课后课间 5 分钟、每节 45 分钟顺推');
        var filledAll = fromBuiltin.concat(bySequence).sort(function (a, b) { return a - b; });
        warn(
            '课表用到了' + sectionsText(filledAll) + '，现有节次时间表没有覆盖，已补上：' + fillTexts.join('，') +
            '，请在学期管理里核对'
        );
    }
    if (uncoveredFrom) {
        warn(
            '课表用到了第 ' + uncoveredFrom + ' 节及以后，顺推的时间会越过当天 23:59，这些节次没有补上时间（课程已导入），请在学期管理里补上'
        );
    }

    if (unscheduledNames.length > 0) {
        warn(
            '有 ' + unscheduledNames.length + ' 门课程或教学环节没有上课时间（例如 ' + sampleText(unscheduledNames) +
            '），未导入，请核对'
        );
    }

    if (missing.name > 0) {
        warn('有 ' + missing.name + ' 条课程安排缺少课程名，已跳过：教务数据不完整时会出现，如发现少课请反馈');
    }
    if (missing.day > 0) {
        warn('有 ' + missing.day + ' 条课程安排缺星期（或星期不在 1-7），已跳过：教务数据不完整时会出现，如发现少课请反馈');
    }
    if (missing.period > 0) {
        warn('有 ' + missing.period + ' 条课程安排缺节次（或节次不合理），已跳过：教务数据不完整时会出现，如发现少课请反馈');
    }
    if (missing.week > 0) {
        var weekExtra = '';
        if (weekSamples.length) {
            var sampleTexts = [];
            for (var ws = 0; ws < weekSamples.length; ws++) sampleTexts.push(shortName(weekSamples[ws]));
            weekExtra = '（认不出的周次如「' + sampleTexts.join('」「') + '」）';
        }
        warn('有 ' + missing.week + ' 条课程安排缺周次或全超出 1-' + MAX_WEEK + ' 周' + weekExtra + '，已跳过，如发现少课请反馈');
    }

    var missingTeacherCount = countKeys(missingTeacherCourses);
    if (missingTeacherCount > 0) {
        warn(
            '有 ' + missingTeacherCount + ' 门课没给上课教师（例如 ' + sampleText(missingTeacherSamples) +
            '）：已照常导入，教师暂时空着，可在「编辑课程」里补上'
        );
    }

    var missingLocationCount = countKeys(missingLocationCourses);
    if (missingLocationCount > 0) {
        warn(
            '有 ' + missingLocationCount + ' 门课没给上课地点（例如 ' + sampleText(missingLocationSamples) +
            '）：已照常导入，地点暂时空着，可在「编辑课程」里补上'
        );
    }

    if (serialGroups > 0) {
        warn(
            '有 ' + serialGroups + ' 处括号里只写了纯数字（如「(1)」「(1-2)」）：那是教学班序号不是周次，' +
            '已忽略，请核对这几门课的周次'
        );
    }
    if (noteGroups > 0) {
        warn(
            '有 ' + noteGroups + ' 处周次里的括号备注（如「' + shortName(noteSample) + '」）不是周次，' +
            '已忽略，请核对这几门课的周次'
        );
    }
    if (droppedWeeks > 0) {
        warn('有 ' + droppedWeeks + ' 个周次超出 1-' + MAX_WEEK + ' 周，已丢弃（教务给出的周次不正常）');
    }
    if (orphanMarkers > 0) {
        warn('有 ' + orphanMarkers + ' 处「单/双」标记找不到对应的周次（教务数据写得不完整），这些标记已忽略');
    }
    if (bothMarks > 0) {
        warn(
            '有 ' + bothMarks + ' 处周次里「单」「双」同时出现（如「1-16周(单双周)」），已按每周都上处理，请核对'
        );
    }

    var payloadCourses = [];
    for (var c = 0; c < courses.length; c++) {
        if (!courses[c].blocks.length) continue;
        payloadCourses.push({
            name: courses[c].name,
            teacher: courses[c].teacher,
            note: null,
            blocks: courses[c].blocks
        });
    }

    return JSON.stringify({
        specVersion: 1,
        kind: 'schedule',
        ocrAssisted: false,
        warnings: warningsOut(),
        terms: [
            {
                name: name0,
                firstDay: start.iso,
                totalWeeks: totalWeeks,
                periodTimes: periodTimes,
                courses: payloadCourses
            }
        ]
    });
})()
