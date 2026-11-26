import { describeDeadline } from "./dates.ts";
import type { Priority, Task } from "./task-store.ts";

const PRIORITY_LABELS: Record<Priority, string> = { low: "小", medium: "中", high: "大" };

/** 文件里的扩展字段可能来自旧版本或被手改过，读到的值不一定是合法值，统一兜住。 */
export function priorityLabel(priority: Priority | undefined): string | undefined {
  return priority && priority in PRIORITY_LABELS ? PRIORITY_LABELS[priority] : undefined;
}

function tags(task: Task, today: string): string {
  const parts: string[] = [];
  const label = priorityLabel(task.priority);
  if (label) parts.push(`优先级 ${label}`);
  if (task.deadline) parts.push(describeDeadline(task.deadline, today));
  if (task.subtasks?.length) {
    const done = task.subtasks.filter((item) => item.done).length;
    parts.push(`子任务 ${done}/${task.subtasks.length}`);
  }
  return parts.length ? `（${parts.join("，")}）` : "";
}

/** 单条任务一行文字，地址在清单和工具返回值里共用同一套写法。 */
export function describeTask(task: Task, today: string): string {
  return `${task.title}${tags(task, today)}`;
}

export interface ListOptions {
  status?: "all" | "todo" | "done";
  /** 只列出今天到期，或已经逾期的任务。 */
  due?: "today" | "overdue";
}

export function filterTasks(tasks: Task[], today: string, options: ListOptions = {}): Task[] {
  return tasks.filter((task) => {
    const status = options.status ?? "all";
    if (status === "todo" && task.done) return false;
    if (status === "done" && !task.done) return false;
    if (options.due === "today") return !task.done && task.deadline === today;
    if (options.due === "overdue") return !task.done && !!task.deadline && task.deadline < today;
    return true;
  });
}

/**
 * 清单文本。已经不做的任务单独放一段，加一行「还要做 N 条」，
 * 让用户一眼看出还剩几件事，而不是在长列表里自己数。
 */
export function renderList(tasks: Task[], today: string, options: ListOptions = {}): string {
  const shown = filterTasks(tasks, today, options);
  if (shown.length === 0) {
    if (options.due === "today") return "今天没有到期的任务。";
    if (options.due === "overdue") return "没有逾期未完成的任务。";
    return "清单还是空的，可以直接告诉我要做什么。";
  }

  const open = shown.filter((task) => !task.done);
  const closed = shown.filter((task) => task.done);
  const blocks: string[] = [];

  if (open.length) {
    blocks.push(
      [
        `还要做 ${open.length} 条：`,
        ...open.map((task, i) => `${i + 1}. ${describeTask(task, today)}`),
      ].join("\n"),
    );
  }
  if (closed.length) {
    blocks.push(
      [
        `已完成 ${closed.length} 条：`,
        ...closed.map((task, i) => `${i + 1}. ${describeTask(task, today)}`),
      ].join("\n"),
    );
  }

  return blocks.join("\n\n");
}

/** 塞进系统提示的紧凑清单，用不着好看的排版，模型只需要知道有哪些任务。 */
export function renderOutline(tasks: Task[], today: string): string {
  if (tasks.length === 0) return "（清单为空）";
  return tasks
    .slice(0, 30)
    .map((task) => `- ${task.title}｜${task.done ? "已完成" : "待办"}${tags(task, today)}`)
    .join("\n");
}
