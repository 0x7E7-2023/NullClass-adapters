(function () {
    // 南阳理工学院 · 超星教务适配器 —— 纯转换段（第二步）。
    //
    // 移植自 shiguang_warehouse 的 NYIST/nyist.js
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse （MIT，上游作者 阿巴怪）
    // 上游快照 30a1a15（2026-12-01）；本校脚本最后一次修改 c7f2965（2026-11-25）。
    // 参考模板：ccsut（同为超星教务）。
    //
    // 移植改动（逐条与 AUDIT.md 第 4 节对应）：
    //   1. HTML 片段提取（多 <a> 保序去重、教师剥括号备注并以「、」拼接）、占位词置 null、
    //      按周合并相邻或重叠节次再按节次签名归并周次、节次时间校验、开学日对齐周一均在这里完成；
    //   2. 上游将空教室写成「待定」；这里把空值与「待定 / 未知 / 暂无」等占位词统一置 null 并按课程汇总提醒；
    //   3. 周次解析兼容逗号列表、连续区间、「第」字、「共 N 周」（仅剥备注本身）、混入的「第X-Y节」、
    //      前置与后置单双标记（含空格/全角逗号分隔与无逗号拼接）、教学班数字序号与括号备注；
    //   4. 节次时间优先用教务返回（逐节校验 00:00-23:59、开始小于结束、prevEnd <= curStart）；
    //      不合格或取不到时整张回落至上游实测的本校 10 节表（第 5-6 与 7-8 节之间零课间）并写提醒；
    //      课表用到超出所选节次表的节次时，按 H3 规则先试默认 12 节表同号节次、接不上再按课间 5 分钟每节 45 分钟顺推；
    //   5. 开学日优先取校历第 1 周 minrq（非周一自动对齐到周一），缺第 1 周日期时按后续周号倒推，
    //      并按学期锚点校验合理性；总周数取校历周数（兜底 20，课表更晚抬高，上限 30）；
    //   6. 超过 20 条提醒时，保留前 19 条，第 20 条写明实际未展示的条数。
    //
    // 输入：extract.js 的原样输出。输出：空课课表载荷（specVersion 1）。

    var data = JSON.parse(typeof __ncInput === 'undefined' ? '{}' : __ncInput);
    var rows = data.rows;
    var term = data.term || {};
    var weekData = data.weekData || null;
    var slotsIn = weekData && Array.isArray(weekData.slots) ? weekData.slots
        : (Array.isArray(data.slots) ? data.slots : []);
    var weekIn = weekData && Array.isArray(weekData.weeks) ? weekData.weeks
        : (Array.isArray(data.weeks) ? data.weeks : []);

    var SCHOOL_NAME = '南阳理工学院';
    var MAX_WEEK = 30;
    var MIN_TOTAL_WEEKS = 20;
    var MAX_PERIOD = 20;
    var MAX_WARNINGS = 20;
    var MAX_WARNING_TEXT = 200;
    var MAX_NAME = 20;
    var EXTEND_BREAK_MINUTES = 5;
    var EXTEND_CLASS_MINUTES = 45;
    var CALENDAR_TOLERANCE_DAYS = 45;
    var KEY_SEP = String.fromCharCode(0);

    // 上游 FALLBACK_TIME_SLOTS（2026-2027-1 实测 10 节表；第 5-6 与第 7-8 节之间零课间）
    var FALLBACK_PERIOD_TEXT = [
        '08:00-08:45', '08:55-09:40', '10:10-10:55', '11:05-11:50', '14:30-15:15',
        '15:15-16:00', '16:30-17:15', '17:15-18:00', '19:00-19:45', '19:55-20:40'
    ];

    // 空课内置默认 12 节表（仅用于 H3 超出节次表长度时的补齐尝试）
    var DEFAULT_PERIOD_TEXT = [
        '08:00-08:45', '08:55-09:40', '10:00-10:45', '10:55-11:40',
        '14:00-14:45', '14:55-15:40', '16:00-16:45', '16:55-17:40',
        '18:30-19:15', '19:25-20:10', '20:20-21:05', '21:15-22:00'
    ];

    var PLACEHOLDERS = [
        '待定', '未知', '暂无', '未知教师', '暂无教师', '未知老师', '暂无老师',
        '未知地点', '未知教室', '暂无教室', '暂无地点', '无', 'null', 'undefined', '--', 'nil', 'none'
    ];

    function hasOwn(object, key) {
        return Object.prototype.hasOwnProperty.call(object, key);
    }

    function pad2(value) {
        return (value < 10 ? '0' : '') + value;
    }

    function textOf(value) {
        if (value === null || value === undefined) return '';
        return String(value).replace(/\s+/g, ' ').trim();
    }

    function shortName(value) {
        var s = textOf(value);
        if (s.length <= MAX_NAME) return s;
        var head = s.substring(0, MAX_NAME - 1);
        var last = head.charCodeAt(head.length - 1);
        if (last >= 0xD800 && last <= 0xDBFF) head = head.substring(0, head.length - 1);
        return head + '…';
    }

    var warnings = [];

    function warn(message) {
        var line = textOf(message);
        if (!line) return;
        if (line.length > MAX_WARNING_TEXT) {
            var head = line.substring(0, MAX_WARNING_TEXT - 1);
            var last = head.charCodeAt(head.length - 1);
            if (last >= 0xD800 && last <= 0xDBFF) head = head.substring(0, head.length - 1);
            line = head + '…';
        }
        if (warnings.indexOf(line) < 0) warnings.push(line);
    }

    function decodeEntities(value) {
        return String(value)
            .replace(/&nbsp;/gi, ' ')
            .replace(/&lt;/gi, '<')
            .replace(/&gt;/gi, '>')
            .replace(/&quot;/gi, '"')
            .replace(/&#39;/gi, "'")
            .replace(/&amp;/gi, '&');
    }

    // 拆开 HTML 标签，提取每段含有效字母/数字/汉字的文本并保序去重
    function extractTexts(value, joiner) {
        if (value === null || value === undefined) return '';
        var raw = String(value);
        var chunks = raw.split(/<[^>]*>/);
        var out = [];
        var seen = {};
        for (var i = 0; i < chunks.length; i++) {
            var part = textOf(decodeEntities(chunks[i]));
            if (!part) continue;
            if (!/[A-Za-z0-9\u4e00-\u9fa5\u3400-\u4dbf]/.test(part)) continue;
            if (hasOwn(seen, part)) continue;
            seen[part] = true;
            out.push(part);
        }
        if (out.length) return out.join(joiner || '');
        return textOf(decodeEntities(raw.replace(/<[^>]*>/g, ' ')));
    }

    function isPlaceholder(text) {
        var low = textOf(text).toLowerCase();
        return !low || PLACEHOLDERS.indexOf(low) >= 0;
    }

    function locationOf(value) {
        var s = extractTexts(value, ' ');
        return isPlaceholder(s) ? null : s;
    }

    // 多 <a> 教师与括号备注清洗（如「<a>赵正阳</a>,<a>张霄</a>」「王建国（外聘）」），用「、」拼接
    function teacherOf(value) {
        var extracted = extractTexts(value, '、');
        if (!extracted) return null;
        var stripped = extracted.replace(/（[^）]*）/g, '').replace(/\([^)]*\)/g, '');
        var parts = stripped.split(/[,，、;；]/);
        var names = [];
        var seen = {};
        for (var i = 0; i < parts.length; i++) {
            var name = textOf(parts[i].replace(/[()（）]/g, ''));
            if (!name || !/[A-Za-z0-9\u4e00-\u9fa5\u3400-\u4dbf]/.test(name)) continue;
            if (isPlaceholder(name)) continue;
            if (hasOwn(seen, name)) continue;
            seen[name] = true;
            names.push(name);
        }
        return names.length ? names.join('、') : null;
    }

    function intOf(value) {
        if (value === null || value === undefined) return null;
        var s = String(value).replace(/\s+/g, '');
        if (!/^[0-9]{1,3}$/.test(s)) return null;
        return parseInt(s, 10);
    }

    function timeOf(value) {
        var m = /^([0-9]{1,2}):([0-9]{2})(:[0-9]{2})?$/.exec(textOf(value));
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

    function slotsFromText(list) {
        var out = [];
        for (var i = 0; i < list.length; i++) {
            var parts = list[i].split('-');
            out.push({ periodIndex: i + 1, start: parts[0], end: parts[1] });
        }
        return out;
    }

    // 教务节次时间校验：从第 1 节起连续、start < end、允许前节下课等于后节上课（prevEnd <= curStart）
    function serverSlotsOf(list) {
        if (!Array.isArray(list) || !list.length) return null;
        var slots = [];
        for (var i = 0; i < list.length; i++) {
            var item = list[i] || {};
            var number = intOf(item.jc);
            var start = timeOf(item.kssj);
            var end = timeOf(item.jssj);
            if (!number || !start || !end) return null;
            slots.push({ periodIndex: number, start: start, end: end });
        }
        slots.sort(function (a, b) { return a.periodIndex - b.periodIndex; });
        for (var k = 0; k < slots.length; k++) {
            var ok = slots[k].periodIndex === k + 1 &&
                minutesOf(slots[k].end) > minutesOf(slots[k].start) &&
                (k === 0 || minutesOf(slots[k].start) >= minutesOf(slots[k - 1].end));
            if (!ok) return null;
        }
        return slots.length ? slots : null;
    }

    // ---------- 周次 ----------

    var droppedWeeks = 0;
    var periodInWeeks = 0;
    var periodSample = '';
    var serialGroups = 0;
    var serialSample = '';
    var noteGroups = 0;
    var noteSample = '';
    var orphanMarks = 0;
    var ambiguousMarks = 0;
    var ambiguousSample = '';

    function markInto(target, mark) {
        if (mark === '单') target.odd = true;
        else target.even = true;
        return target;
    }

    function nextNonWsIsNum(tokens, idx) {
        for (var k = idx + 1; k < tokens.length; k++) {
            if (tokens[k].kind === 'ws') continue;
            return tokens[k].kind === 'num';
        }
        return false;
    }

    function weeksOf(source) {
        var raw = String(source === null || source === undefined ? '' : source);
        // 1. 「共 N 周」仅剥备注本身，保留后面真实周次
        raw = raw.replace(/共\s*[0-9]+\s*周?/g, '');
        raw = raw.replace(/[(（]\s*[)）]/g, '');
        // 2. 周次里混入「第3-4节」或「3-4节」整段摘除
        raw = raw.replace(/第?\s*[0-9]+(?:\s*[-—–~～至到]\s*[0-9]+)?\s*节/g, function (whole) {
            periodInWeeks++;
            if (!periodSample) periodSample = textOf(whole);
            return ',';
        });
        // 3. 「第1-第8周」去「第」
        raw = raw.replace(/第\s*(?=[0-9])/g, '');
        raw = raw.replace(/\s*[-—–~～至到]\s*/g, '-');
        // 4. 括号分类：纯数字序号、其它备注（如学分/组别）、含单双/周次的有效括号
        raw = raw.replace(/[(（]([^()（）]*)[)）]/g, function (whole, inner) {
            var body = inner.replace(/\s+/g, '');
            if (/^[0-9,，\-]*$/.test(body)) {
                if (body) {
                    serialGroups++;
                    if (!serialSample) serialSample = whole;
                }
                return ',';
            }
            if (/[^0-9,，\-周单双]/.test(body)) {
                noteGroups++;
                if (!noteSample) noteSample = whole;
                return ',';
            }
            return inner;
        });
        raw = raw.replace(/[()（）]/g, ',');
        raw = raw.replace(/周/g, '');

        // 5. 切分记号：数字段 / 单双标记 / 空白 / 分隔符
        var tokens = [];
        var re = /([0-9]{1,3})(?:-([0-9]{1,3}))?|([单双])|(\s+)|[^0-9单双\s]+/g;
        var m;
        while ((m = re.exec(raw)) !== null) {
            if (m[1] !== undefined) {
                tokens.push({
                    kind: 'num',
                    from: parseInt(m[1], 10),
                    to: m[2] !== undefined ? parseInt(m[2], 10) : parseInt(m[1], 10),
                    odd: false,
                    even: false
                });
            } else if (m[3] !== undefined) {
                tokens.push({ kind: 'mark', mark: m[3] });
            } else if (m[4] !== undefined) {
                tokens.push({ kind: 'ws' });
            } else {
                tokens.push({ kind: 'sep' });
            }
        }

        // 6. 单双标记归属：兼容前置/后置、无逗号前置、标记与下一段隔空格或全角逗号
        var numbers = [];
        var pending = null;
        var atRunStart = true;
        var runFirstIsMark = false;
        var lastNum = null;

        for (var i = 0; i < tokens.length; i++) {
            var tk = tokens[i];
            if (tk.kind === 'sep') {
                pending = null;
                atRunStart = true;
                runFirstIsMark = false;
                continue;
            }
            if (tk.kind === 'ws') {
                if (!pending) runFirstIsMark = false;
                continue;
            }
            if (tk.kind === 'num') {
                if (pending) {
                    tk.odd = pending.odd;
                    tk.even = pending.even;
                    pending = null;
                }
                numbers.push(tk);
                lastNum = tk;
                atRunStart = false;
                continue;
            }
            if (atRunStart) runFirstIsMark = true;
            var prevAdjNum = i > 0 && tokens[i - 1].kind === 'num';
            var nextNonWsNum = nextNonWsIsNum(tokens, i);
            if (prevAdjNum && !runFirstIsMark) {
                markInto(tokens[i - 1], tk.mark);
            } else if (nextNonWsNum && (runFirstIsMark || !prevAdjNum)) {
                pending = markInto(pending || { odd: false, even: false }, tk.mark);
            } else if (prevAdjNum) {
                markInto(tokens[i - 1], tk.mark);
            } else if (lastNum) {
                markInto(lastNum, tk.mark);
            } else {
                orphanMarks++;
            }
            atRunStart = false;
        }

        var seen = {};
        var weeks = [];
        for (var n = 0; n < numbers.length; n++) {
            var seg = numbers[n];
            var lo = Math.min(seg.from, seg.to);
            var hi = Math.max(seg.from, seg.to);
            var ranged = lo !== hi;
            if (seg.odd && seg.even) {
                ambiguousMarks++;
                if (!ambiguousSample) ambiguousSample = textOf(source);
            } else if (!ranged && ((seg.odd && lo % 2 === 0) || (seg.even && lo % 2 === 1))) {
                ambiguousMarks++;
                if (!ambiguousSample) ambiguousSample = textOf(source);
            }
            var unfiltered = seg.odd === seg.even;
            for (var w = lo; w <= hi && w < lo + 40; w++) {
                if (ranged && !unfiltered && seg.odd && w % 2 === 0) continue;
                if (ranged && !unfiltered && seg.even && w % 2 === 1) continue;
                if (w < 1 || w > MAX_WEEK) {
                    droppedWeeks++;
                    continue;
                }
                if (hasOwn(seen, w)) continue;
                seen[w] = true;
                weeks.push(w);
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

    function compareText(left, right) {
        var a = left === null || left === undefined ? '' : String(left);
        var b = right === null || right === undefined ? '' : String(right);
        if (a === b) return 0;
        return a < b ? -1 : 1;
    }

    function sectionsText(list) {
        var runs = [];
        var i = 0;
        while (i < list.length) {
            var j = i;
            while (j + 1 < list.length && list[j + 1] === list[j] + 1) j++;
            runs.push(list[i] === list[j] ? String(list[i]) : list[i] + '-' + list[j]);
            i = j + 1;
        }
        return '第 ' + runs.join('、') + ' 节';
    }

    function examplesOf(names) {
        return '例如 ' + names.slice(0, 3).map(shortName).join('、') + (names.length > 3 ? ' 等' : '');
    }

    // ---------- 学期与开学日 ----------

    function parseTermCode(code) {
        var s = textOf(code);
        var matched = /^([0-9]{4})-([0-9]{4})-([12])$/.exec(s);
        if (matched) return { startYear: parseInt(matched[1], 10), semester: parseInt(matched[3], 10) };
        var shortM = /^([0-9]{4})-([12])$/.exec(s);
        if (shortM) return { startYear: parseInt(shortM[1], 10), semester: parseInt(shortM[2], 10) };
        return null;
    }

    function termNameOf(info) {
        return info.startYear + '-' + (info.startYear + 1) + '学年' + (info.semester === 1 ? '第一学期' : '第二学期');
    }

    function anchorOf(info) {
        return info.semester === 2 ? new Date(info.startYear + 1, 1, 20) : new Date(info.startYear, 8, 1);
    }

    function firstMondayOnOrAfter(date) {
        var shift = (8 - date.getDay()) % 7;
        return new Date(date.getFullYear(), date.getMonth(), date.getDate() + shift);
    }

    function mondayOnOrBefore(date) {
        var back = (date.getDay() + 6) % 7;
        return new Date(date.getFullYear(), date.getMonth(), date.getDate() - back);
    }

    function isoOf(date) {
        return date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate());
    }

    function dateOf(value) {
        var m = /^([0-9]{4})-([0-9]{2})-([0-9]{2})/.exec(textOf(value));
        if (!m) return null;
        var year = parseInt(m[1], 10);
        var month = parseInt(m[2], 10);
        var day = parseInt(m[3], 10);
        var d = new Date(year, month - 1, day);
        if (d.getMonth() !== month - 1 || d.getDate() !== day) return null;
        return d;
    }

    function daysBetween(a, b) {
        return Math.round((a.getTime() - b.getTime()) / 86400000);
    }

    // ---------- 主流程 ----------

    if (!rows || !Array.isArray(rows)) {
        throw new Error('提取数据里没有课表行：教务系统的返回格式可能变了');
    }

    var info = parseTermCode(term.code);
    if (!info) {
        throw new Error('没能认出这个学年学期（' + shortName(term.code) + '），请在教务页面里重新选择学期后再点「提取课表」');
    }

    var noNameRows = 0;
    var badDayRows = 0;
    var badPeriodRows = 0;
    var noWeekRows = 0;
    var outOfRangeWeekRows = 0;
    var groupMap = {};
    var groupOrder = [];

    for (var index = 0; index < rows.length; index++) {
        var row = rows[index] || {};
        var name = extractTexts(row.kcmc, '');
        if (!name) { noNameRows++; continue; }
        var day = intOf(row.xingqi);
        if (!(day >= 1 && day <= 7)) { badDayRows++; continue; }
        var section = intOf(row.djc);
        if (!(section >= 1 && section <= MAX_PERIOD)) { badPeriodRows++; continue; }
        var beforeDropped = droppedWeeks;
        var weeks = weeksOf(row.zcstr);
        if (!weeks.length) {
            if (droppedWeeks > beforeDropped) outOfRangeWeekRows++;
            else noWeekRows++;
            continue;
        }

        var teacher = teacherOf(row.tmc);
        var location = locationOf(row.croommc);
        var gKey = [day, name, teacher || '', location === null ? '' : location].join(KEY_SEP);
        if (!hasOwn(groupMap, gKey)) {
            groupMap[gKey] = {
                day: day,
                name: name,
                teacher: teacher,
                location: location,
                weeksMap: {}
            };
            groupOrder.push(gKey);
        }
        for (var wi = 0; wi < weeks.length; wi++) {
            var wk = weeks[wi];
            if (!hasOwn(groupMap[gKey].weeksMap, wk)) groupMap[gKey].weeksMap[wk] = [];
            groupMap[gKey].weeksMap[wk].push({ start: section, end: section });
        }
    }

    if (!groupOrder.length) {
        throw new Error('没有解析到任何课程：收到了 ' + rows.length + ' 行课表数据，' +
            '但都缺少课名、星期、节次或有效周次（教务系统的数据格式可能变了）');
    }

    // 先按周合并相邻/重叠节次，再按节次签名归并周次（去完全重复行）
    var byCourse = {};
    var courseOrder = [];
    var blockSeen = {};
    var maxWeek = 0;
    var maxPeriod = 0;

    for (var g = 0; g < groupOrder.length; g++) {
        var group = groupMap[groupOrder[g]];
        var sortedWeeks = [];
        for (var wkKey in group.weeksMap) {
            if (hasOwn(group.weeksMap, wkKey)) sortedWeeks.push(parseInt(wkKey, 10));
        }
        sortedWeeks.sort(function (a, b) { return a - b; });

        var sigMap = {};
        var sigOrder = [];
        for (var sw = 0; sw < sortedWeeks.length; sw++) {
            var weekNum = sortedWeeks[sw];
            var parts = group.weeksMap[weekNum];
            parts.sort(function (a, b) { return (a.start - b.start) || (a.end - b.end); });
            var mergedParts = [];
            var cur = { start: parts[0].start, end: parts[0].end };
            for (var p = 1; p < parts.length; p++) {
                if (cur.end + 1 >= parts[p].start) {
                    cur.end = Math.max(cur.end, parts[p].end);
                } else {
                    mergedParts.push(cur);
                    cur = { start: parts[p].start, end: parts[p].end };
                }
            }
            mergedParts.push(cur);

            var sigParts = [];
            for (var mp = 0; mp < mergedParts.length; mp++) {
                sigParts.push(mergedParts[mp].start + '-' + mergedParts[mp].end);
            }
            var sig = sigParts.join('|');
            if (!hasOwn(sigMap, sig)) {
                sigMap[sig] = { sections: mergedParts, weeks: [] };
                sigOrder.push(sig);
            }
            sigMap[sig].weeks.push(weekNum);
        }

        var cKey = group.name + KEY_SEP + (group.teacher || '');
        if (!hasOwn(byCourse, cKey)) {
            byCourse[cKey] = { name: group.name, teacher: group.teacher, note: null, blocks: [] };
            courseOrder.push(cKey);
        }

        for (var so = 0; so < sigOrder.length; so++) {
            var secGroup = sigMap[sigOrder[so]];
            var runs = runsOf(secGroup.weeks);
            for (var si = 0; si < secGroup.sections.length; si++) {
                var sec = secGroup.sections[si];
                if (sec.end > maxPeriod) maxPeriod = sec.end;
                for (var ri = 0; ri < runs.length; ri++) {
                    var run = runs[ri];
                    if (run.end > maxWeek) maxWeek = run.end;
                    var blockKey = cKey + KEY_SEP + [
                        group.day, sec.start, sec.end, run.start, run.end,
                        run.weekType, group.location === null ? '' : group.location
                    ].join(KEY_SEP);
                    if (hasOwn(blockSeen, blockKey)) continue;
                    blockSeen[blockKey] = true;
                    byCourse[cKey].blocks.push({
                        dayOfWeek: group.day,
                        startPeriod: sec.start,
                        endPeriod: sec.end,
                        startWeek: run.start,
                        endWeek: run.end,
                        weekType: run.weekType,
                        location: group.location
                    });
                }
            }
        }
    }

    var courses = [];
    for (var co = 0; co < courseOrder.length; co++) {
        var cObj = byCourse[courseOrder[co]];
        cObj.blocks.sort(function (a, b) {
            return (a.dayOfWeek - b.dayOfWeek) ||
                (a.startPeriod - b.startPeriod) ||
                (a.endPeriod - b.endPeriod) ||
                (a.startWeek - b.startWeek) ||
                (a.endWeek - b.endWeek) ||
                compareText(a.location, b.location);
        });
        courses.push(cObj);
    }

    courses.sort(function (a, b) {
        var ba = a.blocks[0];
        var bb = b.blocks[0];
        return (ba.dayOfWeek - bb.dayOfWeek) ||
            (ba.startPeriod - bb.startPeriod) ||
            compareText(a.name, b.name) ||
            (ba.startWeek - bb.startWeek) ||
            compareText(a.teacher, b.teacher);
    });

    // ---------- 节次时间 ----------

    var slotsRejected = Array.isArray(slotsIn) && slotsIn.length > 0;
    var serverTimes = serverSlotsOf(slotsIn);
    if (serverTimes) slotsRejected = false;

    var source;
    var table;
    if (serverTimes) {
        source = 'server';
        table = serverTimes;
    } else {
        source = 'fallback';
        table = slotsFromText(FALLBACK_PERIOD_TEXT);
    }

    // 超出节次表长度：H3 规则先试空课内置 12 节同号节次，接不上按课间 5 分钟、每节 45 分钟顺推
    var defaultSlots = slotsFromText(DEFAULT_PERIOD_TEXT);
    var fromDefault = [];
    var bySequence = [];
    var uncoveredFrom = 0;
    for (var px = table.length + 1; px <= maxPeriod; px++) {
        var prevEnd = minutesOf(table[table.length - 1].end);
        var defaultSlot = defaultSlots[px - 1];
        if (defaultSlot && minutesOf(defaultSlot.start) >= prevEnd) {
            table.push({ periodIndex: px, start: defaultSlot.start, end: defaultSlot.end });
            fromDefault.push(px);
        } else {
            var nextEnd = prevEnd + EXTEND_BREAK_MINUTES + EXTEND_CLASS_MINUTES;
            if (nextEnd > 23 * 60 + 59) {
                uncoveredFrom = px;
                break;
            }
            table.push({
                periodIndex: px,
                start: hhmmOf(prevEnd + EXTEND_BREAK_MINUTES),
                end: hhmmOf(nextEnd)
            });
            bySequence.push(px);
        }
    }

    // ---------- 开学日与总周数 ----------

    var anchor = anchorOf(info);
    var ruleText = info.semester === 2 ? '2 月 20 日之后的第一个周一' : '9 月 1 日之后的第一个周一';

    var week1Date = null;
    var backCalcWeek = 0;
    var bestLater = null;
    for (var z = 0; z < weekIn.length; z++) {
        var wItem = weekIn[z] || {};
        var zcNum = intOf(wItem.zc);
        var dVal = dateOf(wItem.minrq);
        if (!zcNum || !dVal) continue;
        if (zcNum === 1) {
            week1Date = dVal;
            break;
        }
        if (zcNum >= 2 && zcNum <= MAX_WEEK) {
            if (!bestLater || zcNum < bestLater.zc) {
                bestLater = { zc: zcNum, date: dVal };
            }
        }
    }

    var candidateDate = null;
    if (week1Date) {
        candidateDate = week1Date;
    } else if (bestLater) {
        candidateDate = new Date(
            bestLater.date.getFullYear(),
            bestLater.date.getMonth(),
            bestLater.date.getDate() - (bestLater.zc - 1) * 7
        );
        backCalcWeek = bestLater.zc;
    }

    var calendarDay = null;
    var alignedMonday = false;
    var rejectedDay = '';
    if (candidateDate) {
        var monDate = mondayOnOrBefore(candidateDate);
        if (Math.abs(daysBetween(monDate, anchor)) <= CALENDAR_TOLERANCE_DAYS) {
            calendarDay = monDate;
            if (candidateDate.getDay() !== 1) alignedMonday = true;
        } else {
            rejectedDay = isoOf(candidateDate);
        }
    }

    var calendarTotal = rejectedDay ? 0 : weekIn.length;
    var firstDay = calendarDay ? isoOf(calendarDay) : isoOf(firstMondayOnOrAfter(anchor));

    var total = calendarTotal || MIN_TOTAL_WEEKS;
    var clamped = total > MAX_WEEK;
    if (clamped) total = MAX_WEEK;
    var raised = maxWeek > total;
    if (raised) total = maxWeek;

    var termText = textOf(term.text);
    var termNameEmpty = !termText;
    var termName = termText || (SCHOOL_NAME + ' ' + termNameOf(info));

    // ---------- 提醒 ----------

    warn('只导入了教务系统里当前选中的学期（' + shortName(termName) +
        '）；要导入别的学期，请在教务页面里切到那个学期再点「提取课表」');

    if (termNameEmpty) {
        warn('教务系统没有给出学期名称，已按学期代号写成「' + shortName(termName) + '」，可在学期管理里修改');
    }

    if (!calendarDay) {
        if (rejectedDay) {
            warn('教务校历给出的开学日期（' + rejectedDay + '）不属于这个学期，已忽略；第 1 周按「' + ruleText +
                '」推算为 ' + firstDay + '，请在学期管理里核对成学校实际开学日');
        } else {
            warn('教务系统没有给出开学日期，第 1 周按「' + ruleText + '」推算为 ' + firstDay +
                '，请在学期管理里核对成学校实际开学日');
        }
    } else if (backCalcWeek) {
        warn('教务校历第 1 周没有日期，已按第 ' + backCalcWeek + ' 周的日期倒推为 ' + firstDay +
            '，请在学期管理里核对成学校实际开学日');
    } else if (alignedMonday) {
        warn('教务校历第 1 周的开始日期不是周一，已自动对齐到该周周一（' + firstDay + '），请在学期管理里核对');
    }

    if (clamped) {
        warn('教务校历写的一学期超过 ' + MAX_WEEK + ' 周，已按 ' + MAX_WEEK + ' 周导入');
    } else if (raised && calendarTotal) {
        warn('教务校历写的一学期是 ' + calendarTotal + ' 周，课表里有第 ' + maxWeek + ' 周的课，已按 ' + total +
            ' 周导入（否则第 ' + (calendarTotal + 1) + ' 周起的课放不下）');
    } else if (raised) {
        warn('课表里有第 ' + maxWeek + ' 周的课，超过 ' + MIN_TOTAL_WEEKS + ' 周，学期总周数已按 ' + total +
            ' 周导入，如与实际不符可在学期管理里改');
    } else if (calendarTotal) {
        warn('学期总周数取自教务校历（' + total + ' 周），如与实际不符可在学期管理里改');
    } else if (rejectedDay) {
        warn('教务校历不属于这个学期（见上一条），学期总周数按 ' + MIN_TOTAL_WEEKS +
            ' 周导入（课表里最晚排到第 ' + maxWeek + ' 周），如与实际不符可在学期管理里改');
    } else {
        warn('教务系统没有给出学期总周数，按 ' + MIN_TOTAL_WEEKS + ' 周导入（课表里最晚排到第 ' + maxWeek +
            ' 周），如与实际不符可在学期管理里改');
    }

    if (slotsRejected) {
        warn('教务系统给出的节次时间不完整或有重叠，未能采用');
    }
    if (source === 'fallback') {
        warn('教务系统没有给出可用的节次时间，已按南阳理工学院默认 10 节节次时间导入（第 1 节 08:00-08:45，第 10 节 19:55-20:40），如与实际不符请在学期管理里核对');
    }

    if (fromDefault.length || bySequence.length) {
        var fillTexts = [];
        if (fromDefault.length) fillTexts.push(sectionsText(fromDefault) + '用默认的节次时间');
        if (bySequence.length) fillTexts.push(sectionsText(bySequence) + '按上一节下课后课间 5 分钟、每节 45 分钟顺推');
        var filledAll = fromDefault.concat(bySequence).sort(function (a, b) { return a - b; });
        warn('课表用到了节次时间表里没有的' + sectionsText(filledAll) + '，已补上时间：' +
            fillTexts.join('，') + '，请在学期管理里核对');
    }
    if (uncoveredFrom) {
        warn('课表用到了第 ' + uncoveredFrom + ' 节及以后，顺推的时间会越过当天 23:59，这些节次没有补上时间' +
            '（课程已导入），请在学期管理里补上');
    }

    if (droppedWeeks) {
        warn('有 ' + droppedWeeks + ' 个周次超出第 1 至 ' + MAX_WEEK + ' 周的范围，已忽略（教务数据里的异常值）');
    }
    if (periodInWeeks) {
        warn('周次里有 ' + periodInWeeks + ' 处混入了节次文字（例如「' + shortName(periodSample) +
            '」），已摘除，请核对课表');
    }
    if (serialGroups) {
        warn('周次里有 ' + serialGroups + ' 处纯数字括号序号（例如「' + shortName(serialSample) +
            '」），已按教学班序号忽略，请核对课表');
    }
    if (noteGroups) {
        warn('周次里有 ' + noteGroups + ' 处括号备注（例如「' + shortName(noteSample) +
            '」）没有计入周次，请核对课表');
    }
    if (orphanMarks) {
        warn('有 ' + orphanMarks + ' 处单双周标记没有依附到具体的周次，已忽略，请核对课表');
    }
    if (ambiguousMarks) {
        warn('有 ' + ambiguousMarks + ' 处单双周标记存在冲突（例如「' + shortName(ambiguousSample) +
            '」），已按不过滤处理，请核对课表');
    }
    if (noNameRows) {
        warn('有 ' + noNameRows + ' 行课表数据缺少课程名称，已跳过');
    }
    if (badDayRows) {
        warn('有 ' + badDayRows + ' 行课表数据的星期不在周一到周日之内，已跳过');
    }
    if (badPeriodRows) {
        warn('有 ' + badPeriodRows + ' 行课表数据的节次超出范围或无法识别，已跳过');
    }
    if (noWeekRows) {
        warn('有 ' + noWeekRows + ' 行课表数据的周次缺少或无法识别，已跳过');
    }
    if (outOfRangeWeekRows) {
        warn('有 ' + outOfRangeWeekRows + ' 行课表数据的周次全部超出第 1 至 ' + MAX_WEEK + ' 周，已跳过');
    }

    var noTeacher = [];
    var noLocation = [];
    for (var q = 0; q < courses.length; q++) {
        var course = courses[q];
        if (!course.teacher) noTeacher.push(course.name);
        for (var b = 0; b < course.blocks.length; b++) {
            if (course.blocks[b].location === null) {
                noLocation.push(course.name);
                break;
            }
        }
    }
    if (noTeacher.length) {
        warn('有 ' + noTeacher.length + ' 门课没有教师信息（' + examplesOf(noTeacher) +
            '），教师可在本门课的「编辑课程」里补充');
    }
    if (noLocation.length) {
        warn('有 ' + noLocation.length + ' 门课没有教室信息（' + examplesOf(noLocation) +
            '），教室可在本门课的「编辑课程」里补充');
    }

    var finalWarnings = warnings;
    if (warnings.length > MAX_WARNINGS) {
        finalWarnings = warnings.slice(0, MAX_WARNINGS - 1);
        finalWarnings.push('另有 ' + (warnings.length - (MAX_WARNINGS - 1)) + ' 条提醒没有显示，请到教务页面核对原课表');
    }

    return JSON.stringify({
        specVersion: 1,
        kind: 'schedule',
        ocrAssisted: false,
        warnings: finalWarnings,
        terms: [
            {
                name: termName,
                firstDay: firstDay,
                totalWeeks: total,
                periodTimes: table,
                courses: courses
            }
        ]
    });
})()
