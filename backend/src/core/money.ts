/** Tiền dạng chuỗi thập phân (tối đa 2 chữ số lẻ) <-> số nguyên "cent" BigInt. Không dùng số thực. */
export function toCents(s: string | number | null | undefined): bigint {
  if (s === null || s === undefined || s === '') return 0n;
  const str = String(s).trim();
  const neg = str.startsWith('-');
  const [int, frac = ''] = (neg ? str.slice(1) : str).split('.');
  if (!/^\d+$/.test(int) || !/^\d*$/.test(frac)) throw new Error(`Invalid money value ${str}`);
  // làm tròn half-up ở chữ số thứ 3
  let cents = BigInt(int) * 100n + BigInt((frac + '00').slice(0, 2));
  if (frac.length > 2 && Number(frac[2]) >= 5) cents += 1n;
  return neg ? -cents : cents;
}

export function fromCents(v: bigint): string {
  const neg = v < 0n;
  const a = neg ? -v : v;
  return `${neg ? '-' : ''}${a / 100n}.${String(a % 100n).padStart(2, '0')}`;
}
