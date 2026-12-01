import { LoadingOverlay } from '../components/WorkspacePrimitives';
import { ArrowLeftOutlined, BlockOutlined, CreditCardOutlined, KeyOutlined } from '@ant-design/icons';
import { Alert, Button } from 'antd';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';

import { useAuth } from '../../application/auth/authContext';
import { roleHomePath } from '../../domain/workspace';
import { Brand } from '../components/Brand';
import {
  type AuthMode,
  ForgotPasswordForm,
  LoginForm,
  RegisterForm,
  ResetPasswordForm,
} from '../components/AuthForms';
import { AcceptProviderInvitationForm } from '../components/ProviderOnboardingForm';

const authCopy: Record<AuthMode, { title: string }> = {
  'provider-invite': {
    title: 'Thiết lập tài khoản nhà cung cấp',
  },
  forgot: {
    title: 'Quên mật khẩu',
  },
  login: {
    title: 'Đăng nhập',
  },
  'licensing-action': {
    title: 'Xác nhận thao tác License',
  },
  register: {
    title: 'Đăng ký tài khoản',
  },
  reset: {
    title: 'Đặt lại mật khẩu',
  },
  verify: {
    title: 'Xác minh email',
  },
};

function resolveAuthMode(value: string | null): AuthMode {
  return value === 'forgot' || value === 'provider-invite' || value === 'licensing-action' || value === 'register' || value === 'reset' || value === 'verify' ? value : 'login';
}

