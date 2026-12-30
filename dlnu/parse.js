(function () {
    // 大连民族大学教务系统（移动强智 /njwhd/ REST）适配器 —— 第二步：纯转换。
    //
    // 移植自 shiguang_warehouse 的 DLNU/dlnu.js
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 ZGxudQ）
    //   上游快照 30a1a15（2026-12-01 拉取），本校脚本最后一次修改 16b188a（2026-11-20）。
    // 输入是 extract.js 交出的 { term, campus, today, firstWeekDates, teachingWeeks, rows }；
    //   纯转换函数，不碰页面也不发网络请求。
    //
    // 移植改动：
    //   1. 周次：优先 classWeekDetails，其次 classWeek；完整支持单双前缀/后缀/无逗号/空格/全角逗号/段首「第」、
    //      只剥「共 N 周」备注、混杂节次与教学班序号/备注剔除、逆序与单双同写提醒、超过 30 周部分丢弃并提醒。
    //   2. 节次：优先 weekNoteDetail（逗号/分号/顿号拆分，全符合 [1-7](01..20) 才采用），否则回落 classTime
    //      （[1-7]([0-9]{2})+，恰好两节且 s0 < s1 展开闭区间），按星期分组把连续节次切成段。
    //   3. 校区节次表：逐节照抄上游开发区与金石滩 12 节表；未知校区在 <=12 节时省略 periodTimes 并提醒，
    //      >12 节时以内置 12 节为底按 H3 顺推并输出；任何表超出 12 节按 H3（课间 5 分钟、每节 45 分钟，越 23:59 停）补齐并提醒。
    //   4. 逐课时间校验：若某门课只对应单一连续段且给出的 startTime / endTIme / endTime 与所选校区节次表不一致，
    //      仍按节次导入并汇总一条提醒（点名最多 3 门、课名截 20 字）。
    //   5. 教师/地点与合并：占位词转 null 并分门汇总提醒；先对完全重复的原始行去重，同 (name, teacher, location, day)
    //      按周合并相邻/重叠节次，再按节次段归并周次并切极大段（ALL/ODD/EVEN）；不同教师不合并。
    //   6. 开学日与总周数：firstWeekDates 过滤合法日历日期后取最早一天回退到周一；无有效日期按 today 周一推算并提醒；
    //      总周数取 teachingWeeks 的 max(count, maxWeek)，缺失用 20 并提醒，课表更晚抬高，上限 30。
    //   7. 提醒收口：所有动态原文进提醒前截到 20 字，单条 <=200 字；超过 20 条保留前 19 条，第 20 条写「另有 N 条…」。

    var data = JSON.parse(typeof __ncInput === 'undefined' ? '{}' : __ncInput);
    var term = data.term && typeof data.term === 'object' ? data.term : {};
    var campus = data.campus && typeof data.campus === 'object' ? data.campus : {};
    var rows = Array.isArray(data.rows) ? data.rows : [];

    var MAX_WEEK = 30;
    var DEFAULT_WEEKS = 20;
    var MAX_PERIOD = 20;
    var EXTEND_BREAK_MINUTES = 5;
    var EXTEND_CLASS_MINUTES = 45;
    var MAX_WARNINGS = 20;
    var MAX_WARNING_TEXT = 200;
    var NAME_LIMIT = 20;

    // 逐节照抄上游 DLNU/dlnu.js 的 fallbackTimesByCampus
    var KAIFAQU_PERIOD_TIMES = [
        { periodIndex: 1, start: '08:00', end: '08:45' },
        { periodIndex: 2, start: '08:55', end: '09:40' },
        { periodIndex: 3, start: '10:00', end: '10:45' },
        { periodIndex: 4, start: '10:55', end: '11:40' },
        { periodIndex: 5, start: '13:30', end: '14:15' },
        { periodIndex: 6, start: '14:25', end: '15:10' },
        { periodIndex: 7, start: '15:20', end: '16:05' },
        { periodIndex: 8, start: '16:15', end: '17:00' },
        { periodIndex: 9, start: '18:00', end: '18:45' },
        { periodIndex: 10, start: '18:55', end: '19:40' },
        { periodIndex: 11, start: '20:00', end: '20:45' },
        { periodIndex: 12, start: '20:55', end: '21:40' }
    ];

    var JINSHITAN_PERIOD_TIMES = [
        { periodIndex: 1, start: '08:30', end: '09:10' },
        { periodIndex: 2, start: '09:20', end: '10:00' },
        { periodIndex: 3, start: '10:20', end: '11:00' },
        { periodIndex: 4, start: '11:10', end: '11:50' },
        { periodIndex: 5, start: '13:30', end: '14:10' },
        { periodIndex: 6, start: '14:20', end: '15:00' },
        { periodIndex: 7, start: '15:20', end: '16:00' },
        { periodIndex: 8, start: '16:10', end: '16:50' },
        { periodIndex: 9, start: '18:30', end: '19:10' },
        { periodIndex: 10, start: '19:20', end: '20:00' },
        { periodIndex: 11, start: '20:10', end: '20:50' },
        { periodIndex: 12, start: '21:00', end: '21:40' }
    ];

    // 空课内置 12 节默认表（用于未知校区 > 12 节时的 H3 底表）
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

    function has(dict, key) {
        return Object.prototype.hasOwnProperty.call(dict, key);
    }

    function text(value) {
        if (value === null || value === undefined) return '';
        return String(value).replace(/[\u00a0\u3000\s]+/g, ' ').replace(/^\s+|\s+$/g, '');
    }

    function shortName(value) {
        var line = text(value);
        return line.length > NAME_LIMIT ? line.substring(0, NAME_LIMIT - 1) + '…' : line;
    }

    function isPlaceholder(value) {
        return /^(未知|待定|暂无|无)(上课)?(教师|老师|教室|地点)?$/.test(text(value));
    }

    function realOrNull(value) {
        var s = text(value);
        return !s || isPlaceholder(s) ? null : s;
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

    function parseValidIso(value) {
        var m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(text(value));
        if (!m) return null;
        var y = parseInt(m[1], 10);
        var mon = parseInt(m[2], 10);
        var day = parseInt(m[3], 10);
        if (mon < 1 || mon > 12 || day < 1 || day > 31) return null;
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

    function timeOf(value) {
        var m = /^([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/.exec(text(value));
        if (!m) return null;
        return (m[1].length < 2 ? '0' + m[1] : m[1]) + ':' + m[2];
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

    function sampleText(list) {
        var out = [];
        for (var i = 0; i < list.length && i < 3; i++) out.push(shortName(list[i]));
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
        shown.push('另有 ' + (allWarnings.length - (MAX_WARNINGS - 1)) + ' 条核对提示没有显示，请以教务为准核对');
        return shown;
    }

    // ---------- 周次解析 ----------
    var droppedWeeks = 0;
    var orphanMarkers = 0;
    var serialGroups = 0;
    var noteGroups = 0;
    var noteSample = '';
    var bothMarks = 0;
    var reversedRanges = 0;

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
        // 「第1周第3周」「1-8周10-16周」连着写：后一段自己也写了「周」才补分隔，免得两段数字粘成一个
        cleaned = cleaned.replace(/周(?=\s*第?\s*[0-9]+\s*周?\s*(?:-\s*第?\s*[0-9]+\s*)?(?:\(\s*周\s*\)|周))/g, '周,');
        // 混在周次里的节次（「第3-4节,1-16周」）整段摘除
        cleaned = cleaned.replace(/第?\s*[0-9]+\s*(?:-\s*[0-9]+\s*)?节/g, ',');
        // 只剥「共 N 周」备注本身，不吞后面的真实周次
        cleaned = cleaned.replace(/共\s*[0-9]+\s*周?/g, '');
        // 裸前置标记如「(单)1-8周，双 9-16周」粘到数字上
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
        // 后缀转成逗号后若与后续数字间仍有空白，再粘合一次防止孤立标记向前误并
        cleaned = cleaned.replace(/(^|[,\s])([单双])\s+(?:第\s*)?(?=[0-9])/g, '$1$2');
        // 其余括号：纯数字序号直接忽略，含非周次字眼的备注计数点名，其余仅留内容
        cleaned = cleaned.replace(/\(([^()]*)\)/g, function (all, inner) {
            if (/^[0-9\s,-]+$/.test(inner) && /[0-9]/.test(inner)) {
                serialGroups++;
                return ',';
            }
            if (/[^0-9\s,单双周第-]/.test(inner)) {
                noteGroups++;
                if (!noteSample) noteSample = shortName(all);
                return ',';
            }
            return ',' + inner + ',';
        });
        cleaned = cleaned.replace(/[()]/g, ',');
        cleaned = cleaned.replace(/周/g, '');
        cleaned = cleaned.replace(/第\s*(?=[0-9])/g, '');
        cleaned = cleaned.replace(/-\s*第\s*/g, '-');
        // 「1 周-16周」去掉「周」后剩「1 -16」，连回区间；横线后是三位数或跟着别的字（「3 周-101教室」）的是备注，不连
        cleaned = cleaned.replace(/([0-9])\s+-\s*(?=[0-9]{1,2}(?:[\s,单双]|$))/g, '$1-');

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
                var isRange = bounds.length > 1;
                var start = parseInt(bounds[0], 10);
                var end = isRange ? parseInt(bounds[1], 10) : start;
                if (isNaN(start) || isNaN(end)) continue;
                if (end < start) {
                    reversedRanges++;
                    var swap = start;
                    start = end;
                    end = swap;
                }
                if (end > 999) { droppedWeeks++; if (start > MAX_WEEK) continue; end = MAX_WEEK; }   // 多半是数字粘在一起了，不逐周数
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

    // ---------- 节次解析 ----------
    function readSectionCodes(row) {
        var rawNote = text(row.weekNoteDetail);
        if (rawNote) {
            var parts = rawNote.split(/[,，、;；]/);
            var cleanParts = [];
            var allValid = true;
            for (var i = 0; i < parts.length; i++) {
                var p = text(parts[i]);
                if (!p) continue;
                if (!/^[1-7](0[1-9]|1[0-9]|20)$/.test(p)) {
                    allValid = false;
                    break;
                }
                cleanParts.push(parseInt(p, 10));
            }
            if (cleanParts.length && allValid) return cleanParts;
        }

        var code = text(row.classTime);
        if (!/^[1-7]([0-9]{2})+$/.test(code)) return [];
        var day = parseInt(code.charAt(0), 10);
        var pairs = code.substring(1).match(/[0-9]{2}/g) || [];
        var secs = [];
        for (var j = 0; j < pairs.length; j++) {
            var sec = parseInt(pairs[j], 10);
            if (!(sec >= 1 && sec <= MAX_PERIOD)) return [];
            secs.push(sec);
        }
        if (secs.length === 2 && secs[0] < secs[1]) {
            var expanded = [];
            for (var s = secs[0]; s <= secs[1]; s++) expanded.push(day * 100 + s);
            return expanded;
        }
        var out = [];
        for (var k = 0; k < secs.length; k++) out.push(day * 100 + secs[k]);
        return out;
    }

    function splitSectionRuns(codes) {
        var uniq = [];
        var seen = {};
        for (var i = 0; i < codes.length; i++) {
            if (!seen[codes[i]]) {
                seen[codes[i]] = true;
                uniq.push(codes[i]);
            }
        }
        uniq.sort(function (a, b) { return a - b; });
        var runs = [];
        for (var j = 0; j < uniq.length; j++) {
            var day = Math.floor(uniq[j] / 100);
            var sec = uniq[j] % 100;
            var last = runs.length ? runs[runs.length - 1] : null;
            if (last && last.day === day && last.end + 1 === sec) {
                last.end = sec;
            } else {
                runs.push({ day: day, start: sec, end: sec });
            }
        }
        return runs;
    }

    // ---------- 逐行解析 ----------
    var missing = { name: 0, period: 0, week: 0 };
    var weekSamples = [];
    var missingTeacherCourses = {};
    var missingTeacherSamples = [];
    var missingLocationCourses = {};
    var missingLocationSamples = [];
    var customTimeChecks = [];
    var seenRows = {};
    var entries = [];
    var maxPeriod = 0;

    function addWeekSample(raw) {
        var s = shortName(raw);
        if (!s || weekSamples.length >= 3 || weekSamples.indexOf(s) >= 0) return;
        weekSamples.push(s);
    }

    for (var r = 0; r < rows.length; r++) {
        var row = rows[r] || {};
        var dedupKey = 'r' + JSON.stringify([
            text(row.courseName), text(row.teacherName), text(row.location),
            text(row.classWeekDetails), text(row.classWeek), text(row.weekNoteDetail),
            text(row.classTime), text(row.startTime), text(row.endTIme), text(row.endTime)
        ]);
        if (has(seenRows, dedupKey)) continue;
        seenRows[dedupKey] = true;

        var cname = text(row.courseName);
        if (!cname || isPlaceholder(cname) || cname === '未知课程') {
            missing.name++;
            continue;
        }
        var codes = readSectionCodes(row);
        if (!codes.length) {
            missing.period++;
            continue;
        }
        var secRuns = splitSectionRuns(codes);
        var weekExpr = text(row.classWeekDetails) || text(row.classWeek);
        var weeks = weeksOf(weekExpr);
        if (!weeks.length) {
            missing.week++;
            addWeekSample(weekExpr);
            continue;
        }

        var teacher = realOrNull(row.teacherName);
        var location = realOrNull(row.location);
        if (!teacher) {
            missingTeacherCourses['n' + cname] = true;
            if (missingTeacherSamples.length < 3 && missingTeacherSamples.indexOf(cname) < 0) {
                missingTeacherSamples.push(cname);
            }
        }
        if (!location) {
            missingLocationCourses['n' + cname] = true;
            if (missingLocationSamples.length < 3 && missingLocationSamples.indexOf(cname) < 0) {
                missingLocationSamples.push(cname);
            }
        }

        var cStart = timeOf(row.startTime);
        var cEnd = timeOf(row.endTIme) || timeOf(row.endTime);
        if (secRuns.length === 1 && cStart !== null && cEnd !== null && minutesOf(cStart) < minutesOf(cEnd)) {
            customTimeChecks.push({
                name: cname,
                startPeriod: secRuns[0].start,
                endPeriod: secRuns[0].end,
                start: cStart,
                end: cEnd
            });
        }

        for (var sr = 0; sr < secRuns.length; sr++) {
            var seg = secRuns[sr];
            if (seg.end > maxPeriod) maxPeriod = seg.end;
            entries.push({
                name: cname,
                teacher: teacher,
                location: location,
                day: seg.day,
                start: seg.start,
                end: seg.end,
                weeks: weeks
            });
        }
    }

    // ---------- 同 (name, teacher, location, day) 按周合并，再按节次段归并周次 ----------
    var groups = {};
    var groupList = [];
    for (var ei = 0; ei < entries.length; ei++) {
        var item = entries[ei];
        var gkey = 'g' + JSON.stringify([item.name, item.teacher || '', item.location || '', item.day]);
        var grp = groups[gkey];
        if (!grp) {
            grp = { name: item.name, teacher: item.teacher, location: item.location, day: item.day, weeksMap: {} };
            groups[gkey] = grp;
            groupList.push(grp);
        }
        for (var wi = 0; wi < item.weeks.length; wi++) {
            var wk = item.weeks[wi];
            if (!grp.weeksMap[wk]) grp.weeksMap[wk] = [];
            grp.weeksMap[wk].push({ start: item.start, end: item.end });
        }
    }

    function numericAsc(a, b) { return a - b; }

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
            var wnum = weekKeys[q];
            var parts = g.weeksMap[wnum].slice(0).sort(function (a, b) {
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
                segMap[skey].weeks.push(wnum);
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
        throw new Error('所选学期和校区没有可导入的课程：请先在教务系统中确认课表已显示，再点「提取课表」');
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

    for (var si = 0; si < slots.length; si++) {
        var slot = slots[si];
        var ckey = 'c' + JSON.stringify([slot.name, slot.teacher || '']);
        var course = courseByKey[ckey];
        if (!course) {
            course = { name: slot.name, teacher: slot.teacher, note: null, blocks: [] };
            courseByKey[ckey] = course;
            courses.push(course);
        }
        var runs = runsOf(slot.weeks);
        for (var ri = 0; ri < runs.length; ri++) {
            if (runs[ri].end > maxWeek) maxWeek = runs[ri].end;
            course.blocks.push({
                dayOfWeek: slot.day,
                startPeriod: slot.start,
                endPeriod: slot.end,
                startWeek: runs[ri].start,
                endWeek: runs[ri].end,
                weekType: runs[ri].weekType,
                location: slot.location
            });
        }
    }

    // ---------- 开学日与总周数 ----------
    var rawFirstDates = Array.isArray(data.firstWeekDates) ? data.firstWeekDates : null;
    var validDates = [];
    var invalidFirstDates = 0;
    if (rawFirstDates) {
        for (var fd = 0; fd < rawFirstDates.length; fd++) {
            var rawDateText = text(rawFirstDates[fd]);
            if (!rawDateText) continue;
            var validIso = parseValidIso(rawDateText);
            if (validIso) {
                validDates.push(validIso);
            } else {
                invalidFirstDates++;
            }
        }
    }
    validDates.sort();

    var earliestDate = validDates.length ? validDates[0] : null;
    var firstDay = earliestDate ? mondayOf(earliestDate) : null;
    var firstDayEstimated = false;
    if (!firstDay) {
        var todayIso = parseValidIso(data.today) || localTodayIso();
        firstDay = mondayOf(todayIso);
        firstDayEstimated = true;
    }

    var twObj = data.teachingWeeks && typeof data.teachingWeeks === 'object' ? data.teachingWeeks : null;
    var twCount = twObj ? intOf(twObj.count) : null;
    var twMax = twObj ? intOf(twObj.maxWeek) : null;
    var teachingWeeksVal = Math.max(twCount && twCount > 0 ? twCount : 0, twMax && twMax > 0 ? twMax : 0);
    var missingTeachingWeeks = !(teachingWeeksVal >= 1);
    var totalWeeks = missingTeachingWeeks ? DEFAULT_WEEKS : Math.min(teachingWeeksVal, MAX_WEEK);
    var teachingWeeksClamped = !missingTeachingWeeks && teachingWeeksVal > MAX_WEEK;
    var raisedBySchedule = false;
    if (maxWeek > totalWeeks) {
        raisedBySchedule = true;
        totalWeeks = maxWeek;
    }

    // ---------- 学期名 ----------
    function inferTermName(iso) {
        var year = parseInt(iso.substring(0, 4), 10);
        var month = parseInt(iso.substring(5, 7), 10);
        if (month >= 8) return year + '-' + (year + 1) + '学年第一学期';
        if (month <= 1) return (year - 1) + '-' + year + '学年第一学期';
        if (month === 7) return (year - 1) + '-' + year + '学年第三学期';
        return (year - 1) + '-' + year + '学年第二学期';
    }

    var rawTermName = text(term.name) || text(term.id);
    var termNameInferred = false;
    if (!rawTermName) {
        rawTermName = inferTermName(firstDay);
        termNameInferred = true;
    }

    // ---------- 校区与节次时间 ----------
    function copyPeriods(table) {
        var out = [];
        for (var i = 0; i < table.length; i++) {
            out.push({ periodIndex: table[i].periodIndex, start: table[i].start, end: table[i].end });
        }
        return out;
    }

    var campusName = text(campus.name);
    var campusSource = text(campus.source);
    var matchedCampus = '';
    var baseTable = null;
    if (campusName.indexOf('开发区') >= 0) {
        matchedCampus = '开发区';
        baseTable = KAIFAQU_PERIOD_TIMES;
    } else if (campusName.indexOf('金石滩') >= 0) {
        matchedCampus = '金石滩';
        baseTable = JINSHITAN_PERIOD_TIMES;
    }

    var periodTimes = null;
    var unknownCampusUsedDefault = false;
    if (baseTable) {
        periodTimes = copyPeriods(baseTable);
    } else if (maxPeriod > DEFAULT_PERIOD_TIMES.length) {
        periodTimes = copyPeriods(DEFAULT_PERIOD_TIMES);
        unknownCampusUsedDefault = true;
    }

    var fromBuiltin = [];
    var bySequence = [];
    var uncoveredFrom = 0;
    if (periodTimes !== null && periodTimes.length < maxPeriod) {
        for (var p = periodTimes.length + 1; p <= maxPeriod; p++) {
            var prevEnd = minutesOf(periodTimes[periodTimes.length - 1].end);
            var defSlot = p <= DEFAULT_PERIOD_TIMES.length ? DEFAULT_PERIOD_TIMES[p - 1] : null;
            if (defSlot && minutesOf(defSlot.start) >= prevEnd) {
                periodTimes.push({ periodIndex: p, start: defSlot.start, end: defSlot.end });
                fromBuiltin.push(p);
            } else {
                var nextStart = prevEnd + EXTEND_BREAK_MINUTES;
                var nextEnd = nextStart + EXTEND_CLASS_MINUTES;
                if (nextEnd > 23 * 60 + 59) {
                    uncoveredFrom = p;
                    break;
                }
                periodTimes.push({ periodIndex: p, start: hhmmOf(nextStart), end: hhmmOf(nextEnd) });
                bySequence.push(p);
            }
        }
    }

    var mismatchCourses = {};
    var mismatchSamples = [];
    // 没认出校区时应用按默认节次时间显示，就拿默认表核对
    var checkTimes = periodTimes || DEFAULT_PERIOD_TIMES;
    for (var ct = 0; ct < customTimeChecks.length; ct++) {
        var chk = customTimeChecks[ct];
        var sSlot = checkTimes[chk.startPeriod - 1];
        var eSlot = checkTimes[chk.endPeriod - 1];
        if (sSlot && eSlot && (sSlot.start !== chk.start || eSlot.end !== chk.end)) {
            mismatchCourses['m' + chk.name] = true;
            if (mismatchSamples.length < 3 && mismatchSamples.indexOf(chk.name) < 0) {
                mismatchSamples.push(chk.name);
            }
        }
    }

    // ---------- 统一整理提醒 ----------
    var shownTermName = shortName(rawTermName);
    if (termNameInferred) {
        warn('教务系统没有给出学期名称，已按开学日期记为 ' + shownTermName + '，请在学期管理里核对');
    } else if (text(term.source) === 'first') {
        warn('教务系统未标记当前学期，已默认导入学期列表第 1 项（' + shownTermName + '），请在学期管理里核对');
    } else if (term.count > 1) {
        warn('已导入教务系统当前的学期（' + shownTermName + '）；要导入其他学期，请在学期管理里核对');
    } else {
        warn('已导入教务系统返回的学期（' + shownTermName + '），请在学期管理里核对');
    }

    if (campusSource === 'default') {
        warn('学校有多个校区，未选择具体校区，已暂按「' + shortName(campusName || '默认校区') + '」导入，如不符请在学期管理里调整节次时间');
    }

    if (invalidFirstDates > 0) {
        warn('教务系统返回的第一周日期里有无效日期，已忽略');
    }
    if (firstDayEstimated) {
        warn('没能从教务系统读到第一周日期，已按今天所在周的周一推算为 ' + firstDay + '，请在学期管理里核对');
    } else if (firstDay !== earliestDate) {
        warn('教务给出的第一周日期为 ' + earliestDate + '，第 1 周已回退到同一周的周一 ' + firstDay + '，请在学期管理里核对');
    }

    if (missingTeachingWeeks) {
        warn('没能从教务系统读到教学周数，已按 ' + DEFAULT_WEEKS + ' 周导入，请在学期管理里核对');
    } else if (teachingWeeksClamped) {
        warn('教务给出的教学周数（' + teachingWeeksVal + ' 周）超过 ' + MAX_WEEK + ' 周，已按 ' + MAX_WEEK + ' 周导入，请在学期管理里核对');
    }
    if (raisedBySchedule) {
        warn('课表里有第 ' + maxWeek + ' 周的课，超过原定周数，学期总周数已按 ' + totalWeeks + ' 周导入，请在学期管理里核对');
    }

    if (matchedCampus) {
        warn('已按' + matchedCampus + '校区节次时间导入（第 1 节 ' + periodTimes[0].start + '-' + periodTimes[0].end + '），请在学期管理里核对');
    } else if (unknownCampusUsedDefault) {
        warn('未能识别校区「' + shortName(campusName || '未命名') + '」，且课表排到了第 ' + maxPeriod + ' 节，已按常用 12 节为基础顺推导入，请在学期管理里核对');
    } else {
        warn('未能识别校区「' + shortName(campusName || '未命名') + '」，将使用空课默认 12 节节次时间，请在学期管理里核对');
    }

    if (fromBuiltin.length || bySequence.length) {
        var fillParts = [];
        if (fromBuiltin.length) fillParts.push(sectionsText(fromBuiltin) + '沿用空课常用节次时间');
        if (bySequence.length) {
            fillParts.push(sectionsText(bySequence) + '按上一节下课后课间 ' + EXTEND_BREAK_MINUTES + ' 分钟、每节 ' + EXTEND_CLASS_MINUTES + ' 分钟顺推');
        }
        var filledAll = fromBuiltin.concat(bySequence).sort(numericAsc);
        warn('课表用到了' + sectionsText(filledAll) + '，现有节次时间没有覆盖，已补上：' + fillParts.join('，') + '，请在学期管理里核对');
    }
    if (uncoveredFrom) {
        warn('课表用到了第 ' + uncoveredFrom + ' 节及以后，顺推时间会越过当天 23:59，这些节次没有补上时间（课程已导入），请在学期管理里补上');
    }

    var mismatchCount = countKeys(mismatchCourses);
    if (mismatchCount > 0) {
        warn('有 ' + mismatchCount + ' 门课的自定上下课时间与' + (matchedCampus ? '所选校区' : '默认') + '节次时间不一致（例如 ' + sampleText(mismatchSamples) + '），已按节次导入，请在「编辑课程」里核对');
    }

    if (missing.name > 0) {
        warn('有 ' + missing.name + ' 条排课缺少课程名，已跳过：教务数据不完整时会出现，如发现少课请反馈');
    }
    if (missing.period > 0) {
        warn('有 ' + missing.period + ' 条排课缺节次或节次超出范围，已跳过：教务数据不完整时会出现，如发现少课请反馈');
    }
    if (missing.week > 0) {
        var weekExtra = weekSamples.length ? '（认不出的周次如「' + weekSamples.join('」「') + '」）' : '';
        warn('有 ' + missing.week + ' 条排课缺周次或全超出 1-' + MAX_WEEK + ' 周' + weekExtra + '，已跳过，如发现少课请反馈');
    }

    var missingTeacherCount = countKeys(missingTeacherCourses);
    if (missingTeacherCount > 0) {
        warn('有 ' + missingTeacherCount + ' 门课没给上课教师（例如 ' + sampleText(missingTeacherSamples) + '）：已照常导入，教师暂时空着，可在「编辑课程」里补上');
    }
    var missingLocationCount = countKeys(missingLocationCourses);
    if (missingLocationCount > 0) {
        warn('有 ' + missingLocationCount + ' 门课没给上课地点（例如 ' + sampleText(missingLocationSamples) + '）：已照常导入，上课地点暂时空着，可在「编辑课程」里补上');
    }

    if (serialGroups > 0) {
        warn('有 ' + serialGroups + ' 处括号里只写了纯数字（如「(1)」「(1-2)」）：那是教学班序号不是周次，已忽略，请核对这几门课的周次');
    }
    if (noteGroups > 0) {
        warn('有 ' + noteGroups + ' 处周次里的括号备注（如「' + noteSample + '」）不是周次，已忽略，请核对这几门课的周次');
    }
    if (droppedWeeks > 0) {
        warn('有 ' + droppedWeeks + ' 个周次超出 1-' + MAX_WEEK + ' 周，已丢弃（教务给出的周次不正常）');
    }
    if (orphanMarkers > 0) {
        warn('有 ' + orphanMarkers + ' 处「单/双」标记找不到对应的周次（教务数据写得不完整），这些标记已忽略');
    }
    if (bothMarks > 0) {
        warn('有 ' + bothMarks + ' 处周次里「单」「双」同时出现（如「1-16周(单双周)」），已按每周都上处理，请核对');
    }
    if (reversedRanges > 0) {
        warn('有 ' + reversedRanges + ' 处周次起止写反了（已自动按从小到大排列），请核对这几门课的周次');
    }

    var termPayload = {
        name: rawTermName,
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
