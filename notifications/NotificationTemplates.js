/**
 * NotificationTemplates.js
 * ------------------------
 * Every piece of user-facing notification copy, in one registry.
 *
 * One entry per event, one renderer per channel. Copy changes never require
 * touching a route, and a new channel is a new renderer key rather than a new
 * string scattered through business logic.
 *
 * Each renderer receives the normalised event payload and returns the shape
 * that channel needs:
 *   inApp    -> { title, message }
 *   whatsapp -> { body, approvedTemplate? }
 *
 * `approvedTemplate` is only consulted when the provider is configured to send
 * pre-approved templates (required by Meta outside the 24-hour customer
 * service window). Free-form `body` is used otherwise.
 */

const { NOTIFICATION_EVENTS } = require("./NotificationEvents");
const { APP_TIMEZONE } = require("../utils/timezone");
const config = require("./config");

// -- Formatting helpers ----------------------------------------------------

const brand = () => config.branding.productName;

const LEAVE_TYPE_LABELS = {
  annual: "Annual Leave",
  sick: "Sick Leave",
  casual: "Casual Leave",
  maternity: "Maternity Leave",
  paternity: "Paternity Leave",
  emergency: "Emergency Leave",
  unpaid: "Unpaid Leave",
};

const VOICE_CATEGORY_LABELS = {
  workplace_issue: "Workplace Issue",
  complaint: "Complaint",
  suggestion: "Suggestion",
  hr_support: "HR Support Request",
  appreciation: "Appreciation",
  feedback: "Feedback",
};

const leaveTypeLabel = (type) =>
  LEAVE_TYPE_LABELS[type] || (type ? `${type} Leave` : "Leave");

const voiceCategoryLabel = (category) =>
  VOICE_CATEGORY_LABELS[category] || "Employee Voice";

const formatDate = (value) => {
  if (!value) return "";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
};

const formatDays = (days) => {
  const count = Number(days) || 0;
  return `${count} ${count === 1 ? "Day" : "Days"}`;
};

const formatRange = (start, end) => {
  const from = formatDate(start);
  const to = formatDate(end);
  if (!from && !to) return "";
  if (from === to || !to) return from;
  return `${from} to ${to}`;
};

/**
 * A number of minutes as a person would say it: "4 minutes", "1 hour 5
 * minutes". Distinct from formatDuration() in utils/lateHours.js, which writes
 * "1h 5m" for a table cell - a notification is read as a sentence, so the units
 * are spelled out.
 */
const humanDuration = (totalMinutes) => {
  const total = Math.max(0, Math.round(Number(totalMinutes) || 0));
  const hours = Math.floor(total / 60);
  const minutes = total % 60;

  const parts = [];
  if (hours) parts.push(`${hours} ${hours === 1 ? "hour" : "hours"}`);
  if (minutes || !hours) parts.push(`${minutes} ${minutes === 1 ? "minute" : "minutes"}`);
  return parts.join(" ");
};

/**
 * A time of day as the office reads it: "10:07 AM".
 *
 * Pinned to APP_TIMEZONE rather than left to the host process. "Ahmed started
 * at 10:07 AM" is only true in one timezone, and the server's own is UTC on the
 * platform and local on a laptop - the same start would otherwise be announced
 * as two different times depending on which machine sent it.
 */
const officeClock = new Intl.DateTimeFormat("en-US", {
  timeZone: APP_TIMEZONE,
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});

const formatClock = (value) => {
  if (!value) return "";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return officeClock.format(date);
};

/**
 * "18:00" -> "6:00 PM".
 *
 * A planned time is wall-clock text the employee typed, not an instant, so no
 * timezone is involved and none is applied.
 */
const formatClock12 = (hhmm) => {
  const [h, m] = String(hhmm || "")
    .split(":")
    .map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return "";
  const suffix = h >= 12 ? "PM" : "AM";
  const hour = h % 12 === 0 ? 12 : h % 12;
  return `${hour}:${String(m).padStart(2, "0")} ${suffix}`;
};

/** A planned window, or nothing at all when the employee gave none. */
const formatPlanned = (start, end) => {
  if (!start || !end) return "";
  return `${formatClock12(start)} - ${formatClock12(end)}`;
};