export function AuthScreen() {
  const { forgotPassword, login, logout, register, resendVerification, resetPassword, user, verifyEmail } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const mode = resolveAuthMode(searchParams.get('mode'));
  const redirectTarget = searchParams.get('redirect');
  const safeRedirect = redirectTarget?.startsWith('/') && !redirectTarget.startsWith('//') ? redirectTarget : null;
  const [verification, setVerification] = useState<'failed' | 'pending' | 'verified' | null>(null);
  const [resending, setResending] = useState(false);
  const [resendStatus, setResendStatus] = useState<'sent' | 'failed' | null>(null);
  const verificationToken = searchParams.get('token');
  useEffect(() => {
    if (user && (mode === 'login' || mode === 'register')) {
      void navigate(user.role === 'CUSTOMER' ? safeRedirect ?? '/' : roleHomePath(user.role), { replace: true });
    }
  }, [mode, navigate, safeRedirect, user]);
  useEffect(() => {
    if (mode !== 'verify' || !verificationToken || verification) return;
    setVerification('pending');
    void verifyEmail(verificationToken)
      .then(() => setVerification('verified'))
      .catch(() => setVerification('failed'));
  }, [mode, verification, verificationToken, verifyEmail]);
  useEffect(() => {
    if (mode === 'licensing-action' && verificationToken && user?.role === 'CUSTOMER') {
      void navigate(`/buyer/licenses?actionToken=${encodeURIComponent(verificationToken)}`, { replace: true });
    }
  }, [mode, navigate, user?.role, verificationToken]);
  const copy = authCopy[mode];
  const [switchTarget, setSwitchTarget] = useState<AuthMode | null>(null);
  const previousMode = useRef(mode);
  const areaRef = useRef<HTMLElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    if (previousMode.current === mode) return;
    previousMode.current = mode;
    const reveal = areaRef.current?.getAnimations?.().find(
      (animation) => 'animationName' in animation && animation.animationName === 'auth-form-reveal',
    );
    if (!reveal) {
      titleRef.current?.focus();
      if (switchTarget === mode) setSwitchTarget(null);
      return;
    }

    let active = true;
    const finishSwitch = () => {
      if (!active) return;
      setSwitchTarget(null);
      if (document.activeElement === document.body) titleRef.current?.focus();
    };
    void reveal.finished.then(finishSwitch, finishSwitch);
    return () => { active = false; };
  }, [mode, switchTarget]);

  const selectMode = (nextMode: AuthMode) => {
    const switchingForms = (mode === 'login' && nextMode === 'register') ||
      (mode === 'register' && nextMode === 'login');
    setSwitchTarget(switchingForms ? nextMode : null);
    const next = nextMode === 'login' ? new URLSearchParams() : new URLSearchParams({ mode: nextMode });
    if (redirectTarget) next.set('redirect', redirectTarget);
    setSearchParams(next);
  };

  return (
    <main className="auth-screen" data-register={mode === 'register'} data-switching={switchTarget === mode}>
      <section key={mode} aria-labelledby="auth-title" className="auth-area" ref={areaRef}>
        <div className="auth-brand"><Brand /></div>
        <div className={`auth-card auth-card--${mode}`}>
          {mode !== 'login' && mode !== 'register' ? (
            <Button
              aria-label="Quay lại đăng nhập"
              className="auth-back"
              icon={<ArrowLeftOutlined aria-hidden="true" />}
              onClick={() => selectMode('login')}
              type="text"
            >
              Quay lại
            </Button>
          ) : null}
          <h1 id="auth-title" ref={titleRef} tabIndex={-1}>{copy.title}</h1>
          {mode === 'provider-invite' ? <AcceptProviderInvitationForm token={verificationToken ?? ''} onLogin={async () => { await logout(); selectMode('login'); }} onActivated={() => setSearchParams({ mode: 'provider-invite' }, { replace: true })} /> : null}
          {mode === 'login' || mode === 'register' ? (
            <div className="auth-switch">
              {mode === 'login' ? (
                <>
                  <span>Bạn chưa có tài khoản?</span>
                  <Button onClick={() => selectMode('register')} type="link">Đăng ký</Button>
                </>
              ) : (
                <>
                  <span>Bạn đã có tài khoản?</span>
                  <Button onClick={() => selectMode('login')} type="link">Đăng nhập</Button>
                </>
              )}
            </div>
          ) : null}
          {mode === 'login' || mode === 'licensing-action' ? (
            <>
              {mode === 'licensing-action' && !verificationToken ? (
                <Alert showIcon title="Liên kết xác nhận không hợp lệ." type="error" />
              ) : null}
              <LoginForm
                onForgotPassword={() => selectMode('forgot')}
                onLogin={login}
                onSuccess={(user) => {
                  const destination = safeRedirect && user.role === 'CUSTOMER'
                    ? safeRedirect
                    : mode === 'licensing-action' && user.role === 'CUSTOMER' && verificationToken
                    ? `/buyer/licenses?actionToken=${encodeURIComponent(verificationToken)}`
                    : user.role === 'CUSTOMER' ? '/' : roleHomePath(user.role);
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
            <>
              {verification === 'pending' ? <Alert showIcon title="Đang xác minh email..." type="info" /> : null}
              {verification === 'verified' ? <Alert showIcon title="Email đã được xác minh. Bạn có thể đăng nhập." type="success" /> : null}
              {verification === 'failed' ? <Alert showIcon title="Liên kết xác minh không hợp lệ hoặc đã hết hạn." type="error" /> : null}
              {resendStatus ? <Alert showIcon type={resendStatus === 'sent' ? 'success' : 'error'} title={resendStatus === 'sent' ? 'Đã gửi yêu cầu. Vui lòng kiểm tra hộp thư và thư rác.' : 'Chưa gửi được email. Vui lòng thử lại.'} /> : null}
              {verification === 'verified' ? (
                <Button block onClick={() => selectMode('login')} type="primary">Đăng nhập</Button>
              ) : (
                <><Button block disabled={(!searchParams.get('email')) || (resending)}  onClick={() => { setResending(true); setResendStatus(null); void resendVerification(searchParams.get('email') ?? '').then(() => setResendStatus('sent')).catch(() => setResendStatus('failed')).finally(() => setResending(false)); }} type="primary">Gửi lại email xác minh</Button><LoadingOverlay active={resending} label="Đang xử lý yêu cầu: Gửi lại email xác minh" /></>
              )}
            </>
          ) : null}
          {mode === 'forgot' ? (
            <ForgotPasswordForm onForgotPassword={forgotPassword} />
          ) : null}
          {mode === 'reset' ? (
            <ResetPasswordForm
              onRequestNewLink={() => selectMode('forgot')}
              onResetPassword={resetPassword}
              token={verificationToken ?? ''}
            />
          ) : null}
        </div>
      </section>
      <section aria-labelledby="auth-story-title" className="auth-story">
        <div className="auth-story-copy">
          <h2 id="auth-story-title">Quản lý bản quyền phần mềm đa Provider bằng Blockchain</h2>
          <ul className="auth-benefits">
            <li><KeyOutlined aria-hidden="true" />Quản lý bản quyền đã mua</li>
            <li><CreditCardOutlined aria-hidden="true" />Theo dõi đơn hàng và thanh toán</li>
            <li><BlockOutlined aria-hidden="true" />Xác minh công khai trên Blockchain</li>
          </ul>
        </div>
      </section>
    </main>
  );
}
