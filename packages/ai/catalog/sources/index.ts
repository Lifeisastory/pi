import { MODELS_DEV_URL, type ModelsDevV2Catalog } from "./models-dev.ts";

export interface CatalogSources {
	modelsDev: ModelsDevV2Catalog;
}

export async function loadCatalogSources(): Promise<CatalogSources> {
	const response = await fetch(MODELS_DEV_URL);
	if (!response.ok) throw new Error(`models.dev returned ${response.status}`);
	const modelsDev = (await response.json()) as ModelsDevV2Catalog;
	return { modelsDev };
}
