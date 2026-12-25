/** Complete Vite projects for collaborative plugins, as file path to content. */

export const PLUGIN_TEMPLATES = ['vanilla', 'react', 'vue'] as const
export type PluginTemplate = (typeof PLUGIN_TEMPLATES)[number]

export const isPluginTemplate = (value: unknown): value is PluginTemplate =>
  (PLUGIN_TEMPLATES as readonly unknown[]).includes(value)

interface TemplateSpec {
  entry: string
  dependencies: Record<string, string>
  devDependencies: Record<string, string>
  /** Vite plugin import and call */
  vitePlugin?: { name: string; from: string }
  compilerOptions?: Record<string, unknown>
  files: Record<string, string>
}

const TEMPLATES: Record<PluginTemplate, TemplateSpec> = {
  vanilla: {
    entry: 'src/main.ts',
    dependencies: {},
    devDependencies: {},
    files: {
      'src/main.ts': `import MultyverzPlugin from '@multyverz/plugin-sdk'

const root = document.getElementById('app')!
root.textContent = 'Waiting for the host...'

async function main() {
  const plugin = await MultyverzPlugin.init()
  const store = await plugin.stores.populate('shared')

  const people = document.createElement('p')
  const button = document.createElement('button')
  button.type = 'button'

  const count = () => Number(store.get('count') ?? 0)
  const showCount = () => { button.textContent = \`Clicked \${count()} times\` }
  const showPeople = async () => {
    const peers = await plugin.room.getPeers()
    people.textContent = \`Other people here: \${peers.length}\`
  }

  // Everyone in the room shares this store.
  button.onclick = () => store.set('count', count() + 1)
  store.subscribe('count', showCount)
  plugin.room.on('peerJoined', showPeople)
  plugin.room.on('peerLeft', showPeople)

  showCount()
  await showPeople()
  root.replaceChildren(people, button)
}

void main()
`,
    },
  },
  react: {
    entry: 'src/main.tsx',
    dependencies: { react: '^18.3.0', 'react-dom': '^18.3.0' },
    devDependencies: { '@types/react': '^18.3.0', '@types/react-dom': '^18.3.0', '@vitejs/plugin-react': '^4.3.0' },
    vitePlugin: { name: 'react', from: '@vitejs/plugin-react' },
    compilerOptions: { jsx: 'react-jsx' },
    files: {
      'src/main.tsx': `import { createRoot } from 'react-dom/client'
import MultyverzPlugin from '@multyverz/plugin-sdk'
import { App } from './App'

const root = createRoot(document.getElementById('app')!)
root.render(<p>Waiting for the host...</p>)

async function main() {
  const plugin = await MultyverzPlugin.init()
  const store = await plugin.stores.populate('shared')
  root.render(<App plugin={plugin} store={store} />)
}

void main()
`,
      'src/App.tsx': `import { useEffect, useState } from 'react'
import type { Store, W3Plugin } from '@multyverz/plugin-sdk'

export function App({ plugin, store }: { plugin: W3Plugin; store: Store }) {
  const [count, setCount] = useState(Number(store.get('count') ?? 0))
  const [peerCount, setPeerCount] = useState(0)

  useEffect(() => {
    const showPeople = async () => setPeerCount((await plugin.room.getPeers()).length)
    void showPeople()
    // Everyone in the room shares this store.
    const unsubscribe = store.subscribe('count', (value) => setCount(Number(value ?? 0)))
    plugin.room.on('peerJoined', showPeople)
    plugin.room.on('peerLeft', showPeople)
    return () => {
      unsubscribe()
      plugin.room.off('peerJoined', showPeople)
      plugin.room.off('peerLeft', showPeople)
    }
  }, [plugin, store])

  return (
    <>
      <p>Other people here: {peerCount}</p>
      <button type="button" onClick={() => store.set('count', count + 1)}>
        Clicked {count} times
      </button>
    </>
  )
}
`,
    },
  },
  vue: {
    entry: 'src/main.ts',
    dependencies: { vue: '^3.5.0' },
    devDependencies: { '@vitejs/plugin-vue': '^5.2.0' },
    vitePlugin: { name: 'vue', from: '@vitejs/plugin-vue' },
    files: {
      'src/env.d.ts': `declare module '*.vue' {
  import type { DefineComponent } from 'vue'
  const component: DefineComponent<object, object, unknown>
  export default component
}
`,
      'src/main.ts': `import { createApp } from 'vue'
import MultyverzPlugin from '@multyverz/plugin-sdk'
import App from './App.vue'

const root = document.getElementById('app')!
root.textContent = 'Waiting for the host...'

async function main() {
  const plugin = await MultyverzPlugin.init()
  const store = await plugin.stores.populate('shared')
  createApp(App, { plugin, store }).mount(root)
}

void main()
`,
      'src/App.vue': `<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import type { Store, W3Plugin } from '@multyverz/plugin-sdk'

const { plugin, store } = defineProps<{ plugin: W3Plugin; store: Store }>()
const count = ref(Number(store.get('count') ?? 0))
const peerCount = ref(0)

const showPeople = async () => { peerCount.value = (await plugin.room.getPeers()).length }
let unsubscribe = () => {}

onMounted(() => {
  void showPeople()
  // Everyone in the room shares this store.
  unsubscribe = store.subscribe('count', (value) => { count.value = Number(value ?? 0) })
  plugin.room.on('peerJoined', showPeople)
  plugin.room.on('peerLeft', showPeople)
})
onUnmounted(() => {
  unsubscribe()
  plugin.room.off('peerJoined', showPeople)
  plugin.room.off('peerLeft', showPeople)
})
</script>

<template>
  <p>Other people here: {{ peerCount }}</p>
  <button type="button" @click="store.set('count', count + 1)">Clicked {{ count }} times</button>
</template>
`,
    },
  },
}

