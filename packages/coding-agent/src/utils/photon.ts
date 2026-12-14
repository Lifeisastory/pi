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