const truncate = (text, max = 300) => {
  const value = String(text || "").trim();
  if (value.length <= max) return value;
  return `${value.slice(0, max - 3)}...`;
};

/**
 * Assembles a WhatsApp message body from sections, dropping empty ones so a
 * missing optional field never leaves a dangling label or a blank block.
 */
const compose = (headline, fields = [], footer = "") => {
  const blocks = [headline];

  for (const [label, value] of fields) {
    if (value === undefined || value === null || String(value).trim() === "") {
      continue;
    }
    blocks.push(`${label}:\n${value}`);
  }

  if (footer) blocks.push(footer);
  return blocks.join("\n\n");
};

const REVIEW_IN_APP = "Please review this request inside Nexora.";
const VIEW_IN_APP = "Open Nexora to view the details.";

/** "Jim Rohn" and the words, as one line. Empty when there is no quote. */
const quoteLine = (quote) =>
  quote ? `"${quote.text}" - ${quote.author}` : "";

const lateTitle = (lateStreak) =>
  lateStreak >= 2 ? `Late ${lateStreak} days in a row` : "A gentle reminder";

/** What a late employee reads first: a kind word, or the day's quote. */
const lateOpening = ({ employeeName, quote }) =>
  quoteLine(quote) ||
  `Hi ${String(employeeName || "there").split(" ")[0]}, it happens to everyone. Tomorrow is a fresh start.`;

// -- Template registry -----------------------------------------------------

