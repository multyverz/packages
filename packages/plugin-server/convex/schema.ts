import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export default defineSchema({
  plugins: defineTable({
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
  })
    .index("by_org_and_published", ["orgId", "published"])
    .index("by_org", ["orgId"]),

  apiKeys: defineTable({
    keyHash: v.string(),
    orgId: v.string(),
    revokedAt: v.union(v.string(), v.null()),
    lastUsed: v.union(v.string(), v.null()),
  }).index("by_key_hash", ["keyHash"]),

  pluginAssets: defineTable({
    pluginId: v.string(),
    version: v.string(),
    filePath: v.string(),
    storageKey: v.string(),
    contentType: v.string(),
    sizeBytes: v.number(),
  }).index("by_plugin_version_path", ["pluginId", "version", "filePath"]),

  presetAssignments: defineTable({
    pluginId: v.string(),
    presetId: v.string(),
    accessControl: v.union(
      v.literal("FULL_ACCESS"),
      v.literal("VIEW_ONLY"),
    ),
  })
    .index("by_preset", ["presetId"])
    .index("by_plugin_and_preset", ["pluginId", "presetId"]),
});
