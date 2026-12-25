/**
 * OpenPath identifies a machine as `<name>--<classroom hash>`. The 12-hex
 * suffix is internal, so it is dropped wherever a name is shown.
 */
export function formatMachineName(hostname: string): string {
  return hostname.replace(/(.)--[0-9a-f]{12}$/, '$1');
}
