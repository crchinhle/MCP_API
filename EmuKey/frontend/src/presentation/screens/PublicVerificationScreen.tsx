/**
 * Màn hình xác minh bản quyền công khai trên Blockchain (tầng presentation).
 * Cho phép tra cứu bằng mã công khai EMU-... hoặc khóa kích hoạt và xem dòng thời gian sự kiện vòng đời.
 */
import {
  CheckCircleFilled,
  CloseCircleFilled,
  DownOutlined,
  ExclamationCircleFilled,
  HistoryOutlined,
  KeyOutlined,
  LaptopOutlined,
  LockOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  SearchOutlined,
  StopOutlined,
  UnlockOutlined,
  UpOutlined,
} from '@ant-design/icons';
import { Alert, Button, Input, type InputRef } from 'antd';
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';

import {
  publicVerificationErrorLabel,
  usePublicLicenseVerification,
} from '../../application/licenses/licenseQueries';
import type {
  PublicLicenseHistoryChangeDto,
  PublicLicenseHistoryEventDto,
  PublicLicenseVerificationDto,
} from '../../infrastructure/api/generated';
import { PublicFooter } from '../components/PublicFooter';
import { SiteHeader } from '../components/SiteHeader';
import {
  CodeValue,
  ErrorState,
  KeyValueList,
  LoadingOverlay,
  LoadingState,
  Section,
  StatusChip,
} from '../components/WorkspacePrimitives';

/**
 * Định dạng chuỗi ngày theo chuẩn dd/MM/yyyy tiếng Việt; trả về dấu gạch ngang nếu rỗng.
 */
