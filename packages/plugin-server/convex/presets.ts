import { requireServerSecret } from "./auth";
import { query, mutation } from "./_generated/server";
import { v } from "convex/values";

export const getByPreset = query({
  args: { serverSecret: v.string(), presetId: v.string() },
  handler: async (ctx, { serverSecret, ...args }) => {
    requireServerSecret(serverSecret);
    return await ctx.db
      .query("presetAssignments")
      .withIndex("by_preset", (q) => q.eq("presetId", args.presetId))
      .take(500);
  },
});

export const upsert = mutation({
  args: {
    serverSecret: v.string(),
    pluginId: v.string(),
    presetId: v.string(),
    accessControl: v.union(
      v.literal("FULL_ACCESS"),
      v.literal("VIEW_ONLY"),
    ),
  },
  handler: async (ctx, { serverSecret, ...args }) => {
    requireServerSecret(serverSecret);
    const existing = await ctx.db
      .query("presetAssignments")
      .withIndex("by_plugin_and_preset", (q) =>
        q.eq("pluginId", args.pluginId).eq("presetId", args.presetId),
      )
      .unique();

    if (existing) {
      await ctx.db.patch(existing._id, {
        accessControl: args.accessControl,
      });
    } else {
      await ctx.db.insert("presetAssignments", args);
    }
  },
});

export const remove = mutation({
  args: { serverSecret: v.string(), pluginId: v.string(), presetId: v.string() },
  handler: async (ctx, { serverSecret, ...args }) => {
    requireServerSecret(serverSecret);
    const existing = await ctx.db
      .query("presetAssignments")
      .withIndex("by_plugin_and_preset", (q) =>
        q.eq("pluginId", args.pluginId).eq("presetId", args.presetId),
      )
      .unique();
    if (existing) {
      await ctx.db.delete(existing._id);
    }
  },
});
