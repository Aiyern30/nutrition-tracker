import OpenAI from "openai";

const apiKey = process.env.OPENROUTER_API_KEY?.trim();

export const openRouter = apiKey
  ? new OpenAI({ apiKey, baseURL: "https://openrouter.ai/api/v1" })
  : null;

export const openRouterChatOptions = {
  model: "baidu/ernie-5.5-flash-preview:free",
  reasoning: { effort: "none" },
};
