import { eddnBodyUrl, eddnSystemAddress, eddnSystemUrl } from './eddn-lookup';

describe('eddn-lookup', () => {
  const SOL = 10477373803n;

  it('builds a v2 system URL from the system address', () => {
    expect(eddnSystemUrl(SOL)).toBe('https://edgalaxydata.space/eddn-lookup-v2/systems/10477373803');
  });

  it('keeps full precision for addresses beyond 2^53', () => {
    expect(eddnSystemUrl(36028797018963967n)).toMatch(/\/systems\/36028797018963967$/);
  });

  it('builds a v2 body URL, including body id 0', () => {
    expect(eddnBodyUrl(SOL, 3)).toBe('https://edgalaxydata.space/eddn-lookup-v2/bodies/10477373803/3');
    expect(eddnBodyUrl(SOL, 0)).toBe('https://edgalaxydata.space/eddn-lookup-v2/bodies/10477373803/0');
  });

  it('links to the system when there is no body id', () => {
    expect(eddnBodyUrl(SOL, -1)).toBe(eddnSystemUrl(SOL));
  });

  it('extracts the system address from a body id64', () => {
    expect(eddnSystemAddress((3n << 55n) | SOL)).toBe(SOL);
    expect(eddnSystemAddress(SOL)).toBe(SOL);
  });
});
