import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";

/** 任务优先级，对应口语里的「小 / 中 / 大」。 */
export type Priority = "low" | "medium" | "high";

/** 子任务：只承载标题和完成状态，挂在父任务下面。 */
export interface Subtask {
  id: string;
  title: string;
  done: boolean;
}

/**
 * 一条任务。
 *
 * 只有 id / title / done 是 HTTP 接口承诺过的字段；priority、deadline、subtasks
 * 是智能体侧使用的扩展字段。文件格式允许未知字段，所以扩展字段不会破坏旧数据。
 */
export interface Task {
  id: string;
  title: string;
  done: boolean;
  priority?: Priority;
  /** 到期日，YYYY-MM-DD。 */
  deadline?: string;
  subtasks?: Subtask[];
}

export type TaskChanges = Partial<
  Pick<Task, "title" | "done" | "priority" | "deadline" | "subtasks">
>;
export type NewTaskExtras = Pick<TaskChanges, "priority" | "deadline">;

const storedTask = z.looseObject({ id: z.string(), title: z.string(), done: z.boolean() });
const taskList = z.array(storedTask);

export interface TaskStore {
  list(): Task[];
  create(title: string, extras?: NewTaskExtras): Task;
  update(id: string, changes: TaskChanges): Task | undefined;
  remove(id: string): boolean;
}

export function createJsonTaskStore(filename: string): TaskStore {
  function list(): Task[] {
    if (!existsSync(filename)) return [];
    // 文件里可能带有历史遗留的扩展字段，按宽松结构读出后交给上层按需处理。
    return taskList.parse(JSON.parse(readFileSync(filename, "utf8"))) as unknown as Task[];
  }

  // 同一服务进程内同步完成读写；替换文件前，原清单始终完整可读。
  function save(tasks: Task[]) {
    mkdirSync(dirname(filename), { recursive: true });
    const temporary = filename + ".tmp";
    writeFileSync(temporary, JSON.stringify(tasks, null, 2) + "\n");
    renameSync(temporary, filename);
  }

  return {
    list,

    create(title, extras) {
      const task: Task = { id: randomUUID(), title, done: false, ...extras };
      save([...list(), task]);
      return task;
    },

    update(id, changes) {
      const tasks = list();
      const task = tasks.find((item) => item.id === id);
      if (!task) return undefined;

      Object.assign(task, changes);
      save(tasks);
      return task;
    },

    remove(id) {
      const tasks = list();
      const remaining = tasks.filter((task) => task.id !== id);
      if (remaining.length === tasks.length) return false;

      save(remaining);
      return true;
    },
  };
}
