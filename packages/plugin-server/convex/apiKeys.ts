import { requireServerSecret } from "./auth";
import { query, mutation } from "./_generated/server";
import { v } from "convex/values";

export const getByKeyHash = query({
  args: { serverSecret: v.string(), keyHash: v.string() },
  handler: async (ctx, { serverSecret, ...args }) => {
    requireServerSecret(serverSecret);
    return await ctx.db
      .query("apiKeys")
      .withIndex("by_key_hash", (q) => q.eq("keyHash", args.keyHash))
      .unique();
  },
});

export const updateLastUsed = mutation({
  args: { serverSecret: v.string(), keyHash: v.string(), lastUsed: v.string() },
  handler: async (ctx, { serverSecret, ...args }) => {
    requireServerSecret(serverSecret);
    const key = await ctx.db
      .query("apiKeys")
      .withIndex("by_key_hash", (q) => q.eq("keyHash", args.keyHash))
      .unique();
    if (key) {
      await ctx.db.patch(key._id, { lastUsed: args.lastUsed });
    }
  },
});
