import assert from "node:assert/strict";
import { test } from "node:test";
import { addDays, describeDeadline, parseDeadline, weekdayOf } from "./dates.ts";

const TODAY = "2026-11-25";

test("相对日期换算成具体日期", () => {
  assert.equal(parseDeadline(TODAY, "今天"), "2026-11-25");
  assert.equal(parseDeadline(TODAY, "明天"), "2026-11-26");
  assert.equal(parseDeadline(TODAY, "后天"), "2026-11-27");
  assert.equal(parseDeadline(TODAY, "大后天"), "2026-11-28");
  assert.equal(parseDeadline(TODAY, "昨天"), "2026-11-24");
  assert.equal(parseDeadline(TODAY, "2026-12-01"), "2026-12-01");
});

test("周几的说法换算成本周或下周的那一天", () => {
  assert.equal(weekdayOf(TODAY), 3, "2026-11-25 是星期三");
  assert.equal(parseDeadline(TODAY, "本周五"), "2026-11-27");
  assert.equal(parseDeadline(TODAY, "周五"), "2026-11-27");
  assert.equal(parseDeadline(TODAY, "下周三"), "2026-12-02");
  assert.equal(parseDeadline(TODAY, "星期日"), "2026-11-29");
});

test("几月几号的说法按今年的日期算", () => {
  assert.equal(parseDeadline(TODAY, "12月3日"), "2026-12-03");
  assert.equal(parseDeadline(TODAY, "1月5号"), "2026-01-05");
});

test("换算不出来时返回 undefined，不瞎猜", () => {
  assert.equal(parseDeadline(TODAY, "月底"), undefined);
  assert.equal(parseDeadline(TODAY, "有空再说"), undefined);
  assert.equal(parseDeadline(TODAY, ""), undefined);
  assert.equal(parseDeadline(TODAY, undefined), undefined);
  assert.equal(parseDeadline(TODAY, "13月40日"), undefined);
});

test("跨月加天数和到期文案", () => {
  assert.equal(addDays("2026-11-30", 1), "2026-12-01");
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(describeDeadline("2026-11-25", TODAY), "今天到期");
  assert.equal(describeDeadline("2026-11-26", TODAY), "明天到期");
  assert.equal(describeDeadline("2026-11-24", TODAY), "已逾期 2026-11-24");
  assert.equal(describeDeadline("2026-12-03", TODAY), "12月3日到期");
});
