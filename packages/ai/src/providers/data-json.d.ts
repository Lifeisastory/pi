// 未推导出具体结构的 JSON 导入视为 unknown，使用前必须核对其结构。

declare module "*.json" {
	const value: unknown;
	export default value;
}
