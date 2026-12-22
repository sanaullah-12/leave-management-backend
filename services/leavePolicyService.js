const { today, localDateString } = require("../utils/timezone");

/**
 * leavePolicyService
 * ------------------
 * How far ahead a leave request must be made.
 *
 * Sick and emergency leave cannot be planned, so they may start today. Every
 * other type is planned time away and needs NOTICE_DAYS of warning: with 2, a request made
 * on Monday may start on Wednesday at the earliest. Days are judged in the
 * office timezone, so the answer does not depend on where the server runs.
 *
 * The frontend mirrors these rules in components/apply/applyParts.ts. Keep
 * the two in step.
 */

const NOTICE_DAYS = 2;
const SAME_DAY_TYPES = new Set(["sick", "emergency"]);

const addDays = (ymd, n) => {
  const [y, m, d] = ymd.split("-").map(Number);
  const cursor = new Date(Date.UTC(y, m - 1, d + n));
  const pad = (v) => String(v).padStart(2, "0");
  return `${cursor.getUTCFullYear()}-${pad(cursor.getUTCMonth() + 1)}-${pad(
    cursor.getUTCDate()
  )}`;
};

const display = (ymd) =>
  new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });

/** The earliest start date, as YYYY-MM-DD, a request of this type may carry. */
function earliestStartDate(leaveType) {
  const now = today();
  return SAME_DAY_TYPES.has(leaveType) ? now : addDays(now, NOTICE_DAYS);
}

/**
 * Judge a request's start date. The API sends YYYY-MM-DD, which is used as
 * given; anything else is read as an instant and placed in the office day.
 *
 * @returns {{ ok: true } | { ok: false, message: string }}
 */
function validateStartDate(leaveType, rawStart) {
  const startDay =
    typeof rawStart === "string" && /^\d{4}-\d{2}-\d{2}/.test(rawStart)
      ? rawStart.slice(0, 10)
      : localDateString(new Date(rawStart));
  const earliest = earliestStartDate(leaveType);
  if (startDay >= earliest) return { ok: true };

  if (SAME_DAY_TYPES.has(leaveType)) {
    return { ok: false, message: "Start date cannot be in the past" };
  }
  const label = `${leaveType.charAt(0).toUpperCase()}${leaveType.slice(1)}`;
  return {
    ok: false,
    message: `${label} leave must be requested at least ${NOTICE_DAYS} days ahead, so the earliest start date is ${display(
      earliest
    )}. Only sick and emergency leave can start today.`,
  };
}

module.exports = { NOTICE_DAYS, earliestStartDate, validateStartDate };
