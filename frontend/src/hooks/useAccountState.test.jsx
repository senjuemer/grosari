// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { useAccountState } from './useAccountState'

afterEach(cleanup)

it.each([
  { id: 'other', storeId: 'a', storeRole: 'owner' },
  { id: 'owner', storeId: 'b', storeRole: 'owner' },
  { id: 'owner', storeId: 'a', storeRole: 'cashier' },
])('masks prior data and ignores stale setters after a scope/role change', next => {
  const { result, rerender } = renderHook(user => useAccountState([], user), { initialProps: { id: 'owner', storeId: 'a', storeRole: 'owner' } })
  const previousSetter = result.current[1]
  act(() => previousSetter(['private record']))
  expect(result.current[0]).toEqual(['private record'])
  rerender(next)
  expect(result.current[0]).toEqual([])
  act(() => result.current[1](['current record']))
  act(() => previousSetter(['late private response']))
  expect(result.current[0]).toEqual(['current record'])
})
