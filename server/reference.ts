// A deliberately small educational seed, not a complete or payer-specific edit table.
export const BUNDLED_CODES: Record<string, string[]> = {
  '80053': ['82947', '82310', '82565', '84132', '84295', '84520'],
  '80048': ['82947', '82310', '82565', '84132', '84295', '84520'],
  '85025': ['85027'],
};

export const REFERENCE_WARNING = 'Bundling and code descriptions use a small illustrative reference, not current payer rules. Modifiers, repeat testing, separate specimens and clinical circumstances may justify separate charges.';

export const CODE_HINTS: Record<string, { name: string; matches: RegExp; conflicts: RegExp }> = {
  '99213': { name: 'established-patient office visit', matches: /visit|office|evaluation|established/i, conflicts: /glucose|x.?ray|blood count|metabolic/i },
  '99214': { name: 'established-patient office visit', matches: /visit|office|evaluation|established/i, conflicts: /glucose|x.?ray|blood count|metabolic/i },
  '71046': { name: 'chest imaging, two views', matches: /chest|thorax|radiograph|x.?ray/i, conflicts: /glucose|blood count|metabolic|office visit/i },
  '82947': { name: 'blood glucose test', matches: /glucose|blood sugar/i, conflicts: /chest|x.?ray|office visit/i },
  '85025': { name: 'complete blood count with differential', matches: /blood count|cbc|differential/i, conflicts: /chest|x.?ray|office visit|glucose/i },
  '85027': { name: 'complete blood count', matches: /blood count|cbc/i, conflicts: /chest|x.?ray|office visit|glucose/i },
  '80053': { name: 'comprehensive metabolic panel', matches: /metabolic|comprehensive|cmp/i, conflicts: /chest|x.?ray|office visit/i },
  '80048': { name: 'basic metabolic panel', matches: /metabolic|basic|bmp/i, conflicts: /chest|x.?ray|office visit/i },
};

export const baseCode = (code: string | null): string | null => code?.match(/^(\d{5}|[A-Z]\d{4})/i)?.[0]?.toUpperCase() ?? null;
export const hasModifier = (code: string | null): boolean => Boolean(code && baseCode(code) !== code.toUpperCase());
