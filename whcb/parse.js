(function () {
    // 武汉船舶职业技术学院教务适配器（金智 EMAP jwapp 课表页面解析）—— 第二步：纯转换。
    //
    // 移植自 shiguang_warehouse 的 WHCB/WHCB.js
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 一丝不旺）
    //   上游快照 30a1a15（2026-12-01），本校脚本最后一次修改 1fe584c（2026-08-23）。
    //
    // 移植改动：
    //   1. 12 节固定节次时间逐节照抄上游 TimeSlots（08:10-20:40）；超出 12 节按 H3 补齐（先查内置 12 节表，
    //      接不上按课间 5 分钟、每节 45 分钟顺推，越过 23:59 停止并提醒）。
    //   2. 课名剥离尾部 [...] 课程编码并清洗空白，缺课名或占位词跳过并提醒。
    //   3. 周次解析全面升级：支持 (单)/(双)/裸单双前后缀、逗号/顿号/空格多段、第 N 周、共 N 周剥离、
    //      括号序号与备注忽略、超过第 30 周丢弃并提醒，同时防止 1-101/3-204 数字教室被误吞为周次。
    //   4. 节次优先使用单元格 beginUnit/endUnit（取 min/max），当为 1-1 或属性无效时从 rawRoom 提取
    //      带「节」字或 1..20 范围内的节次段并排除 3-204 等数字教室；仍无有效节次且属性缺失时跳过并提醒。
    //   5. 教室剔除周次段与节次段后保留有效地点，教师与地点占位词（未知/待定/暂无/无/未指定等）转 null 并提醒；
    //      同名同师同地同星期按周合并相邻或重叠节次并去重周次，不同教师分开保留。
    //   6. 开学日按 today 所在周周一推算并提醒，总周数默认 20（课表最晚周更晚则抬高至最多 30）并提醒；
    //      所有动态原文进提醒前经 shortName 截到 20 字，单条最多 200 字，最多 20 条（溢出在第 20 条汇总）。
    var data = JSON.parse(typeof __ncInput === 'undefined' ? '{}' : __ncInput);
    var rawItems = Array.isArray(data.items) ? data.items : [];

    var MAX_WEEK = 30;
    var DEFAULT_WEEKS = 20;
    var MAX_PERIOD = 20;
    var CLASS_MINUTES = 45;
    var BREAK_MINUTES = 5;
    var DAY_END_MINUTES = 23 * 60 + 59;
    var MAX_WARNINGS = 20;
    var MAX_WARNING_TEXT = 200;
    var NAME_LIMIT = 20;
    var SEP = String.fromCharCode(0);

    // 上游 WHCB/WHCB.js lines 3-16 的 12 节固定节次表（逐节照抄）。
    var DEFAULT_PERIODS = [
        { periodIndex: 1, start: '08:10', end: '08:55' },
        { periodIndex: 2, start: '09:05', end: '09:50' },
        { periodIndex: 3, start: '10:10', end: '10:55' },
        { periodIndex: 4, start: '11:05', end: '11:50' },
        { periodIndex: 5, start: '12:00', end: '12:45' },
        { periodIndex: 6, start: '13:05', end: '13:50' },
        { periodIndex: 7, start: '14:00', end: '14:45' },
        { periodIndex: 8, start: '14:55', end: '15:40' },
        { periodIndex: 9, start: '16:00', end: '16:45' },
        { periodIndex: 10, start: '16:55', end: '17:40' },
        { periodIndex: 11, start: '19:00', end: '19:45' },
        { periodIndex: 12, start: '19:55', end: '20:40' }
    ];

    // 空课内置 12 节表，用于 H3 补齐首段尝试。
    var BUILTIN_12 = [
        ['08:00', '08:45'], ['08:55', '09:40'], ['10:00', '10:45'], ['10:55', '11:40'],
        ['14:00', '14:45'], ['14:55', '15:40'], ['16:00', '16:45'], ['16:55', '17:40'],
        ['18:30', '19:15'], ['19:25', '20:10'], ['20:20', '21:05'], ['21:15', '22:00']
    ];

    var EMPTY_WORD = {
        '未知': true, '未知教师': true, '未知老师': true, '未知地点': true, '未知教室': true, '未知课程': true,
        '待定': true, '待定教师': true, '待定地点': true, '待定教室': true,
        '暂无': true, '暂无教师': true, '暂无老师': true, '暂无教室': true, '暂无地点': true,
        '无': true, '未指定': true
    };
    var XQ_CN = { '1': '一', '2': '二', '3': '三' };

    function has(dict, key) {
        return Object.prototype.hasOwnProperty.call(dict, key);
    }

    function text(value) {
        if (value === null || value === undefined) return '';
        return String(value).replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '');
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

    function addUnique(list, value) {
        if (list.indexOf(value) < 0) list.push(value);
    }

    function realOrNull(value) {
        var s = text(value);
        if (!s) return null;
        var compact = s.replace(/\s+/g, '');
        return has(EMPTY_WORD, compact) ? null : s;
    }

    function integerOf(value) {
        var s = text(value);
        if (!s) return null;
        if (!/^-?[0-9]+$/.test(s)) return null;
        var n = parseInt(s, 10);
        return isFinite(n) ? n : null;
    }

    function pad2(n) {
        return (n < 10 ? '0' : '') + n;
    }

    function isoOf(date) {
        return date.getUTCFullYear() + '-' + pad2(date.getUTCMonth() + 1) + '-' + pad2(date.getUTCDate());
    }

    function utcOfIso(iso) {
        var m = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/.exec(iso);
        if (!m) return null;
        var year = parseInt(m[1], 10);
        var month = parseInt(m[2], 10);
        var day = parseInt(m[3], 10);
        if (year < 2000 || year > 2100) return null;
        var date = new Date(Date.UTC(year, month - 1, day));
        if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
        return date.getTime();
    }

    function mondayOf(iso) {
        var ms = utcOfIso(iso);
        if (ms === null) return null;
        var d = new Date(ms);
        var offset = (d.getUTCDay() + 6) % 7;
        return isoOf(new Date(ms - offset * 86400000));
    }

    function minutesOf(hhmm) {
        return parseInt(hhmm.substring(0, 2), 10) * 60 + parseInt(hhmm.substring(3, 5), 10);
    }

    function hhmmOf(total) {
        return pad2(Math.floor(total / 60)) + ':' + pad2(total % 60);
    }

    var warnings = [];

    function warn(message) {
        var line = clipText(text(message), MAX_WARNING_TEXT);
        if (!line) return;
        if (warnings.indexOf(line) >= 0) return;
        warnings.push(line);
    }

    function formatTermName(raw) {
        var s = text(raw);
        if (!s) return '';
        var m = /^(20[0-9]{2})\s*-\s*(20[0-9]{2})\s*-\s*([123])$/.exec(s);
        if (m) {
            var cn = has(XQ_CN, m[3]) ? '第' + XQ_CN[m[3]] + '学期' : '第' + m[3] + '学期';
            return m[1] + '-' + m[2] + '学年' + cn;
        }
        return s.replace(/\s+/g, '');
    }

    function cleanCourseName(raw) {
        var s = text(raw);
        if (!s) return '';
        s = text(s.replace(/\s*(?:\[[^\]]*\])+\s*$/, ''));
        if (!s || has(EMPTY_WORD, s.replace(/\s+/g, ''))) return '';
        return s;
    }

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

    function hasWeekAnchor(segment) {
        var s = text(segment);
        if (!s) return false;
        if (/[0-9０-９]\s*[)）]?\s*周/.test(s)) return true;
        if (/(?:^|[(（\s])[单双][)）]?\s*第?\s*[0-9０-９]/.test(s) && /周/.test(s)) return true;
        if (/[0-9０-９]\s*(?:周\s*)?[(（]\s*[单双](?:周)?\s*[)）]/.test(s)) return true;
        if (/(?:^|[(（\s])[单双](?:周)?[)）]?\s*$/.test(s)) return true;
        return false;
    }

    function isPureWeekPrefix(segment) {
        var s = fullWidthToHalf(text(segment)).replace(/\s*[-~至到]\s*/g, '-');
        if (!s || /节/.test(s)) return false;
        return /^(?:[(]?[单双][)]?\s*)?第?\s*[0-9]+(?:-[0-9]+)?(?:\s*[(]?[单双][)]?)?(?:\s+(?:[(]?[单双][)]?\s*)?第?\s*[0-9]+(?:-[0-9]+)?(?:\s*[(]?[单双][)]?)?)*$/.test(s);
    }

    function splitWeekAndTail(token) {
        var re = /周/g;
        var lastEnd = -1;
        var m = re.exec(token);
        while (m) {
            var before = token.substring(0, m.index);
            if (!/共\s*[0-9０-９]+\s*$/.test(before) && /[0-9０-９]\s*[)）]?\s*$/.test(before)) {
                var afterPos = m.index + 1;
                var rest = token.substring(afterPos);
                var suffixMatch = /^(?:\s*[(（][^()（）]*[)）])+/.exec(rest);
                if (suffixMatch) afterPos += suffixMatch[0].length;
                lastEnd = afterPos;
            }
            m = re.exec(token);
        }
        if (lastEnd < 0) return { week: token, tail: '' };
        return {
            week: text(token.substring(0, lastEnd)),
            tail: text(token.substring(lastEnd))
        };
    }

    function parseRoomField(rawRoom, needFallback) {
        var source = text(rawRoom);
        if (!source) {
            return { weekParts: [], fallbackSection: null, invalidTextSection: false, roomParts: [] };
        }
        var rawTokens = source.split(/[,，]/);
        var tokens = [];
        var i;
        for (i = 0; i < rawTokens.length; i++) {
            var tok = text(rawTokens[i]);
            if (tok) tokens.push(tok);
        }

        // 将紧邻「周」片段之前的纯数字/范围片段（如 1,3,5周 中的 1、3）归并到周次串。
        var merged = [];
        i = 0;
        while (i < tokens.length) {
            if (isPureWeekPrefix(tokens[i]) && !hasWeekAnchor(tokens[i])) {
                var j = i + 1;
                while (j < tokens.length && isPureWeekPrefix(tokens[j]) && !hasWeekAnchor(tokens[j])) {
                    j++;
                }
                if (j < tokens.length && hasWeekAnchor(tokens[j])) {
                    merged.push(tokens.slice(i, j + 1).join(','));
                    i = j + 1;
                    continue;
                }
            }
            merged.push(tokens[i]);
            i++;
        }

        var weekParts = [];
        var nonWeekParts = [];
        var explicitStart = null;
        var explicitEnd = null;
        var invalidTextSection = false;

        function extractExplicitSections(segment) {
            var stripped = segment.replace(/(?:第\s*)?([0-9]{1,2})(?:\s*[-~～－—至到]\s*([0-9]{1,2}))?\s*节/g, function (all, a, b, offset, whole) {
                var before = whole.substring(0, offset);
                if (/共\s*$/.test(before)) return all;
                var s = parseInt(a, 10);
                var e = b ? parseInt(b, 10) : s;
                if (s >= 1 && e >= s && e <= MAX_PERIOD) {
                    if (explicitStart === null || s < explicitStart) explicitStart = s;
                    if (explicitEnd === null || e > explicitEnd) explicitEnd = e;
                } else {
                    invalidTextSection = true;
                }
                return ' ';
            });
            return text(stripped);
        }

        for (i = 0; i < merged.length; i++) {
            var cleanedTok = extractExplicitSections(merged[i]);
            if (!cleanedTok) continue;
            if (hasWeekAnchor(cleanedTok)) {
                var splitRes = splitWeekAndTail(cleanedTok);
                if (splitRes.week) weekParts.push(splitRes.week);
                if (splitRes.tail) nonWeekParts.push(splitRes.tail);
            } else {
                nonWeekParts.push(cleanedTok);
            }
        }

        var fallbackSection = null;
        if (explicitStart !== null && explicitEnd !== null) {
            fallbackSection = { start: explicitStart, end: explicitEnd };
        }

        var roomParts = [];
        for (i = 0; i < nonWeekParts.length; i++) {
            var rem = nonWeekParts[i];
            if (needFallback && !fallbackSection) {
                var bare = /^([0-9]{1,2})\s*[-~～－—至到]\s*([0-9]{1,2})$/.exec(rem);
                if (bare) {
                    var bs = parseInt(bare[1], 10);
                    var be = parseInt(bare[2], 10);
                    if (bs >= 1 && be >= bs && be <= MAX_PERIOD) {
                        fallbackSection = { start: bs, end: be };
                        continue;
                    }
                }
            }
            if (realOrNull(rem) !== null) {
                roomParts.push(rem);
            }
        }

        return {
            weekParts: weekParts,
            fallbackSection: fallbackSection,
            invalidTextSection: invalidTextSection,
            roomParts: roomParts
        };
    }

    function newStats() {
        return { serial: 0, notes: 0, noteSample: '', dropped: 0, orphan: 0, ambiguous: 0, samples: [] };
    }

    function weeksIn(source, st) {
        var cleaned = text(source);
        if (!cleaned) return [];
        cleaned = cleaned.replace(/共\s*[0-9]+\s*周?/g, '');
        cleaned = cleaned.replace(/\s*[-～－−–—~至到]\s*/g, '-');
        cleaned = fullWidthToHalf(cleaned);
        // 裸单双前置与空格紧贴（如「单 1-8周」->「单1-8周」）
        cleaned = cleaned.replace(/(^|[,\s])([单双])\s+(?=第?\s*[0-9])/g, '$1$2');
        // 括号单双归段：当前段已有单双标记时，后面的 (单)/(双) 属于下一段
        cleaned = cleaned.replace(/\(([单双])(?:周)?\)\s*(?=第?\s*[0-9])/g, function (all, mark, offset, whole) {
            var before = whole.substring(0, offset);
            if (!/[0-9周]\s*$/.test(before)) return mark;
            var segmentHead = before.substring(before.lastIndexOf(',') + 1);
            if (/[单双]/.test(segmentHead)) return ',' + mark;
            return all;
        });
        cleaned = cleaned.replace(/([0-9])\s*周?\s*\(([单双])(?:周)?\)/g, function (all, digit, mark, offset, whole) {
            var glue = /^\s*第?\s*[0-9]/.test(whole.substring(offset + all.length)) ? ',' : '';
            return digit + mark + glue;
        });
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
            if (into < 0) { st.orphan++; continue; }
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
            if (onlyOdd && onlyEven) {
                st.ambiguous++;
                if (st.samples.length < 3 && st.samples.indexOf(segment) < 0) st.samples.push(segment);
                onlyOdd = false;
                onlyEven = false;
            } else if (!onlyOdd && !onlyEven && segment.indexOf('隔') >= 0) {
                st.ambiguous++;
                if (st.samples.length < 3 && st.samples.indexOf(segment) < 0) st.samples.push(segment);
            }
            var found = segment.match(/[0-9]+(?:-[0-9]+)?/g) || [];
            for (var f = 0; f < found.length; f++) {
                var bounds = found[f].split('-');
                var start = parseInt(bounds[0], 10);
                var end = bounds.length > 1 ? parseInt(bounds[1], 10) : start;
                if (isNaN(start) || isNaN(end)) continue;
                if (end < start) { var swap = start; start = end; end = swap; }
                for (var week = start; week <= end; week++) {
                    if (onlyOdd && week % 2 === 0) continue;
                    if (onlyEven && week % 2 === 1) continue;
                    if (week < 1 || week > MAX_WEEK) { st.dropped++; continue; }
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
            var step = i + 1 < weeks.length && weeks[i + 1] - weeks[i] === 2 ? 2 : 1;
            var j = i;
            while (j + 1 < weeks.length && weeks[j + 1] - weeks[j] === step) j++;
            var run = { start: weeks[i], end: weeks[j], weekType: 'ALL' };
            if (step === 2 && run.start !== run.end) run.weekType = run.start % 2 === 1 ? 'ODD' : 'EVEN';
            runs.push(run);
            i = j + 1;
        }
        return runs;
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

    // ---- 逐条解析原始课程项 ----
    var missingNameCount = 0;
    var skippedItems = [];
    var droppedWeeks = 0;
    var serialGroups = 0;
    var noteGroups = 0;
    var noteSample = '';
    var orphanMarkers = 0;
    var ambiguousMarks = 0;
    var ambiguousSamples = [];
    var sectionFallbackCount = 0;
    var invalidSectionCount = 0;
    var entries = [];

    for (var idx = 0; idx < rawItems.length; idx++) {
        var item = rawItems[idx] || {};
        var name = cleanCourseName(item.rawName);
        if (!name) {
            missingNameCount++;
            continue;
        }
        var day = integerOf(item.day);
        if (!(day >= 1 && day <= 7)) {
            skippedItems.push({ name: name, reason: '星期不在 1 至 7 范围内' });
            continue;
        }
        var bUnit = integerOf(item.beginUnit);
        var eUnit = integerOf(item.endUnit);
        if (bUnit !== null && eUnit === null) eUnit = bUnit;
        var cellStart = null;
        var cellEnd = null;
        var cellValid = false;
        if (bUnit !== null && eUnit !== null) {
            var lo = Math.min(bUnit, eUnit);
            var hi = Math.max(bUnit, eUnit);
            if (lo >= 1 && hi <= MAX_PERIOD) {
                cellStart = lo;
                cellEnd = hi;
                cellValid = true;
            }
        }
        var needFallback = !cellValid || (cellStart === 1 && cellEnd === 1);
        var parsedRoom = parseRoomField(item.rawRoom, needFallback);
        if (parsedRoom.invalidTextSection) invalidSectionCount++;

        var finalStart = null;
        var finalEnd = null;
        if (needFallback && parsedRoom.fallbackSection) {
            finalStart = parsedRoom.fallbackSection.start;
            finalEnd = parsedRoom.fallbackSection.end;
            sectionFallbackCount++;
        } else if (cellValid) {
            finalStart = cellStart;
            finalEnd = cellEnd;
        } else {
            skippedItems.push({ name: name, reason: '缺少有效节次或节次超出 1 至 ' + MAX_PERIOD + ' 节' });
            continue;
        }

        var st = newStats();
        var weeks = weeksIn(parsedRoom.weekParts.join(','), st);
        droppedWeeks += st.dropped;
        if (!weeks.length) {
            if (st.orphan > 0) orphanMarkers += st.orphan;
            skippedItems.push({ name: name, reason: st.dropped > 0 ? '周次全部超过第 30 周' : '缺少有效周次' });
            continue;
        }

        serialGroups += st.serial;
        noteGroups += st.notes;
        if (!noteSample && st.noteSample) noteSample = st.noteSample;
        orphanMarkers += st.orphan;
        ambiguousMarks += st.ambiguous;
        for (var as = 0; as < st.samples.length; as++) {
            if (ambiguousSamples.length < 3) addUnique(ambiguousSamples, st.samples[as]);
        }

        var teacher = realOrNull(item.teacher);
        var location = parsedRoom.roomParts.length ? realOrNull(parsedRoom.roomParts.join(' ')) : null;

        entries.push({
            name: name,
            teacher: teacher,
            location: location,
            day: day,
            start: finalStart,
            end: finalEnd,
            weeks: weeks
        });
    }

    if (!entries.length) {
        var totalSkipped = missingNameCount + skippedItems.length;
        if (totalSkipped > 0) {
            throw new Error('这个学期没有解析到任何课程（跳过了 ' + totalSkipped + ' 条不完整安排），请在「我的课表」里确认课表已完整显示后再试');
        }
        throw new Error('这个学期没有解析到任何课程：请在「我的课表」里确认个人课表已经显示，再重新提取');
    }

    // ---- 同课合并：同名同师同地同星期按周合并相邻或重叠节次，再按段汇总周次 ----
    var groups = {};
    var groupList = [];
    for (var ei = 0; ei < entries.length; ei++) {
        var entry = entries[ei];
        var gkey = [entry.name, entry.teacher || '', entry.location || '', entry.day].join(SEP);
        var grp = groups[gkey];
        if (!grp) {
            grp = { name: entry.name, teacher: entry.teacher, location: entry.location, day: entry.day, weeksMap: {} };
            groups[gkey] = grp;
            groupList.push(grp);
        }
        for (var wi = 0; wi < entry.weeks.length; wi++) {
            var wk = entry.weeks[wi];
            if (!grp.weeksMap[wk]) grp.weeksMap[wk] = [];
            grp.weeksMap[wk].push({ start: entry.start, end: entry.end });
        }
    }

    var slots = [];
    for (var gi = 0; gi < groupList.length; gi++) {
        var group = groupList[gi];
        var weekKeys = Object.keys(group.weeksMap).map(Number).sort(function (a, b) { return a - b; });
        var segMap = {};
        var segList = [];
        for (var qi = 0; qi < weekKeys.length; qi++) {
            var weekNum = weekKeys[qi];
            var spans = group.weeksMap[weekNum].slice(0).sort(function (a, b) {
                return a.start - b.start || a.end - b.end;
            });
            var mergedSpans = [];
            var cur = { start: spans[0].start, end: spans[0].end };
            for (var pi = 1; pi < spans.length; pi++) {
                if (cur.end + 1 >= spans[pi].start) {
                    cur.end = Math.max(cur.end, spans[pi].end);
                } else {
                    mergedSpans.push(cur);
                    cur = { start: spans[pi].start, end: spans[pi].end };
                }
            }
            mergedSpans.push(cur);
            for (var mi = 0; mi < mergedSpans.length; mi++) {
                var skey = mergedSpans[mi].start + '-' + mergedSpans[mi].end;
                if (!has(segMap, skey)) {
                    segMap[skey] = { start: mergedSpans[mi].start, end: mergedSpans[mi].end, weeks: [] };
                    segList.push(segMap[skey]);
                }
                if (segMap[skey].weeks.indexOf(weekNum) < 0) {
                    segMap[skey].weeks.push(weekNum);
                }
            }
        }
        for (var si = 0; si < segList.length; si++) {
            slots.push({
                name: group.name,
                teacher: group.teacher,
                location: group.location,
                day: group.day,
                start: segList[si].start,
                end: segList[si].end,
                weeks: segList[si].weeks
            });
        }
    }

    slots.sort(function (a, b) {
        if (a.day !== b.day) return a.day - b.day;
        if (a.start !== b.start) return a.start - b.start;
        if (a.name !== b.name) return a.name < b.name ? -1 : 1;
        if (a.end !== b.end) return a.end - b.end;
        var placeA = a.location || '';
        var placeB = b.location || '';
        if (placeA !== placeB) return placeA < placeB ? -1 : 1;
        var teacherA = a.teacher || '';
        var teacherB = b.teacher || '';
        return teacherA < teacherB ? -1 : (teacherA > teacherB ? 1 : 0);
    });

    var courseByKey = {};
    var courses = [];
    var maxWeek = 0;
    var maxPeriod = 0;
    var missingTeacherNames = [];
    var missingLocationNames = [];
    var sampleMissingNames = [];

    for (var s = 0; s < slots.length; s++) {
        var slot = slots[s];
        var ckey = slot.name + SEP + (slot.teacher || '');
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
        if (slot.end > maxPeriod) maxPeriod = slot.end;
        if (!slot.teacher) addUnique(missingTeacherNames, ckey);
        if (!slot.location) addUnique(missingLocationNames, ckey);
        if ((!slot.teacher || !slot.location) && sampleMissingNames.length < 3 && sampleMissingNames.indexOf(slot.name) < 0) {
            sampleMissingNames.push(slot.name);
        }
    }

    // ---- 学期信息、节次时间与提醒 ----
    var parsedTermName = formatTermName(data.termName);
    var termName = parsedTermName || '当前学期';
    if (!parsedTermName) {
        warn('页面里没有写明学年学期名称，已先按「当前学期」导入，请在「学期管理」里改名');
    } else {
        warn('已识别当前学期（' + shortName(termName) + '）；如需导入其他学期请核对学年学期');
    }

    var firstDay = mondayOf(text(data.today));
    if (!firstDay) {
        throw new Error('没能确定今天的日期，无法推算开学日期，请重新提取');
    }
    warn('教务课表页面没有给出开学日期，第 1 周已按本周周一（' + firstDay + '）推算，请在「学期管理」里核对');

    var totalWeeks = DEFAULT_WEEKS;
    if (maxWeek > DEFAULT_WEEKS) {
        totalWeeks = Math.min(maxWeek, MAX_WEEK);
        warn('教务课表页面没有给出学期总周数，课表里有第 ' + maxWeek + ' 周的课，已按 ' + totalWeeks + ' 周导入，请在「学期管理」里核对');
    } else {
        warn('教务课表页面没有给出学期总周数，已按 20 周导入，请在「学期管理」里核对');
    }

    var periodTimes = DEFAULT_PERIODS.slice(0);
    warn('课表按固定的 12 节节次时间导入（第 1 节 08:10~08:55，第 12 节 19:55~20:40），学校如有调整请在「学期管理」里核对');

    var filled = [];
    var uncoveredFrom = 0;
    var lastPeriod = periodTimes[periodTimes.length - 1];
    for (var p = periodTimes.length + 1; p <= maxPeriod; p++) {
        var prevEndMin = minutesOf(lastPeriod.end);
        var builtin = p <= BUILTIN_12.length ? BUILTIN_12[p - 1] : null;
        if (builtin && minutesOf(builtin[0]) >= prevEndMin) {
            lastPeriod = { periodIndex: p, start: builtin[0], end: builtin[1] };
            periodTimes.push(lastPeriod);
            filled.push(p);
        } else {
            var nextStart = prevEndMin + BREAK_MINUTES;
            var nextEnd = nextStart + CLASS_MINUTES;
            if (nextEnd > DAY_END_MINUTES) {
                uncoveredFrom = p;
                break;
            }
            lastPeriod = { periodIndex: p, start: hhmmOf(nextStart), end: hhmmOf(nextEnd) };
            periodTimes.push(lastPeriod);
            filled.push(p);
        }
    }
    if (filled.length) {
        warn('课表用到了' + sectionsText(filled) + '，固定节次时间没有覆盖，已按课间 5 分钟、每节 45 分钟顺推补上，请在「学期管理」里核对');
    }
    if (uncoveredFrom) {
        warn('课表用到了第 ' + uncoveredFrom + ' 节及以后，顺推的时间会越过当天 23:59，这些节次没有补上时间（课程已导入），请在「学期管理」里补上');
    }

    if (sectionFallbackCount > 0) {
        warn('有 ' + sectionFallbackCount + ' 条上课安排的格子只标了第 1 节或缺少节次，已按地点文字里的节次导入，请对照教务核对');
    }
    if (invalidSectionCount > 0) {
        warn('有 ' + invalidSectionCount + ' 条上课安排文字里的节次超出 1 至 ' + MAX_PERIOD + ' 节，已忽略文字节次，请对照教务核对');
    }

    if (missingTeacherNames.length > 0 || missingLocationNames.length > 0) {
        var fieldParts = [];
        if (missingTeacherNames.length > 0) fieldParts.push(missingTeacherNames.length + ' 门课没给上课教师');
        if (missingLocationNames.length > 0) fieldParts.push(missingLocationNames.length + ' 门课没给上课地点');
        var shownNames = [];
        for (var sn = 0; sn < sampleMissingNames.length; sn++) shownNames.push(shortName(sampleMissingNames[sn]));
        warn('有 ' + fieldParts.join('、') + '（例如 ' + shownNames.join('、') + '）：已照常导入，空着的项可在「编辑课程」里补上');
    }

    if (serialGroups > 0) {
        warn('有 ' + serialGroups + ' 处括号里只写了纯数字（如「(1)」「(1-2)」）：那是教学班序号不是周次，已忽略，请核对这几门课的周次');
    }
    if (noteGroups > 0) {
        warn('有 ' + noteGroups + ' 处周次里的括号备注（如「' + shortName(noteSample) + '」）不是周次，已忽略，请核对这几门课的周次');
    }
    if (droppedWeeks > 0) {
        warn('有 ' + droppedWeeks + ' 个周次超过第 30 周，超出的部分没有导入');
    }
    if (orphanMarkers > 0) {
        warn('有 ' + orphanMarkers + ' 处「单/双」标记找不到对应的周次，这些标记已忽略');
    }
    if (ambiguousMarks > 0) {
        var shownAmbig = [];
        for (var am = 0; am < ambiguousSamples.length; am++) shownAmbig.push(shortName(ambiguousSamples[am]));
        warn('有 ' + ambiguousMarks + ' 处周次里的单双或隔周标记认不出来（' + shownAmbig.join('、') + '），已按每周都上处理，请核对导入结果');
    }

    if (missingNameCount > 0) {
        warn('有 ' + missingNameCount + ' 条上课安排缺少课程名称，已跳过，如发现少课请核对教务课表');
    }
    for (var sk = 0; sk < skippedItems.length; sk++) {
        warn('上课安排「' + shortName(skippedItems[sk].name) + '」因' + skippedItems[sk].reason + '已跳过，请对照教务核对');
    }

    if (warnings.length > MAX_WARNINGS) {
        var hidden = warnings.length - (MAX_WARNINGS - 1);
        warnings = warnings.slice(0, MAX_WARNINGS - 1);
        warnings.push('另有 ' + hidden + ' 条核对提示没有显示，请以教务为准核对');
    }

    return JSON.stringify({
        specVersion: 1,
        kind: 'schedule',
        ocrAssisted: false,
        warnings: warnings,
        terms: [{
            name: termName,
            firstDay: firstDay,
            totalWeeks: totalWeeks,
            periodTimes: periodTimes,
            courses: courses
        }]
    });
})()
