/**
 * Public holidays, for judging which days are working days.
 *
 * A public holiday is treated like a weekend: nobody is late, absent or
 * charged automatic leave on it. This is the server's copy of
 * frontend/src/data/holidays.ts (Pakistan); keep the two lists in step, and
 * add each year's lunar holidays to both once they are announced.
 */

/** Fixed-date holidays, the same date every year. */
const RECURRING = [
  { month: 1, day: 1, name: "New Year's Day" },
  { month: 2, day: 5, name: "Kashmir Solidarity Day" },
  { month: 3, day: 23, name: "Pakistan Day" },
  { month: 5, day: 1, name: "Labour Day" },
  { month: 8, day: 14, name: "Independence Day" },
  { month: 11, day: 9, name: "Iqbal Day" },
  { month: 12, day: 25, name: "Quaid-e-Azam Day / Christmas" },
];

/** Lunar holidays, by exact date. */
const SPECIFIC = {
  "2026-03-21": { name: "Eid-ul-Fitr", type: "public" },
  "2026-03-22": { name: "Eid-ul-Fitr", type: "public" },
  "2026-05-27": { name: "Eid-ul-Adha", type: "public" },
  "2026-05-28": { name: "Eid-ul-Adha", type: "public" },
  "2026-05-29": { name: "Eid-ul-Adha", type: "public" },
  "2026-06-24": { name: "Ashura (9th Muharram)", type: "public" },
  "2026-06-25": { name: "Ashura (10th Muharram)", type: "public" },
  "2026-08-25": { name: "Eid Milad-un-Nabi", type: "public" },
  // Company day off.
  "2026-11-27": { name: "Office holiday", type: "public" },
  "2027-03-10": { name: "Eid-ul-Fitr", type: "public" },
  "2027-03-11": { name: "Eid-ul-Fitr", type: "public" },
  "2027-03-12": { name: "Eid-ul-Fitr", type: "public" },
  "2027-05-16": { name: "Eid-ul-Adha", type: "public" },
  "2027-05-17": { name: "Eid-ul-Adha", type: "public" },
  "2027-05-18": { name: "Eid-ul-Adha", type: "public" },
  "2027-06-13": { name: "Ashura (9th Muharram)", type: "public" },
  "2027-06-14": { name: "Ashura (10th Muharram)", type: "public" },
  "2027-08-15": { name: "Eid Milad-un-Nabi", type: "public" },
};

/**
 * The holiday on a YYYY-MM-DD day, or null.
 * @returns {{ name: string, type: "public" | "observance" } | null}
 */
function getHoliday(isoDate) {
  if (SPECIFIC[isoDate]) return SPECIFIC[isoDate];
  const [, m, d] = String(isoDate).split("-").map(Number);
  const hit = RECURRING.find((h) => h.month === m && h.day === d);
  return hit ? { name: hit.name, type: hit.type || "public" } : null;
}

/** True on an official day off. */
function isPublicHoliday(isoDate) {
  return getHoliday(isoDate)?.type === "public";
}

module.exports = { getHoliday, isPublicHoliday };
