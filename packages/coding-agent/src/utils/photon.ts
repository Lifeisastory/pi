/** 按需加载 Photon，避免未处理图片时初始化 WASM。加载失败时返回 null，交由调用方决定如何降级。 */

import { createRequire } from "node:module";
import type * as Photon from "@silvia-odwyer/photon-node";

export type { PhotonImage as PhotonImageType } from "@silvia-odwyer/photon-node";

const require = createRequire(import.meta.url);

export async function loadPhoton(): Promise<typeof Photon | null> {
	try {
		return require("@silvia-odwyer/photon-node") as typeof Photon;
	} catch {
		return null;
	}
}
