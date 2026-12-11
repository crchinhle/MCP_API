// Kết nối luồng danh tính với Brevo để gửi email chứa liên kết hoặc mã xác minh.
import { BrevoClient } from '@getbrevo/brevo';
import type { EmailDeliveryPort } from '../../operations/application/ports/email-delivery.port.js';
import { BrevoEmailDelivery } from '../../operations/infrastructure/brevo-email-delivery.js';
import type { IdentityTokenDelivery } from '../identity.service.js';

/** Soạn và gửi email nghiệp vụ dùng một lần qua bộ gửi đã cấu hình. */
export class IdentityEmailDelivery implements IdentityTokenDelivery {
  constructor(private readonly email: EmailDeliveryPort) {}

  /** Tạo bộ gửi email danh tính sử dụng client Brevo. */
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

  /** Gửi đường dẫn hoàn tất đăng ký cho email được mời. */
  async sendProviderInvitation(address: string, token: string): Promise<void> {
    await this.email.deliver({
      data: { token }, eventKey: `provider-invitation:${address}`,
      template: 'identity-provider-invitation-v1', to: address,
    });
  }

  /** Gửi dữ liệu xác minh cho yêu cầu thao tác license. */
  async sendLicensingActionVerification(email: string, token: string, action: string): Promise<void> {
    await this.email.deliver({
      data: { action, token },
      eventKey: `licensing-action-verification:${email}:${action}`,
      template: 'licensing-action-verification-v1',
      to: email,
    });
  }

  /** Gửi liên kết kích hoạt tới địa chỉ cần xác minh. */
  async sendEmailVerification(address: string, token: string): Promise<void> {
    await this.email.deliver({
      data: { email: address, token },
      eventKey: `email-verification:${address}`,
      template: 'identity-email-verification-v1',
      to: address,
    });
  }

  /** Gửi liên kết đặt lại mật khẩu tới chủ tài khoản. */
  async sendPasswordReset(address: string, token: string): Promise<void> {
    await this.email.deliver({
      data: { token },
      eventKey: `password-reset:${address}`,
      template: 'identity-password-reset-v1',
      to: address,
    });
  }
}
