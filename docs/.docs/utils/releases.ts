import type { SceneName } from './scenes'

export interface Entry {
  kind: 'post' | 'v3' | 'v2'
  scene: SceneName
  color: string
  date: string
  title: string
  description: string
  to: string
}

const tag = (version: string) => `https://github.com/nitrojs/nitro/releases/tag/${version}`

export const releases: Entry[] = [
  {
    kind: 'v3',
    scene: 'access',
    color: '#5b3fb5',
    date: '2026-12-21',
    title: 'The dev server asks who is there',
    description: 'Access control for nitro dev, support for Rollup 5 and a mode flag.',
    to: tag('v3.0.261221-rc'),
  },
  {
    kind: 'v3',
    scene: 'fast',
    color: '#0b6b5f',
    date: '2026-12-11',
    title: 'Up to 28% more requests per second',
    description:
      'Faster API routes, WebSocket files beside HTTP routes and 74 fixes from 36 contributors.',
    to: tag('v3.0.261211-rc'),
  },
  {
    kind: 'v3',
    scene: 'builders',
    color: '#0b5c99',
    date: '2026-11-03',
    title: 'Three more ways to build',
    description:
      'Bun, Rspack and Rsbuild join as experimental builders and work with every preset.',
    to: tag('v3.0.261103-rc'),
  },
  {
    kind: 'v2',
    scene: 'security',
    color: '#b9431b',
    date: '2026-11-02',
    title: 'Three security fixes for version 2',
    description: 'For cached handlers, proxies and redirects. Upgrade if you use Nuxt 3 or 4.',
    to: tag('v2.13.6'),
  },
  {
    kind: 'v3',
    scene: 'cors',
    color: '#0b6b5f',
    date: '2026-11-02',
    title: 'CORS headers for public folders',
    description: 'Static CORS headers for asset folders, and no surprise installs in CI.',
    to: tag('v3.0.261102-rc'),
  },
  {
    kind: 'v2',
    scene: 'amplify',
    color: '#0b5c99',
    date: '2026-10-19',
    title: 'Node.js 22 and 24 on AWS Amplify',
    description: 'Newer runtimes for Amplify, and Node.js 24 on Vercel for version 2.',
    to: tag('v2.13.5'),
  },
  {
    kind: 'v3',
    scene: 'rules',
    color: '#3a4254',
    date: '2026-09-03',
    title: 'Safer routing, clearer tracing',
    description: 'A new route rules engine, a cors rule and hardening across the server.',
    to: tag('v3.0.260903-beta'),
  },
  {
    kind: 'v3',
    scene: 'trace',
    color: '#5b3fb5',
    date: '2026-04-15',
    title: 'Follow one request through',
    description: 'Experimental tracing channels show what each request did.',
    to: tag('v3.0.260415-beta'),
  },
]

// Posts come from `docs/9.blog`; this only picks the drawing beside each one.
export const postScenes: Record<string, SceneName> = {
  '/blog/v3-rc': 'rc',
  '/blog/v3-beta': 'beta',
}
