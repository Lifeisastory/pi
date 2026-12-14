// 模型目录的提供商清单。生成器只为此处注册的提供商生成数据和类型入口。

import anthropic from "./anthropic.ts";
import deepseek from "./deepseek.ts";
import openai from "./openai.ts";

export const PROVIDERS = [anthropic, deepseek, openai];
