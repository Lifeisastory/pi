// 遥测适配器一致性测试的独立入口。测试框架可自行注册用例，业务代码无需加载 Node.js 断言模块。

export { createTelemetryAdapterConformance } from "./conformance.ts";
export type {
	TelemetryAdapterConformanceCase,
	TelemetryAdapterFixture,
	TelemetryAdapterFixtureFactory,
} from "./types.ts";
