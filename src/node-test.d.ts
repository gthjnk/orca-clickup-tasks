declare module 'node:test' {
  export function test(name: string, fn: () => unknown | Promise<unknown>): void
}

declare module 'node:assert/strict' {
  const assert: {
    ok(value: unknown, message?: string): void
    equal(actual: unknown, expected: unknown, message?: string): void
    deepEqual(actual: unknown, expected: unknown, message?: string): void
    rejects(promise: Promise<unknown>, expected?: unknown): Promise<void>
  }
  export default assert
}
