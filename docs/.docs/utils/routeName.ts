const METHODS = [
  'get',
  'post',
  'put',
  'delete',
  'patch',
  'head',
  'options',
  'query',
  'connect',
  'trace',
]
const FILE_TYPES = /^(xml|json|txt|md|html|css|js|svg|png|ico|csv)$/

export interface RouteName {
  title: string
  detail: string
  ok: boolean
}

const reject = (detail: string): RouteName => ({ title: 'No route', detail, ok: false })

export function describeRoute(input: string): RouteName {
  let path = input
    .trim()
    .replace(/^\/?(\.\/)?(server\/)?/, '')
    .replace(/^\//, '')
  if (!path) {
    return reject('Type a file name.')
  }
  if (!/\.(ts|js|mjs|mts|tsx|jsx)$/.test(path)) {
    return reject('End it with .ts or .js so it can hold a handler.')
  }
  if (/\.(test|spec)\.\w+$|\.d\.ts$/.test(path)) {
    return reject('Test files and type files never become routes.')
  }
  if (!/^(api|routes)\//.test(path)) {
    return reject('Put it in api/ or routes/. Other folders are not scanned for routes.')
  }
  path = path.replace(/\.\w+$/, '').replace(/^routes\//, '')

  const env = path.match(/\.(dev|prod|prerender)$/)?.[1]
  if (env) {
    path = path.slice(0, -env.length - 1)
  }

  let method = 'ANY'
  const suffix = path.match(/\.([a-z]+)$/)?.[1]
  if (suffix && (suffix === 'ws' || METHODS.includes(suffix))) {
    method = suffix.toUpperCase()
    path = path.slice(0, -suffix.length - 1)
  } else if (suffix && !FILE_TYPES.test(suffix)) {
    return reject(`The ending .${suffix} is not a method, an environment or a known file type.`)
  }

  const segments = path.split('/').filter((segment) => !/^\([^)]*\)$/.test(segment))
  if (segments.some((segment) => !segment)) {
    return reject('There is an empty folder name in the path.')
  }
  if (segments.some((segment) => (segment.match(/\[/g) || []).length > 1)) {
    return reject('Use one [param] in each folder or file name.')
  }
  if (segments.at(-1) === 'index') {
    segments.pop()
  }

  const route =
    '/' +
    segments
      .map((segment) =>
        segment
          .replace(/^\[\.\.\.\]$/, '**')
          .replace(/^\[\.\.\.(\w+)\]$/, '**:$1')
          .replace(/\[(\w+)\]/, ':$1')
      )
      .join('/')
  const example = route
    .replace(/\*\*(:\w+)?/, 'a/b/c')
    .replace(/:(\w+)/g, (_, name) => (/id$/i.test(name) ? '42' : 'ada'))

  const answers: Record<string, string> = {
    WS: 'Takes WebSocket upgrades at',
    ANY: 'Answers every method at',
    GET: 'Answers GET and HEAD at',
  }
  return {
    title: `${method} ${route}`,
    detail: `${answers[method] || `Answers ${method} at`} ${example}${env ? `, in the ${env} build only` : ''}.`,
    ok: true,
  }
}
