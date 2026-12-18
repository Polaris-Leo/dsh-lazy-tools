/**
 * Minimal React factory for the page tests.
 *
 * The page composes its switch row with `createElement`, while its primitive
 * components are replaced through the exported seam. Returning the type, props,
 * and children as a plain object lets tests inspect the rendered structure
 * without mounting a React renderer.
 */
export function createElement(type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]): unknown {
  const nextProps: Record<string, unknown> = props === null || props === undefined ? {} : { ...props }
  if (children.length > 0) nextProps['children'] = children.length === 1 ? children[0] : children
  return { type, props: nextProps }
}
