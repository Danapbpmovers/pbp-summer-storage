// Next.js hides the message of any error a server action throws in production ("An error occurred…").
// Crew actions throw CrewError for messages meant for the crew; guard() turns those into a returned
// { failed } value, and unwrap() on the client throws them again as ordinary errors with the message intact.

export class CrewError extends Error {}

export interface Failed { failed: string }

export async function guard<T>(fn: () => Promise<T>): Promise<T | Failed> {
  try {
    return await fn()
  } catch (e) {
    if (e instanceof CrewError) return { failed: e.message }
    throw e
  }
}

export function unwrap<T>(r: T | Failed): T {
  if (r && typeof r === 'object' && 'failed' in r) throw new Error((r as Failed).failed)
  return r as T
}