function formatDateOnlyVi(value: string | null | undefined): string {
  if (!value) return '—';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toLocaleDateString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

/**
 * Định dạng chuỗi thời gian theo dạng dd/MM/yyyy · HH:mm tiếng Việt.
 */
function formatDateTimeDotVi(value: string | null | undefined): string {
  if (!value) return '—';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  const datePart = parsed.toLocaleDateString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
  const timePart = parsed.toLocaleTimeString('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  return `${datePart} · ${timePart}`;
}

/**
 * Định dạng giá trị thay đổi trong chi tiết sự kiện; tự nhận diện trường ngày giờ ISO để hiển thị dễ đọc.
 */
function formatChangeValue(
  field: string,
  value: string | null | undefined,
): string {
  if (!value) return '—';
  if (
    field === 'expiresAt' ||
    field === 'periodStart' ||
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)
  ) {
    return formatDateTimeDotVi(value);
  }
  return value;
}

/**
 * Ánh xạ loại sự kiện Blockchain sang icon và lớp màu tương ứng trên dòng thời gian.
 */
function eventVisualMeta(eventType: string): {
  icon: React.ReactNode;
  toneClass: string;
} {
  switch (eventType) {
    case 'LICENSE_ISSUED':
      return {
        icon: <KeyOutlined aria-hidden="true" />,
        toneClass: 'pub-verify-node--success',
      };
    case 'LICENSE_RESUMED':
      return {
        icon: <UnlockOutlined aria-hidden="true" />,
        toneClass: 'pub-verify-node--success',
      };
    case 'LICENSE_RENEWED':
      return {
        icon: <ReloadOutlined aria-hidden="true" />,
        toneClass: 'pub-verify-node--info',
      };
    case 'ACTIVE_DEVICE_COUNT_SYNCED':
    case 'DEVICE_ACTIVATED':
    case 'DEVICE_REVOKED':
      return {
        icon: <LaptopOutlined aria-hidden="true" />,
        toneClass: 'pub-verify-node--warning',
      };
    case 'KEY_ROTATED':
      return {
        icon: <KeyOutlined aria-hidden="true" />,
        toneClass: 'pub-verify-node--primary',
      };
    case 'LICENSE_SUSPENDED':
      return {
        icon: <LockOutlined aria-hidden="true" />,
        toneClass: 'pub-verify-node--error',
      };
    case 'LICENSE_REVOKED':
      return {
        icon: <StopOutlined aria-hidden="true" />,
        toneClass: 'pub-verify-node--error',
      };
    default:
      return {
        icon: <KeyOutlined aria-hidden="true" />,
        toneClass: 'pub-verify-node--primary',
      };
  }
}

/**
 * Lấy tiêu đề hiển thị của sự kiện Blockchain, dùng nhãn mặc định theo loại sự kiện nếu API không trả về title.
 */
function getEventTitle(event: PublicLicenseHistoryEventDto): string {
  if (event.title) return event.title;
  switch (event.eventType) {
    case 'LICENSE_ISSUED':
      return 'Kích hoạt bản quyền';
    case 'LICENSE_RENEWED':
      return 'Gia hạn bản quyền';
    case 'ACTIVE_DEVICE_COUNT_SYNCED':
    case 'DEVICE_ACTIVATED':
    case 'DEVICE_REVOKED':
      return 'Cập nhật giới hạn thiết bị';
    case 'KEY_ROTATED':
      return 'Cập nhật phiên bản Key';
    case 'LICENSE_SUSPENDED':
      return 'Tạm khóa bản quyền';
    case 'LICENSE_RESUMED':
      return 'Khôi phục bản quyền';
    case 'LICENSE_REVOKED':
      return 'Thu hồi bản quyền';
    default:
      return 'Sự kiện Blockchain';
  }
}

/**
 * Lấy mô tả ngắn của sự kiện Blockchain, dùng mô tả mặc định theo loại sự kiện nếu API không trả về description.
 */
function getEventDescription(event: PublicLicenseHistoryEventDto): string {
  if (event.description) return event.description;
  switch (event.eventType) {
    case 'LICENSE_ISSUED':
      return 'Bản quyền được kích hoạt lần đầu.';
    case 'LICENSE_RENEWED':
      return 'Thời hạn sử dụng bản quyền đã được gia hạn.';
    case 'ACTIVE_DEVICE_COUNT_SYNCED':
    case 'DEVICE_ACTIVATED':
    case 'DEVICE_REVOKED':
      return 'Số lượng thiết bị được phép sử dụng đã thay đổi.';
    case 'KEY_ROTATED':
      return 'Phiên bản License Key được cập nhật.';
    case 'LICENSE_SUSPENDED':
      return 'Bản quyền tạm thời bị khóa theo yêu cầu.';
    case 'LICENSE_RESUMED':
      return 'Bản quyền đã được mở khóa và khôi phục hoạt động.';
    case 'LICENSE_REVOKED':
      return 'Bản quyền đã bị thu hồi vĩnh viễn trên chuỗi khối.';
    default:
      return 'Giao dịch thay đổi trạng thái đã được ghi nhận trên Blockchain.';
  }
}

/**
 * Dựng sự kiện kích hoạt dự phòng từ dữ liệu tóm tắt khi API chưa có mảng history chi tiết
 * nhưng đã có transactionHash hoặc blockNumber.
 */
function fallbackHistoryFromSummary(
  result: PublicLicenseVerificationDto,
): PublicLicenseHistoryEventDto[] {
  if (result.history && result.history.length > 0) {
    return result.history;
  }
  if (!result.transactionHash && result.blockNumber == null) {
    return [];
  }
  const isConfirmed =
    result.state === 'CHAIN_CONFIRMED' || result.finality === 'CONFIRMED';
  return [
    {
      id: `fallback-${result.licenseId ?? '1'}`,
      eventType: 'LICENSE_ISSUED',
      title: 'Kích hoạt bản quyền',
      description: 'Bản quyền được kích hoạt lần đầu.',
      status: isConfirmed ? 'CONFIRMED' : result.state === 'REORGED' ? 'REORGED' : 'PENDING',
      occurredAt: result.periodStart ?? result.expiresAt ?? new Date().toISOString(),
      blockTimestamp: result.periodStart ?? null,
      transactionHash: result.transactionHash ?? null,
      blockNumber: result.blockNumber ?? null,
      logIndex: 0,
      confirmationCount: result.confirmationCount ?? 0,
      changes: [
        ...(result.productName
          ? [
              {
                field: 'productPlan',
                label: 'Sản phẩm & Gói bản quyền',
                previousValue: null,
                currentValue: result.plan?.name
                  ? `${result.productName} — ${result.plan.name} (v${result.plan.version})`
                  : result.productName,
              },
            ]
          : []),
        ...(result.expiresAt
          ? [
              {
                field: 'expiresAt',
                label: 'Ngày hết hạn',
                previousValue: result.periodStart ?? null,
                currentValue: result.expiresAt,
              },
            ]
          : []),
      ],
    },
  ];
}

/**
 * Màn hình tra cứu và xác minh bản quyền công khai.
 * Tự động gọi API xác minh nếu URL có query param publicLicenseId đúng định dạng EMU-....
 */
export function PublicVerificationScreen() {
  const [params] = useSearchParams();
  const publicId = params.get('publicLicenseId') ?? '';
  const linkedId = /^EMU-[\dA-F]{20}$/i.test(publicId) ? publicId : '';
  const [code, setCode] = useState(linkedId);
  const [emptyHint, setEmptyHint] = useState(false);
  const [expandedEventId, setExpandedEventId] = useState<string | null>(null);
  const inputRef = useRef<InputRef>(null);
  const verification = usePublicLicenseVerification();
  const { mutate: verifyCode } = verification;

  useEffect(() => {
    if (linkedId) {
      setCode(linkedId);
      setEmptyHint(false);
      verifyCode(linkedId);
    }
  }, [linkedId, verifyCode]);

  const result = verification.data;
  const found = result && result.state !== 'NOT_FOUND';

  const historyEvents = result ? fallbackHistoryFromSummary(result) : [];
  // Sắp xếp sự kiện tăng dần theo thời điểm xảy ra; ưu tiên blockNumber, logIndex và commandSequence khi trùng mốc thời gian.
  const sortedEvents = [...historyEvents].sort((a, b) => {
    const timeA = new Date(a.occurredAt).getTime();
    const timeB = new Date(b.occurredAt).getTime();
    if (timeA !== timeB) return timeA - timeB;
    if (a.blockNumber != null && b.blockNumber != null && a.blockNumber !== b.blockNumber) {
      return a.blockNumber - b.blockNumber;
    }
    if (a.logIndex != null && b.logIndex != null && a.logIndex !== b.logIndex) {
      return a.logIndex - b.logIndex;
    }
    if (a.commandSequence != null && b.commandSequence != null) {
      return a.commandSequence - b.commandSequence;
    }
    return 0;
  });

  const issuedAtValue =
    result?.periodStart ??
    sortedEvents.find((item) => item.eventType === 'LICENSE_ISSUED')?.occurredAt ??
    null;

  const isRevoked = result?.status === 'REVOKED';
  const isSuspended = result?.status === 'SUSPENDED';
  const isConfirmed = result?.state === 'CHAIN_CONFIRMED';
  const isExpired = result?.expiresAt
    ? new Date(result.expiresAt).getTime() < Date.now()
    : false;

  const bannerTone = isRevoked
    ? 'error'
    : !isConfirmed || isSuspended || isExpired
      ? 'warning'
      : 'success';

  const handleSubmit = (event?: React.FormEvent) => {
    event?.preventDefault();
    const trimmed = code.trim();
    if (!trimmed) {
      setEmptyHint(true);
      inputRef.current?.focus();
      return;
    }
    if (!verification.isPending) {
      setEmptyHint(false);
      verification.mutate(trimmed);
    }
  };

  return (
    <div className="page-shell pub-page-shell">
      <SiteHeader />
      <main className="pub-container pub-verify-main page-enter" id="main-content" tabIndex={-1}>
        <section aria-labelledby="verify-title" className="pub-verify-search-card">
          <div className="pub-verify-hero-head">
            <span aria-hidden="true" className="pub-verify-hero-icon">
              <SafetyCertificateOutlined />
            </span>
            <h1 className="heading-display" id="verify-title">
              Xác minh Blockchain
            </h1>
            <p className="pub-verify-hero-lead">
              Tra cứu tính hợp lệ và toàn bộ lịch sử vòng đời bản quyền được ghi nhận trên sổ cái
              Blockchain.
            </p>
          </div>

          <form className="pub-verify-form" onSubmit={handleSubmit}>
            <label className="pub-verify-label" htmlFor="verify-code-input">
              Mã xác thực
            </label>
            <div className="pub-verify-input-row">
              <Input
                allowClear
                aria-describedby={emptyHint ? 'verify-code-hint' : undefined}
                aria-label="Mã xác thực"
                autoComplete="off"
                className="pub-verify-input"
                id="verify-code-input"
                placeholder="Nhập mã EMU-... hoặc khóa kích hoạt"
                prefix={<SearchOutlined aria-hidden="true" />}
                ref={inputRef}
                size="large"
                spellCheck={false}
                status={emptyHint ? 'warning' : ''}
                value={code}
                onChange={(event) => {
                  setCode(event.target.value);
                  if (emptyHint) setEmptyHint(false);
                  if (verification.isPending || verification.isError || verification.data) {
                    verification.reset();
                  }
                }}
              />
              <Button
                className="pub-verify-submit"
                disabled={verification.isPending}
                htmlType="submit"
                loading={verification.isPending}
                size="large"
                type="primary"
              >
                Xác minh
              </Button>
            </div>
            {emptyHint ? (
              <p className="pub-verify-hint" id="verify-code-hint" role="status">
                Vui lòng nhập mã bản quyền công khai (EMU-...) hoặc khóa kích hoạt để tra cứu.
              </p>
            ) : null}
            <LoadingOverlay
              active={verification.isPending}
              label="Đang xử lý yêu cầu: Xác minh"
            />
          </form>
        </section>

        <section aria-label="Kết quả xác minh" className="pub-verify-result-zone">
          {verification.isPending ? (
            <LoadingState label="Đang xác minh bản quyền" rows={4} variant="detail" />
          ) : null}

          {!verification.isPending && !result && !verification.error ? (
            <div className="pub-verify-guide" role="status">
              <div className="pub-verify-guide-head">
                <h2 className="heading-display">Kết quả xác minh sẽ hiển thị tại đây</h2>
                <p>
                  Nhập mã License Key ở ô tra cứu phía trên để truy xuất thông tin tổng quan và dòng
                  thời gian sự kiện Blockchain.
                </p>
              </div>
              <ul className="pub-verify-guide-steps">
                <li>
                  <span aria-hidden="true" className="pub-verify-guide-num">1</span>
                  <span>Nhập mã công khai dạng <span className="pub-verify-code-sample">EMU-...</span> hoặc khóa kích hoạt</span>
                </li>
                <li>
                  <span aria-hidden="true" className="pub-verify-guide-num">2</span>
                  <span>Đối chiếu trạng thái hiệu lực và số thiết bị được phép</span>
                </li>
                <li>
                  <span aria-hidden="true" className="pub-verify-guide-num">3</span>
                  <span>Xem dòng thời gian kích hoạt, gia hạn hoặc thu hồi mà không lộ dữ liệu người mua</span>
                </li>
              </ul>
            </div>
          ) : null}

          {verification.error ? (
            <ErrorState
              action={
                <Button
                  onClick={() => {
                    verification.reset();
                    verification.mutate(code.trim());
                  }}
                >
                  Thử lại
                </Button>
              }
              message={publicVerificationErrorLabel(verification.error)}
              title="Không thể kết nối hoặc xác minh dữ liệu Blockchain."
            />
          ) : null}

          {result?.state === 'NOT_FOUND' ? (
            <div className="pub-verify-banner pub-verify-banner--error" role="alert">
              <span aria-hidden="true" className="pub-verify-banner-icon">
                <CloseCircleFilled />
              </span>
              <div className="pub-verify-banner-body">
                <strong className="heading-display">
                  Không tìm thấy License phù hợp với mã xác thực.
                </strong>
                <p>Vui lòng kiểm tra lại mã bản quyền công khai hoặc khóa kích hoạt.</p>
              </div>
            </div>
          ) : null}

          {found ? (
            <div className="pub-verify-found-stack">
              {result.state === 'REORGED' ? (
                <Alert
                  description="Hash block hiện tại khác với dữ liệu đã ghi nhận."
                  showIcon
                  title="Dữ liệu blockchain cần đối soát"
                  type="warning"
                />
              ) : null}

              {result.rpcStatus === 'INDEXED_FALLBACK' ? (
                <Alert
                  description={result.historyNote}
                  showIcon
                  title="Nguồn dữ liệu đã lập chỉ mục"
                  type="info"
                />
              ) : null}

              {/* Thẻ kết quả xác minh (DESIGN.md mục 4) */}
              <article
                aria-labelledby="overview-title"
                className="pub-verify-license-card"
              >
                <div
                  className={`pub-verify-banner pub-verify-banner--${bannerTone}`}
                  role="alert"
                >
                  <span aria-hidden="true" className="pub-verify-banner-icon">
                    {bannerTone === 'error' ? (
                      <CloseCircleFilled />
                    ) : bannerTone === 'warning' ? (
                      <ExclamationCircleFilled />
                    ) : (
                      <CheckCircleFilled />
                    )}
                  </span>
                  <div className="pub-verify-banner-body">
                    <strong className="heading-display">
                      <span>Đã tìm thấy License</span>
                      {!isConfirmed
                        ? ' — Chưa xác nhận tính hợp lệ'
                        : isRevoked
                          ? ' — Bản quyền đã bị thu hồi'
                          : isSuspended
                            ? ' — Bản quyền đang bị tạm khóa'
                            : isExpired
                              ? ' — Bản quyền đã hết hạn'
                              : ' — Đã xác thực trên Blockchain'}
                    </strong>
                    <p>
                      {!isConfirmed
                        ? 'Chưa xác nhận tính hợp lệ: đang chờ xác nhận hoặc đối soát Blockchain. Không sử dụng kết quả này để khẳng định bản quyền có hiệu lực.'
                        : isRevoked
                          ? 'Bản quyền đã bị thu hồi vĩnh viễn trên Blockchain và không còn giá trị sử dụng.'
                          : isSuspended
                            ? 'Bản quyền đang trong trạng thái tạm ngưng hoạt động trên hệ thống.'
                            : isExpired
                              ? 'Thời hạn sử dụng của bản quyền này đã kết thúc.'
                              : `Bản quyền hợp lệ và đã xác thực tính toàn vẹn dữ liệu trên Blockchain.${
                                  result.matchedBy === 'HISTORICAL_ROTATED_KEY'
                                    ? ` Đã tra cứu qua Key cũ (v${result.matchedKeyVersion ?? 1}) — Key này đã được nâng cấp lên v${result.keyVersion ?? 'mới'} trong cùng vòng đời.`
                                    : result.matchedBy === 'CURRENT_KEY'
                                      ? ` Đã đối chiếu khớp với khóa kích hoạt hiện hành (v${result.matchedKeyVersion ?? result.keyVersion ?? 1}).`
                                      : ''
                                }`}
                    </p>
                  </div>
                </div>

                <div className="pub-verify-overview-body">
                  <div className="pub-verify-overview-head">
                    <div>
                      <h2 className="pub-verify-section-kicker" id="overview-title">
                        Tổng quan bản quyền
                      </h2>
                      <h3 className="pub-verify-product-name heading-display">
                        {result.productName ?? '—'}
                      </h3>
                    </div>
                    <StatusChip tone={bannerTone}>
                      {!isConfirmed
                        ? 'Chưa xác nhận tính hợp lệ'
                        : isRevoked
                          ? 'Đã thu hồi'
                          : isSuspended
                            ? 'Tạm khóa'
                            : isExpired
                              ? 'Đã hết hạn'
                              : 'Đang hoạt động'}
                    </StatusChip>
                  </div>

                  <KeyValueList
                    items={[
                      ...(result.licenseId
                        ? [
                            {
                              key: 'licenseId',
                              label: 'Mã bản quyền',
                              value: (
                                <span className="pub-verify-code-wrap">
                                  <span className="sr-only">Mã: </span>
                                  <CodeValue
                                    copyLabel="Sao chép mã bản quyền"
                                    truncate={false}
                                    value={result.licenseId}
                                  />
                                </span>
                              ),
                            },
                          ]
                        : []),
                      {
                        key: 'plan',
                        label: 'Gói bản quyền',
                        value: result.plan?.name
                          ? `${result.plan.name} (v${result.plan.version})`
                          : 'Chưa có thông tin',
                      },
                      {
                        key: 'provider',
                        label: 'Nhà phát hành',
                        value:
                          result.provider?.organizationName ||
                          result.provider?.displayName ||
                          'Chưa có thông tin',
                      },
                      {
                        key: 'issuedAt',
                        label: 'Ngày kích hoạt',
                        value: formatDateOnlyVi(issuedAtValue),
                      },
                      {
                        key: 'expiresAt',
                        label: 'Ngày hết hạn',
                        value: result.expiresAt
                          ? formatDateOnlyVi(result.expiresAt)
                          : 'Chưa có thông tin',
                      },
                      {
                        key: 'devices',
                        label: 'Thiết bị',
                        value:
                          result.fulfillmentMode === 'PROVIDER_HANDOFF'
                            ? `Bên bán quản lý${result.maxActiveDevices != null ? ` · tối đa ${result.maxActiveDevices} thiết bị` : ''}`
                            : result.activeDeviceCount != null
                              ? result.maxActiveDevices != null
                                ? `${result.activeDeviceCount} / ${result.maxActiveDevices} thiết bị`
                                : `${result.activeDeviceCount} thiết bị`
                              : 'Chưa có thông tin',
                      },
                    ]}
                  />

                  {result.historySource === 'ONCHAIN_VERIFIED' && result.state !== 'REORGED' ? (
                    <p className="pub-verify-rpc-note">
                      <SafetyCertificateOutlined aria-hidden="true" />
                      Block gần nhất đã được đối chiếu trực tiếp qua RPC.
                    </p>
                  ) : null}
                </div>
              </article>

              {/* Lịch sử bản quyền */}
              <Section
                actions={<StatusChip tone="neutral">{sortedEvents.length} sự kiện</StatusChip>}
                description="Các thay đổi được ghi nhận trên Blockchain"
                id="history-section"
                title={
                  <span className="pub-verify-history-title" id="history-title">
                    <HistoryOutlined aria-hidden="true" />
                    Lịch sử bản quyền
                  </span>
                }
              >
                {sortedEvents.length === 0 ? (
                  <div className="pub-verify-history-empty" role="status">
                    <HistoryOutlined aria-hidden="true" />
                    <p>
                      Chưa có sự kiện giao dịch nào được ghi nhận trên Blockchain cho License này.
                    </p>
                  </div>
                ) : (
                  <ol
                    aria-label="Dòng thời gian sự kiện Blockchain"
                    className="pub-verify-timeline"
                  >
                    {sortedEvents.map((event, index) => {
                      const visual = eventVisualMeta(event.eventType);
                      const title = getEventTitle(event);
                      const description = getEventDescription(event);
                      const isExpanded = expandedEventId === event.id;
                      const changes: PublicLicenseHistoryChangeDto[] = event.changes ?? [];

                      return (
                        <li
                          className="pub-verify-timeline-item"
                          data-testid="blockchain-timeline-item"
                          key={event.id || `${event.eventType}-${index}`}
                        >
                          <div className="pub-verify-timeline-rail">
                            <span className={`pub-verify-node ${visual.toneClass}`}>
                              {visual.icon}
                            </span>
                            {index < sortedEvents.length - 1 ? (
                              <span aria-hidden="true" className="pub-verify-line" />
                            ) : null}
                          </div>

                          <div
                            className={`pub-verify-event-card${isExpanded ? ' is-expanded' : ''}`}
                          >
                            <button
                              aria-expanded={isExpanded}
                              className="pub-verify-event-trigger"
                              type="button"
                              onClick={() =>
                                setExpandedEventId((prev) =>
                                  prev === event.id ? null : event.id,
                                )
                              }
                            >
                              <div className="pub-verify-event-head">
                                <h3 className="pub-verify-event-title">{title}</h3>
                                <span
                                  aria-hidden="true"
                                  className="pub-verify-event-chevron"
                                >
                                  {isExpanded ? <UpOutlined /> : <DownOutlined />}
                                </span>
                              </div>
                              <time
                                className="pub-verify-event-time"
                                dateTime={event.occurredAt}
                              >
                                {formatDateTimeDotVi(event.occurredAt)}
                              </time>
                              <p className="pub-verify-event-desc">{description}</p>
                            </button>

                            {isExpanded ? (
                              <div className="pub-verify-changes">
                                {changes.length > 0 ? (
                                  changes.map((change) => (
                                    <div
                                      className="pub-verify-change-row"
                                      key={`${event.id}-${change.field}`}
                                    >
                                      <span className="pub-verify-change-label">
                                        {change.label}:
                                      </span>
                                      <span className="pub-verify-change-values">
                                        {change.previousValue ? (
                                          <>
                                            <span className="pub-verify-change-prev">
                                              {formatChangeValue(
                                                change.field,
                                                change.previousValue,
                                              )}
                                            </span>
                                            <span
                                              aria-hidden="true"
                                              className="pub-verify-change-arrow"
                                            >
                                              →
                                            </span>
                                          </>
                                        ) : null}
                                        <strong className="pub-verify-change-curr">
                                          {formatChangeValue(change.field, change.currentValue)}
                                        </strong>
                                      </span>
                                    </div>
                                  ))
                                ) : (
                                  <div className="pub-verify-change-empty">
                                    Không có thay đổi cấu hình bổ sung trong sự kiện này.
                                  </div>
                                )}
                              </div>
                            ) : null}
                          </div>
                        </li>
                      );
                    })}
                  </ol>
                )}
              </Section>
            </div>
          ) : null}
        </section>
      </main>
      <PublicFooter />
    </div>
  );
}
