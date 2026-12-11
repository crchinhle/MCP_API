/**
 * Màn hình xác thực hợp nhất (tầng presentation): đăng nhập, đăng ký, quên/đặt lại mật khẩu,
 * xác minh email, nhận lời mời nhà cung cấp và xác nhận thao tác bản quyền từ email.
 */
import {
  ArrowLeftOutlined,
  BlockOutlined,
  CreditCardOutlined,
  KeyOutlined,
  MailOutlined,
} from '@ant-design/icons';
import { Alert, Button } from 'antd';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';

import { useAuth } from '../../application/auth/authContext';
import { roleHomePath } from '../../domain/workspace';
import {
  type AuthMode,
  ForgotPasswordForm,
  LoginForm,
  RegisterForm,
  ResetPasswordForm,
} from '../components/AuthForms';
import { Brand } from '../components/Brand';
import { AcceptProviderInvitationForm } from '../components/ProviderOnboardingForm';
import { LoadingOverlay } from '../components/WorkspacePrimitives';

const authCopy: Record<AuthMode, { title: string; subtitle: string }> = {
  'provider-invite': {
    title: 'Thiết lập tài khoản nhà cung cấp',
    subtitle: 'Hoàn tất thông tin đại diện và mật khẩu để kích hoạt tài khoản nhà cung cấp.',
  },
  forgot: {
    title: 'Quên mật khẩu',
    subtitle: 'Nhập email đăng ký để nhận hướng dẫn đặt lại mật khẩu.',
  },
  login: {
    title: 'Đăng nhập',
    subtitle: 'Quản lý đơn hàng, khóa bản quyền và yêu cầu hỗ trợ trong một tài khoản.',
  },
  'licensing-action': {
    title: 'Xác nhận thao tác License',
    subtitle: 'Đăng nhập bằng tài khoản khách hàng để tiếp tục thao tác bản quyền.',
  },
  register: {
    title: 'Đăng ký tài khoản',
    subtitle: 'Tạo tài khoản EmuKey để mua gói phần mềm và quản lý bản quyền tập trung.',
  },
  reset: {
    title: 'Đặt lại mật khẩu',
    subtitle: 'Thiết lập mật khẩu mới đủ mạnh để bảo vệ tài khoản của bạn.',
  },
  verify: {
    title: 'Xác minh email',
    subtitle: 'Hoàn tất bước xác minh địa chỉ email để kích hoạt đầy đủ quyền truy cập.',
  },
};

type AuthLayoutSide = 'form-left' | 'form-right';
type AuthTransition = 'swap-to-right' | 'swap-to-left' | 'fade' | null;

/** Quyết định vị trí cột form trái/phải theo chế độ auth để tạo hiệu ứng chuyển đổi mượt mà. */
function resolveAuthLayoutSide(mode: AuthMode): AuthLayoutSide {
  return mode === 'login' || mode === 'licensing-action' ? 'form-left' : 'form-right';
}

/** Chuẩn hóa query param `mode` sang `AuthMode` hợp lệ, fallback về `login` nếu giá trị lạ. */
function resolveAuthMode(value: string | null): AuthMode {
  return value === 'forgot' ||
    value === 'provider-invite' ||
    value === 'licensing-action' ||
    value === 'register' ||
    value === 'reset' ||
    value === 'verify'
    ? value
    : 'login';
}

/**
 * Điều phối toàn bộ luồng xác thực và điều hướng sau khi đăng nhập theo vai trò/query params.
 * Tác dụng phụ: gọi các API auth (`login`, `register`, `verifyEmail`, `resendVerification`, `logout`) và điều hướng bằng `navigate`.
 */
