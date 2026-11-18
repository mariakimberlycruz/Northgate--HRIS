// Shared FAKE sample data for every concept (Acme Demo Corporation, demo seed D165). No real people, no statutory figures.
window.D = {
  company: "Acme Demo Corporation",
  me: { name: "Maria Santos", first: "Maria", initials: "MS", title: "Senior Payroll Officer", dept: "Finance", roles: ["Employee", "Manager", "Payroll Admin"] },
  today: "Wed, 18 Nov 2026",
  clock: { state: "in", since: "07:56", shift: "08:00 – 17:00", worked: "4h 12m", location: "Web punch · server time" },
  week: [
    { d: "Mon", h: 8.0, s: "ok" }, { d: "Tue", h: 9.5, s: "ot" }, { d: "Wed", h: 4.2, s: "live" },
    { d: "Thu", h: 0, s: "future" }, { d: "Fri", h: 0, s: "future" },
  ],
  leave: [
    { type: "Vacation", bal: 8.5, of: 15, unit: "days" },
    { type: "Sick", bal: 6.0, of: 15, unit: "days" },
    { type: "Service incentive", bal: 5.0, of: 5, unit: "days" },
  ],
  payslip: { period: "1 – 15 Nov 2026", net: "28,412.50", gross: "34,000.00", ded: "5,587.50", paid: "15 Nov" },
  approvals: [
    { id: 1, kind: "leave", who: "Juan dela Cruz", ini: "JD", what: "Vacation leave · 3 days", when: "24 – 26 Nov", sla: "18h left", slaPct: 38, note: "Family trip to Bohol" },
    { id: 2, kind: "overtime", who: "Ana Reyes", ini: "AR", what: "Overtime · 2.5 h", when: "17 Nov, 17:00 – 19:30", sla: "6h left", slaPct: 75, note: "Month-end close" },
    { id: 3, kind: "correction", who: "Mark Villanueva", ini: "MV", what: "Punch correction · time-in", when: "16 Nov, 08:04", sla: "Escalated", slaPct: 100, note: "Forgot to punch in" },
    { id: 4, kind: "leave", who: "Liza Tan", ini: "LT", what: "Sick leave · 1 day", when: "19 Nov", sla: "30h left", slaPct: 20, note: "Clinic visit" },
    { id: 5, kind: "payroll", who: "Ramon Cruz", ini: "RC", what: "Approve pay run SM-11B", when: "16 – 30 Nov", sla: "40h left", slaPct: 10, note: "Computed by Ramon Cruz" },
    { id: 6, kind: "overtime", who: "Paolo Garcia", ini: "PG", what: "Overtime · 1 h", when: "18 Nov, 17:00 – 18:00", sla: "22h left", slaPct: 30, note: "Inventory count" },
  ],
  kpi: { headcount: 14, present: 11, onLeave: 2, absent: 1, pending: 6, exceptions: 3, nextPay: "30 Nov", runState: "computed", seats: "14 / 25" },
  netTrend: [{ p: "Sep A", v: 362 }, { p: "Sep B", v: 371 }, { p: "Oct A", v: 368 }, { p: "Oct B", v: 380 }, { p: "Nov A", v: 377 }, { p: "Nov B", v: 384 }],
  headcount12: [10, 10, 11, 11, 11, 12, 12, 12, 13, 13, 14, 14],
  exceptions: [
    { who: "Mark Villanueva", what: "Missing time-in", day: "16 Nov" },
    { who: "Paolo Garcia", what: "Late 22 min", day: "18 Nov" },
    { who: "Ella Ramos", what: "Late 9 min", day: "18 Nov" },
  ],
  events: [
    { t: "10:42", e: "leave.request.submitted", by: "Juan dela Cruz" },
    { t: "10:15", e: "payroll.run.computed", by: "Ramon Cruz" },
    { t: "09:58", e: "attendance.punch.recorded", by: "Liza Tan" },
    { t: "09:30", e: "rules.version.draft", by: "System" },
    { t: "02:00", e: "audit.chain.verified", by: "Scheduler" },
  ],
  run: {
    code: "SM-2026-11B", group: "Semi-monthly · Head office", period: "16 – 30 Nov 2026", pay: "30 Nov 2026",
    state: "computed", stages: ["draft", "computed", "reviewed", "approved", "locked", "paid", "posted"],
    people: 14, gross: "476,250.00", ded: "92,118.40", net: "384,131.60", prev: "377,020.10", delta: "+1.9%",
    preparedBy: "Maria Santos", computedBy: "Ramon Cruz",
    lines: [
      { n: "Ana Reyes", g: "38,500.00", d: "7,402.15", net: "31,097.85", flag: "OT 2.5h" },
      { n: "Ella Ramos", g: "26,000.00", d: "4,310.60", net: "21,689.40", flag: "" },
      { n: "Juan dela Cruz", g: "31,250.00", d: "5,960.25", net: "25,289.75", flag: "Leave 3d" },
      { n: "Liza Tan", g: "29,000.00", d: "5,412.80", net: "23,587.20", flag: "" },
      { n: "Mark Villanueva", g: "27,500.00", d: "5,055.10", net: "22,444.90", flag: "Correction" },
    ],
  },
};