const TEMPLATES = {
  // -------------------------------------------------------- The product
  /**
   * A release announcement. Deliberately short: the version is the fact, the
   * notes are the interesting part when there are any, and nobody wants a
   * changelog on a lock screen.
   */
  [NOTIFICATION_EVENTS.APP_UPDATE_RELEASED]: {
    inApp: ({ version, notes }) => ({
      title: `${brand()} has been updated`,
      message: notes
        ? `Version ${version} is now live. ${truncate(notes, 240)}`
        : `Version ${version} is now live. Reload Nexora to pick up the latest changes.`,
    }),
    push: ({ version, notes }) => ({
      title: `${brand()} has been updated`,
      body: notes ? truncate(notes, 180) : `Version ${version} is now live.`,
    }),
    whatsapp: ({ version, notes }) => ({
      body: compose(
        `${brand()}

A new version is live`,
        [
          ["Version", version],
          ["What changed", truncate(notes, 300)],
        ],
        VIEW_IN_APP
      ),
    }),
  },

  // ----------------------------------------------------------- Attendance
  /**
   * Two facts, in the order they are asked for: what happened today, and what
   * it adds up to. The running total is what makes the message worth pushing -
   * "you are 4 minutes late" is noise on its own, "and that is now 9 minutes"
   * is something an employee can act on.
   */
  [NOTIFICATION_EVENTS.ATTENDANCE_LATE_ARRIVAL]: {
    inApp: ({ employeeName, lateMinutes, totalLateMinutes, expected, punchIn, lateStreak, quote }) => ({
      title: lateTitle(lateStreak),
      message:
        `${lateOpening({ employeeName, quote })}\n` +
        `You are ${humanDuration(lateMinutes)} late today. ` +
        `Your total accumulated late time is now ${humanDuration(totalLateMinutes)}.` +
        (expected && punchIn ? ` (Expected ${expected}, punched in ${punchIn}.)` : ""),
    }),
    push: ({ employeeName, lateMinutes, totalLateMinutes, lateStreak, quote }) => ({
      title: lateTitle(lateStreak),
      body:
        `${lateOpening({ employeeName, quote })}\n` +
        `You are ${humanDuration(lateMinutes)} late today. ` +
        `Your total accumulated late time is now ${humanDuration(totalLateMinutes)}.`,
    }),
    whatsapp: ({ employeeName, lateMinutes, totalLateMinutes, expected, punchIn, date }) => ({
      body: compose(
        `${brand()}

Late Arrival`,
        [
          ["Employee", employeeName],
          ["Date", formatDate(date)],
          ["Expected", expected],
          ["Punched in", punchIn],
          ["Late today", humanDuration(lateMinutes)],
          ["Accumulated late time", humanDuration(totalLateMinutes)],
        ],
        VIEW_IN_APP
      ),
    }),
  },

  /**
   * Time change requests. In-app only: push falls back to this copy, and the
   * decision is not urgent enough to be worth a WhatsApp template.
   */
  [NOTIFICATION_EVENTS.ATTENDANCE_TIME_CHANGE_REQUESTED]: {
    inApp: ({ employeeName, date, machineTime, requestedTime }) => ({
      title: "Time Change Request",
      message:
        `${employeeName} asked for ${formatDate(date)} to be recorded from ` +
        `${requestedTime} instead of the machine check-in at ${machineTime}.`,
    }),
  },
  [NOTIFICATION_EVENTS.ATTENDANCE_TIME_CHANGE_APPROVED]: {
    inApp: ({ date, requestedTime }) => ({
      title: "Time Change Approved",
      message:
        `Your check-in for ${formatDate(date)} is now recorded as ` +
        `${requestedTime}. Your attendance has been recalculated.`,
    }),
  },
  [NOTIFICATION_EVENTS.ATTENDANCE_TIME_CHANGE_REJECTED]: {
    inApp: ({ date, reviewComments }) => ({
      title: "Time Change Rejected",
      message:
        `Your time change request for ${formatDate(date)} was not approved.` +
        (reviewComments ? ` Reason: ${reviewComments}` : ""),
    }),
  },

  // ---------------------------------------------------------------- Leave
  [NOTIFICATION_EVENTS.LEAVE_REQUESTED]: {
    inApp: ({ employeeName, leaveType, totalDays, startDate, endDate }) => ({
      title: "New Leave Request",
      message: `${employeeName} has submitted a ${leaveType} leave request for ${totalDays} day(s) from ${formatDate(
        startDate
      )} to ${formatDate(endDate)}.`,
    }),
    whatsapp: ({ employeeName, leaveType, totalDays, startDate, endDate, reason }) => ({
      body: compose(
        `📢 ${brand()}\n\nNew Leave Request`,
        [
          ["Employee", employeeName],
          ["Leave Type", leaveTypeLabel(leaveType)],
          ["Duration", formatDays(totalDays)],
          ["Dates", formatRange(startDate, endDate)],
          ["Reason", truncate(reason, 200)],
        ],
        REVIEW_IN_APP
      ),
      approvedTemplate: {
        name: "leave_request_submitted",
        params: [
          employeeName,
          leaveTypeLabel(leaveType),
          formatDays(totalDays),
          formatRange(startDate, endDate),
        ],
      },
    }),
  },

  [NOTIFICATION_EVENTS.LEAVE_APPROVED]: {
    inApp: ({ leaveType, totalDays, startDate, endDate }) => ({
      title: "Leave Request Approved",
      message: `Your ${leaveType} leave request for ${totalDays} day(s) from ${formatDate(
        startDate
      )} to ${formatDate(endDate)} has been approved.`,
    }),
    whatsapp: ({ leaveType, totalDays, startDate, endDate, reviewerName }) => ({
      body: compose(
        `✅ ${brand()}\n\nYour leave request has been approved.`,
        [
          ["Leave Type", leaveTypeLabel(leaveType)],
          ["Duration", formatDays(totalDays)],
          ["Dates", formatRange(startDate, endDate)],
          ["Approved By", reviewerName],
        ],
        "Thank you."
      ),
      approvedTemplate: {
        name: "leave_request_approved",
        params: [
          leaveTypeLabel(leaveType),
          formatDays(totalDays),
          formatRange(startDate, endDate),
        ],
      },
    }),
  },

  [NOTIFICATION_EVENTS.LEAVE_REJECTED]: {
    inApp: ({ leaveType, totalDays, startDate, endDate, reviewComments }) => ({
      title: "Leave Request Rejected",
      message: `Your ${leaveType} leave request for ${totalDays} day(s) from ${formatDate(
        startDate
      )} to ${formatDate(endDate)} has been rejected.${
        reviewComments ? ` Reason: ${reviewComments}` : ""
      }`,
    }),
    whatsapp: ({ leaveType, totalDays, startDate, endDate, reviewComments }) => ({
      body: compose(
        `❌ ${brand()}\n\nYour leave request has been rejected.`,
        [
          ["Leave Type", leaveTypeLabel(leaveType)],
          ["Duration", formatDays(totalDays)],
          ["Dates", formatRange(startDate, endDate)],
          ["Reason", truncate(reviewComments, 200)],
        ],
        "Please contact HR for additional information."
      ),
      approvedTemplate: {
        name: "leave_request_rejected",
        params: [leaveTypeLabel(leaveType), formatRange(startDate, endDate)],
      },
    }),
  },

  [NOTIFICATION_EVENTS.LEAVE_CANCELLED]: {
    inApp: ({ leaveType, startDate, endDate }) => ({
      title: "Leave Request Cancelled",
      message: `Your ${leaveType} leave request from ${formatDate(
        startDate
      )} to ${formatDate(endDate)} has been cancelled.`,
    }),
    whatsapp: ({ leaveType, totalDays, startDate, endDate, reviewComments }) => ({
      body: compose(
        `⚠️ ${brand()}\n\nYour leave request has been cancelled.`,
        [
          ["Leave Type", leaveTypeLabel(leaveType)],
          ["Duration", formatDays(totalDays)],
          ["Dates", formatRange(startDate, endDate)],
          ["Note", truncate(reviewComments, 200)],
        ],
        "Please contact HR for additional information."
      ),
      approvedTemplate: {
        name: "leave_request_cancelled",
        params: [leaveTypeLabel(leaveType), formatRange(startDate, endDate)],
      },
    }),
  },

  // ---------------------------------------------------- Unreported absence
  [NOTIFICATION_EVENTS.LEAVE_AUTO_MARKED]: {
    inApp: ({ leaveType, startDate, cutoffTime, isFallback }) => ({
      title: "Absence recorded as leave",
      message: `No attendance and no work from home or leave request was received for ${formatDate(
        startDate
      )} by ${cutoffTime}, so the day has been recorded as ${leaveTypeLabel(
        leaveType
      ).toLowerCase()}.${
        isFallback
          ? " Your annual balance was exhausted, so it was charged as unpaid."
          : ""
      } If you were working from home, submit a request for that day and ask your administrator to approve it - approving it returns the day.`,
    }),
    whatsapp: ({ leaveType, startDate, cutoffTime }) => ({
      body: compose(
        `\u{26A0} ${brand()}\n\nAn absence has been recorded as leave.`,
        [
          ["Date", formatDate(startDate)],
          ["Recorded As", leaveTypeLabel(leaveType)],
          ["Reason", `No notification received before ${cutoffTime}`],
        ],
        "If you were working from home, submit a request for that day in Nexora."
      ),
      approvedTemplate: {
        name: "leave_auto_marked",
        params: [formatDate(startDate), leaveTypeLabel(leaveType), cutoffTime],
      },
    }),
  },

  [NOTIFICATION_EVENTS.LEAVE_AUTO_REVERSED]: {
    inApp: ({ leaveType, startDate, endDate, totalDays }) => ({
      title: "Leave returned",
      message: `The ${leaveTypeLabel(leaveType).toLowerCase()} recorded for ${formatRange(
        startDate,
        endDate
      )} has been reversed and the ${formatDays(
        totalDays
      ).toLowerCase()} returned to your balance, because your work from home request for those days was approved.`,
    }),
    whatsapp: ({ leaveType, startDate, endDate, totalDays }) => ({
      body: compose(
        `\u{2705} ${brand()}\n\nLeave returned to your balance.`,
        [
          ["Dates", formatRange(startDate, endDate)],
          ["Returned", formatDays(totalDays)],
          ["Recorded As", leaveTypeLabel(leaveType)],
        ],
        "Your work from home request for those days was approved."
      ),
      approvedTemplate: {
        name: "leave_auto_reversed",
        params: [formatRange(startDate, endDate), formatDays(totalDays)],
      },
    }),
  },

  // -------------------------------------------------------- Work From Home
  [NOTIFICATION_EVENTS.WFH_REQUESTED]: {
    inApp: ({ employeeName, totalDays, startDate, endDate, isBackdated }) => ({
      title: isBackdated
        ? "Backdated Work From Home Request"
        : "New Work From Home Request",
      message: `${employeeName} has ${
        isBackdated ? "recorded" : "requested"
      } work from home for ${totalDays} day(s) from ${formatDate(
        startDate
      )} to ${formatDate(endDate)}.${
        isBackdated
          ? " These days have already passed and are currently recorded as absent."
          : ""
      }`,
    }),
    whatsapp: ({
      employeeName,
      totalDays,
      startDate,
      endDate,
      reason,
      isBackdated,
    }) => ({
      body: compose(
        `\u{1F3E0} ${brand()}\n\n${
          isBackdated
            ? "Backdated Work From Home Request"
            : "New Work From Home Request"
        }`,
        [
          ["Employee", employeeName],
          ["Duration", formatDays(totalDays)],
          ["Dates", formatRange(startDate, endDate)],
          ["Reason", truncate(reason, 200)],
        ],
        isBackdated
          ? "These days have already passed. Approving corrects the attendance record."
          : REVIEW_IN_APP
      ),
      approvedTemplate: {
        name: "wfh_request_submitted",
        params: [
          employeeName,
          formatDays(totalDays),
          formatRange(startDate, endDate),
        ],
      },
    }),
  },

  [NOTIFICATION_EVENTS.WFH_APPROVED]: {
    inApp: ({ totalDays, startDate, endDate }) => ({
      title: "Work From Home Approved",
      message: `Your request to work from home for ${totalDays} day(s) from ${formatDate(
        startDate
      )} to ${formatDate(
        endDate
      )} has been approved. These days count as working days and do not use your leave balance.`,
    }),
    whatsapp: ({ totalDays, startDate, endDate, reviewerName }) => ({
      body: compose(
        `\u{2705} ${brand()}\n\nYour work from home request has been approved.`,
        [
          ["Duration", formatDays(totalDays)],
          ["Dates", formatRange(startDate, endDate)],
          ["Approved By", reviewerName],
        ],
        "These days do not use your leave balance."
      ),
      approvedTemplate: {
        name: "wfh_request_approved",
        params: [formatDays(totalDays), formatRange(startDate, endDate)],
      },
    }),
  },

  [NOTIFICATION_EVENTS.WFH_REJECTED]: {
    inApp: ({ totalDays, startDate, endDate, reviewComments }) => ({
      title: "Work From Home Rejected",
      message: `Your request to work from home for ${totalDays} day(s) from ${formatDate(
        startDate
      )} to ${formatDate(endDate)} has been rejected.${
        reviewComments ? ` Reason: ${reviewComments}` : ""
      }`,
    }),
    whatsapp: ({ totalDays, startDate, endDate, reviewComments }) => ({
      body: compose(
        `\u{274C} ${brand()}\n\nYour work from home request has been rejected.`,
        [
          ["Duration", formatDays(totalDays)],
          ["Dates", formatRange(startDate, endDate)],
          ["Reason", truncate(reviewComments, 200)],
        ],
        "Please contact HR for additional information."
      ),
      approvedTemplate: {
        name: "wfh_request_rejected",
        params: [formatRange(startDate, endDate)],
      },
    }),
  },

  // ------------------------------------------ Work From Home: the day itself
  //
  // These four are status, not requests: nobody has to act on them, so each one
  // says what happened, when, and how the day stands. Worked time is on every
  // one of them, so an admin reading only the notification already has the
  // number they would otherwise have opened the monitor for.

  [NOTIFICATION_EVENTS.WFH_SESSION_STARTED]: {
    inApp: ({ employeeName, startedAt, plannedStartTime, plannedEndTime }) => {
      const planned = formatPlanned(plannedStartTime, plannedEndTime);
      return {
        title: "Work From Home Started",
        message: `${employeeName} has started their work from home session at ${formatClock(
          startedAt
        )}.${planned ? ` Planned ${planned}.` : ""}`,
      };
    },
    whatsapp: ({ employeeName, startedAt, plannedStartTime, plannedEndTime }) => ({
      body: compose(
        `\u{1F3E0} ${brand()}\n\nWork from home session started.`,
        [
          ["Employee", employeeName],
          ["Started", formatClock(startedAt)],
          ["Planned", formatPlanned(plannedStartTime, plannedEndTime)],
        ],
        VIEW_IN_APP
      ),
      approvedTemplate: {
        name: "wfh_session_started",
        params: [employeeName, formatClock(startedAt)],
      },
    }),
  },

  [NOTIFICATION_EVENTS.WFH_SESSION_IDLE]: {
    inApp: ({ employeeName, pausedAt, activeMinutes, idleTimeoutMinutes }) => ({
      title: "Work From Home Paused",
      message: `${employeeName}'s work timer paused at ${formatClock(
        pausedAt
      )} after ${idleTimeoutMinutes} minutes without activity. ${humanDuration(
        activeMinutes
      )} counted so far today.`,
    }),
    whatsapp: ({ employeeName, pausedAt, activeMinutes, idleTimeoutMinutes }) => ({
      body: compose(
        `\u{23F8} ${brand()}\n\nWork from home timer paused.`,
        [
          ["Employee", employeeName],
          ["Paused At", formatClock(pausedAt)],
          ["Reason", `No activity for ${idleTimeoutMinutes} minutes`],
          ["Worked So Far", humanDuration(activeMinutes)],
        ],
        "Paused time is not counted as working time."
      ),
      approvedTemplate: {
        name: "wfh_session_idle",
        params: [employeeName, formatClock(pausedAt)],
      },
    }),
  },

  [NOTIFICATION_EVENTS.WFH_SESSION_RESUMED]: {
    inApp: ({ employeeName, resumedAt, activeMinutes }) => ({
      title: "Work From Home Resumed",
      message: `${employeeName} resumed their work from home session at ${formatClock(
        resumedAt
      )}. ${humanDuration(activeMinutes)} counted so far today.`,
    }),
    whatsapp: ({ employeeName, resumedAt, activeMinutes }) => ({
      body: compose(
        `\u{25B6} ${brand()}\n\nWork from home session resumed.`,
        [
          ["Employee", employeeName],
          ["Resumed At", formatClock(resumedAt)],
          ["Worked So Far", humanDuration(activeMinutes)],
        ],
        VIEW_IN_APP
      ),
      approvedTemplate: {
        name: "wfh_session_resumed",
        params: [employeeName, formatClock(resumedAt)],
      },
    }),
  },

  [NOTIFICATION_EVENTS.WFH_SESSION_FINISHED]: {
    inApp: ({
      employeeName,
      startedAt,
      endedAt,
      activeMinutes,
      idleMinutes,
      segmentCount,
      closedBySystem,
    }) => ({
      title: closedBySystem
        ? "Work From Home Day Closed Automatically"
        : "Work From Home Finished",
      message: `${employeeName} worked ${humanDuration(
        activeMinutes
      )} from home (${formatClock(startedAt)} to ${formatClock(
        endedAt
      )}) across ${segmentCount} session${
        segmentCount === 1 ? "" : "s"
      }, with ${humanDuration(idleMinutes)} paused.${
        closedBySystem
          ? " The day was closed automatically because the session was left open."
          : ""
      }`,
    }),
    whatsapp: ({
      employeeName,
      startedAt,
      endedAt,
      activeMinutes,
      idleMinutes,
      segmentCount,
    }) => ({
      body: compose(
        `\u{2705} ${brand()}\n\nWork from home day complete.`,
        [
          ["Employee", employeeName],
          ["Worked", `${formatClock(startedAt)} to ${formatClock(endedAt)}`],
          ["Active Time", humanDuration(activeMinutes)],
          ["Paused Time", humanDuration(idleMinutes)],
          ["Sessions", String(segmentCount)],
        ],
        VIEW_IN_APP
      ),
      approvedTemplate: {
        name: "wfh_session_finished",
        params: [employeeName, humanDuration(activeMinutes)],
      },
    }),
  },

  // -------------------------------------------------------- Employee Voice
  [NOTIFICATION_EVENTS.VOICE_SUBMITTED]: {
    inApp: ({ category, submitterName, voiceTitle }) => ({
      title: `New ${voiceCategoryLabel(category)}`,
      message: `${submitterName} submitted a ${voiceCategoryLabel(
        category
      ).toLowerCase()}: "${voiceTitle}".`,
    }),
    whatsapp: ({ category, submitterName, voiceTitle }) => ({
      body: compose(
        `📢 ${brand()}\n\nNew ${voiceCategoryLabel(category)}`,
        [
          ["Submitted By", submitterName],
          ["Subject", truncate(voiceTitle, 120)],
        ],
        REVIEW_IN_APP
      ),
      approvedTemplate: {
        name: "voice_submitted",
        params: [submitterName, voiceCategoryLabel(category), truncate(voiceTitle, 120)],
      },
    }),
  },

  [NOTIFICATION_EVENTS.VOICE_REPLIED]: {
    inApp: ({ fromAdmin, senderName, voiceTitle }) => ({
      title: fromAdmin ? "HR replied to your submission" : "New reply on a submission",
      message: `${fromAdmin ? "HR" : senderName} replied to "${voiceTitle}".`,
    }),
    whatsapp: ({ fromAdmin, senderName, voiceTitle }) => ({
      body: compose(
        `💬 ${brand()}\n\n${
          fromAdmin ? "HR replied to your submission." : "New reply on a submission."
        }`,
        [
          ["Subject", truncate(voiceTitle, 120)],
          ["From", fromAdmin ? "HR" : senderName],
        ],
        VIEW_IN_APP
      ),
      approvedTemplate: {
        name: "voice_replied",
        params: [truncate(voiceTitle, 120)],
      },
    }),
  },

  [NOTIFICATION_EVENTS.VOICE_STATUS_CHANGED]: {
    inApp: ({ voiceTitle, statusLabel }) => ({
      title: "Submission status updated",
      message: `Your submission "${voiceTitle}" is now ${statusLabel}.`,
    }),
    whatsapp: ({ voiceTitle, statusLabel }) => ({
      body: compose(
        `🔄 ${brand()}\n\nYour submission status has been updated.`,
        [
          ["Subject", truncate(voiceTitle, 120)],
          ["Status", statusLabel],
        ],
        VIEW_IN_APP
      ),
      approvedTemplate: {
        name: "voice_status_changed",
        params: [truncate(voiceTitle, 120), statusLabel],
      },
    }),
  },

  // --------------------------------------------------------- Announcements
  [NOTIFICATION_EVENTS.ANNOUNCEMENT_PUBLISHED]: {
    inApp: ({ announcementTitle, preview, authorName }) => ({
      title: announcementTitle,
      message: preview || `${authorName} posted a new announcement.`,
    }),
    whatsapp: ({ announcementTitle, preview, authorName }) => ({
      body: compose(
        `📣 ${brand()}\n\nNew Announcement`,
        [
          ["Title", truncate(announcementTitle, 120)],
          ["Posted By", authorName],
          ["Details", truncate(preview, 300)],
        ],
        VIEW_IN_APP
      ),
      approvedTemplate: {
        name: "announcement_published",
        params: [truncate(announcementTitle, 120), authorName],
      },
    }),
  },

  // ------------------------------------------------------- Future modules
  // Wired ahead of the emitting code so those modules only have to dispatch.
  [NOTIFICATION_EVENTS.EMPLOYEE_CREATED]: {
    inApp: ({ employeeName, department }) => ({
      title: "New Employee Added",
      message: `${employeeName} has been added to ${department || "the company"}.`,
    }),
    whatsapp: ({ employeeName, department, position }) => ({
      body: compose(
        `👤 ${brand()}\n\nNew Employee Added`,
        [
          ["Employee", employeeName],
          ["Department", department],
          ["Position", position],
        ],
        VIEW_IN_APP
      ),
      approvedTemplate: {
        name: "employee_created",
        params: [employeeName, department || "-"],
      },
    }),
  },

  [NOTIFICATION_EVENTS.DOCUMENT_APPROVAL_REQUESTED]: {
    inApp: ({ documentTitle, requesterName }) => ({
      title: "Document Approval Requested",
      message: `${requesterName} requested approval for "${documentTitle}".`,
    }),
    whatsapp: ({ documentTitle, requesterName, documentType }) => ({
      body: compose(
        `📄 ${brand()}\n\nDocument Approval Request`,
        [
          ["Document", truncate(documentTitle, 120)],
          ["Type", documentType],
          ["Requested By", requesterName],
        ],
        REVIEW_IN_APP
      ),
      approvedTemplate: {
        name: "document_approval_requested",
        params: [truncate(documentTitle, 120), requesterName],
      },
    }),
  },

  [NOTIFICATION_EVENTS.DOCUMENT_APPROVED]: {
    inApp: ({ documentTitle }) => ({
      title: "Document Approved",
      message: `Your document "${documentTitle}" has been approved.`,
    }),
    whatsapp: ({ documentTitle, reviewerName }) => ({
      body: compose(
        `✅ ${brand()}\n\nYour document has been approved.`,
        [
          ["Document", truncate(documentTitle, 120)],
          ["Approved By", reviewerName],
        ],
        VIEW_IN_APP
      ),
      approvedTemplate: {
        name: "document_approved",
        params: [truncate(documentTitle, 120)],
      },
    }),
  },

  [NOTIFICATION_EVENTS.PAYROLL_GENERATED]: {
    inApp: ({ period }) => ({
      title: "Payslip Available",
      message: `Your payslip for ${period} is now available.`,
    }),
    whatsapp: ({ period, netPay, currency }) => ({
      body: compose(
        `💰 ${brand()}\n\nYour payslip is now available.`,
        [
          ["Period", period],
          ["Net Pay", netPay ? `${currency || ""} ${netPay}`.trim() : ""],
        ],
        VIEW_IN_APP
      ),
      approvedTemplate: {
        name: "payroll_generated",
        params: [period],
      },
    }),
  },
};

