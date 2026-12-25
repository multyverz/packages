import { parse, type Node } from 'acorn'

/** Names that Gauntlet G-MP-01 rejects, plus the usual ways around that check. */
const RULES_GLOBALS = new Set([
  'Date', 'performance', 'WeakRef', 'FinalizationRegistry', 'Function', 'eval', 'globalThis',
  'fetch', 'WebSocket', 'XMLHttpRequest', 'EventSource', 'Worker',
  'setTimeout', 'setInterval', 'setImmediate',
  'window', 'document', 'navigator', 'localStorage', 'sessionStorage',
  'process', 'require', 'Buffer',
])

/** Ways to reach the network. The page policy blocks most of them too, but only once the game runs. */
const NETWORK_GLOBALS = new Set([
  'fetch', 'WebSocket', 'XMLHttpRequest', 'EventSource', 'WebTransport', 'RTCPeerConnection',
])
const GLOBAL_OBJECTS = new Set(['window', 'self', 'globalThis', 'top', 'parent', 'frames'])

type Fields = Record<string, unknown>

function walk(source: string, sourceType: 'module' | 'script', onNode: (node: Fields, parent: Fields | null, key: string) => void) {
  const visit = (node: Node, parent: Node | null, key: string) => {
    onNode(node as unknown as Fields, parent as unknown as Fields | null, key)
    for (const [childKey, child] of Object.entries(node)) {
      for (const item of Array.isArray(child) ? child : [child]) {
        if (item && typeof (item as Node).type === 'string') visit(item as Node, node, childKey)
      }
    }
  }
  visit(parse(source, { ecmaVersion: 'latest', sourceType }), null, '')
}

/** True for `x.name`, `{ name: x }` and `class { name() {} }`, which do not refer to a global. */
const isLabel = (parent: Fields | null, key: string) =>
  (parent?.type === 'MemberExpression' && key === 'property' && !parent.computed) ||
  (['Property', 'MethodDefinition', 'PropertyDefinition'].includes(parent?.type as string) &&
    key === 'key' && !parent!.computed && !parent!.shorthand)

/** The name in `x.name`, `x['name']` or `{ name }`. */
const propertyName = (property: Fields, computed: unknown) =>
  property.type === 'Identifier' ? (computed ? undefined : (property.name as string)) : (property.value as unknown)

/**
 * Finds forbidden APIs in a rules bundle. This gives creators early feedback; it is not a security
 * boundary. The sandbox and Gauntlet are.
 */
export function findForbiddenApis(source: string): string[] {
  const found = new Set<string>()
  walk(source, 'module', (node, parent, key) => {
    if (node.type === 'Identifier' && !isLabel(parent, key) && RULES_GLOBALS.has(node.name as string)) {
      found.add(node.name as string)
    }
    if (node.type === 'MemberExpression') {
      const object = node.object as Fields
      if (object.name === 'Math' && propertyName(node.property as Fields, node.computed) === 'random') found.add('Math.random')
    }
    if (node.type === 'ImportExpression') found.add('import()')
  })
  return [...found].sort()
}

/** Finds direct network access in a client script. Early feedback too: the page policy is the boundary. */
export function findNetworkApis(source: string, sourceType: 'module' | 'script' = 'script'): string[] {
  const found = new Set<string>()
  const checkMember = (object: Fields, name: unknown) => {
    if (typeof name !== 'string') return
    if (name === 'sendBeacon') found.add('navigator.sendBeacon')
    if (object.type === 'Identifier' && GLOBAL_OBJECTS.has(object.name as string) && NETWORK_GLOBALS.has(name)) found.add(name)
  }
  walk(source, sourceType, (node, parent, key) => {
    if (node.type === 'Identifier' && !isLabel(parent, key) && NETWORK_GLOBALS.has(node.name as string)) {
      found.add(node.name as string)
    }
    if (node.type === 'MemberExpression') {
      checkMember(node.object as Fields, propertyName(node.property as Fields, node.computed))
    }
    // const { fetch: load } = window
    if (node.type === 'VariableDeclarator' && node.init && (node.id as Fields).type === 'ObjectPattern') {
      for (const property of (node.id as Fields).properties as Fields[]) {
        if (property.type === 'Property') checkMember(node.init as Fields, propertyName(property.key as Fields, property.computed))
      }
    }
    if (node.type === 'ImportExpression') found.add('import()')
  })
  return [...found].sort()
}
