# Chat model catalog

The generator reads provider definitions in `providers/`, model capabilities in `families/` and the models.dev feed through `sources/`. The DeepSeek catalog is defined locally. The OpenAI and Anthropic catalogs combine feed data and local rules.

From the repository root, use `npm run hydrate:model-data` to populate the ignored JSON data for the tracked providers in a fresh checkout. Use `npm run generate:models` after changing the provider definitions. It regenerates the provider modules, `src/models.generated.ts` and the JSON data. Both commands require network access to models.dev.

Run `npm run check:model-data` to validate the local data. The offline hydration script in `../scripts/hydrate-model-catalog.ts` accepts a published catalog and selects chat models with supported APIs for the providers in the generated index. Model IDs are unique within each provider. Vision capability is an input modality on a chat model.
