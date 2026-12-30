import { describe, expect, it } from "bun:test";
import {
  buildCalendarMonthGrid,
  formatCalendarDayAriaLabel,
  getTasksForCalendarDate,
  isSameCalendarDay,
  toLocalDay,
} from "../../apps/web/lib/calendar";

describe("Calendar helpers", () => {
  it("compares calendar days regardless of time of day", () => {
    const morning = new Date(2026, 11, 30, 8, 15, 0);
    const midnight = toLocalDay(new Date(2026, 11, 30, 22, 45, 0));
    const nextDay = new Date(2026, 11, 31, 0, 5, 0);

    expect(isSameCalendarDay(morning, midnight)).toBe(true);
    expect(isSameCalendarDay(morning, nextDay)).toBe(false);
  });

  it("builds a 42-day grid and matches tasks on single-task and empty days", () => {
    const targetDay = new Date(2026, 11, 30, 14, 0, 0);
    const emptyDay = new Date(2026, 11, 29, 12, 0, 0);
    const tasks = [
      { id: "t1", title: "Single Task", dueDate: targetDay.toISOString() },
      { id: "t2", title: "Unscheduled", dueDate: null },
    ];

    const grid = buildCalendarMonthGrid(new Date(2026, 11, 1), tasks);
    expect(grid).toHaveLength(42);

    const dayWithOneTask = grid.find((cell) =>
      isSameCalendarDay(cell.date, targetDay),
    );
    const dayWithZeroTasks = grid.find((cell) =>
      isSameCalendarDay(cell.date, emptyDay),
    );

    expect(dayWithOneTask?.tasks.map((t) => t.id)).toEqual(["t1"]);
    expect(dayWithZeroTasks?.tasks).toEqual([]);
    expect(getTasksForCalendarDate(tasks, targetDay)).toHaveLength(1);
    expect(formatCalendarDayAriaLabel(targetDay, 1)).toContain("1 task due");
    expect(formatCalendarDayAriaLabel(emptyDay, 0)).toContain("no tasks due");
  });
});
