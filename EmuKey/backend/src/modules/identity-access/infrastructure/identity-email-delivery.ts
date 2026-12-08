import { BrevoClient } from '@getbrevo/brevo';
import type { EmailDeliveryPort } from '../../operations/application/ports/email-delivery.port.js';
import { BrevoEmailDelivery } from '../../operations/infrastructure/brevo-email-delivery.js';
import type { IdentityTokenDelivery } from '../identity.service.js';

export class IdentityEmailDelivery implements IdentityTokenDelivery {
  constructor(private readonly email: EmailDeliveryPort) {}

  static forBrevo(apiKey: string, options: ConstructorParameters<typeof BrevoEmailDelivery>[0]): IdentityEmailDelivery {
    const client = new BrevoClient({ apiKey, maxRetries: 0, timeoutInSeconds: 5 });
    return new IdentityEmailDelivery(new BrevoEmailDelivery(options, {
      transactionalEmails: {
        sendTransacEmail: (request) => client.transactionalEmails.sendTransacEmail(request, {
          abortSignal: AbortSignal.timeout(5_000),
        }),
      },
    }));
  }

  async sendProviderInvitation(address: string, token: string): Promise<void> {
    await this.email.deliver({
      data: { token }, eventKey: `provider-invitation:${address}`,
      template: 'identity-provider-invitation-v1', to: address,
    });
  }

  async sendLicensingActionVerification(email: string, token: string, action: string): Promise<void> {
    await this.email.deliver({
      data: { action, token },
      eventKey: `licensing-action-verification:${email}:${action}`,
      template: 'licensing-action-verification-v1',
      to: email,
    });
  }

  async sendEmailVerification(address: string, token: string): Promise<void> {
    await this.email.deliver({
      data: { email: address, token },
      eventKey: `email-verification:${address}`,
      template: 'identity-email-verification-v1',
      to: address,
    });
  }

  async sendPasswordReset(address: string, token: string): Promise<void> {
    await this.email.deliver({
      data: { token },
      eventKey: `password-reset:${address}`,
      template: 'identity-password-reset-v1',
      to: address,
    });
  }
}
