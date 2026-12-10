import type { ScheduleTime } from "../../../shared/scheduled-tasks";

const DAY = 86_400_000;
const minute = 60_000;

export function calendar(schedule: ScheduleTime) {
  if (schedule.repeat === "interval") {
    const minutes = schedule.intervalMinutes;
    const anchor = schedule.intervalAnchor;
    if (!Number.isInteger(minutes) || minutes! < 1 || minutes! > 10_080 || !Number.isSafeInteger(anchor))
      throw new Error("间隔计划需要 1–10080 分钟和有效起点。");
    const start = anchor!;
    const step = minutes! * minute;
    return {
      next: (after: number) => start + Math.max(1, Math.floor((after - start) / step) + 1) * step,
      latest: (at: number) => at < start + step ? null : start + Math.floor((at - start) / step) * step,
    };
  }

  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone: schedule.timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
  const [hours, minutes] = schedule.time.split(":").map(Number);
  const time = (hours * 60 + minutes) * minute;
  const wallTime = (ms: number) => {
    const fields = Object.fromEntries(formatter.formatToParts(ms).map(part => [part.type, Number(part.value)]));
    return Date.UTC(fields.year, fields.month - 1, fields.day, fields.hour, fields.minute);
  };
  function instant(wall: number): number | undefined {
    // Offsets on both sides of a DST change give both candidates when the clock goes back.
    const offsets = new Set([wall - DAY, wall + DAY].map(ms => wallTime(ms) - ms));
    return [...offsets].map(offset => wall - offset).filter(ms => wallTime(ms) === wall).sort((a, b) => a - b)[0];
  }
  function oneOff() {
    const date = schedule.date;
    if (!date) throw new Error("请填写提醒或任务的日期。");
    const day = Date.parse(date + "T00:00:00Z");
    if (!Number.isFinite(day) || new Date(day).toISOString().slice(0, 10) !== date) throw new Error("日期无效。");
    const at = instant(day + time);
    if (at === undefined) throw new Error("所选时区没有这个时刻，请更换时间。");
    return at;
  }
  function occurrence(from: number, direction: 1 | -1) {
    const accept = (at: number) => direction === 1 ? at > from : at <= from;
    if (schedule.repeat === "once") {
      const at = oneOff();
      return accept(at) ? at : null;
    }
    let day = Math.floor(wallTime(from) / DAY) * DAY;
    // A weekly slot in a DST gap is skipped until the same weekday next week.
    for (let i = 0; i <= 14; i++, day += direction * DAY) {
      if (schedule.repeat === "weekly" && new Date(day).getUTCDay() !== schedule.weekday) continue;
      const at = instant(day + time);
      if (at !== undefined && accept(at)) return at;
    }
    return null;
  }
  return { next: (after: number) => occurrence(after, 1), latest: (at: number) => occurrence(at, -1) };
}
