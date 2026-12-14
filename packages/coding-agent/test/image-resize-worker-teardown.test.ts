import { Worker } from "node:worker_threads";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resizeImage } from "../src/utils/image-resize.ts";

// Base64 编码的 1×1 红色 PNG 图片，与 image-resize-callers.test.ts 使用相同的测试数据。
const TINY_PNG_BASE64 =
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";

describe("image resize worker teardown", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	// #10695：缩放封装没有等待 terminate() 完成，导致串行读取图片时前一个工作线程尚未关闭就启动了下一个，
	// 曾使 macOS 上的 Node 24 进程异常中止。resizeImage 必须等它启动的工作线程终止后才能返回。
	it("does not resolve until the resize worker has finished terminating", async () => {
		const originalTerminate = Worker.prototype.terminate;
		let pendingTerminations = 0;
		vi.spyOn(Worker.prototype, "terminate").mockImplementation(function (this: Worker) {
			pendingTerminations++;
			return originalTerminate.apply(this).finally(() => {
				pendingTerminations--;
			});
		});

		const bytes = new Uint8Array(Buffer.from(TINY_PNG_BASE64, "base64"));

		for (let i = 0; i < 2; i++) {
			const result = await resizeImage(bytes, "image/png");
			expect(result).not.toBeNull();
			expect(pendingTerminations).toBe(0);
		}
	});
});
