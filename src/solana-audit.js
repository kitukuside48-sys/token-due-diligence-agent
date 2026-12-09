// Solana mint authority audit via plain JSON-RPC (zero dependencies).
// Parses getAccountInfo jsonParsed output: SPL vs Token-2022 program,
// mint/freeze authorities, and Token-2022 extensions that change the risk
// picture (transfer fee, permanent delegate, default frozen state).
// Pure parser + injectable RPC so it is unit-testable offline.
import { sourceRef } from './evidence.js';

export const SPL_TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';

function transferFeeBps(info) {
  const exts = Array.isArray(info.extensions) ? info.extensions : [];
  const fee = exts.find(e => e?.extension === 'transferFeeConfig')?.state;
  if (!fee) return 0;
  const bps = fee.newerTransferFee?.transferFeeBasisPoints
    ?? fee.olderTransferFee?.transferFeeBasisPoints ?? 0;
  return Number.isFinite(Number(bps)) ? Number(bps) : 0;
}

// value = result.value from getAccountInfo. Returns null for non-mints.
export function parseMintAccount(value, mint, fetchedAt = null) {
  const info = value?.data?.parsed?.info;
  if (!info || value.data.parsed.type !== 'mint') return null;
  const owner = value.owner;
  const program = owner === TOKEN_2022_PROGRAM ? 'TOKEN_2022'
    : owner === SPL_TOKEN_PROGRAM ? 'SPL_TOKEN' : 'UNKNOWN';
  const exts = Array.isArray(info.extensions) ? info.extensions : [];
  const feeBps = transferFeeBps(info);
  const permanentDelegate = exts.find(e => e?.extension === 'permanentDelegate')?.state?.delegate || null;
  const defaultState = exts.find(e => e?.extension === 'defaultAccountState')?.state?.accountState || null;

  const flags = [];
  if (info.mintAuthority) flags.push('ACTIVE_MINT_AUTHORITY');
  if (info.freezeAuthority) flags.push('ACTIVE_FREEZE_AUTHORITY');
  if (feeBps > 100) flags.push(`HIGH_TRANSFER_FEE_${feeBps}_BPS`);
  else if (feeBps > 0) flags.push(`TRANSFER_FEE_${feeBps}_BPS`);
  if (permanentDelegate) flags.push('PERMANENT_DELEGATE');
  if (defaultState === 'frozen') flags.push('DEFAULT_ACCOUNT_FROZEN');
  if (program === 'UNKNOWN') flags.push('UNKNOWN_TOKEN_PROGRAM');

  return {
    mint, token_program: program,
    mint_authority: info.mintAuthority ?? null,
    freeze_authority: info.freezeAuthority ?? null,
    decimals: info.decimals ?? null, supply: info.supply ?? null,
    transfer_fee_bps: feeBps, permanent_delegate: permanentDelegate,
    default_account_state: defaultState,
    extensions: exts.map(e => e?.extension).filter(Boolean),
    is_safe_authorities: !flags.some(f => f !== `TRANSFER_FEE_${feeBps}_BPS`),
    flags,
    source: sourceRef('solana_rpc', 'RPC:getAccountInfo', {
      fetched_at_utc: fetchedAt || undefined, mint_address: mint,
      raw_excerpt: { owner, mintAuthority: info.mintAuthority ?? null,
        freezeAuthority: info.freezeAuthority ?? null, decimals: info.decimals ?? null,
        supply: info.supply ?? null, transferFeeBps: feeBps } }),
  };
}

// rpc(method, params) -> result. Returns audit or null (never throws on a
// bad address / RPC hiccup — the report degrades to "unknown").
export async function auditMint(mint, rpc) {
  try {
    const res = await rpc('getAccountInfo', [mint, { encoding: 'jsonParsed' }]);
    return parseMintAccount(res?.value, mint);
  } catch { return null; }
}
