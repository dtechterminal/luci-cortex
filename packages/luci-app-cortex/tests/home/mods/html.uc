export function striptags(s) { return replace(`${s ?? ''}`, /<[^>]*>/g, ''); };
export function entityencode(s) { return replace(replace(replace(`${s ?? ''}`, /&/g, '&amp;'), /</g, '&lt;'), /"/g, '&#34;'); };
