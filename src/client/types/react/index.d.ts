/**
 * Minimal ambient declaration for the React baseline module this plugin's
 * browser bundle uses to compose its switch field.
 *
 * React is a frozen browser module supplied by the host, not a dependency of
 * this plugin. Keeping the declaration to the one factory used here avoids
 * pulling React's full type package into a headless plugin.
 */
export function createElement(
  type: unknown,
  props?: Record<string, unknown> | null,
  ...children: unknown[]
): unknown