/**
 * Renders one event for one channel.
 * Returns null when the event has no copy for that channel, which the channel
 * treats as "nothing to send" rather than an error - that is how an event can
 * be in-app only, or WhatsApp only, without any conditional in business code.
 */
const render = (event, channel, payload = {}) => {
  const template = TEMPLATES[event];
  if (!template || typeof template[channel] !== "function") return null;

  try {
    return template[channel](payload);
  } catch (error) {
    // A template must never take down a dispatch. Returning null degrades to
    // "this channel sends nothing" while the logger records the cause.
    require("./NotificationLogger").error("Template render failed", {
      event,
      channel,
      error: error.message,
    });
    return null;
  }
};

const hasTemplate = (event, channel) =>
  Boolean(TEMPLATES[event] && typeof TEMPLATES[event][channel] === "function");

/**
 * Where tapping a push notification should land in the app.
 *
 * Matched longest-prefix-first, so a family of events shares a destination
 * without every one of them needing an entry. An event with no match opens the
 * notification centre, which is never wrong - it is where the notification is
 * anyway.
 */
const PUSH_ROUTES = [
  // A release announcement is about the app as a whole, so it opens the app.
  ["app.", "/"],
  ["attendance.time_change", "/attendance/time-changes"],
  ["attendance.", "/attendance/late-time"],
  ["leave.", "/leaves"],
  ["wfh.", "/work-from-home"],
  ["voice.", "/employee-voice"],
  ["announcement.", "/announcements"],
  ["payroll.", "/payroll/payslips"],
  ["document.", "/document-studio"],
];

