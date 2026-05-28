import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getModels } from "@earendil-works/pi-ai";

const PROVIDER = "opencode-go";
const API_KEY_ENV = "OPENCODE_API_KEY";
const DEFAULT_BASE_URL = "https://opencode.ai/zen/go/v1";
const DEFAULT_API = "openai-completions";

function isOpenCodeGoQwen(model: { provider?: string; id?: string } | undefined): boolean {
  return model?.provider === PROVIDER && !!model.id && model.id.toLowerCase().includes("qwen");
}

function patchModel(model: any): any {
  if (!isOpenCodeGoQwen(model)) return model;

  return {
    ...model,
    compat: {
      ...model.compat,
      cacheControlFormat: "anthropic",
    },
  };
}

function countCacheControlMarkers(value: unknown): number {
  if (!value || typeof value !== "object") return 0;
  if (Array.isArray(value)) {
    return value.reduce((sum, item) => sum + countCacheControlMarkers(item), 0);
  }

  let count = 0;
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (key === "cache_control") count += 1;
    count += countCacheControlMarkers(child);
  }
  return count;
}

export default function opencodeGoQwenCacheFix(pi: ExtensionAPI) {
  const debugEveryProviderRequest = process.env.PI_OPENCODE_CACHE_DEBUG === "always";
  let debugNextProviderRequest =
    debugEveryProviderRequest || process.env.PI_OPENCODE_CACHE_DEBUG === "1";

  const builtInModels = getModels(PROVIDER as any) as any[];
  const patchedModels = builtInModels.map(patchModel);
  const qwenCount = patchedModels.filter(isOpenCodeGoQwen).length;

  // Re-register OpenCode Go with the same built-in model list, but with Qwen models
  // patched to emit Anthropic-style cache_control markers. OpenCode Go's Qwen
  // backend expects these markers for prompt caching even though the endpoint is
  // OpenAI Chat Completions compatible.
  pi.registerProvider(PROVIDER, {
    name: "OpenCode Go",
    baseUrl: DEFAULT_BASE_URL,
    apiKey: API_KEY_ENV,
    api: DEFAULT_API as any,
    models: patchedModels,
  });

  pi.registerCommand("opencode-cache-status", {
    description: "Show whether OpenCode Go Qwen models are patched for prompt caching",
    handler: async (_args, ctx) => {
      const models = ctx.modelRegistry
        .getAll()
        .filter((model) => isOpenCodeGoQwen(model));
      const patched = models.filter(
        (model) => (model.compat as any)?.cacheControlFormat === "anthropic",
      );
      const active = ctx.model
        ? `${ctx.model.provider}/${ctx.model.id}`
        : "none";
      const message = `OpenCode Go Qwen cache patch: ${patched.length}/${models.length || qwenCount} models patched. Active model: ${active}`;

      console.log(message);
      ctx.ui.notify(message, patched.length === models.length && models.length > 0 ? "success" : "warning");
    },
  });

  pi.registerCommand("opencode-cache-debug", {
    description: "Inspect the next OpenCode Go Qwen provider payload for cache_control markers",
    handler: async (_args, ctx) => {
      debugNextProviderRequest = true;
      const message = "Will inspect the next provider request for OpenCode Go Qwen cache_control markers.";
      console.log(message);
      ctx.ui.notify(message, "info");
    },
  });

  pi.on("before_provider_request", (event, ctx) => {
    if (!debugNextProviderRequest && !debugEveryProviderRequest) return;
    if (!debugEveryProviderRequest) debugNextProviderRequest = false;

    const active = ctx.model
      ? `${ctx.model.provider}/${ctx.model.id}`
      : "none";

    if (!isOpenCodeGoQwen(ctx.model)) {
      const message = `Cache debug skipped: active model is ${active}, not ${PROVIDER}/qwen*.`;
      console.log(message);
      ctx.ui.notify(message, "warning");
      return;
    }

    const markerCount = countCacheControlMarkers(event.payload);
    const message = `OpenCode Go Qwen cache debug: found ${markerCount} cache_control marker(s) in payload for ${active}.`;
    console.log(message);
    ctx.ui.notify(message, markerCount > 0 ? "success" : "error");
  });
}
