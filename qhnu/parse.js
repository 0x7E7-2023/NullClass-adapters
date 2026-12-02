(function () {
    // 青海师范大学（研究生）教务系统课表解析 —— 第二步：纯转换。
    //
    // 移植自 shiguang_warehouse 的 QHNU/qhnu_01.js（686 行）
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 shixiaogaoya）
    //   上游快照 30a1a15（2026-12-01），本校脚本提交 a214870（2026-09-02）。
    // 输入为 extract.js 产出的 { selectedSemester: { id, xqmc }, items, now }；
    //   纯转换函数，不碰页面、不碰本地存储也不发网络请求。
    //
    // 移植改动：
    //   1. 改为 ES5 纯函数；从各条记录的 xqEntity 收集 ksrq/jsrq/xqmc（多值冲突时提醒并取首项），
    //      ksrq 校验 yyyy-MM-dd 后回退对齐到周一，缺失或异常按学期名或当前日期推算周一并提醒；
    //      ksrq 与 jsrq 均合法时按 (end - start + 1天)/7 向上取整得总周数（超 30 周截断提醒），
    //      否则基准 20 周，课表更晚抬高至最多 30 周。
    //   2. 周次解析支持 lxfs 0/1/2（全/单/双周 kszc..jszc）与 3/4（显式 skzc_Dm：全角数字、逗号/顿号/区间/单双周、
    //      裸单双前后缀与整串末尾单双、共 N 周与学分/序号剥离、防 3-204 数字教室误吞），
    //      超 30 周截断、全超或畸形周次单条跳过并提醒（不抛死整张课表）。
    //   3. sjms 归一化全角数字后匹配星期与节次，支持 1,2,5,6 不连续节次拆分为连续段；
    //      出现星期但未全部匹配或片段为空时跳过该安排并汇总提醒。
    //   4. 保留城北（10 节 08:30-21:10）与城西（9 节 08:30-19:55）两套节次时间，按第 5 节及以后安排所属校区计数决定主表
    //      （平票或全未知默认城北）；混校区、第 5 节后未标明校区或双校区地点均产出差时/核对提醒；
    //      超出主表末节按 H3 顺推补齐（越 23:59 截停），城西第 10 节给出未经学校确认顺推提醒。
    //   5. 课程名主字段先清洗占位词再回落备用名；教师与地点占位词转 null 并汇总提醒；不同教师不合并；
    //      所有动态原文先经 shortName 截到 20 字，单条上限 200 字，满 20 条精确溢出计数。

    var data = JSON.parse(typeof __ncInput === 'undefined' ? '{}' : __ncInput);
    var selectedSem = (data.selectedSemester && typeof data.selectedSemester === 'object') ? data.selectedSemester : {};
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

    var WEEKDAY_MAP = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '日': 7, '天': 7 };

    // 城北校区 10 节表（08:30-21:10），逐节对应上游 QHNU/qhnu_01.js lines 13-28
    var CHENGBEI_PERIOD_TIMES = [
        { periodIndex: 1,  start: '08:30', end: '09:15' },
        { periodIndex: 2,  start: '09:25', end: '10:10' },
        { periodIndex: 3,  start: '10:30', end: '11:15' },
        { periodIndex: 4,  start: '11:25', end: '12:10' },
        { periodIndex: 5,  start: '14:00', end: '14:45' },
        { periodIndex: 6,  start: '14:55', end: '15:40' },
        { periodIndex: 7,  start: '15:50', end: '16:35' },
        { periodIndex: 8,  start: '16:45', end: '17:30' },
        { periodIndex: 9,  start: '19:30', end: '20:15' },
        { periodIndex: 10, start: '20:25', end: '21:10' }
    ];

    // 城西校区 9 节表（08:30-19:55），逐节对应上游 QHNU/qhnu_01.js lines 13-18 与 29-35
    var CHENGXI_PERIOD_TIMES = [
        { periodIndex: 1, start: '08:30', end: '09:15' },
        { periodIndex: 2, start: '09:25', end: '10:10' },
        { periodIndex: 3, start: '10:30', end: '11:15' },
        { periodIndex: 4, start: '11:25', end: '12:10' },
        { periodIndex: 5, start: '14:30', end: '15:15' },
        { periodIndex: 6, start: '15:25', end: '16:10' },
        { periodIndex: 7, start: '16:30', end: '17:15' },
        { periodIndex: 8, start: '17:25', end: '18:10' },
        { periodIndex: 9, start: '19:10', end: '19:55' }
    ];

    // 空课内置 12 节表，仅用于 H3 顺推时尝试衔接
    var BUILTIN_12 = [
        ['08:00', '08:45'], ['08:55', '09:40'], ['10:00', '10:45'], ['10:55', '11:40'],
        ['14:00', '14:45'], ['14:55', '15:40'], ['16:00', '16:45'], ['16:55', '17:40'],
        ['18:30', '19:15'], ['19:25', '20:10'], ['20:20', '21:05'], ['21:15', '22:00']
    ];

    var EMPTY_WORD = {
        '未知': true, '未知教师': true, '未知老师': true, '未知地点': true, '未知教室': true, '未知课程': true,
        '待定': true, '待定教师': true, '待定老师': true, '待定地点': true, '待定教室': true, '待定课程': true,
        '暂无': true, '暂无教师': true, '暂无老师': true, '暂无教室': true, '暂无地点': true, '暂无课程': true,
        '未指定': true, '未指定教师': true, '未指定地点': true, '未指定教室': true,
        '未安排': true, '未定': true, '无': true, '无教师': true, '无老师': true, '无地点': true, '无教室': true,
        '空': true, 'none': true, 'nil': true, '--': true
    };
    var PLACEHOLDER_WRAP = /^[<(\[（【]?\s*(?:未知|待定|暂无|未指定|未安排|未定|无|空)(?:教师|老师|教室|地点|课程)?\s*[>)\]）】]?$/;

    function has(dict, key) {
        return Object.prototype.hasOwnProperty.call(dict, key);
    }

    function text(value) {
        if (value === null || value === undefined) return '';
        return String(value).replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/[\u00a0\u3000\s]+/g, ' ').replace(/^\s+|\s+$/g, '');
    }

    function toHalfDigits(value) {
        return String(value).replace(/[０-９]/g, function (ch) {
            return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0);
        });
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
        var lower = s.toLowerCase();
        if (lower === 'null' || lower === 'undefined' || lower === 'nan') return true;
        return has(EMPTY_WORD, lower) || has(EMPTY_WORD, s) || PLACEHOLDER_WRAP.test(s);
    }

    function realOrNull(value) {
        var s = text(value);
        return isPlaceholder(s) ? null : s;
    }

    function isPendingSlotValue(value) {
        var s = text(value);
        return s === '<待定>' || s === '待定' || s === '（待定）' || s === '(待定)';
    }

    function pad2(n) {
        return (n < 10 ? '0' : '') + n;
    }

    function isoOf(date) {
        return date.getUTCFullYear() + '-' + pad2(date.getUTCMonth() + 1) + '-' + pad2(date.getUTCDate());
    }

    function parseValidIso(value) {
        var m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(text(value));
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
        var s = text(value);
        if (!s) return;
        if (list.length < 3 && list.indexOf(s) < 0) {
            list.push(s);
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
            parts.push(list[i] === list[j] ? String(list[i]) : list[i] + '~' + list[j]);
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

    // ---------- 周次与 sjms 解析 ----------
    function parseStrictPosInt(value) {
        var s = toHalfDigits(text(value));
        if (!/^\d+$/.test(s)) return null;
        var n = parseInt(s, 10);
        return n >= 1 ? n : null;
    }

    function parseExplicitWeeksText(rawWeeks) {
        var raw = text(rawWeeks);
        if (!raw) return { weeks: [], dropped: 0, allOver30: false, invalid: true, raw: '' };

        var norm = toHalfDigits(raw)
            .replace(/[（]/g, '(').replace(/[）]/g, ')')
            .replace(/[～~—－–至到]/g, '-')
            .replace(/[，、；;]/g, ',')
            .replace(/共\s*[0-9]+\s*周?/g, ' ')
            .replace(/第?\s*[0-9]+(?:\s*-\s*[0-9]+)?\s*节/g, ' ')
            .replace(/\(\s*([单双])\s*周?\s*\)/g, '($1)')
            .replace(/\(\s*[0-9]+(?:\s*-\s*[0-9]+)?\s*\)/g, ' ')
            .replace(/\([^)]*\)/g, function (seg) {
                return /^\([单双]\)$/.test(seg) ? seg : ' ';
            })
            .replace(/第/g, '')
            .replace(/\s*-\s*/g, '-');
        norm = text(norm).replace(/\s*,\s*/g, ',');

        // 裸单双周前后缀规整须先于整串末尾全局单双识别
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

    function parseWeeksOfSchedule(schedule) {
        var mode = text(schedule.lxfs);
        if (mode === '3' || mode === '4') {
            if (isPendingSlotValue(schedule.skzc_Dm)) {
                return { status: 'pending', raw: text(schedule.skzc_Dm) };
            }
            var res = parseExplicitWeeksText(schedule.skzc_Dm);
            if (res.allOver30) return { status: 'allOver30', raw: res.raw };
            if (res.invalid) return { status: 'invalid', raw: res.raw };
            return { status: 'ok', weeks: res.weeks, dropped: res.dropped };
        }
        if (mode !== '0' && mode !== '1' && mode !== '2') {
            return { status: 'badMode', raw: mode };
        }
        if (isPendingSlotValue(schedule.kszc) || isPendingSlotValue(schedule.jszc)) {
            return { status: 'pending', raw: text(schedule.kszc) + '-' + text(schedule.jszc) };
        }
        var startWeek = parseStrictPosInt(schedule.kszc);
        var endWeek = parseStrictPosInt(schedule.jszc);
        if (startWeek === null || endWeek === null || endWeek < startWeek) {
            return { status: 'invalid', raw: text(schedule.kszc) + '-' + text(schedule.jszc) };
        }
        var weeks = [];
        var dropped = 0;
        var hadAny = false;
        for (var w = startWeek; w <= endWeek; w++) {
            if (mode === '1' && w % 2 === 0) continue;
            if (mode === '2' && w % 2 !== 0) continue;
            hadAny = true;
            if (w > MAX_WEEK) dropped++;
            else weeks.push(w);
        }
        if (!hadAny) {
            return { status: 'invalid', raw: text(schedule.kszc) + '-' + text(schedule.jszc) };
        }
        if (!weeks.length && dropped > 0) {
            return { status: 'allOver30', raw: startWeek + '-' + endWeek };
        }
        return { status: 'ok', weeks: weeks, dropped: dropped };
    }

    function expandSections(expr) {
        var s = toHalfDigits(text(expr))
            .replace(/[～~—－–至到]/g, '-')
            .replace(/[，、；;\s]+/g, ',')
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
        nums = uniqueSorted(nums);
        if (!nums.length) return null;
        var segs = [];
        var start = nums[0];
        var end = nums[0];
        for (var j = 1; j < nums.length; j++) {
            if (nums[j] === end + 1) {
                end = nums[j];
            } else {
                segs.push({ start: start, end: end });
                start = nums[j];
                end = nums[j];
            }
        }
        segs.push({ start: start, end: end });
        return segs;
    }

    function parseSjmsFragments(rawSjms) {
        var raw = text(rawSjms);
        if (!raw) return { status: 'invalid', raw: '' };
        if (isPendingSlotValue(raw)) return { status: 'pending', raw: raw };

        var norm = toHalfDigits(raw);
        var weekdayHits = norm.match(/星期[一二三四五六日天]/g) || [];
        var pattern = /星期([一二三四五六日天])[^0-9星期]*([0-9]+(?:\s*(?:[,，、\-~～—－–至到])\s*[0-9]+)*)\s*节/g;
        var fragments = [];
        var matchedCount = 0;
        var m;
        while ((m = pattern.exec(norm)) !== null) {
            matchedCount++;
            var day = WEEKDAY_MAP[m[1]];
            var segs = expandSections(m[2]);
            if (!day || !segs) {
                return { status: 'invalid', raw: raw };
            }
            for (var i = 0; i < segs.length; i++) {
                fragments.push({
                    day: day,
                    startSection: segs[i].start,
                    endSection: segs[i].end
                });
            }
        }
        if (!fragments.length || matchedCount !== weekdayHits.length) {
            return { status: 'invalid', raw: raw };
        }
        return { status: 'ok', fragments: fragments };
    }

    function detectCampus(location) {
        var loc = text(location);
        if (!loc) return 'unknown';
        var hasChengbei = loc.indexOf('城北校区') >= 0;
        var hasChengxi = loc.indexOf('城西校区') >= 0;
        if (hasChengbei && hasChengxi) return 'ambiguous';
        if (hasChengbei) return 'chengbei';
        if (hasChengxi) return 'chengxi';
        return 'unknown';
    }

    // ---------- 收集 xqEntity 学期信息 ----------
    var semFields = { ksrq: '', jsrq: '', xqmc: '' };
    var xqConflict = false;
    for (var xi = 0; xi < rawItems.length; xi++) {
        var it = rawItems[xi];
        var xq = (it && it.xqEntity && typeof it.xqEntity === 'object' && !Array.isArray(it.xqEntity)) ? it.xqEntity : null;
        if (!xq) continue;
        var fieldNames = ['ksrq', 'jsrq', 'xqmc'];
        for (var fi = 0; fi < fieldNames.length; fi++) {
            var fn = fieldNames[fi];
            var fv = text(xq[fn]);
            if (!fv) continue;
            var cmpVal = (fn === 'ksrq' || fn === 'jsrq') ? (parseValidIso(fv) || fv) : fv;
            if (!semFields[fn]) {
                semFields[fn] = fv;
            } else {
                var firstCmp = (fn === 'ksrq' || fn === 'jsrq') ? (parseValidIso(semFields[fn]) || semFields[fn]) : semFields[fn];
                if (cmpVal !== firstCmp) {
                    xqConflict = true;
                }
            }
        }
    }

    // ---------- 遍历解析课程 ----------
    var badRecordCount = 0;
    var missingNameCount = 0;
    var missingJssCount = 0;
    var missingJssSamples = [];
    var pendingCount = 0;
    var pendingSamples = [];
    var badModeCount = 0;
    var badModeSamples = [];
    var badWeekCount = 0;
    var badWeekSamples = [];
    var allOver30Count = 0;
    var allOver30Samples = [];
    var badSjmsCount = 0;
    var badSjmsSamples = [];
    var droppedWeeks = 0;

    var missingTeacherCourses = {};
    var missingTeacherSamples = [];
    var missingLocationCourses = {};
    var missingLocationSamples = [];

    var chengbeiAfter4Count = 0;
    var chengbeiAfter4Samples = [];
    var chengxiAfter4Count = 0;
    var chengxiAfter4Samples = [];
    var unknownAfter4Count = 0;
    var unknownAfter4Samples = [];
    var ambiguousCount = 0;
    var ambiguousSamples = [];

    var seenCourseOrder = [];
    var seenCourseDict = {};
    var validCountByCourse = {};
    var skippedCountByCourse = {};

    var entries = [];

    function touchCourse(cname) {
        if (!has(seenCourseDict, 'n' + cname)) {
            seenCourseDict['n' + cname] = true;
            seenCourseOrder.push(cname);
            validCountByCourse['n' + cname] = 0;
            skippedCountByCourse['n' + cname] = 0;
        }
    }

    for (var ri = 0; ri < rawItems.length; ri++) {
        var record = rawItems[ri];
        if (!record || typeof record !== 'object' || Array.isArray(record)) {
            badRecordCount++;
            continue;
        }
        var cname = realOrNull(record.kcmc) || realOrNull(record.kcMc);
        if (!cname) {
            missingNameCount++;
            continue;
        }
        touchCourse(cname);

        var jss = Array.isArray(record.jss) ? record.jss : [];
        if (!jss.length) {
            missingJssCount++;
            addUniqueSample(missingJssSamples, cname);
            skippedCountByCourse['n' + cname]++;
            continue;
        }

        for (var ji = 0; ji < jss.length; ji++) {
            var sched = jss[ji];
            if (!sched || typeof sched !== 'object' || Array.isArray(sched)) {
                badRecordCount++;
                skippedCountByCourse['n' + cname]++;
                continue;
            }

            var weekRes = parseWeeksOfSchedule(sched);
            if (weekRes.status === 'pending') {
                pendingCount++;
                addUniqueSample(pendingSamples, cname);
                skippedCountByCourse['n' + cname]++;
                continue;
            }
            if (weekRes.status === 'allOver30') {
                allOver30Count++;
                addUniqueSample(allOver30Samples, cname);
                skippedCountByCourse['n' + cname]++;
                continue;
            }
            if (weekRes.status === 'badMode') {
                badModeCount++;
                addUniqueSample(badModeSamples, weekRes.raw || cname);
                skippedCountByCourse['n' + cname]++;
                continue;
            }
            if (weekRes.status === 'invalid') {
                badWeekCount++;
                addUniqueSample(badWeekSamples, weekRes.raw || cname);
                skippedCountByCourse['n' + cname]++;
                continue;
            }

            var sjmsRes = parseSjmsFragments(sched.sjms);
            if (sjmsRes.status === 'pending') {
                pendingCount++;
                addUniqueSample(pendingSamples, cname);
                skippedCountByCourse['n' + cname]++;
                continue;
            }
            if (sjmsRes.status === 'invalid') {
                badSjmsCount++;
                addUniqueSample(badSjmsSamples, sjmsRes.raw || cname);
                skippedCountByCourse['n' + cname]++;
                continue;
            }

            droppedWeeks += weekRes.dropped;

            var teacher = realOrNull(sched.js_Xm);
            var location = realOrNull(sched.jsmc);
            if (!teacher) {
                missingTeacherCourses['n' + cname] = true;
                addUniqueSample(missingTeacherSamples, cname);
            }
            if (!location) {
                missingLocationCourses['n' + cname] = true;
                addUniqueSample(missingLocationSamples, cname);
            }

            var campus = detectCampus(location);
            if (campus === 'ambiguous') {
                ambiguousCount++;
                addUniqueSample(ambiguousSamples, cname);
            }

            for (var fi2 = 0; fi2 < sjmsRes.fragments.length; fi2++) {
                var frag = sjmsRes.fragments[fi2];
                if (frag.endSection >= 5) {
                    if (campus === 'chengbei') {
                        chengbeiAfter4Count++;
                        addUniqueSample(chengbeiAfter4Samples, cname);
                    } else if (campus === 'chengxi') {
                        chengxiAfter4Count++;
                        addUniqueSample(chengxiAfter4Samples, cname);
                    } else if (campus === 'unknown') {
                        unknownAfter4Count++;
                        addUniqueSample(unknownAfter4Samples, cname);
                    }
                }
                entries.push({
                    name: cname,
                    teacher: teacher,
                    location: location,
                    day: frag.day,
                    start: frag.startSection,
                    end: frag.endSection,
                    weeks: weekRes.weeks
                });
            }
            validCountByCourse['n' + cname]++;
        }
    }

    var droppedCourses = [];
    for (var sci = 0; sci < seenCourseOrder.length; sci++) {
        var kn = seenCourseOrder[sci];
        if (validCountByCourse['n' + kn] === 0 && skippedCountByCourse['n' + kn] > 0) {
            droppedCourses.push({ name: kn, skipped: skippedCountByCourse['n' + kn] });
        }
    }

    // ---------- 同 (name, teacher, location, day) 按周合并，不同教师不合并 ----------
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
        throw new Error('当前学期没有查询到可导入的课程，请确认已选中学期后再试');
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
    var maxPeriod = 0;

    for (var sIdx = 0; sIdx < slots.length; sIdx++) {
        var slotItem = slots[sIdx];
        var ckey = 'c' + JSON.stringify([slotItem.name, slotItem.teacher || '']);
        var courseOut = courseByKey[ckey];
        if (!courseOut) {
            courseOut = { name: slotItem.name, teacher: slotItem.teacher, note: null, blocks: [] };
            courseByKey[ckey] = courseOut;
            courses.push(courseOut);
        }
        if (slotItem.end > maxPeriod) maxPeriod = slotItem.end;
        var runs = runsOf(slotItem.weeks);
        for (var runIdx = 0; runIdx < runs.length; runIdx++) {
            if (runs[runIdx].end > maxWeek) maxWeek = runs[runIdx].end;
            courseOut.blocks.push({
                dayOfWeek: slotItem.day,
                startPeriod: slotItem.start,
                endPeriod: slotItem.end,
                startWeek: runs[runIdx].start,
                endWeek: runs[runIdx].end,
                weekType: runs[runIdx].weekType,
                location: slotItem.location
            });
        }
    }

    for (var bi = 0; bi < courses.length; bi++) {
        courses[bi].blocks.sort(function (a, b) {
            return (a.dayOfWeek - b.dayOfWeek) || (a.startPeriod - b.startPeriod) ||
                (a.endPeriod - b.endPeriod) || (a.startWeek - b.startWeek) ||
                (a.endWeek - b.endWeek) || cmpText(a.weekType, b.weekType) ||
                cmpText(a.location || '', b.location || '');
        });
    }

    // ---------- 学期名、开学日与总周数 ----------
    var todayIso = parseValidIso(data.now) || localTodayIso();
    var explicitTerm = realOrNull(semFields.xqmc) || realOrNull(selectedSem.xqmc);
    var termInferred = false;
    var termName = '';
    if (explicitTerm) {
        termName = explicitTerm.length > 40 ? explicitTerm.substring(0, 40) : explicitTerm;
    } else {
        termInferred = true;
        var curY = parseInt(todayIso.substring(0, 4), 10);
        var curM = parseInt(todayIso.substring(5, 7), 10);
        if (curM >= 8) {
            termName = curY + '年秋季学期';
        } else if (curM === 1) {
            termName = (curY - 1) + '年秋季学期';
        } else if (curM >= 6) {
            termName = curY + '年夏季学期';
        } else {
            termName = curY + '年春季学期';
        }
    }

    var termMatch = /^(\d{4})年(春|夏|秋)季学期$/.exec(termName);
    var termYear = termMatch ? parseInt(termMatch[1], 10) : null;
    var termSeason = termMatch ? termMatch[2] : null;

    var rawKsrq = semFields.ksrq;
    var validKsrq = parseValidIso(rawKsrq);
    var ksrqReasonable = false;
    if (validKsrq) {
        var kYear = parseInt(validKsrq.substring(0, 4), 10);
        if (termYear === null || Math.abs(kYear - termYear) <= 1) {
            ksrqReasonable = true;
        }
    }

    var firstDay = '';
    var ksrqState = 'exact'; // exact | aligned | invalid | missing
    if (validKsrq && ksrqReasonable) {
        firstDay = mondayOf(validKsrq);
        if (firstDay !== validKsrq) ksrqState = 'aligned';
    } else if (termYear !== null) {
        var anchor = termSeason === '秋' ? (termYear + '-09-01') :
            (termSeason === '夏' ? (termYear + '-07-01') : (termYear + '-02-20'));
        firstDay = mondayOf(anchor);
        ksrqState = rawKsrq ? 'invalid' : 'missing';
    } else {
        firstDay = mondayOf(todayIso);
        ksrqState = rawKsrq ? 'invalid' : 'missing';
    }

    var rawJsrq = semFields.jsrq;
    var validJsrq = parseValidIso(rawJsrq);
    var hasDateRange = false;
    var dateRangeClamped = false;
    var jsrqInvalid = false;
    var jsrqBeforeKsrq = false;
    var baseWeeks = DEFAULT_WEEKS;

    if (validKsrq && ksrqReasonable && validJsrq) {
        var startMs = Date.parse(validKsrq + 'T00:00:00Z');
        var endMs = Date.parse(validJsrq + 'T00:00:00Z');
        if (endMs >= startMs) {
            hasDateRange = true;
            var rawDateWeeks = Math.ceil((endMs - startMs + 86400000) / 604800000);
            if (rawDateWeeks > MAX_WEEK) {
                dateRangeClamped = true;
                baseWeeks = MAX_WEEK;
            } else {
                baseWeeks = rawDateWeeks;
            }
        } else {
            jsrqBeforeKsrq = true;
        }
    } else if (rawJsrq && !validJsrq) {
        jsrqInvalid = true;
    }

    var totalWeeks = baseWeeks;
    var raisedBySchedule = false;
    if (maxWeek > totalWeeks) {
        raisedBySchedule = true;
        totalWeeks = maxWeek;
    }

    // ---------- 双校区节次时间表 + H3 顺推 ----------
    var useChengxi = chengxiAfter4Count > chengbeiAfter4Count;
    var baseTable = useChengxi ? CHENGXI_PERIOD_TIMES : CHENGBEI_PERIOD_TIMES;
    var periodTimes = [];
    for (var b0 = 0; b0 < baseTable.length; b0++) {
        periodTimes.push({
            periodIndex: baseTable[b0].periodIndex,
            start: baseTable[b0].start,
            end: baseTable[b0].end
        });
    }

    var chengxiHas10 = false;
    var extendedPeriods = [];
    var uncoveredFrom = 0;
    if (maxPeriod > periodTimes.length) {
        for (var pIdx = periodTimes.length + 1; pIdx <= maxPeriod; pIdx++) {
            var prevEnd = minutesOf(periodTimes[periodTimes.length - 1].end);
            var builtin = pIdx <= BUILTIN_12.length ? BUILTIN_12[pIdx - 1] : null;
            var nextStart;
            var nextEnd;
            if (builtin && minutesOf(builtin[0]) >= prevEnd) {
                nextStart = minutesOf(builtin[0]);
                nextEnd = minutesOf(builtin[1]);
            } else {
                nextStart = prevEnd + EXTEND_BREAK_MINUTES;
                nextEnd = nextStart + EXTEND_CLASS_MINUTES;
            }
            if (nextEnd > DAY_END_MINUTES) {
                uncoveredFrom = pIdx;
                break;
            }
            periodTimes.push({
                periodIndex: pIdx,
                start: hhmmOf(nextStart),
                end: hhmmOf(nextEnd)
            });
            if (useChengxi && pIdx === 10) {
                chengxiHas10 = true;
            } else {
                extendedPeriods.push(pIdx);
            }
        }
    }

    // ---------- 统一整理提醒 ----------
    var shownTermName = shortName(termName);
    if (termInferred) {
        warn('没能读到学期名称，已按当前日期记为「' + shownTermName + '」，请在「学期管理」里核对');
    }
    if (xqConflict) {
        warn('多条课程记录里的学期信息不完全一致，已按第一条记录导入，请在「学期管理」里核对');
    }

    if (ksrqState === 'aligned') {
        warn('教务系统给出的开学日期是 ' + validKsrq + '，第 1 周已回退到同一周的周一 ' + firstDay + '，请在「学期管理」里核对');
    } else if (ksrqState === 'invalid') {
        warn('教务系统给出的开学日期异常（' + shortName(rawKsrq) + '），第 1 周已推算为 ' + firstDay + '，请在「学期管理」里核对');
    } else if (ksrqState === 'missing') {
        warn('教务系统没有给出开学日期，第 1 周已按学期推算为 ' + firstDay + '，请在「学期管理」里核对');
    }

    if (dateRangeClamped) {
        warn('教务系统给出的学期起止日期跨度超过 ' + MAX_WEEK + ' 周，已按上限 ' + MAX_WEEK + ' 周导入，请在「学期管理」里核对');
    } else if (jsrqBeforeKsrq) {
        warn('教务系统给出的学期结束日期早于开始日期，已按默认 ' + DEFAULT_WEEKS + ' 周导入，请在「学期管理」里核对');
    } else if (jsrqInvalid) {
        warn('教务系统给出的学期结束日期异常（' + shortName(rawJsrq) + '），已按默认 ' + DEFAULT_WEEKS + ' 周导入，请在「学期管理」里核对');
    } else if (!hasDateRange) {
        warn('教务系统没有给出完整的学期起止日期，已按默认 ' + DEFAULT_WEEKS + ' 周导入，请在「学期管理」里核对');
    }
    if (raisedBySchedule) {
        warn('课表里有第 ' + maxWeek + ' 周的课，超过 ' + baseWeeks + ' 周，学期总周数已按 ' + totalWeeks + ' 周导入，请在「学期管理」里核对');
    }

    if (useChengxi && chengbeiAfter4Count > 0) {
        warn('第 5 节及以后同时存在城西校区与城北校区课程，已按多数选用城西校区节次时间；另有 ' + chengbeiAfter4Count + ' 条城北校区安排（如 ' + sampleText(chengbeiAfter4Samples) + '）上课时间不同，请在「编辑课程」或「学期管理」里核对');
    } else if (!useChengxi && chengxiAfter4Count > 0) {
        warn('第 5 节及以后同时存在城北校区与城西校区课程，已按多数选用城北校区节次时间；另有 ' + chengxiAfter4Count + ' 条城西校区安排（如 ' + sampleText(chengxiAfter4Samples) + '）上课时间不同，请在「编辑课程」或「学期管理」里核对');
    } else if (useChengxi) {
        warn('本学期第 5 节及以后主要在城西校区上课，已按城西校区第 1~9 节时间导入，请在「学期管理」里核对');
    }

    if (unknownAfter4Count > 0) {
        warn('有 ' + unknownAfter4Count + ' 条第 5 节及以后的上课安排未标明校区（如 ' + sampleText(unknownAfter4Samples) + '），已按' + (useChengxi ? '城西' : '城北') + '校区节次时间导入，请在「编辑课程」或「学期管理」里核对');
    }
    if (ambiguousCount > 0) {
        warn('有 ' + ambiguousCount + ' 条上课安排的地点同时写有城北校区与城西校区（如 ' + sampleText(ambiguousSamples) + '），已按' + (useChengxi ? '城西' : '城北') + '校区节次时间导入，请在「编辑课程」里核对');
    }

    if (chengxiHas10) {
        warn('第 10 节时间未经学校确认，已按顺推补上，请在学期管理核对');
    }
    if (extendedPeriods.length) {
        warn('课表用到了' + sectionsText(extendedPeriods) + '，学校节次时间没有覆盖到，已按课间 ' + EXTEND_BREAK_MINUTES + ' 分钟、每节 ' + EXTEND_CLASS_MINUTES + ' 分钟补上时间，请在「学期管理」里核对');
    }
    if (uncoveredFrom) {
        warn('课表用到了第 ' + uncoveredFrom + ' 节及以后，顺推时间会越过当天 23:59，这些节次没有补上时间（课程已导入），请在「学期管理」里补上');
    }

    if (badRecordCount > 0) {
        warn('有 ' + badRecordCount + ' 条课程记录格式异常，已跳过，请对照教务核对');
    }
    if (missingNameCount > 0) {
        warn('有 ' + missingNameCount + ' 条课程缺少课程名称，已跳过：如发现少课请反馈');
    }
    if (missingJssCount > 0) {
        warn('有 ' + missingJssCount + ' 门课程缺少具体上课时间安排（例如 ' + sampleText(missingJssSamples) + '），已跳过，请对照教务核对');
    }
    if (pendingCount > 0) {
        warn('有 ' + pendingCount + ' 条上课安排的节次或周次为待定（例如 ' + sampleText(pendingSamples) + '），已跳过，可在教务确定后到「编辑课程」里补上');
    }
    if (badModeCount > 0) {
        warn('有 ' + badModeCount + ' 条上课安排的周次模式无法识别（例如 ' + sampleText(badModeSamples) + '），已跳过，请对照教务核对');
    }
    if (badWeekCount > 0) {
        warn('有 ' + badWeekCount + ' 条上课安排的周次无效或起止写反（例如 ' + sampleText(badWeekSamples) + '），已跳过，请对照教务核对');
    }
    if (allOver30Count > 0) {
        warn('有 ' + allOver30Count + ' 条上课安排的周次全部超过第 ' + MAX_WEEK + ' 周（例如 ' + sampleText(allOver30Samples) + '），已跳过，请对照教务核对');
    }
    if (badSjmsCount > 0) {
        warn('有 ' + badSjmsCount + ' 条上课安排的星期或节次无法识别（例如 ' + sampleText(badSjmsSamples) + '），已跳过，请对照教务核对');
    }
    if (droppedWeeks > 0) {
        warn('有 ' + droppedWeeks + ' 个周次超过第 ' + MAX_WEEK + ' 周，超出的部分没有导入，请在「编辑课程」里核对');
    }

    for (var dci = 0; dci < droppedCourses.length; dci++) {
        warn('课程「' + shortName(droppedCourses[dci].name) + '」没有可导入的上课安排（共 ' + droppedCourses[dci].skipped + ' 条未识别或待定），已跳过，请对照教务核对');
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
