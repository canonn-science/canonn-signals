/** Links into the EDGalaxyData EDDN lookup (v2 API), which serves the indexed journal data as JSON. */
const EDDN_LOOKUP_BASE = 'https://edgalaxydata.space/eddn-lookup-v2';

/** A body id64 is its system address with the body id packed into the bits above this mask. */
const SYSTEM_ADDRESS_MASK = (1n << 55n) - 1n;

/** The system address of a system or body id64 (a system address is returned unchanged). */
export function eddnSystemAddress(id64: bigint | number): bigint {
  return BigInt(id64) & SYSTEM_ADDRESS_MASK;
}

export function eddnSystemUrl(systemAddress: bigint | number): string {
  return `${EDDN_LOOKUP_BASE}/systems/${systemAddress}`;
}

/** Falls back to the system lookup when there is no usable body id. */
export function eddnBodyUrl(systemAddress: bigint | number, bodyId: number): string {
  return bodyId >= 0
    ? `${EDDN_LOOKUP_BASE}/bodies/${systemAddress}/${bodyId}`
    : eddnSystemUrl(systemAddress);
}
