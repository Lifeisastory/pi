import { expectTypeOf, it } from "vitest";
import { OPENAI_MODELS } from "../src/providers/openai.models.ts";

it("derives model API, ID, and provider literals from grouped model data", () => {
	expectTypeOf(OPENAI_MODELS["gpt-5.5"].api).toEqualTypeOf<"openai-responses">();
	expectTypeOf(OPENAI_MODELS["gpt-5.5"].id).toEqualTypeOf<"gpt-5.5">();
	expectTypeOf(OPENAI_MODELS["gpt-5.5"].provider).toEqualTypeOf<"openai">();
});
