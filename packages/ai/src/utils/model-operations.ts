import type { AnyModel, Api, Model, ModelType, ModelTypeMap } from "../types.ts";
import { ModelsError } from "./models-error.ts";

/** 模型类型。缺少 `type` 时视为对话模型。 */
export function getModelType(model: AnyModel): ModelType {
	return model.type ?? "chat";
}

/** 运行时检查并收窄模型类型，兼容省略 `type` 的旧版对话模型。 */
export function isModelType<TType extends ModelType>(model: AnyModel, type: TType): model is ModelTypeMap[TType] {
	return getModelType(model) === type;
}

export function assertChatModel(model: AnyModel): asserts model is Model<Api> {
	if (getModelType(model) !== "chat") {
		throw new ModelsError("provider", `Model ${model.provider}/${model.id} is not a chat model`);
	}
}
