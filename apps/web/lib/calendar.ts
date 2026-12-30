export type CalendarDayCell<T extends { dueDate: string | null }> = {
  date: Date;
  key: string;
  isCurrentMonth: boolean;
  tasks: T[];
};

export function toLocalDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

export function formatCalendarDayKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function isSameCalendarDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

export function getTasksForCalendarDate<T extends { dueDate: string | null }>(
  tasks: T[],
  date: Date,
): T[] {
  return tasks.filter((task) => {
    if (!task.dueDate) return false;
    const taskDate = new Date(task.dueDate);
    if (Number.isNaN(taskDate.getTime())) return false;
    return isSameCalendarDay(taskDate, date);
  });
}

export function buildCalendarMonthGrid<T extends { dueDate: string | null }>(
  monthDate: Date,
  tasks: T[],
): CalendarDayCell<T>[] {
  const year = monthDate.getFullYear();
  const month = monthDate.getMonth();
  const firstDay = new Date(year, month, 1);
  const lastDay = new Date(year, month + 1, 0);
  const daysInMonth = lastDay.getDate();
  const startingDayOfWeek = firstDay.getDay();

  const days: CalendarDayCell<T>[] = [];

  const prevMonthLastDay = new Date(year, month, 0).getDate();
  for (let i = startingDayOfWeek - 1; i >= 0; i--) {
    const date = new Date(year, month - 1, prevMonthLastDay - i);
    days.push({
      date,
      key: formatCalendarDayKey(date),
      isCurrentMonth: false,
      tasks: getTasksForCalendarDate(tasks, date),
    });
  }

  for (let day = 1; day <= daysInMonth; day++) {
    const date = new Date(year, month, day);
    days.push({
      date,
      key: formatCalendarDayKey(date),
      isCurrentMonth: true,
      tasks: getTasksForCalendarDate(tasks, date),
    });
  }

  const remainingDays = 42 - days.length;
  for (let day = 1; day <= remainingDays; day++) {
    const date = new Date(year, month + 1, day);
    days.push({
      date,
      key: formatCalendarDayKey(date),
      isCurrentMonth: false,
      tasks: getTasksForCalendarDate(tasks, date),
    });
  }

  return days;
}

export function formatCalendarDayAriaLabel(
  date: Date,
  taskCount: number,
): string {
  const formatted = date.toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
  });
  if (taskCount === 0) return `${formatted}, no tasks due`;
  if (taskCount === 1) return `${formatted}, 1 task due`;
  return `${formatted}, ${taskCount} tasks due`;
}
