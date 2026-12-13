/**
 * Remember the last call: the same arguments (compared with `Object.is`)
 * return the same result without running `fn` again.
 *
 * Derived editor data (cut ranges, filler candidates) is read by several
 * components at once. Each one's `useMemo` would otherwise run the same pass
 * on the same store snapshot; through this they share one result, and one
 * object identity, per snapshot.
 */
export function memoizeLast<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  let lastArgs: A | null = null;
  let lastResult: R;
  return (...args: A): R => {
    if (
      lastArgs &&
      lastArgs.length === args.length &&
      lastArgs.every((a, i) => Object.is(a, args[i]))
    ) {
      return lastResult;
    }
    lastResult = fn(...args);
    lastArgs = args;
    return lastResult;
  };
}
