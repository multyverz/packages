import { requireServerSecret } from "./auth";
import { query, mutation } from "./_generated/server";
import { v } from "convex/values";

export const getByOrg = query({
  args: { serverSecret: v.string(), orgId: v.string(), published: v.optional(v.boolean()) },
  handler: async (ctx, { serverSecret, orgId, published }) => {
    requireServerSecret(serverSecret);
    const plugins = ctx.db.query("plugins");
    const matches = published === undefined
      ? plugins.withIndex("by_org", (q) => q.eq("orgId", orgId))
      : plugins.withIndex("by_org_and_published", (q) =>
          q.eq("orgId", orgId).eq("published", published),
        );
    return await matches.order("desc").take(500);
  },
});

export const getById = query({
  args: { serverSecret: v.string(), id: v.id("plugins") },
  handler: async (ctx, { serverSecret, ...args }) => {
    requireServerSecret(serverSecret);
    return await ctx.db.get(args.id);
  },
});

export const getByStringId = query({
  args: { serverSecret: v.string(), id: v.string() },
  handler: async (ctx, { serverSecret, ...args }) => {
    requireServerSecret(serverSecret);
    const id = ctx.db.normalizeId("plugins", args.id);
    return id ? await ctx.db.get(id) : null;
  },
});

export const create = mutation({
  args: {
    serverSecret: v.string(),
    orgId: v.string(),
    name: v.string(),
    description: v.union(v.string(), v.null()),
    picture: v.union(v.string(), v.null()),
    baseUrl: v.string(),
    devUrl: v.union(v.string(), v.null()),
    version: v.string(),
    published: v.boolean(),
    isPrivate: v.boolean(),
    staggered: v.boolean(),
    tags: v.array(v.string()),
    type: v.string(),
  },
  handler: async (ctx, { serverSecret, ...args }) => {
    requireServerSecret(serverSecret);
    const id = await ctx.db.insert("plugins", args);
    return await ctx.db.get(id);
  },
});

export const update = mutation({
  args: {
    serverSecret: v.string(),
    id: v.id("plugins"),
    name: v.optional(v.string()),
    description: v.optional(v.union(v.string(), v.null())),
    picture: v.optional(v.union(v.string(), v.null())),
    baseUrl: v.optional(v.string()),
    devUrl: v.optional(v.union(v.string(), v.null())),
    version: v.optional(v.string()),
    published: v.optional(v.boolean()),
    isPrivate: v.optional(v.boolean()),
    staggered: v.optional(v.boolean()),
    tags: v.optional(v.array(v.string())),
    type: v.optional(v.string()),
  },
  handler: async (ctx, { serverSecret, ...args }) => {
    requireServerSecret(serverSecret);
    const { id, ...fields } = args;
    // Filter out undefined fields
    const patch: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(fields)) {
      if (value !== undefined) {
        patch[key] = value;
      }
    }
    await ctx.db.patch(id, patch);
    return await ctx.db.get(id);
  },
});

export const remove = mutation({
  args: { serverSecret: v.string(), id: v.id("plugins") },
  handler: async (ctx, { serverSecret, ...args }) => {
    requireServerSecret(serverSecret);
    await ctx.db.delete(args.id);
  },
});
