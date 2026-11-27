import { useRef, useState, type KeyboardEvent } from "react";
import type { ChatMessage } from "../shared/chat.ts";
import { requestReply } from "./chat-client.ts";
import { ChatHistory } from "./ChatHistory.tsx";
import { copyStylesTo, mountStickyNote } from "./sticky-note.ts";

// 浏览器自带的画中画接口：能开一个始终浮在桌面最上层的独立小窗。
interface DocumentPiP {
  requestWindow(options?: { width?: number; height?: number }): Promise<Window>;
}

function isSendShortcut(event: KeyboardEvent<HTMLTextAreaElement>) {
  // 中文输入法会用 Enter 确认选词，部分浏览器此时只报告键码 229。
  const composing = event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229;
  return event.key === "Enter" && !event.shiftKey && !composing;
}

export default function App() {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [noteOpen, setNoteOpen] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const noteWindow = useRef<Window | null>(null);
  const noteCleanup = useRef<(() => void) | null>(null);

  async function toggleNote() {
    const current = noteWindow.current;
    if (current && !current.closed) {
      current.close();
      return;
    }
    const pip = (window as Window & { documentPictureInPicture?: DocumentPiP })
      .documentPictureInPicture;
    // 老浏览器没有这个接口，退化成普通小窗口。
    if (!pip) {
      window.open(`${location.origin}/?note=1`, "xiaoming-note", "width=380,height=620");
      return;
    }
    try {
      const win = await pip.requestWindow({ width: 360, height: 620 });
      copyStylesTo(win);
      win.document.title = "小明便签";
      win.document.body.classList.add("note-mode");
      noteWindow.current = win;
      noteCleanup.current = mountStickyNote(win.document.body);
      win.addEventListener("pagehide", () => {
        noteCleanup.current?.();
        noteCleanup.current = null;
        noteWindow.current = null;
        setNoteOpen(false);
      });
      setNoteOpen(true);
    } catch {
      window.open(`${location.origin}/?note=1`, "xiaoming-note", "width=380,height=620");
    }
  }

  async function send(text: string) {
    const content = text.trim();
    if (!content || pending) return;
    const outgoing: ChatMessage[] = [...messages, { role: "user", content }];
    setMessages(outgoing);
    setDraft("");
    setPending(true);
    setError("");
    try {
      const answer = await requestReply(outgoing);
      setMessages([...outgoing, { role: "assistant", content: answer }]);
    } catch (cause) {
      setMessages(messages);
      setDraft(text);
      setError(cause instanceof Error ? `发送失败：${cause.message}` : "发送失败，请重试。");
    } finally {
      setPending(false);
      requestAnimationFrame(() => input.current?.focus());
    }
  }

  return (
    <div className="app">
      <header>
        <img src="/logo.png" alt="" />
        <strong>TokeNow</strong>
        <span>小明智能体</span>
        <button
          className="sticky-open"
          type="button"
          aria-pressed={noteOpen}
          onClick={() => void toggleNote()}
        >
          📌 {noteOpen ? "收起便签" : "便签"}
        </button>
      </header>
      <main>
        <ChatHistory messages={messages} pending={pending} onSelectPrompt={send} />
        <div className="compose">
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void send(draft);
            }}
          >
            <textarea
              aria-label="消息"
              ref={input}
              placeholder="输入消息…"
              rows={2}
              value={draft}
              readOnly={pending}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (isSendShortcut(event)) {
                  event.preventDefault();
                  void send(draft);
                }
              }}
            />
            <button className="send" disabled={pending || !draft.trim()} aria-label="发送消息">
              ↑
            </button>
          </form>
          <small>Enter 发送 · Shift + Enter 换行</small>
        </div>
      </main>
    </div>
  );
}