const escapeHtml = (text: string) =>
  text.replace(/[&<>"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char]!)

export function templateFiles(
  template: PluginTemplate,
  { title, packageName }: { title: string; packageName: string },
): Record<string, string> {
  const { entry, dependencies, devDependencies, vitePlugin, compilerOptions, files } = TEMPLATES[template]
  const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`
  return {
    ...files,
    'package.json': json({
      name: packageName,
      private: true,
      version: '1.0.0',
      type: 'module',
      scripts: { dev: 'vite', build: 'tsc --noEmit && vite build', preview: 'vite preview' },
      dependencies: { '@multyverz/plugin-sdk': '^1.0.0', ...dependencies },
      devDependencies: { ...devDependencies, typescript: '^5.4.0', vite: '^6.0.9' },
    }),
    'tsconfig.json': json({
      compilerOptions: {
        target: 'ES2020',
        module: 'ESNext',
        moduleResolution: 'bundler',
        lib: ['ES2020', 'DOM', 'DOM.Iterable'],
        strict: true,
        skipLibCheck: true,
        noEmit: true,
        ...compilerOptions,
      },
      include: ['src'],
    }),
    'vite.config.ts': `import { defineConfig } from 'vite'
${vitePlugin ? `import ${vitePlugin.name} from '${vitePlugin.from}'\n` : ''}
export default defineConfig({${vitePlugin ? `\n  plugins: [${vitePlugin.name}()],` : ''}
  // The registry serves each version from its own folder, so asset paths must be relative.
  base: './',
  build: { assetsDir: '' },
  server: {
    port: 5173,
    strictPort: true,
    // The host shows the plugin in a sandboxed iframe, whose origin is "null".
    cors: { origin: ['null', /^https?:\\/\\/(localhost|127\\.0\\.0\\.1)(:\\d+)?$/] },
  },
})
`,
    'index.html': `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(title)}</title>
  </head>
  <body>
    <div id="app"></div>
    <script type="module" src="/${entry}"></script>
  </body>
</html>
`,
    '.gitignore': 'node_modules\ndist\n',
  }
}
