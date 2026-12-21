/**
 * Minimal ambient declaration for the React baseline module this plugin's
 * browser bundle uses to compose its switch field.
 *
 * React is a frozen browser module supplied by the host, not a dependency of
 * this plugin. Declaring just the factory and hooks used here avoids
 * pulling React's full type package into a headless plugin.
 */
export function createElement(
  type: unknown,
  props?: Record<string, unknown> | null,
  ...children: unknown[]
): unknown

export function useRef<T>(initial: T): { current: T }
export function useEffect(effect: () => void | (() => void), dependencies: readonly unknown[]): void
export function useState<T>(initial: T): [T, (next: T) => void]