export function AuthScreen() {
  const {
    forgotPassword,
    login,
    logout,
    register,
    resendVerification,
    resetPassword,
    user,
    verifyEmail,
  } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const mode = resolveAuthMode(searchParams.get('mode'));
  const redirectTarget = searchParams.get('redirect');
  // Chống lỗ hổng Open Redirect: chỉ cho phép điều hướng tới đường dẫn nội bộ bắt đầu bằng một dấu `/` duy nhất.
  const safeRedirect =
    redirectTarget?.startsWith('/') && !redirectTarget.startsWith('//') ? redirectTarget : null;
  const [verification, setVerification] = useState<'failed' | 'pending' | 'verified' | null>(null);
  const [resending, setResending] = useState(false);
  const [resendStatus, setResendStatus] = useState<'sent' | 'failed' | null>(null);
  const verificationToken = searchParams.get('token');
  const verifyEmailParam = searchParams.get('email');

  // Nếu người dùng đã đăng nhập mà truy cập trang login/register, tự động chuyển về trang đích (Customer) hoặc trang chủ theo vai trò.
  useEffect(() => {
    if (user && (mode === 'login' || mode === 'register')) {
      void navigate(
        user.role === 'CUSTOMER' ? safeRedirect ?? '/' : roleHomePath(user.role),
        { replace: true },
      );
    }
  }, [mode, navigate, safeRedirect, user]);

  // Dùng ref theo dõi token đã gửi và trạng thái mount để tránh gọi `verifyEmail` 2 lần (StrictMode) và chặn race condition khi đổi token.
  const mountedRef = useRef(true);
  const verifiedTokenRef = useRef<string | null>(null);
  const activeVerificationTokenRef = useRef<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Tự động kích hoạt xác minh email ngay khi mở liên kết `?mode=verify&token=...`.
  useEffect(() => {
    activeVerificationTokenRef.current = mode === 'verify' ? verificationToken : null;
    if (mode !== 'verify' || !verificationToken) return;
    if (verifiedTokenRef.current === verificationToken) return;
    verifiedTokenRef.current = verificationToken;
    const submittedToken = verificationToken;
    setVerification('pending');
    void verifyEmail(submittedToken)
      .then(() => {
        if (mountedRef.current && activeVerificationTokenRef.current === submittedToken) {
          setVerification('verified');
        }
      })
      .catch(() => {
        if (mountedRef.current && activeVerificationTokenRef.current === submittedToken) {
          setVerification('failed');
        }
      });
  }, [mode, verificationToken, verifyEmail]);

  // Luồng thao tác license từ email: nếu khách hàng đã đăng nhập sẵn thì chuyển thẳng sang trang quản lý kèm `actionToken`.
  useEffect(() => {
    if (mode === 'licensing-action' && verificationToken && user?.role === 'CUSTOMER') {
      void navigate(`/buyer/licenses?actionToken=${encodeURIComponent(verificationToken)}`, {
        replace: true,
      });
    }
  }, [mode, navigate, user?.role, verificationToken]);

  const copy = authCopy[mode];
  const side = resolveAuthLayoutSide(mode);
  const [prevMode, setPrevMode] = useState(mode);
  const [transition, setTransition] = useState<AuthTransition>(null);

  if (prevMode !== mode) {
    const prevSide = resolveAuthLayoutSide(prevMode);
    setPrevMode(mode);
    setTransition(
      prevSide !== side ? (side === 'form-right' ? 'swap-to-right' : 'swap-to-left') : 'fade',
    );
  }

  const previousMode = useRef(mode);
  const titleRef = useRef<HTMLHeadingElement>(null);

  useLayoutEffect(() => {
    if (previousMode.current === mode) return;
    previousMode.current = mode;
    titleRef.current?.focus();
  }, [mode]);

  // Chuyển chế độ auth qua URL search params, giữ lại `redirect` để không mất trang đích sau khi đăng nhập.
  const selectMode = (nextMode: AuthMode) => {
    const next =
      nextMode === 'login' ? new URLSearchParams() : new URLSearchParams({ mode: nextMode });
    if (redirectTarget) next.set('redirect', redirectTarget);
    setSearchParams(next);
  };

  const screenClassName = [
    'pub-auth-screen',
    `pub-auth-screen--${side}`,
    transition ? `pub-auth-screen--${transition}` : null,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <main className={screenClassName} data-mode={mode}>
      <aside aria-labelledby="auth-story-title" className="pub-auth-brand-panel">
        <div className="pub-auth-brand-top">
          <Brand />
        </div>
        <div className="pub-auth-story-body">
          <h2 className="heading-display" id="auth-story-title">
            Quản lý bản quyền phần mềm đa Provider bằng Blockchain
          </h2>
          <p className="pub-auth-story-lead">
            Nền tảng tập trung giúp mua gói, theo dõi thanh toán và đối chiếu tính hợp lệ bản quyền
            minh bạch.
          </p>
          <ul className="pub-auth-benefits">
            <li>
              <span aria-hidden="true" className="pub-auth-benefit-icon">
                <KeyOutlined />
              </span>
              <span>Quản lý bản quyền đã mua</span>
            </li>
            <li>
              <span aria-hidden="true" className="pub-auth-benefit-icon">
                <CreditCardOutlined />
              </span>
              <span>Theo dõi đơn hàng và thanh toán</span>
            </li>
            <li>
              <span aria-hidden="true" className="pub-auth-benefit-icon">
                <BlockOutlined />
              </span>
              <span>Xác minh công khai trên Blockchain</span>
            </li>
          </ul>
        </div>
      </aside>

      <section
        aria-labelledby="auth-title"
        className="pub-auth-form-stage"
        key={mode}
        onAnimationEnd={(event) => {
          if (
            event.target === event.currentTarget &&
            event.animationName.startsWith('pub-auth-form-')
          ) {
            setTransition(null);
          }
        }}
      >
        <div className={`pub-auth-card pub-auth-card--${mode}`}>
          {mode !== 'login' && mode !== 'register' ? (
            <Button
              aria-label="Quay lại đăng nhập"
              className="pub-auth-back"
              icon={<ArrowLeftOutlined aria-hidden="true" />}
              onClick={() => selectMode('login')}
              type="text"
            >
              Quay lại
            </Button>
          ) : null}

          <header className="pub-auth-card-header">
            <h1 className="heading-display" id="auth-title" ref={titleRef} tabIndex={-1}>
              {copy.title}
            </h1>
            <p className="pub-auth-card-subtitle">{copy.subtitle}</p>
          </header>

          {mode === 'provider-invite' ? (
            <AcceptProviderInvitationForm
              onActivated={() => setSearchParams({ mode: 'provider-invite' }, { replace: true })}
              onLogin={async () => {
                await logout();
                selectMode('login');
              }}
              token={verificationToken ?? ''}
            />
          ) : null}

          {mode === 'login' || mode === 'licensing-action' ? (
            <>
              {mode === 'licensing-action' && !verificationToken ? (
                <Alert
                  className="pub-auth-alert"
                  showIcon
                  title="Liên kết xác nhận không hợp lệ."
                  type="error"
                />
              ) : null}
              <LoginForm
                onForgotPassword={() => selectMode('forgot')}
                onLogin={login}
                onSuccess={(loggedInUser) => {
                  // Thứ tự ưu tiên đích đến sau đăng nhập: `safeRedirect` (Customer) -> luồng `licensing-action` -> trang chủ theo vai trò.
                  const destination =
                    safeRedirect && loggedInUser.role === 'CUSTOMER'
                      ? safeRedirect
                      : mode === 'licensing-action' &&
                          loggedInUser.role === 'CUSTOMER' &&
                          verificationToken
                        ? `/buyer/licenses?actionToken=${encodeURIComponent(verificationToken)}`
                        : loggedInUser.role === 'CUSTOMER'
                          ? '/'
                          : roleHomePath(loggedInUser.role);
                  void navigate(destination, { replace: mode === 'licensing-action' });
                }}
                submitLabel={mode === 'licensing-action' ? 'Đăng nhập và tiếp tục' : 'Đăng nhập'}
              />
            </>
          ) : null}

          {mode === 'register' ? (
            <RegisterForm
              onRegister={register}
              onRegistered={(email) => {
                const next = new URLSearchParams({ mode: 'verify', email });
                if (redirectTarget) next.set('redirect', redirectTarget);
                setSearchParams(next);
              }}
            />
          ) : null}

          {mode === 'verify' ? (
            <div className="pub-auth-verify-panel">
              {verification === 'pending' ? (
                <Alert showIcon title="Đang xác minh email..." type="info" />
              ) : null}
              {verification === 'verified' ? (
                <Alert
                  showIcon
                  title="Email đã được xác minh. Bạn có thể đăng nhập."
                  type="success"
                />
              ) : null}
              {verification === 'failed' ? (
                <Alert
                  showIcon
                  title="Liên kết xác minh không hợp lệ hoặc đã hết hạn."
                  type="error"
                />
              ) : null}
              {resendStatus ? (
                <Alert
                  showIcon
                  title={
                    resendStatus === 'sent'
                      ? 'Đã gửi yêu cầu. Vui lòng kiểm tra hộp thư và thư rác.'
                      : 'Chưa gửi được email. Vui lòng thử lại.'
                  }
                  type={resendStatus === 'sent' ? 'success' : 'error'}
                />
              ) : null}

              {verification !== 'verified' ? (
                <div className="pub-auth-verify-guide">
                  <span aria-hidden="true" className="pub-auth-verify-mail-icon">
                    <MailOutlined />
                  </span>
                  <div className="pub-auth-verify-guide-copy">
                    <strong>Kiểm tra hộp thư của bạn</strong>
                    {verifyEmailParam ? (
                      <p>
                        Chúng tôi đã gửi liên kết xác minh tới{' '}
                        <strong className="pub-auth-verify-email">{verifyEmailParam}</strong>. Hãy
                        mở email và nhấn liên kết xác nhận (kiểm tra thêm mục Thư rác nếu chưa
                        thấy).
                      </p>
                    ) : (
                      <p>
                        Mở liên kết xác minh trong email đã được gửi khi bạn đăng ký tài khoản. Nếu
                        cần gửi lại, hãy mở đúng liên kết có địa chỉ email hoặc đăng nhập lại để
                        kiểm tra trạng thái.
                      </p>
                    )}
                  </div>
                </div>
              ) : null}

              <div className="pub-auth-verify-actions">
                {verification === 'verified' ? (
                  <Button block onClick={() => selectMode('login')} size="large" type="primary">
                    Đăng nhập
                  </Button>
                ) : (
                  <>
                    <Button
                      block
                      disabled={!verifyEmailParam || resending}
                      loading={resending}
                      onClick={() => {
                        setResending(true);
                        setResendStatus(null);
                        void resendVerification(verifyEmailParam ?? '')
                          .then(() => setResendStatus('sent'))
                          .catch(() => setResendStatus('failed'))
                          .finally(() => setResending(false));
                      }}
                      size="large"
                      type="primary"
                    >
                      Gửi lại email xác minh
                    </Button>
                    <Button block onClick={() => selectMode('login')} size="large">
                      Về trang đăng nhập
                    </Button>
                    <LoadingOverlay
                      active={resending}
                      label="Đang xử lý yêu cầu: Gửi lại email xác minh"
                    />
                  </>
                )}
              </div>
            </div>
          ) : null}

          {mode === 'forgot' ? <ForgotPasswordForm onForgotPassword={forgotPassword} /> : null}

          {mode === 'reset' ? (
            <ResetPasswordForm
              onRequestNewLink={() => selectMode('forgot')}
              onResetPassword={resetPassword}
              token={verificationToken ?? ''}
            />
          ) : null}

          {mode === 'login' || mode === 'register' ? (
            <div className="pub-auth-switch">
              {mode === 'login' ? (
                <>
                  <span>Bạn chưa có tài khoản?</span>
                  <Button onClick={() => selectMode('register')} type="link">
                    Đăng ký
                  </Button>
                </>
              ) : (
                <>
                  <span>Bạn đã có tài khoản?</span>
                  <Button onClick={() => selectMode('login')} type="link">
                    Đăng nhập
                  </Button>
                </>
              )}
            </div>
          ) : null}
        </div>
      </section>
    </main>
  );
}
