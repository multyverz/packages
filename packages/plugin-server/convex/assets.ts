import { requireServerSecret } from "./auth";
import { query, mutation } from "./_generated/server";
import { v } from "convex/values";

export const getAsset = query({
  args: {
    serverSecret: v.string(),
    pluginId: v.string(),
    version: v.string(),
    filePath: v.string(),
  },
  handler: async (ctx, { serverSecret, ...args }) => {
    requireServerSecret(serverSecret);
    return await ctx.db
      .query("pluginAssets")
      .withIndex("by_plugin_version_path", (q) =>
        q
          .eq("pluginId", args.pluginId)
          .eq("version", args.version)
          .eq("filePath", args.filePath),
      )
      .unique();
  },
});

export const insertAssets = mutation({
  args: {
    serverSecret: v.string(),
    assets: v.array(
      v.object({
        pluginId: v.string(),
        version: v.string(),
        filePath: v.string(),
        storageKey: v.string(),
        contentType: v.string(),
        sizeBytes: v.number(),
      }),
    ),
  },
  handler: async (ctx, { serverSecret, ...args }) => {
    requireServerSecret(serverSecret);
    for (const asset of args.assets) {
      await ctx.db.insert("pluginAssets", asset);
    }
  },
});
