/**
 * Why a call to BNB Chain failed, in words. For an answer that ethers does not know it says only
 * "could not coalesce error". The chain's own words are inside, and they are what helps.
 */
export function whyOf(e) {
  const own = e.code === 'UNKNOWN_ERROR' && (e.error?.message ?? e.info?.error?.message);
  return e.reason || e.revert?.args?.[0] || own || e.shortMessage || e.message;
}