const routeFor = (event) => {
  const match = PUSH_ROUTES.find(([prefix]) => String(event).startsWith(prefix));
  return match ? match[1] : "/notifications";
};

/**
 * The push copy for an event, falling back to its in-app copy.
 *
 * The fallback is the point. Push is a way of delivering a notification the
 * product already writes, not a separate message with its own voice, so every
 * event that has in-app copy is pushable the day it is added - Leave Applied,
 * WFH Approved, Payroll Updates and anything else - with no renderer here and
 * no change to the route that raised it. A dedicated `push` renderer is only
 * needed when the OS wording should differ from the in-app wording.
 */
const renderPush = (event, payload = {}) => {
  const direct = render(event, "push", payload);
  if (direct && direct.title && direct.body) {
    return { ...direct, url: direct.url || routeFor(event) };
  }

  const inApp = render(event, "inApp", payload);
  if (!inApp || !inApp.title || !inApp.message) return null;

  return {
    title: inApp.title,
    body: inApp.message,
    url: routeFor(event),
  };
};

module.exports = {
  render,
  renderPush,
  routeFor,
  hasTemplate,
  // Exported for reuse by callers that build their own copy (the compatibility
  // layer in utils/notifications.js) and by tests.
  helpers: {
    humanDuration,
    leaveTypeLabel,
    voiceCategoryLabel,
    formatDate,
    formatDays,
    formatRange,
    truncate,
    compose,
  },
};
