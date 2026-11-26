import { join } from "node:path";
import type OpenAI from "openai";
import type { ChatMessage } from "../shared/chat.ts";
import { addDays, todayIso, weekdayOf } from "./dates.ts";
import { getModelClient, model } from "./model.ts";
import { createJsonTaskStore, type Task, type TaskStore } from "./task-store.ts";
import { runTool, TOOL_SPECS, type ToolResult } from "./task-tools.ts";
import { renderList, renderOutline } from "./task-view.ts";

const WEEKDAY_LABELS = ["日", "一", "二", "三", "四", "五", "六"];

/** 模型返回的一次工具调用。 */
export interface ToolCall {
  id: string;
  name: string;
  arguments: string;
}

/** 抽掉供应商差异后的模型响应，测试里可以完全脱离网络。 */
export interface ModelReply {
  content: string | null;
  toolCalls: ToolCall[];
}

export interface AgentMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  toolCalls?: ToolCall[];
  toolCallId?: string;
}

export interface ModelRequest {
  system: string;
  messages: AgentMessage[];
}

export type ModelCaller = (request: ModelRequest) => Promise<ModelReply>;

export interface AgentOptions {
  tasks: TaskStore;
  /** 默认走 DeepSeek；测试注入假实现。 */
  callModel?: ModelCaller;
  /** 注入「今天」，让日期相关的行为可测。 */
  today?: string;
  /** 单轮最多几次模型往返，防止工具调用打转。 */
  maxSteps?: number;
}

function toOpenAiMessage(message: AgentMessage): OpenAI.ChatCompletionMessageParam {
  if (message.role === "tool") {
    return { role: "tool", tool_call_id: message.toolCallId ?? "", content: message.content };
  }
  if (message.role === "assistant" && message.toolCalls?.length) {
    return {
      role: "assistant",
      content: message.content || null,
      tool_calls: message.toolCalls.map((call) => ({
        id: call.id,
        type: "function" as const,
        function: { name: call.name, arguments: call.arguments },
      })),
    };
  }
  return { role: message.role, content: message.content };
}

/** DeepSeek 客户端是懒加载的：没配 key 时不该在启动阶段就崩，而是等到真正对话时给出提示。 */
export function createDeepSeekCaller(): ModelCaller {
  let client: OpenAI | undefined;

  return async ({ system, messages }) => {
    client ??= getModelClient();
    const completion = await client.chat.completions.create({
      model,
      messages: [{ role: "system", content: system }, ...messages.map(toOpenAiMessage)],
      tools: TOOL_SPECS,
      tool_choice: "auto",
      temperature: 0.2,
    });

    const choice = completion.choices[0]?.message;
    if (!choice) return { content: "", toolCalls: [] };

    return {
      content: choice.content ?? "",
      toolCalls: (choice.tool_calls ?? [])
        .filter((call) => call.type === "function")
        .map((call) => ({
          id: call.id,
          name: call.function.name,
          arguments: call.function.arguments,
        })),
    };
  };
}

/** 只在最近若干轮里取上下文；清单内容由系统提示提供，不必重复塞进历史。 */
function recentHistory(messages: ChatMessage[], limit = 12): ChatMessage[] {
  const tail = messages.slice(-limit);
  const firstUser = tail.findIndex((message) => message.role === "user");
  return firstUser === -1 ? [] : tail.slice(firstUser);
}

function buildSystemPrompt(tasks: Task[], today: string): string {
  return [
    "你是「小明」，一个中文待办清单助手。用户跟你说中文，你也要用中文回答，语气自然口语，像个靠谱的同事。",
    "",
    `今天是 ${today}（星期${WEEKDAY_LABELS[weekdayOf(today)]}），明天是 ${addDays(today, 1)}。`,
    "",
    "当前清单：",
    renderOutline(tasks, today),
    "",
    "工作规则：",
    "1. 任何改动清单的操作都必须通过工具完成。不要在没调用工具的情况下说「已经帮你加好了」。",
    "2. 工具里的 ref / refs 填用户的原话片段（如「牛奶」「取快递」），不要自己拼 id，也不要翻译或改写任务名。",
    "3. 用户一次说好几件事，合并成一次 create_tasks 调用，不要分多次。",
    "4. 工具回复「可能指多条任务」时，说明有歧义，必须先问清楚是哪一条，绝不能替用户猜着改。",
    "5. 回复控制在 1-3 句，说清这次改了什么、还剩多少。用户明确要看清单时才逐条列出。",
    "6. 用户只是闲聊、问你能做什么，不要调用工具。",
    "7. 用户说今天、明天、周五、下周三时，自己换算成 YYYY-MM-DD 再传给工具；换算不出来就反问。",
    "8. 不要编造清单里没有的任务，也不要承诺你没有执行的操作。",
  ].join("\n");
}

/** 模型没给文字时，用工具结果拼一句人话，避免聊天框空着。 */
function fallbackReply(results: ToolResult[], tasks: TaskStore, today: string): string {
  const last = results.at(-1);
  if (last) return last.text;
  return `我没太确定你想做什么。现在的清单是：\n${renderList(tasks.list(), today)}`;
}

function parseArguments(raw: string): unknown {
  try {
    return JSON.parse(raw || "{}");
  } catch {
    return {};
  }
}

export interface Agent {
  reply(messages: ChatMessage[]): Promise<string>;
}

export function createAgent(options: AgentOptions): Agent {
  const { tasks, callModel = createDeepSeekCaller(), today = todayIso(), maxSteps = 4 } = options;

  return {
    async reply(messages) {
      const system = buildSystemPrompt(tasks.list(), today);
      const conversation: AgentMessage[] = recentHistory(messages).map((message) => ({
        role: message.role,
        content: message.content.slice(0, 1200),
      }));
      const results: ToolResult[] = [];

      try {
        for (let step = 0; step < maxSteps; step += 1) {
          const response = await callModel({ system, messages: conversation });

          if (response.toolCalls.length === 0) {
            const text = response.content?.trim();
            return text || fallbackReply(results, tasks, today);
          }

          conversation.push({
            role: "assistant",
            content: response.content ?? "",
            toolCalls: response.toolCalls,
          });

          for (const call of response.toolCalls) {
            const result = runTool({ tasks, today }, call.name, parseArguments(call.arguments));
            results.push(result);
            conversation.push({ role: "tool", toolCallId: call.id, content: result.text });
          }
        }

        // 工具调用达到上限仍未收尾：直接把最后一次执行结果交代给用户。
        return fallbackReply(results, tasks, today);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (message.includes("DEEPSEEK_API_KEY")) {
          return "我现在连不上模型。请在项目根目录的 .env 里填上 DEEPSEEK_API_KEY，然后重启服务再试。";
        }
        console.error("调用模型失败：", error);
        return "刚才模型那头出了点问题，这次没有改动任何任务，稍后再试一次。";
      }
    },
  };
}

/** 保持与模板一致的默认导出：直接用 data/tasks.json 和 DeepSeek。 */
export const defaultAgent = createAgent({ tasks: createJsonTaskStore(join("data", "tasks.json")) });

export function reply(messages: ChatMessage[]): Promise<string> {
  return defaultAgent.reply(messages);
}

export type { ChatMessage };
