(function () {
    // 滇西科技师范学院教务适配器（金智 ehall wdkb + kbapp 双模式）—— 第二步：纯转换。
    //
    // 移植自 shiguang_warehouse 的 WYNU/wynu.js
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 ZGxudQ）
    //   上游快照 30a1a15（2026-12-01），本校脚本最后一次修改 300536d（2026-11-22）。
    // 输入为 extract.js 输出的 JSON（mode 为 "wdkb" 或 "kbapp"）。
    //
    // 移植改动：
    //   1. 13 节兜底节次表逐分照抄上游 DEFAULT_TIME_SLOTS；教务节次表支持 HHmm 归一与连续性校验，合法则优先，否则用 13 节表并提醒；
    //      超出表长按 H3 补齐（先看内置 12 节表同号是否接得上，接不上按课间 5 分钟、每节 45 分钟顺推，越过 23:59 停）并提醒。
    //   2. wdkb 模式：课名 [KCM, SYXMMC] 用 " - " 连接；教师 SKJS 按 "/" 取首名并去括号备注、过滤占位词再回落 JSM；
    //      调课仅在匹配原课且原周次交集、新周次、星期、起止节次全部合法时才删原周次并加新安排，否则原课不动并提醒。
    //   3. kbapp 模式：beginTime / endTime 反查节次表起止节次，找不到回落 beginSection / endSection；
    //      解析详情前缀周次（兼容前置/后置单双标记、逗号/空格分隔、「共 N 周」、学分与教学班序号）匹配当前周教师与教室；
    //      教室先滤占位词再回落 detail.position 并拼接不重复校区；skippedWeeks 非空时提醒。
    //   4. 合并同课名、教师、教室、星期、节次段的周次，再按极大段切分为 ALL / ODD / EVEN；超过第 30 周丢弃并提醒。
    //   5. 所有动态原文进提醒前过 shortName（20 字），单条不超过 200 字，最多 20 条（溢出在第 20 条汇总实际未显示条数）。
    var data = JSON.parse(typeof __ncInput === 'undefined' ? '{}' : __ncInput);
    var mode = data.mode === 'kbapp' ? 'kbapp' : 'wdkb';
    var term = data.term || {};

    var SCHOOL = '滇西科技师范学院';
    var MAX_WEEK = 30;
    var MAX_RAW_MASK = 60;
    var DEFAULT_WEEKS = 20;
    var MAX_PERIOD = 20;
    var CLASS_MINUTES = 45;
    var BREAK_MINUTES = 5;
    var DAY_END_MINUTES = 23 * 60 + 59;
    var MAX_WARNINGS = 20;
    var MAX_WARNING_TEXT = 200;
    var NAME_LIMIT = 20;
    var TIME_PATTERN = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

    // 上游 WYNU/wynu.js 的 13 节默认节次表（逐分照抄）。
    var DEFAULT_PERIODS = [
        { periodIndex: 1, start: '08:00', end: '08:45' },
        { periodIndex: 2, start: '08:55', end: '09:40' },
        { periodIndex: 3, start: '09:55', end: '10:40' },
        { periodIndex: 4, start: '10:55', end: '11:40' },
        { periodIndex: 5, start: '11:50', end: '12:35' },
        { periodIndex: 6, start: '14:00', end: '14:45' },
        { periodIndex: 7, start: '14:55', end: '15:40' },
        { periodIndex: 8, start: '15:55', end: '16:40' },
        { periodIndex: 9, start: '16:55', end: '17:40' },
        { periodIndex: 10, start: '17:50', end: '18:35' },
        { periodIndex: 11, start: '19:30', end: '20:15' },
        { periodIndex: 12, start: '20:25', end: '21:10' },
        { periodIndex: 13, start: '21:20', end: '22:05' }
    ];

    // 空课内置 12 节表（DefaultPeriodTimes），用于 H3 补齐首段尝试。
    var BUILTIN_12 = [
        ['08:00', '08:45'], ['08:55', '09:40'], ['10:00', '10:45'], ['10:55', '11:40'],
        ['14:00', '14:45'], ['14:55', '15:40'], ['16:00', '16:45'], ['16:55', '17:40'],
        ['18:30', '19:15'], ['19:25', '20:10'], ['20:20', '21:05'], ['21:15', '22:00']
    ];

    var EMPTY_WORD = {
        '未知': true, '未知教师': true, '未知老师': true, '未知地点': true, '未知教室': true, '未知课程': true,
        '待定': true, '暂无': true, '暂无教师': true, '暂无老师': true, '暂无教室': true, '暂无地点': true,
        '无': true
    };
    var XQ_CN = { '1': '一', '2': '二', '3': '三' };

    function has(dict, key) {
        return Object.prototype.hasOwnProperty.call(dict, key);
    }

    function text(value) {
        if (value === null || value === undefined) return '';
        return String(value).replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '');
    }

    function shortName(value) {
        var line = text(value);
        return line.length > NAME_LIMIT ? line.substring(0, NAME_LIMIT - 1) + '…' : line;
    }

    function realOrNull(value) {
        var s = text(value);
        return !s || has(EMPTY_WORD, s) ? null : s;
    }

    function firstTeacher(raw) {
        var first = text(text(raw).split('/')[0]);
        first = text(first.replace(/[（(][^）)]*[）)]/g, ''));
        return realOrNull(first);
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

    function utcOfIso(iso) {
        var m = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/.exec(iso);
        if (!m) return null;
        var y = parseInt(m[1], 10);
        var mo = parseInt(m[2], 10);
        var d = parseInt(m[3], 10);
        if (y < 2000 || y > 2100) return null;
        var date = new Date(Date.UTC(y, mo - 1, d));
        if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) return null;
        return date.getTime();
    }

    function mondayOf(iso) {
        var ms = utcOfIso(iso);
        if (ms === null) return null;
        var offset = (new Date(ms).getUTCDay() + 6) % 7;
        return isoOf(new Date(ms - offset * 86400000));
    }

    function countKeys(dict) {
        var n = 0;
        for (var k in dict) {
            if (has(dict, k)) n++;
        }
        return n;
    }

    function containsWeek(list, target) {
        for (var i = 0; i < list.length; i++) {
            if (list[i] === target) return true;
        }
        return false;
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

    var warnings = [];
    function warn(message) {
        var line = text(message);
        if (!line) return;
        if (line.length > MAX_WARNING_TEXT) line = line.substring(0, MAX_WARNING_TEXT - 1) + '…';
        warnings.push(line);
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

    function termName() {
        var given = text(term.name);
        var code = text(term.code);
        var dmMatch = /^([0-9]{4}-[0-9]{4})-([0-9]+)$/.exec(given || code);
        if (given && given !== code) return given;
        if (dmMatch) {
            var idx = dmMatch[2];
            var label = has(XQ_CN, idx) ? '第' + XQ_CN[idx] + '学期' : '第' + idx + '学期';
            return dmMatch[1] + '学年' + label;
        }
        if (given) return given;
        var year = text(term.xn);
        var xq = text(term.xq);
        if (/^[0-9]{4}-[0-9]{4}$/.test(year) && has(XQ_CN, xq)) return year + '学年第' + XQ_CN[xq] + '学期';
        return text(SCHOOL + ' ' + (code || year || '当前学期'));
    }

    function isWeekMask(mask) {
        var s = text(mask);
        return s.length > 0 && s.length <= MAX_RAW_MASK && /^[01]+$/.test(s);
    }

    function weeksOfMask(bitmap) {
        var source = text(bitmap);
        var weeks = [];
        var dropped = 0;
        if (!/^[01]+$/.test(source)) return { weeks: weeks, dropped: dropped };
        for (var i = 0; i < source.length; i++) {
            if (source.charAt(i) !== '1') continue;
            if (i + 1 > MAX_WEEK) dropped++;
            else weeks.push(i + 1);
        }
        return { weeks: weeks, dropped: dropped };
    }

    // 升序去重周次切成极大段：连续为 ALL，隔一周为 ODD / EVEN，落单一周为 ALL。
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

    function validatePeriods(list) {
        if (!list || !list.length) return null;
        var sorted = list.slice(0).sort(function (a, b) { return a.periodIndex - b.periodIndex; });
        for (var i = 0; i < sorted.length; i++) {
            var slot = sorted[i];
            if (slot.periodIndex !== i + 1) return null;
            if (!TIME_PATTERN.test(slot.start) || !TIME_PATTERN.test(slot.end)) return null;
            if (minutesOf(slot.end) <= minutesOf(slot.start)) return null;
            if (i > 0 && minutesOf(sorted[i - 1].end) > minutesOf(slot.start)) return null;
        }
        return sorted;
    }

    function schoolPeriodsWdkb(rows) {
        if (!Array.isArray(rows) || !rows.length) return null;
        var items = [];
        for (var i = 0; i < rows.length; i++) {
            var row = rows[i] || {};
            var idx = integerOf(row.DM);
            var start = clock(row.KSSJ);
            var end = clock(row.JSSJ);
            if (!(idx >= 1) || !start || !end) return null;
            items.push({ periodIndex: idx, start: start, end: end });
        }
        return validatePeriods(items);
    }

    function schoolPeriodsKbapp(rows) {
        if (!Array.isArray(rows) || !rows.length) return null;
        var items = [];
        for (var i = 0; i < rows.length; i++) {
            var row = rows[i] || {};
            var m = /^第\s*([0-9]+)\s*节?$/.exec(text(row.name));
            if (!m) continue;
            var idx = parseInt(m[1], 10);
            var start = clock(row.startTime);
            var end = clock(row.endTime);
            if (!(idx >= 1) || !start || !end) return null;
            items.push({ periodIndex: idx, start: start, end: end });
        }
        return validatePeriods(items);
    }

    var rawPeriods = mode === 'wdkb' ? data.periodRows : data.sectionRows;
    var onlinePeriods = mode === 'wdkb' ? schoolPeriodsWdkb(rawPeriods) : schoolPeriodsKbapp(rawPeriods);
    var periodTimes = onlinePeriods ? onlinePeriods : DEFAULT_PERIODS.slice(0);
    var periodFallbackReason = '';
    if (!onlinePeriods) {
        periodFallbackReason = (Array.isArray(rawPeriods) && rawPeriods.length > 0) ? 'invalid' : 'missing';
    }

    var missing = { name: 0, day: 0, period: 0, week: 0 };
    var droppedWeeks = 0;
    var entries = [];
    var appliedChanges = 0;
    var unresolvedChanges = [];
    var badWeekSamples = [];

    function pushBadSample(raw) {
        var s = text(raw);
        if (!s) return;
        for (var i = 0; i < badWeekSamples.length; i++) {
            if (badWeekSamples[i] === s) return;
        }
        badWeekSamples.push(s);
    }

    // ---- 模式 A：wdkb ----
    function processWdkb() {
        var courseRows = Array.isArray(data.courseRows) ? data.courseRows : [];
        var changeRows = Array.isArray(data.changeRows) ? data.changeRows : null;
        var seenRows = {};
        var i;

        for (i = 0; i < courseRows.length; i++) {
            var row = courseRows[i] || {};
            var rkey = JSON.stringify([text(row.KBID), text(row.KCM), text(row.SYXMMC), text(row.SKJS), text(row.JSM),
                text(row.JASMC), text(row.SKXQ), text(row.KSJC), text(row.JSJC), text(row.SKZC)]);
            if (has(seenRows, rkey)) continue;
            seenRows[rkey] = true;

            var name = text(row.KCM);
            var suffix = text(row.SYXMMC);
            if (name && suffix) name = name + ' - ' + suffix;
            if (!name || has(EMPTY_WORD, name) || name === '未知课程') {
                missing.name++;
                continue;
            }
            var day = integerOf(row.SKXQ);
            if (!(day >= 1 && day <= 7)) {
                missing.day++;
                continue;
            }
            var start = integerOf(row.KSJC);
            var end = integerOf(row.JSJC);
            if (!(start >= 1 && end >= start && end <= MAX_PERIOD)) {
                missing.period++;
                continue;
            }
            var parsed = weeksOfMask(row.SKZC);
            droppedWeeks += parsed.dropped;
            if (!parsed.weeks.length) {
                missing.week++;
                continue;
            }
            var teacher = firstTeacher(row.SKJS) || firstTeacher(row.JSM);
            entries.push({
                kbId: text(row.KBID),
                name: name,
                teacher: teacher,
                location: realOrNull(row.JASMC),
                day: day,
                start: start,
                end: end,
                weeks: parsed.weeks
            });
        }

        // 调课：仅当匹配原课、原周次有交集、且新周次/星期/起止节次全部合法时才删原周次加新安排。
        if (changeRows) {
            var adjustments = [];
            for (var c = 0; c < changeRows.length; c++) {
                var ch = changeRows[c] || {};
                var kbId = text(ch.KBID);
                var day0 = integerOf(ch.SKXQ);
                var start0 = integerOf(ch.KSJC);
                var end0 = integerOf(ch.JSJC);
                var matched = [];
                if (kbId) {
                    for (var e = 0; e < entries.length; e++) {
                        var cand = entries[e];
                        if (cand.kbId === kbId && cand.day === day0 && cand.start === start0 && cand.end === end0) {
                            matched.push(cand);
                        }
                    }
                }
                var label = shortName(text(ch.KCM) || (matched[0] ? matched[0].name : '') || '未命名课程');
                var removed = weeksOfMask(ch.SKZC);
                var moved = weeksOfMask(ch.XSKZC);
                var nDay = integerOf(ch.XSKXQ);
                var nStart = integerOf(ch.XKSJC);
                var nEnd = integerOf(ch.XJSJC);

                var validTarget = matched.length > 0 && removed.weeks.length > 0 && moved.weeks.length > 0 &&
                    nDay >= 1 && nDay <= 7 && nStart >= 1 && nEnd >= nStart && nEnd <= MAX_PERIOD;

                var hasOverlap = false;
                if (validTarget) {
                    for (var m = 0; m < matched.length; m++) {
                        for (var w = 0; w < matched[m].weeks.length; w++) {
                            if (containsWeek(removed.weeks, matched[m].weeks[w])) {
                                hasOverlap = true;
                                break;
                            }
                        }
                        if (hasOverlap) break;
                    }
                }

                if (!validTarget || !hasOverlap) {
                    unresolvedChanges.push(label);
                    continue;
                }

                droppedWeeks += removed.dropped + moved.dropped;
                for (var m2 = 0; m2 < matched.length; m2++) {
                    var orig = matched[m2];
                    var kept = [];
                    var changed = false;
                    for (var w2 = 0; w2 < orig.weeks.length; w2++) {
                        if (containsWeek(removed.weeks, orig.weeks[w2])) {
                            changed = true;
                        } else {
                            kept.push(orig.weeks[w2]);
                        }
                    }
                    if (!changed) continue;
                    orig.weeks = kept;
                    adjustments.push({
                        kbId: kbId,
                        name: orig.name,
                        teacher: firstTeacher(ch.XSKJS) || orig.teacher,
                        location: realOrNull(ch.XJASMC) || orig.location,
                        day: nDay,
                        start: nStart,
                        end: nEnd,
                        weeks: moved.weeks.slice(0)
                    });
                }
                appliedChanges++;
            }
            for (var a = 0; a < adjustments.length; a++) entries.push(adjustments[a]);
            var remainingEntries = [];
            for (var r = 0; r < entries.length; r++) {
                if (entries[r].weeks.length > 0) remainingEntries.push(entries[r]);
            }
            entries = remainingEntries;
        }
    }

    // ---- 模式 B：kbapp ----
    function readWeekDescription(description) {
        var raw = text(description);
        if (!raw) return { weeks: [], dropped: 0, hadToken: false, bad: '' };
        var norm = raw.replace(/[（]/g, '(').replace(/[）]/g, ')')
            .replace(/[～~—–至]/g, '-')
            .replace(/共\s*[0-9]+\s*周?/g, ' ')
            .replace(/第\s*[0-9]+(?:\s*-\s*[0-9]+)?\s*节/g, ' ')
            .replace(/\(\s*([单双])\s*周?\s*\)/g, '($1)')
            .replace(/\([ ]*[0-9]+([ ]*-[ ]*[0-9]+)?[ ]*\)/g, ' ')
            .replace(/\([^)]*\)/g, function (seg) {
                return /^\([单双]\)$/.test(seg) ? seg : ' ';
            })
            .replace(/第/g, '')
            .replace(/\s*-\s*/g, '-');

        var re = /(\([单双]\))\s*([0-9]+(?:-[0-9]+)?)\s*周?|([0-9]+(?:-[0-9]+)?)\s*周?\s*(\([单双]\))?/g;
        var weeks = [];
        var dropped = 0;
        var matchedCount = 0;
        var leftover = norm;
        var m;
        while ((m = re.exec(norm)) !== null) {
            matchedCount++;
            var tag = m[1] || m[4] || '';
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
        leftover = norm.replace(re, ' ').replace(/[,，、;；\/\s周]+/g, '');
        return {
            weeks: uniqueSorted(weeks),
            dropped: dropped,
            hadToken: matchedCount > 0 || leftover.length > 0,
            bad: leftover.length > 0 ? raw : ''
        };
    }

    function extractWeekPrefix(plainText, anchorText) {
        if (anchorText) {
            var idx = plainText.indexOf(anchorText);
            if (idx > 0) {
                var head = plainText.substring(0, idx);
                if (/[0-9周单双]/.test(head)) {
                    return { prefix: text(head), remainder: text(plainText.substring(idx)) };
                }
            }
        }
        // 没有锚点时按块提取周次前缀，不把后续数字教室（如 3-204）吞进周次。
        var chunkRe = /(?:^|[,，、;；\/\s]*)(?:[（(]\s*[单双]\s*周?\s*[）)]\s*)?(?:共\s*[0-9]+\s*周?|第?\s*[0-9]+(?:\s*[-–～~—至]\s*[0-9]+)?\s*节?)(?:\s*(?:[（(][^）)]*[）)]|周))*(?:\s*[（(]\s*[单双]\s*周?\s*[）)])?/g;
        var pos = 0;
        var match;
        while ((match = chunkRe.exec(plainText)) !== null) {
            if (match.index !== pos) break;
            var seg = match[0];
            var hasWeekMarker = /[周单双]/.test(seg);
            var precededByComma = /^[,，、;；\/]/.test(seg);
            var followedByComma = /^\s*[,，、;；\/]/.test(plainText.substring(chunkRe.lastIndex));
            if (!hasWeekMarker) {
                var nums = seg.match(/[0-9]+/g) || [];
                var outOfRange = false;
                for (var ni = 0; ni < nums.length; ni++) {
                    var n = parseInt(nums[ni], 10);
                    if (!(n >= 1 && n <= MAX_WEEK)) {
                        outOfRange = true;
                        break;
                    }
                }
                if (outOfRange) break;
                var hasRangeSep = /[-–～~—至]/.test(seg);
                if (!followedByComma && (hasRangeSep || !precededByComma)) break;
            }
            pos = chunkRe.lastIndex;
        }
        return {
            prefix: text(plainText.substring(0, pos)),
            remainder: text(plainText.substring(pos))
        };
    }

    function readKbappDetails(item, weekNum) {
        var details = Array.isArray(item.details) ? item.details : [];
        var parsed = [];
        for (var i = 0; i < details.length; i++) {
            var d = details[i] || {};
            var plainText = text(d.plainText);
            if (!plainText) continue;
            var anchorText = text(d.anchorText);
            var split = extractWeekPrefix(plainText, anchorText);
            var desc = readWeekDescription(split.prefix);
            droppedWeeks += desc.dropped;
            if (desc.bad) pushBadSample(desc.bad);

            var teacher = firstTeacher(anchorText);
            var position = null;
            var rem = text(split.remainder.replace(/^[,，、;；\/\s]+/, ''));
            if (anchorText && rem.indexOf(anchorText) === 0) {
                position = realOrNull(rem.substring(anchorText.length).replace(/^[,，、;；\/\s]+/, ''));
            } else if (!anchorText && rem) {
                var itemTeacher = text(item.teacherName);
                if (itemTeacher && rem.indexOf(itemTeacher) === 0) {
                    position = realOrNull(rem.substring(itemTeacher.length).replace(/^[,，、;；\/\s]+/, ''));
                } else if (/[0-9]+-[0-9]+|[A-Za-z][0-9]|[0-9]{2,}|[楼室馆场区]/.test(rem)) {
                    position = realOrNull(rem);
                }
            }
            parsed.push({
                teacher: teacher,
                position: position,
                weeks: desc.weeks,
                hadToken: desc.hadToken
            });
        }
        var matching = [];
        for (var j = 0; j < parsed.length; j++) {
            if (containsWeek(parsed[j].weeks, weekNum)) matching.push(parsed[j]);
        }
        if (matching.length) return matching;
        if (parsed.length === 1 && !parsed[0].hadToken) return parsed;
        return [{}];
    }

    function processKbapp() {
        var starts = {};
        var ends = {};
        for (var p = 0; p < periodTimes.length; p++) {
            starts[periodTimes[p].start] = periodTimes[p].periodIndex;
            ends[periodTimes[p].end] = periodTimes[p].periodIndex;
        }
        var weekItems = Array.isArray(data.weekItems) ? data.weekItems : [];
        for (var wi = 0; wi < weekItems.length; wi++) {
            var wkObj = weekItems[wi] || {};
            var wk = integerOf(wkObj.week);
            if (!(wk >= 1)) continue;
            if (wk > MAX_WEEK) {
                droppedWeeks++;
                continue;
            }
            var items = Array.isArray(wkObj.items) ? wkObj.items : [];
            for (var ii = 0; ii < items.length; ii++) {
                var item = items[ii] || {};
                var name = text(item.courseName);
                if (!name || has(EMPTY_WORD, name) || name === '未知课程') {
                    missing.name++;
                    continue;
                }
                var day = integerOf(item.dayOfWeek);
                if (!(day >= 1 && day <= 7)) {
                    missing.day++;
                    continue;
                }
                if (isWeekMask(item.week) && text(item.week).charAt(wk - 1) !== '1') {
                    continue;
                }
                var beginClock = clock(item.beginTime);
                var endClock = clock(item.endTime);
                var from = (beginClock && has(starts, beginClock)) ? starts[beginClock] : integerOf(item.beginSection);
                var to = (endClock && has(ends, endClock)) ? ends[endClock] : integerOf(item.endSection);
                if (!(from >= 1 && to >= from && to <= MAX_PERIOD)) {
                    missing.period++;
                    continue;
                }
                var chosenDetails = readKbappDetails(item, wk);
                for (var di = 0; di < chosenDetails.length; di++) {
                    var det = chosenDetails[di];
                    var teacher = det.teacher || firstTeacher(item.teacherName);
                    var campus = realOrNull(item.campusName);
                    var room = realOrNull(item.placeName) || det.position || null;
                    var place = null;
                    if (campus && room) {
                        place = room.indexOf(campus) >= 0 ? room : (campus + ' ' + room);
                    } else {
                        place = room || campus;
                    }
                    entries.push({
                        kbId: '',
                        name: name,
                        teacher: teacher,
                        location: place,
                        day: day,
                        start: from,
                        end: to,
                        weeks: [wk]
                    });
                }
            }
        }
    }

    if (mode === 'wdkb') processWdkb();
    else processKbapp();

    // ---- 合并同课位周次并切极大段 ----
    var slotMap = {};
    var slots = [];
    for (var ei = 0; ei < entries.length; ei++) {
        var entry = entries[ei];
        var skey = JSON.stringify([entry.name, entry.teacher || '', entry.location || '', entry.day, entry.start, entry.end]);
        var slot = slotMap[skey];
        if (!slot) {
            slot = {
                name: entry.name,
                teacher: entry.teacher,
                location: entry.location,
                day: entry.day,
                start: entry.start,
                end: entry.end,
                weeks: []
            };
            slotMap[skey] = slot;
            slots.push(slot);
        }
        slot.weeks = slot.weeks.concat(entry.weeks);
    }

    for (var si = 0; si < slots.length; si++) {
        slots[si].weeks = uniqueSorted(slots[si].weeks);
    }

    if (!slots.length) {
        throw new Error('这个学期没有解析到任何课程：请在「学生课表」或「我的课表」里确认个人课表已经显示，再重新提取');
    }

    slots.sort(function (a, b) {
        if (a.day !== b.day) return a.day - b.day;
        if (a.start !== b.start) return a.start - b.start;
        if (a.name !== b.name) return a.name < b.name ? -1 : 1;
        if (a.end !== b.end) return a.end - b.end;
        var locA = a.location || '';
        var locB = b.location || '';
        if (locA !== locB) return locA < locB ? -1 : 1;
        var teaA = a.teacher || '';
        var teaB = b.teacher || '';
        return teaA < teaB ? -1 : (teaA > teaB ? 1 : 0);
    });

    var courseByKey = {};
    var courses = [];
    var maxWeek = 0;
    var maxPeriod = 0;
    var missingTeacherNames = {};
    var missingLocationNames = {};
    var sampleNames = [];
    for (var s2 = 0; s2 < slots.length; s2++) {
        var sl = slots[s2];
        var ckey = JSON.stringify([sl.name, sl.teacher || '']);
        var course = courseByKey[ckey];
        if (!course) {
            course = { name: sl.name, teacher: sl.teacher, note: null, blocks: [] };
            courseByKey[ckey] = course;
            courses.push(course);
        }
        var runs = runsOf(sl.weeks);
        for (var rr = 0; rr < runs.length; rr++) {
            if (runs[rr].end > maxWeek) maxWeek = runs[rr].end;
            course.blocks.push({
                dayOfWeek: sl.day,
                startPeriod: sl.start,
                endPeriod: sl.end,
                startWeek: runs[rr].start,
                endWeek: runs[rr].end,
                weekType: runs[rr].weekType,
                location: sl.location
            });
        }
        if (sl.end > maxPeriod) maxPeriod = sl.end;
        if (!sl.teacher) missingTeacherNames['n' + sl.name] = true;
        if (!sl.location) missingLocationNames['n' + sl.name] = true;
        if ((!sl.teacher || !sl.location) && sampleNames.length < 3 && sampleNames.indexOf(sl.name) < 0) {
            sampleNames.push(sl.name);
        }
    }

    // ---- 提醒与开学日 / 总周数 / H3 节次补齐 ----
    var name0 = termName();
    if (mode === 'wdkb') {
        if (text(term.source) === 'current') {
            warn('已导入教务标记的当前学期（' + shortName(name0) + '）；要导入别的学期请核对学年学期');
        } else {
            warn('没能读到教务标记的当前学期，已按学期列表第 1 项导入（' + shortName(name0) + '），请核对学年学期');
        }
    }

    var suppliedStart = text(term.startDate).substring(0, 10);
    var firstDay = mondayOf(suppliedStart);
    if (firstDay) {
        if (firstDay !== suppliedStart) {
            warn('教务给出的开学日期是 ' + suppliedStart + '，第 1 周已回退到同一周的周一 ' + firstDay + '，请在学期管理里核对');
        }
    } else {
        firstDay = mondayOf(text(data.today));
        if (!firstDay) throw new Error('没能确定开学日期：教务给出的日期和本机日期都无法识别');
        warn('没能从教务读到开学日期，第 1 周已按本机日期所在周的周一推算为 ' + firstDay + '，请在学期管理里核对');
    }

    var configured = integerOf(term.totalWeeks);
    var usedDefault = !(configured >= 1);
    var totalWeeks = usedDefault ? DEFAULT_WEEKS : Math.min(configured, MAX_WEEK);
    if (usedDefault) {
        warn('教务没有给出学期总周数，已按 20 周导入，请在学期管理里核对');
    } else if (configured > MAX_WEEK) {
        warn('教务给出的学期总周数超过 30 周，已按 30 周导入，请在学期管理里核对');
    }
    if (maxWeek > totalWeeks) {
        warn('课表里有第 ' + maxWeek + ' 周的课，超过原定的 ' + totalWeeks + ' 周，学期总周数已按 ' + maxWeek + ' 周导入，请在学期管理里核对');
        totalWeeks = maxWeek;
    }

    if (periodFallbackReason === 'invalid') {
        warn('教务给出的节次时间不完整或有冲突，已按学校默认的 13 节节次时间导入（第 1 节 08:00-08:45，第 13 节 21:20-22:05），请在学期管理里核对');
    } else if (periodFallbackReason === 'missing') {
        warn('没能从教务读到节次时间，已按学校默认的 13 节节次时间导入（第 1 节 08:00-08:45，第 13 节 21:20-22:05），请在学期管理里核对');
    }

    // H3 补齐：先看内置 12 节表同号是否接得上，接不上按课间 5 分钟、每节 45 分钟顺推，越过 23:59 就停。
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
        warn('课表用到了' + sectionsText(filled) + '，学校节次时间没有覆盖，已自动顺推补上，请在学期管理里核对');
    }
    if (uncoveredFrom) {
        warn('课表用到了第 ' + uncoveredFrom + ' 节及以后，顺推的时间会越过当天 23:59，这些节次没有补上时间（课程已导入），请在学期管理里补上');
    }

    if (mode === 'wdkb') {
        if (data.changeRows === null) {
            warn('没能取到调课记录，课表没有扣除调课变动，请以教务为准核对');
        }
        if (appliedChanges > 0) {
            warn('已按教务调课记录调整了 ' + appliedChanges + ' 条课表安排，请以教务为准核对');
        }
        for (var u = 0; u < unresolvedChanges.length; u++) {
            warn('调课记录「' + unresolvedChanges[u] + '」没能对上课表或新时间不完整，原安排未改，请以教务为准核对');
        }
    } else {
        var skippedWeeks = Array.isArray(data.skippedWeeks) ? data.skippedWeeks : [];
        if (skippedWeeks.length > 0) {
            var wkLabels = [];
            for (var sw = 0; sw < skippedWeeks.length && sw < 6; sw++) wkLabels.push(String(skippedWeeks[sw]));
            var wkDesc = wkLabels.join('、') + (skippedWeeks.length > 6 ? ' 等共 ' + skippedWeeks.length + ' 周' : '');
            warn('第 ' + wkDesc + ' 周课表读取失败或超时，这些周次的排课可能不完整，请以教务为准核对');
        }
        for (var bw = 0; bw < badWeekSamples.length; bw++) {
            warn('课程详情周次「' + shortName(badWeekSamples[bw]) + '」没能完全认出，已按周课表兜底，请在「编辑课程」里核对');
        }
    }

    var skippedCount = missing.name + missing.day + missing.period + missing.week;
    if (skippedCount > 0) {
        var reasons = [];
        if (missing.name) reasons.push('缺课程名 ' + missing.name + ' 条');
        if (missing.day) reasons.push('缺星期或星期不在 1-7 ' + missing.day + ' 条');
        if (missing.period) reasons.push('缺节次或节次超出 1-' + MAX_PERIOD + ' 节 ' + missing.period + ' 条');
        if (missing.week) reasons.push('缺周次或周次全超出 1-' + MAX_WEEK + ' 周 ' + missing.week + ' 条');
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
            name: name0,
            firstDay: firstDay,
            totalWeeks: totalWeeks,
            periodTimes: periodTimes,
            courses: courses
        }]
    });
})()
