(function () {
    // 成都航空职业技术大学教务适配器（金智 EMAP jwapp/sys/kbapp 同源 4 接口）—— 第二步：纯转换。
    //
    // 移植自 shiguang_warehouse 的 CAPU/capadap.js
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 Xuan-Xuann）
    //   上游快照 30a1a15（2026-12-01），本校脚本最后一次修改 1fe584c（2026-08-23）。
    //
    // 移植改动：
    //   1. 改为 ES5 纯函数，去掉所有 DOM / 网络 / 弹窗依赖，直接读取 extract.js 输出并输出空课载荷。
    //   2. 节次表仅提取含「第」的编号行（跳过「午休」「0」等非编号休息行）并校验 00:00-23:59、start < end、
    //      prevEnd <= curStart 与从 1 连续；失败或校验不通过时省略 periodTimes（若 maxPeriod > 12 则按内置 12 节表 H3 顺推）并提醒。
    //   3. 课程先按 beginTime / endTime 匹配 sectionList 节号，匹配不到时若 beginSection / endSection 为合法正整数则回落并汇总提醒；
    //      分段按 cellWeekTeacherClassroomDetail -> multiCourseTitleDetail.slice(1)（滤班级行与空行）-> titleDetail[1] -> 单段兜底依次取值。
    //   4. 教师从 <a> 提取，周次优先段首文本（兼容单双前缀/后缀/裸单双/整串末尾单双/共N周/防数字教室 3-204 误吞）再回落 week 位串；
    //      地点合并 campusName 与 placeName（去重），无 placeName 时剥 HTML/校区/周次/教师提备注地点；占位词转 null 并汇总提醒。
    //   5. 学期名由 xnxqdm 生成；开学日取 termWeeks 第 1 周对齐周一，缺失按 today 推算；总周数按 termWeeks（上限 30）或默认 20；
    //      同课名同教师同地点同节次合并周次并切极大段（ALL/ODD/EVEN），不同教师不合并；提醒过 shortName（20 字），最多 20 条溢出汇总。
    var data = JSON.parse(typeof __ncInput === 'undefined' ? '{}' : __ncInput);
    var term = data.term || {};

    var SCHOOL = '成都航空职业技术大学';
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

    // 空课内置 12 节表，仅在省略学校节次表且课表 maxPeriod > 12 时作为 H3 顺推起点，
    // 以及学校节次表有效但不足课表最大节次时的首段衔接尝试。
    var BUILTIN_12 = [
        ['08:00', '08:45'], ['08:55', '09:40'], ['10:00', '10:45'], ['10:55', '11:40'],
        ['14:00', '14:45'], ['14:55', '15:40'], ['16:00', '16:45'], ['16:55', '17:40'],
        ['18:30', '19:15'], ['19:25', '20:10'], ['20:20', '21:05'], ['21:15', '22:00']
    ];

    var EMPTY_WORD = {
        '未知': true, '未知教师': true, '未知老师': true, '未知地点': true, '未知教室': true, '未知课程': true,
        '待定': true, '待定教师': true, '待定地点': true, '待定教室': true,
        '暂无': true, '暂无教师': true, '暂无老师': true, '暂无教室': true, '暂无地点': true,
        '未指定': true, '未定': true, '无': true
    };
    var PLACEHOLDER_WRAP = /^[<(\[（【]?\s*(?:未知|待定|暂无|未指定|未定|无)(?:教师|老师|教室|地点|课程)?\s*[>)\]）】]?$/;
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

    function isPlaceholder(value) {
        var s = text(value);
        if (!s) return true;
        return has(EMPTY_WORD, s) || PLACEHOLDER_WRAP.test(s);
    }

    function realOrNull(value) {
        var s = text(value);
        return isPlaceholder(s) ? null : s;
    }

    function firstTeacher(raw) {
        var first = text(text(raw).split('/')[0]);
        var clean = text(first.replace(/[（(][^）)]*[）)]/g, ''));
        return realOrNull(clean) || realOrNull(first);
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
        var code = text(term.code);
        var dmMatch = /^([0-9]{4}-[0-9]{4})-([0-9]+)$/.exec(code);
        if (dmMatch) {
            var idx = dmMatch[2];
            var label = has(XQ_CN, idx) ? '第' + XQ_CN[idx] + '学期' : '第' + idx + '学期';
            return dmMatch[1] + ' 学年' + label;
        }
        if (code) return code;
        return SCHOOL + ' 当前学期';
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

    function parseSections(rows) {
        if (!Array.isArray(rows) || !rows.length) return { slots: null, reason: 'missing' };
        var items = [];
        for (var i = 0; i < rows.length; i++) {
            var row = rows[i] || {};
            var nameStr = text(row.name);
            if (nameStr.indexOf('第') < 0) continue;
            var m = /([0-9]+)/.exec(nameStr);
            if (!m) continue;
            var idx = parseInt(m[1], 10);
            if (idx === 0) continue;
            var start = clock(row.startTime);
            var end = clock(row.endTime);
            if (!(idx >= 1) || !start || !end) return { slots: null, reason: 'invalid' };
            items.push({ periodIndex: idx, start: start, end: end });
        }
        if (!items.length) return { slots: null, reason: 'missing' };
        items.sort(function (a, b) { return a.periodIndex - b.periodIndex; });
        for (var j = 0; j < items.length; j++) {
            var cur = items[j];
            if (cur.periodIndex !== j + 1) return { slots: null, reason: 'invalid' };
            if (!TIME_PATTERN.test(cur.start) || !TIME_PATTERN.test(cur.end)) return { slots: null, reason: 'invalid' };
            if (minutesOf(cur.end) <= minutesOf(cur.start)) return { slots: null, reason: 'invalid' };
            if (j > 0 && minutesOf(items[j - 1].end) > minutesOf(cur.start)) return { slots: null, reason: 'invalid' };
        }
        return { slots: items, reason: '' };
    }

    function readWeekDescription(description) {
        var raw = text(description);
        if (!raw) return { weeks: [], dropped: 0, hadToken: false, bad: '' };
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

        var globalTag = '';
        var trailingAll = /^([0-9\s,-]+)\(([单双])\)$/.exec(norm);
        if (trailingAll) {
            globalTag = '(' + trailingAll[2] + ')';
            norm = text(trailingAll[1]);
        }

        norm = norm.replace(/(^|[,\s)])([单双])\s*(?=[0-9])/g, '$1($2)');
        norm = norm.replace(/([0-9])\s*周?\s*([单双])(?=$|[,\s(])/g, '$1($2)');
        norm = norm.replace(/\s+(\([单双]\))(?=\s*[0-9])/g, ',$1');

        var re = /(\([单双]\))\s*([0-9]+(?:-[0-9]+)?)\s*周?|([0-9]+(?:-[0-9]+)?)\s*周?\s*(\([单双]\))?/g;
        var weeks = [];
        var dropped = 0;
        var matchedCount = 0;
        var m;
        while ((m = re.exec(norm)) !== null) {
            matchedCount++;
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
            hadToken: matchedCount > 0 || leftover.length > 0,
            bad: leftover.length > 0 ? raw : ''
        };
    }

    function scanWeekPrefixPos(source) {
        // 不把后续数字教室（如 3-204、3-20、601）吞进周次。
        var chunkRe = /(?:^|[,，、;；\/\s]*)(?:[（(]\s*[0-9]+(?:\s*[-–～~—至]\s*[0-9]+)?\s*[）)]\s*)?(?:(?:[（(]\s*[单双]\s*周?\s*[）)]|[单双])\s*)?(?:共\s*[0-9]+\s*周?|第?\s*[0-9]+(?:\s*[-–～~—至]\s*[0-9]+)?\s*节?)(?:\s*(?:[（(][^）)]*[）)]|周))*(?:\s*(?:[（(]\s*[单双]\s*周?\s*[）)]|[单双]))?/g;
        var pos = 0;
        var match;
        while ((match = chunkRe.exec(source)) !== null) {
            if (match.index !== pos) break;
            var seg = match[0];
            var hasWeekMarker = /[周单双]/.test(seg);
            var precededByComma = /^[,，、;；\/]/.test(seg);
            var followedByComma = /^\s*[,，、;；\/]/.test(source.substring(chunkRe.lastIndex));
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
        return pos;
    }

    function extractWeekPrefix(plainText, anchorText) {
        if (anchorText) {
            var idx = plainText.indexOf(anchorText);
            if (idx > 0) {
                var head = text(plainText.substring(0, idx)).replace(/[,，、;；\/\s]+$/, '');
                var tail = text(plainText.substring(idx));
                var posInHead = scanWeekPrefixPos(head);
                if (posInHead > 0) {
                    var restHead = text(head.substring(posInHead).replace(/^[,，、;；\/\s]+/, ''));
                    if (!restHead) {
                        return { prefix: head, remainder: tail };
                    }
                    return {
                        prefix: text(head.substring(0, posInHead)),
                        remainder: text(restHead + ' ' + tail)
                    };
                }
                if (/[0-9周单双]/.test(head)) {
                    return { prefix: head, remainder: tail };
                }
                return { prefix: '', remainder: plainText };
            }
        }
        var pos = scanWeekPrefixPos(plainText);
        return {
            prefix: text(plainText.substring(0, pos)),
            remainder: text(plainText.substring(pos))
        };
    }

    function stripLiteral(source, token) {
        if (!source || !token) return source;
        return source.split(token).join(' ');
    }

    function stripToken(source, token) {
        if (!source || !token) return source;
        var out = source;
        var idx = out.indexOf(token);
        while (idx >= 0) {
            var beforeOk = idx === 0 || /[\s,，、;；\/]/.test(out.charAt(idx - 1));
            var afterIdx = idx + token.length;
            var afterOk = afterIdx === out.length || /[\s,，、;；\/]/.test(out.charAt(afterIdx));
            if (beforeOk && afterOk) {
                out = out.substring(0, idx) + ' ' + out.substring(afterIdx);
                idx = out.indexOf(token);
            } else {
                idx = out.indexOf(token, idx + 1);
            }
        }
        return out;
    }

    function extractExtraLocation(remainder, campus, rawAnchorTeacher, teacher) {
        var clean = text(remainder);
        if (!clean) return null;
        if (rawAnchorTeacher) clean = stripToken(clean, rawAnchorTeacher);
        if (teacher) clean = stripToken(clean, teacher);
        if (campus) clean = stripLiteral(clean, campus);
        clean = clean.replace(/^[0-9]+(?:-[0-9]+)?周\s*/, '');
        clean = text(clean).replace(/^[,，、;；\/\s]+|[,，、;；\/\s]+$/g, '');
        return realOrNull(clean);
    }

    function collectSegments(item) {
        var cells = item.cellWeekTeacherClassroomDetail;
        var out = [];
        var i;
        if (Array.isArray(cells) && cells.length > 0) {
            for (i = 0; i < cells.length; i++) {
                var cell = cells[i];
                var seg = typeof cell === 'string' ? text(cell) : text(cell && cell.text);
                if (seg) out.push(seg);
            }
            if (out.length > 0) return out;
        }
        var multi = item.multiCourseTitleDetail;
        if (Array.isArray(multi) && multi.length > 1) {
            for (i = 1; i < multi.length; i++) {
                var line = text(multi[i]);
                if (!line) continue;
                var plain = text(line.replace(/<[^>]+>/g, ' '));
                if (!plain || /^[0-9,\s]+$/.test(plain)) continue;
                out.push(line);
            }
            if (out.length > 0) return out;
        }
        var title = item.titleDetail;
        if (Array.isArray(title) && title.length > 1) {
            var line1 = text(title[1]);
            var plain1 = text(line1.replace(/<[^>]+>/g, ' '));
            if (plain1) return [line1];
        }
        return [''];
    }

    var sectionFailed = !!data.sectionFailed;
    var periodResult = sectionFailed ? { slots: null, reason: 'failed' } : parseSections(data.sectionList);
    var onlinePeriods = periodResult.slots;
    var startTimeToSection = {};
    var endTimeToSection = {};
    if (onlinePeriods) {
        for (var pi = 0; pi < onlinePeriods.length; pi++) {
            startTimeToSection[onlinePeriods[pi].start] = onlinePeriods[pi].periodIndex;
            endTimeToSection[onlinePeriods[pi].end] = onlinePeriods[pi].periodIndex;
        }
    }

    var missing = { name: 0, day: 0, period: 0, week: 0 };
    var droppedWeeks = 0;
    var periodFallbackCount = 0;
    var badWeekSamples = [];
    var entries = [];

    function pushBadSample(raw) {
        var s = text(raw);
        if (!s) return;
        for (var i = 0; i < badWeekSamples.length; i++) {
            if (badWeekSamples[i] === s) return;
        }
        badWeekSamples.push(s);
    }

    var arrangedList = Array.isArray(data.arrangedList) ? data.arrangedList : [];
    for (var ai = 0; ai < arrangedList.length; ai++) {
        var item = arrangedList[ai] || {};
        var name = realOrNull(item.courseName);
        if (!name) {
            missing.name++;
            continue;
        }
        var day = integerOf(item.dayOfWeek);
        if (!(day >= 1 && day <= 7)) {
            missing.day++;
            continue;
        }

        var beginClock = clock(item.beginTime);
        var endClock = clock(item.endTime);
        var mappedStart = (beginClock && has(startTimeToSection, beginClock)) ? startTimeToSection[beginClock] : null;
        var mappedEnd = (endClock && has(endTimeToSection, endClock)) ? endTimeToSection[endClock] : null;
        var startPeriod = null;
        var endPeriod = null;
        var usedPeriodFallback = false;
        if (mappedStart !== null && mappedEnd !== null && mappedEnd >= mappedStart && mappedEnd <= MAX_PERIOD) {
            startPeriod = mappedStart;
            endPeriod = mappedEnd;
        } else {
            var fbStart = integerOf(item.beginSection);
            var fbEnd = integerOf(item.endSection);
            if (fbStart >= 1 && fbEnd >= fbStart && fbEnd <= MAX_PERIOD) {
                startPeriod = fbStart;
                endPeriod = fbEnd;
                usedPeriodFallback = true;
            } else {
                missing.period++;
                continue;
            }
        }

        var bitmapRes = isWeekMask(item.week) ? weeksOfMask(item.week) : { weeks: [], dropped: 0 };
        var segments = collectSegments(item);
        var campus = realOrNull(item.campusName);
        var place = realOrNull(item.placeName);
        var usedBitmapFallback = false;
        var itemPushed = false;

        for (var si = 0; si < segments.length; si++) {
            var segText = segments[si];
            var anchorMatch = /<a[^>]*>([^<]+)<\/a>/i.exec(segText);
            var rawAnchorTeacher = anchorMatch ? text(anchorMatch[1]) : '';
            var teacher = firstTeacher(rawAnchorTeacher);
            var plainText = text(segText.replace(/<[^>]+>/g, ' '));

            var weeks = [];
            var remainder = plainText;
            if (plainText) {
                var split = extractWeekPrefix(plainText, rawAnchorTeacher);
                remainder = split.remainder;
                if (split.prefix) {
                    var desc = readWeekDescription(split.prefix);
                    droppedWeeks += desc.dropped;
                    if (desc.bad) pushBadSample(desc.bad);
                    weeks = desc.weeks;
                }
            }
            if (!weeks.length) {
                weeks = bitmapRes.weeks;
                if (!usedBitmapFallback) {
                    droppedWeeks += bitmapRes.dropped;
                    usedBitmapFallback = true;
                }
            }
            if (!weeks.length) {
                missing.week++;
                continue;
            }

            var location = null;
            if (place) {
                location = (campus && place.indexOf(campus) < 0) ? (campus + ' ' + place) : place;
            } else {
                var extra = extractExtraLocation(remainder, campus, rawAnchorTeacher, teacher);
                if (campus && extra) {
                    location = extra.indexOf(campus) >= 0 ? extra : (campus + ' ' + extra);
                } else {
                    location = extra || campus || null;
                }
            }

            entries.push({
                name: name,
                teacher: teacher,
                location: location,
                day: day,
                start: startPeriod,
                end: endPeriod,
                weeks: weeks
            });
            itemPushed = true;
        }
        if (usedPeriodFallback && itemPushed) periodFallbackCount++;
    }

    // ---- 合并同课位周次并切极大段（不同教师不合并） ----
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

    for (var s0 = 0; s0 < slots.length; s0++) {
        slots[s0].weeks = uniqueSorted(slots[s0].weeks);
    }

    if (!slots.length) {
        throw new Error('这个学期没有解析到任何课程：请确认教务系统个人课表已排课，再重新提取');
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

    // ---- 学期、开学日、总周数与节次时间 ----
    var name0 = termName();
    var weeksFailed = !!data.weeksFailed;
    var rawTermWeeks = (!weeksFailed && Array.isArray(data.termWeeks)) ? data.termWeeks.slice(0) : [];
    rawTermWeeks.sort(function (a, b) {
        return Number((a || {}).serialNumber) - Number((b || {}).serialNumber);
    });

    var week1 = null;
    for (var wi = 0; wi < rawTermWeeks.length; wi++) {
        if (Number((rawTermWeeks[wi] || {}).serialNumber) === 1) {
            week1 = rawTermWeeks[wi];
            break;
        }
    }
    var suppliedStart = week1 ? text(week1.startDate).substring(0, 10) : '';
    var firstDay = mondayOf(suppliedStart);
    if (firstDay) {
        if (firstDay !== suppliedStart) {
            warn('教务给出的开学日期是 ' + suppliedStart + '，第 1 周已回退到同一周的周一 ' + firstDay + '，请在「学期管理」里核对');
        }
    } else {
        firstDay = mondayOf(text(data.today));
        if (!firstDay) throw new Error('没能确定开学日期：教务给出的日期和本机日期都无法识别');
        warn('没能从教务读到开学日期，第 1 周已按本机日期所在周的周一推算为 ' + firstDay + '，请在「学期管理」里核对');
    }

    var configuredWeeks = rawTermWeeks.length;
    var usedDefaultWeeks = !(configuredWeeks >= 1);
    var totalWeeks = usedDefaultWeeks ? DEFAULT_WEEKS : Math.min(configuredWeeks, MAX_WEEK);
    if (usedDefaultWeeks) {
        warn('教务没有给出学期总周数，已按 20 周导入，请在「学期管理」里核对');
    } else if (configuredWeeks > MAX_WEEK) {
        warn('教务给出的学期总周数超过 30 周（共 ' + configuredWeeks + ' 周），已按 30 周导入，请在「学期管理」里核对');
    }
    if (maxWeek > totalWeeks) {
        warn('课表里有第 ' + maxWeek + ' 周的课，超过原定的 ' + totalWeeks + ' 周，学期总周数已按 ' + maxWeek + ' 周导入，请在「学期管理」里核对');
        totalWeeks = maxWeek;
    }

    var periodTimes = onlinePeriods ? onlinePeriods.slice(0) : null;
    if (sectionFailed || periodResult.reason === 'missing') {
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
    var skippedWeeks = Array.isArray(data.skippedWeeks) ? data.skippedWeeks : [];
    if (skippedWeeks.length > 0) {
        var wkLabels = [];
        for (var sw = 0; sw < skippedWeeks.length && sw < 6; sw++) wkLabels.push(String(skippedWeeks[sw]));
        var wkDesc = wkLabels.join('、') + (skippedWeeks.length > 6 ? ' 等共 ' + skippedWeeks.length + ' 周' : '');
        warn('第 ' + wkDesc + ' 周课表读取失败或超时，这些周次的排课可能不完整，请以教务为准核对');
    }
    if (periodFallbackCount > 0) {
        warn('有 ' + periodFallbackCount + ' 条上课安排的上课时间没能对上节次时间，已按教务给出的节次号导入，请在「学期管理」里核对');
    }
    for (var bw = 0; bw < badWeekSamples.length; bw++) {
        warn('课程周次「' + shortName(badWeekSamples[bw]) + '」没能完全认出，已按整表周次兜底，请在「编辑课程」里核对');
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

    var termOut = {
        name: name0,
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
        warnings: warnings,
        terms: [termOut]
    });
})()
