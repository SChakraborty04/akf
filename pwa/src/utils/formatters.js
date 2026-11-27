/**
 * Formatting utility helpers for currency, numbers, and dates
 */

export function formatCurrency(amount) {
  const num = Number(amount || 0);
  return '₹' + num.toLocaleString('en-IN');
}

export function formatDate(dateStr, locale = 'en') {
  if (!dateStr) return '';
  const date = new Date(dateStr);
  if (isNaN(date.getTime())) return dateStr;

  return date.toLocaleDateString(locale === 'hi' ? 'hi-IN' : 'en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric'
  });
}

/**
 * Formats full SHG address including Address, Tola, Village, Panchayat, Block, District, and State.
 * Deduplicates parts already embedded inside `address` while keeping labeled administrative parts explicit.
 */
export function formatFullShgAddress(groupProfile = {}, t) {
  if (!groupProfile) return '--';
  const translate = typeof t === 'function' ? t : (k) => k;

  const segments = [
    { label: translate('addressLabel'), value: groupProfile.address },
    { label: translate('tolaLabel'), value: groupProfile.tola },
    { label: translate('villageLabel'), value: groupProfile.village },
    { label: translate('panchayatLabel'), value: groupProfile.panchayat },
    { label: translate('blockLabel'), value: groupProfile.block },
    { label: translate('districtLabel'), value: groupProfile.district },
    { label: translate('stateLabel'), value: groupProfile.state },
  ];

  const seen = new Set();
  const formatted = [];

  for (const seg of segments) {
    const clean = typeof seg.value === 'string' ? seg.value.trim() : '';
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    formatted.push(`${seg.label}: ${clean}`);
  }

  return formatted.length > 0 ? formatted.join(', ') : '--';
}
