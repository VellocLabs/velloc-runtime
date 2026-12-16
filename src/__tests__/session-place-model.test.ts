/** The rows of the composer's folder menu before the first message (F-9). */
import { describe, expect, it } from 'vitest'
import { folderPlaces, menuPlaces, withFolder, withoutFolder, type PlaceSources } from '../components/assistant-ui/sessionPlaceModel'

const recent = ['/a', '/b', '/c'].map((path, index) => ({ path, name: path.slice(1), lastUsedAt: 10 - index }))
const environments = [
  { id: 'e1', name: 'dev', cwd: '/a', folders: ['/lib'], lastUsedAt: 9.5 },
  { id: 'e2', name: 'old', cwd: '/z', folders: [], lastUsedAt: 0 },
]
const sources = (chosen: Partial<PlaceSources['chosen']>): PlaceSources => ({
  chosen: { environmentId: null, environmentName: null, folders: ['/a'], ...chosen },
  recent,
  environments,
})
const names = (from: PlaceSources) => menuPlaces(from).places.map(place => `${place.name}${place.chosen ? '✓' : ''}`)

describe('the folder menu before the first message', () => {
  it('shows what is chosen, then the two most recent others of both kinds', () => {
    expect(names(sources({}))).toEqual(['a✓', 'dev', 'b'])
    expect(names(sources({ folders: ['/a', '/b'] }))).toEqual(['a✓', 'b✓', 'dev', 'c'])
  })

  it('shows a chosen environment alone, without its folders', () => {
    expect(names(sources({ environmentId: 'e1', environmentName: 'dev', folders: ['/a', '/lib'] }))).toEqual(['dev✓', 'b', 'c'])
  })

  it('counts chosen folders past the fifth', () => {
    const { places, hidden } = menuPlaces(sources({ folders: ['/1', '/2', '/3', '/4', '/5', '/6', '/7'] }))
    expect(places.filter(place => place.chosen)).toHaveLength(5)
    expect(hidden).toBe(2)
  })

  it('lists every known folder once, and only a recent one can be taken off', () => {
    const rows = folderPlaces(sources({ folders: ['/a', '/lib'] }))
    expect(rows.map(row => row.path)).toEqual(['/a', '/b', '/c', '/lib', '/z'])
    expect(rows.filter(row => row.main).map(row => row.path)).toEqual(['/a'])
    expect(rows.find(row => row.path === '/lib')).toMatchObject({ chosen: true, recent: false })
  })

  it('keeps a folder where it is when it is chosen', () => {
    const paths = (folders: string[]) => folderPlaces(sources({ folders })).map(row => row.path)
    expect(paths(['/a', '/z'])).toEqual(paths(['/a']))
    expect(paths(['/new'])).toEqual([...paths(['/a']), '/new'])
  })

  it('one folder in two spellings is one folder', () => {
    expect(withFolder(['D:\\work\\a'], 'd:/work/a/')).toEqual(['D:\\work\\a'])
    expect(withoutFolder(['D:\\a', 'D:\\b'], 'd:/a')).toEqual(['D:\\b'])
    expect(withoutFolder(['/a'], '/a')).toEqual(['/a'])
  })
})
