/** Argument `index` of call number `call` of a jest mock, typed (avoids `any` in specs). */
export function argOf<T = Record<string, unknown>>(
  mock: { mock: { calls: unknown[][] } },
  call = 0,
  index = 0,
): T {
  return mock.mock.calls[call]?.[index] as T;
}
