// 便签：把任务清单画成一张黄色便利贴，点一下圆圈就划掉一条。
// 故意用原生 DOM 而不是 React：这张便签要能挂进浏览器弹出的画中画小窗，
// 而 React 的事件系统跨窗口派发不可靠，原生 DOM 反而最稳。

const POLL_INTERVAL = 1500;

interface Subtask {
  id: string;
  title: string;
  done: boolean;
}

interface NoteTask {
  id: string;
  title: string;
  done: boolean;
  priority?: string;
  deadline?: string;
  subtasks?: Subtask[];
}

// 把主页面的样式表复制进画中画窗口，不然小窗里是没有样式的裸 HTML。
export function copyStylesTo(target: Window): void {
  for (const sheet of document.styleSheets) {
    try {
      const css = Array.from(sheet.cssRules)
        .map((rule) => rule.cssText)
        .join("\n");
      const style = target.document.createElement("style");
      style.textContent = css;
      target.document.head.append(style);
    } catch {
      // 跨域样式表读不到规则，直接跳过；本地同源不会走到这里。
    }
  }
}

export function mountStickyNote(container: HTMLElement): () => void {
  const doc = container.ownerDocument;
  const base = location.origin;

  const root = doc.createElement("section");
  root.className = "sticky";
  root.setAttribute("aria-label", "待办便签");
  root.innerHTML = `
    <div class="sticky-head">
      <span class="sticky-day"></span>
      <span class="sticky-score"></span>
    </div>
    <div class="sticky-progress"><i></i></div>
    <div class="sticky-paper">
      <ul class="sticky-list" data-role="todo"></ul>
      <p class="sticky-sep" hidden>已划掉</p>
      <ul class="sticky-list sticky-done" data-role="done"></ul>
      <p class="sticky-empty">今天还没有任务<br /><small>跟小明说一句，就能加进来</small></p>
      <footer class="sticky-foot">点圆圈就算做完，划掉的会沉到下面</footer>
    </div>
  `;
  container.append(root);

  const dayEl = root.querySelector<HTMLElement>(".sticky-day")!;
  const scoreEl = root.querySelector<HTMLElement>(".sticky-score")!;
  const barEl = root.querySelector<HTMLElement>(".sticky-progress i")!;
  const todoEl = root.querySelector<HTMLElement>('[data-role="todo"]')!;
  const doneEl = root.querySelector<HTMLElement>('[data-role="done"]')!;
  const sepEl = root.querySelector<HTMLElement>(".sticky-sep")!;
  const emptyEl = root.querySelector<HTMLElement>(".sticky-empty")!;
  const footEl = root.querySelector<HTMLElement>(".sticky-foot")!;

  const footText = footEl.textContent ?? "";
  let tasks: NoteTask[] = [];
  let timer = 0;
  let flashId: string | undefined;

  function render(): void {
    const total = tasks.length;
    const done = tasks.filter((task) => task.done).length;
    dayEl.textContent = dayLabel();
    if (total === 0) scoreEl.textContent = "";
    else if (done === total) scoreEl.textContent = `🎉 ${done}/${total} 全划完了`;
    else scoreEl.textContent = `已完成 ${done} / ${total}`;
    barEl.style.width = total > 0 ? `${Math.round((done / total) * 100)}%` : "0%";
    barEl.classList.toggle("full", total > 0 && done === total);

    emptyEl.hidden = total > 0;
    const finished = tasks.filter((task) => task.done);
    todoEl.replaceChildren(...tasks.filter((task) => !task.done).map(makeItem));
    doneEl.replaceChildren(...finished.map(makeItem));
    sepEl.hidden = finished.length === 0;
  }

  function makeItem(task: NoteTask): HTMLLIElement {
    const item = doc.createElement("li");
    item.className = "sticky-item";
    item.dataset.id = task.id;
    if (task.done) item.classList.add("done");
    if (task.id === flashId) item.classList.add("just-done");

    const check = doc.createElement("button");
    check.type = "button";
    check.className = "sticky-check";
    if (task.done) check.classList.add("on");
    check.setAttribute("aria-label", task.done ? `把「${task.title}」改回未完成` : `完成「${task.title}」`);
    check.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.6l3 3 6-6.8" /></svg>`;

    const title = doc.createElement("span");
    title.className = "sticky-title";
    title.textContent = task.title;

    item.append(check, title);

    const meta = metaLabel(task);
    if (meta) {
      const badge = doc.createElement("span");
      badge.className = "sticky-meta";
      if (task.priority === "high") badge.classList.add("hot");
      badge.textContent = meta;
      item.append(badge);
    }
    return item;
  }

  async function toggle(id: string, done: boolean): Promise<void> {
    const task = tasks.find((item) => item.id === id);
    if (!task) return;
    const before = task.done;
    task.done = done;
    flashId = done ? id : undefined;
    render();
    try {
      const response = await fetch(`${base}/api/tasks/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ done }),
      });
      if (!response.ok) throw new Error("更新失败");
      flashId = undefined;
      await load();
    } catch {
      task.done = before;
      flashId = undefined;
      render();
      footEl.textContent = "没连上服务，这条先还原了";
      window.setTimeout(() => {
        footEl.textContent = footText;
      }, 2200);
    }
  }

  async function load(): Promise<void> {
    try {
      const response = await fetch(`${base}/api/tasks`, { cache: "no-store" });
      if (!response.ok) throw new Error("读取失败");
      const payload: unknown = await response.json();
      tasks = parseTasks(payload);
      render();
    } catch {
      footEl.textContent = "没连上服务，正在重试…";
    }
  }

  root.addEventListener("click", (event) => {
    const target = event.target as Element | null;
    if (!target?.closest) return;
    const check = target.closest(".sticky-check");
    if (!check) return;
    const item = check.closest(".sticky-item") as HTMLElement | null;
    const id = item?.dataset.id;
    if (!id) return;
    const task = tasks.find((entry) => entry.id === id);
    if (!task) return;
    void toggle(id, !task.done);
  });

  void load();
  timer = window.setInterval(() => void load(), POLL_INTERVAL);

  return () => {
    window.clearInterval(timer);
    root.remove();
  };
}

function parseTasks(payload: unknown): NoteTask[] {
  if (!Array.isArray(payload)) return [];
  const result: NoteTask[] = [];
  for (const entry of payload) {
    if (typeof entry !== "object" || entry === null) continue;
    const raw = entry as Record<string, unknown>;
    if (typeof raw.id !== "string" || typeof raw.title !== "string" || typeof raw.done !== "boolean") {
      continue;
    }
    result.push({
      id: raw.id,
      title: raw.title,
      done: raw.done,
      priority: typeof raw.priority === "string" ? raw.priority : undefined,
      deadline: typeof raw.deadline === "string" ? raw.deadline : undefined,
      subtasks: parseSubtasks(raw.subtasks),
    });
  }
  return result;
}

function parseSubtasks(payload: unknown): Subtask[] | undefined {
  if (!Array.isArray(payload)) return undefined;
  const result: Subtask[] = [];
  for (const entry of payload) {
    if (typeof entry !== "object" || entry === null) continue;
    const raw = entry as Record<string, unknown>;
    if (typeof raw.id !== "string" || typeof raw.title !== "string" || typeof raw.done !== "boolean") {
      continue;
    }
    result.push({ id: raw.id, title: raw.title, done: raw.done });
  }
  return result.length > 0 ? result : undefined;
}

function metaLabel(task: NoteTask): string {
  const parts: string[] = [];
  if (task.deadline) parts.push(deadlineLabel(task.deadline));
  if (task.priority === "high") parts.push("重要");
  else if (task.priority === "medium") parts.push("一般");
  if (task.subtasks) {
    const done = task.subtasks.filter((step) => step.done).length;
    parts.push(`${done}/${task.subtasks.length} 步`);
  }
  return parts.join(" · ");
}

function deadlineLabel(iso: string): string {
  const date = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(date.getTime())) return iso;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const days = Math.round((date.getTime() - today.getTime()) / 86_400_000);
  if (days < 0) return `逾期 ${-days} 天`;
  if (days === 0) return "今天";
  if (days === 1) return "明天";
  if (days === 2) return "后天";
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}

function dayLabel(): string {
  const now = new Date();
  const weekday = "日一二三四五六"[now.getDay()] ?? "";
  return `${now.getMonth() + 1}月${now.getDate()}日 · 星期${weekday}`;
}
