import assert from "node:assert/strict";
import test from "node:test";

import {
  buildTimeLabel,
  buildBookingWindow,
  eligibleCourtsForSlot,
  isSlotStart,
  parseCliDate,
  parseCliTime,
  releasePlanForSelection,
  releaseDateForLastVisibleDay,
  timeToMinutes,
  validTimeOptionsForDate,
} from "../book.js";

test("parseCliDate accepts strict YYYY-MM-DD", () => {
  assert.deepEqual(parseCliDate("2026-05-09"), { year: 2026, month: 5, day: 9 });
  assert.throws(() => parseCliDate("05/09/2026"), /YYYY-MM-DD/);
  assert.throws(() => parseCliDate("2026-02-30"), /Invalid date/);
});

test("parseCliTime accepts strict 24-hour HH:MM", () => {
  assert.equal(parseCliTime("15:00"), 900);
  assert.equal(parseCliTime("08:00"), 480);
  assert.throws(() => parseCliTime("3:00"), /HH:MM/);
  assert.throws(() => parseCliTime("24:00"), /Invalid time/);
});

test("slot starts are whole-hour 50-minute reservations", () => {
  assert.equal(isSlotStart(timeToMinutes("08:00")), true);
  assert.equal(isSlotStart(timeToMinutes("19:00")), true);
  assert.equal(isSlotStart(timeToMinutes("08:50")), false);
  assert.equal(isSlotStart(timeToMinutes("19:50")), false);
});

test("eligible courts follow weekday and weekend rules", () => {
  assert.deepEqual(eligibleCourtsForSlot("2026-05-09", "10:00"), [2, 3, 4, 5, 6]);
  assert.deepEqual(eligibleCourtsForSlot("2026-05-11", "08:00"), [2, 3, 4, 6]);
  assert.deepEqual(eligibleCourtsForSlot("2026-05-11", "13:00"), [2, 3, 4, 5, 6]);
  assert.deepEqual(eligibleCourtsForSlot("2026-05-11", "16:00"), [2, 3, 4]);
});

test("time labels match booking cards", () => {
  assert.equal(buildTimeLabel("15:00"), "3:00 - 3:50 PM");
  assert.equal(buildTimeLabel("08:00"), "8:00 - 8:50 AM");
  assert.equal(buildTimeLabel("19:00"), "7:00 - 7:50 PM");
});

test("last visible day releases from current day at requested time", () => {
  const release = releaseDateForLastVisibleDay("2026-05-12", "15:00", {
    year: 2026,
    month: 5,
    day: 9,
  });

  assert.equal(release.getUTCFullYear(), 2026);
  assert.equal(release.getUTCMonth(), 4);
  assert.equal(release.getUTCDate(), 9);
  assert.equal(release.getUTCHours(), 22);
  assert.equal(release.getUTCMinutes(), 0);
});

test("release plan waits before opening browser for unreleased last-window slots", () => {
  const plan = releasePlanForSelection(
    "2026-05-12",
    "18:00",
    { year: 2026, month: 5, day: 9 },
    new Date("2026-05-09T17:30:00-07:00"),
  );

  assert.equal(plan.isLastWindowDay, true);
  assert.equal(plan.shouldWaitForRelease, true);
  assert.equal(plan.releaseDate.toISOString(), "2026-05-10T01:00:00.000Z");

  const earlierDatePlan = releasePlanForSelection(
    "2026-05-11",
    "18:00",
    { year: 2026, month: 5, day: 9 },
    new Date("2026-05-09T17:30:00-07:00"),
  );

  assert.equal(earlierDatePlan.isLastWindowDay, false);
  assert.equal(earlierDatePlan.shouldWaitForRelease, false);
});

test("interactive booking window shows today plus three days", () => {
  assert.deepEqual(buildBookingWindow({ year: 2026, month: 5, day: 9 }), [
    "2026-05-09",
    "2026-05-10",
    "2026-05-11",
    "2026-05-12",
  ]);
});

test("interactive time options only include valid booking starts", () => {
  assert.deepEqual(validTimeOptionsForDate("2026-05-09"), [
    "10:00",
    "11:00",
    "12:00",
    "13:00",
    "14:00",
    "15:00",
    "16:00",
    "17:00",
    "18:00",
    "19:00",
  ]);
  assert.deepEqual(validTimeOptionsForDate("2026-05-11"), [
    "08:00",
    "09:00",
    "10:00",
    "11:00",
    "12:00",
    "13:00",
    "14:00",
    "15:00",
    "16:00",
    "17:00",
    "18:00",
    "19:00",
  ]);
});
