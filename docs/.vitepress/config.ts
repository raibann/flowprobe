import { defineConfig } from 'vitepress'

const repo = 'https://github.com/raibann/flowprobe'
const guide = [
  { text: 'Getting started', link: '/guide/getting-started' },
  { text: 'Build a flow', link: '/guide/build-a-flow' },
  { text: 'Import and sync', link: '/guide/import-and-sync' },
  { text: 'Command line', link: '/guide/command-line' },
  { text: 'Docker', link: '/guide/docker' },
  { text: 'Data and security', link: '/guide/data-and-security' },
]

export default defineConfig({
  title: 'Flowprobe',
  description: 'A visual API flow tester that runs on your machine',
  // For a site in a subfolder, such as GitHub Pages: DOCS_BASE=/flowprobe/
  base: process.env.DOCS_BASE || '/',
  cleanUrls: true,
  // The address of the app itself. Other dead links still stop the build.
  ignoreDeadLinks: 'localhostLinks',
  markdown: {
    // Inline code such as `{{name}}` is text to show, not a Vue template.
    config(md) {
      const render = md.renderer.rules.code_inline!
      md.renderer.rules.code_inline = (tokens, i, ...rest) => {
        tokens[i].attrSet('v-pre', '')
        return render(tokens, i, ...rest)
      }
    },
  },
  // The app and the docs share one icon.
  vite: { publicDir: '../public' },
  head: [['link', { rel: 'icon', type: 'image/svg+xml', href: `${process.env.DOCS_BASE || '/'}favicon.svg` }]],
  themeConfig: {
    logo: '/favicon.svg',
    search: { provider: 'local' },
    socialLinks: [{ icon: 'github', link: repo }],
    nav: [
      { text: 'Guide', link: '/guide/getting-started', activeMatch: '^/(guide/|flow-file)' },
      { text: 'Features', link: '/features' },
      { text: 'MCP', link: '/mcp' },
      { text: 'AI agent', link: '/ai-agent' },
      { text: 'Contributing', link: '/contributing' },
    ],
    sidebar: [
      { text: 'Guide', items: guide },
      { text: 'Reference', items: [{ text: 'Features', link: '/features' }, { text: 'Flow file format', link: '/flow-file' }] },
      { text: 'AI', items: [{ text: 'MCP', link: '/mcp' }, { text: 'AI agent (coming soon)', link: '/ai-agent' }] },
      { text: 'Project', items: [{ text: 'Contributing', link: '/contributing' }] },
    ],
    outline: [2, 3],
    footer: { message: 'Released under the MIT License.', copyright: 'Copyright © Raibann' },
  },
})
