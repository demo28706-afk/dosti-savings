import type { PaymentMethod } from '@prisma/client';

/**
 * Payment provider abstraction layer.
 *
 * IMPORTANT: In v1, Dosti Savings is strictly a savings tracking and confirmation ledger.
 * It does NOT connect to JazzCash or Easypaisa merchant APIs or transfer funds automatically.
 * When official merchant credentials are obtained in the future, implement these adapters
 * without changing the core savings ledger or WhatsApp bot workflows.
 */

export interface PaymentVerificationResult {
  supported: boolean;
  verified: boolean;
  status: 'MANUAL_CONFIRMATION_REQUIRED' | 'VERIFIED' | 'FAILED';
  message: string;
  providerTransactionId?: string;
}

export interface PaymentProviderAdapter {
  readonly method: PaymentMethod;
  readonly supportsLiveApi: boolean;
  verifyTransactionReference(params: {
    reference: string;
    expectedAmountPkr: string;
  }): Promise<PaymentVerificationResult>;
}

export class ManualLedgerProvider implements PaymentProviderAdapter {
  readonly supportsLiveApi = false;

  constructor(readonly method: PaymentMethod) {}

  async verifyTransactionReference(): Promise<PaymentVerificationResult> {
    return {
      supported: false,
      verified: false,
      status: 'MANUAL_CONFIRMATION_REQUIRED',
      message:
        'Live merchant API verification is not enabled. Partner approval is required before confirming this deposit.',
    };
  }
}

export class JazzCashProviderAdapter extends ManualLedgerProvider {
  constructor() {
    super('JAZZCASH');
  }
}

export class EasypaisaProviderAdapter extends ManualLedgerProvider {
  constructor() {
    super('EASYPAISA');
  }
}

export function getPaymentProviderAdapter(method: PaymentMethod): PaymentProviderAdapter {
  switch (method) {
    case 'JAZZCASH':
      return new JazzCashProviderAdapter();
    case 'EASYPAISA':
      return new EasypaisaProviderAdapter();
    case 'OTHER':
      return new ManualLedgerProvider('OTHER');
  }
}

