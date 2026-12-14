import type { TelemetryContext, TelemetryMetrics, TelemetryPropagation } from "../index.ts";
import type { RecordedTelemetryMeasurement, RecordedTelemetrySpan } from "../memory.ts";

/** 单个一致性测试用例独享的新适配器实例和标准化快照读取器。 */
export interface TelemetryAdapterFixture extends AsyncDisposable {
	readonly context: TelemetryContext;
	readonly propagation?: TelemetryPropagation;
	readonly metrics?: TelemetryMetrics;
	getMetrics?(): Promise<readonly RecordedTelemetryMeasurement[]>;
	getSpans(): Promise<readonly RecordedTelemetrySpan[]>;
}

/** 为单个一致性用例创建隔离的适配器测试环境。 */
export type TelemetryAdapterFixtureFactory = () => Promise<TelemetryAdapterFixture>;

/** 不依赖运行器的一致性测试用例，可注册到任意测试框架。 */
export interface TelemetryAdapterConformanceCase {
	readonly group: string;
	readonly name: string;
	run(): Promise<void>;
}
