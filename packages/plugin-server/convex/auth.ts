// Queries and mutations run in the Convex runtime without Node's crypto module.
export function requireServerSecret(candidate: string): void {
  const expected = process.env.CONVEX_SERVER_SECRET;
  if (!expected) throw new Error("Unauthorized Convex caller");

  // Always compare every configured code unit, including on length mismatches.
  let difference = expected.length ^ candidate.length;
  for (let i = 0; i < expected.length; i++) {
    difference |= expected.charCodeAt(i) ^ candidate.charCodeAt(i);
  }
  if (difference !== 0) throw new Error("Unauthorized Convex caller");
}
