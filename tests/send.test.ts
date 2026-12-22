import { describe, expect, it } from 'vitest'
import { viaGateway } from '../server/send.ts'

describe('localhost from inside a container', () => {
  const at = (url: string) => viaGateway(url, 'host.docker.internal', '4455')

  it('goes to the computer that runs the container', () => {
    expect(at('http://localhost:19102/a?b=1')).toBe('http://host.docker.internal:19102/a?b=1')
    expect(at('http://127.0.0.1/a')).toBe('http://host.docker.internal/a')
  })
  it('leaves the demo API and other hosts alone', () => {
    expect(at('http://127.0.0.1:4455/demo/health')).toBe('http://127.0.0.1:4455/demo/health')
    expect(at('https://api.example.com/a')).toBe('https://api.example.com/a')
  })
  it('changes nothing outside a container', () => {
    expect(viaGateway('http://localhost:19102/a', '')).toBe('http://localhost:19102/a')
  })
})
