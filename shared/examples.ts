import type { ExampleBill } from './types.js';

export const EXAMPLES: ExampleBill[] = [
  {
    id: 'repeat-visit', name: 'The repeat charge', subtitle: 'Office visit · duplicate + EOB',
    bill_text: `SYNTHETIC EXAMPLE — NOT A REAL PATIENT
Date | Code | Description | Units | Amount
2026-08-14 | 99213 | Established patient office visit | 1 | $180.00
2026-08-14 | 99213 | Established patient office visit | 1 | $180.00
2026-08-14 | 85025 | Complete blood count with differential | 1 | $65.00
Total charges: $425.00`,
    eob_text: `SYNTHETIC EOB — same claim and date of service
Allowed amount: $240.00
Patient responsibility: $40.00`,
  },
  {
    id: 'lab-panel', name: 'The extra lab test', subtitle: 'Lab panel · possible unbundling',
    bill_text: `SYNTHETIC EXAMPLE — NOT A REAL PATIENT
Date | Code | Description | Units | Amount
2026-08-18 | 80053 | Comprehensive metabolic panel | 1 | $160.00
2026-08-18 | 82947 | Glucose blood test | 1 | $35.00
2026-08-18 | 85025 | Complete blood count with differential | 1 | $55.00
Total charges: $275.00`,
    eob_text: '',
  },
  {
    id: 'odd-quantity', name: 'The unusual quantity', subtitle: 'Messy bill · quantity + description',
    bill_text: `SYNTHETIC EXAMPLE — NOT A REAL PATIENT
Date | Code | Description | Units | Amount
08/21/2026 | 99213 | Established patient office visit | 12 | $2160.00
08/21/2026 | 71046 | Glucose blood test | 1 | $240.00
08/21/2026 | - | Clinic supplies | 1 | $25.00
Total charges: $2425.00`,
    eob_text: '',
  },
];
