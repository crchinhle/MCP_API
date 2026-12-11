/**
 * Màn hình thanh toán mua bản quyền của khách hàng (tầng presentation).
 * Kết hợp tóm tắt gói giá và `PurchaseFlowModal` để tạo đơn và hoàn tất thanh toán qua SePay.
 */
import {
  CheckCircleOutlined,
  CreditCardOutlined,
  FileTextOutlined,
  ShoppingCartOutlined,
  SlidersOutlined,
} from '@ant-design/icons';
import { Button } from 'antd';
import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';

import { useAuth } from '../../application/auth/authContext';
import { useProduct } from '../../application/catalog/catalogQueries';
import { readCheckoutIntent } from '../../application/orders/checkoutIntent';
import { OrderSummary } from '../components/OrderSummary';
import { PurchaseFlowModal } from '../components/PurchaseFlowModal';
import {
  EmptyState,
  ErrorState,
  FormActions,
  LoadingState,
  PageHeader,
  Section,
} from '../components/WorkspacePrimitives';

/**
 * Điều phối quy trình checkout: khôi phục ý định mua (`checkoutIntent`) hoặc đơn hàng đang dở dang,
 * tải thông tin sản phẩm và mở `PurchaseFlowModal` thực hiện chọn gói, chấp thuận điều khoản và thanh toán SePay.
 * Tác dụng phụ: cập nhật URL query params (`orderId`, `planId`) sau khi đơn hàng được tạo để hỗ trợ tải lại trang.
 */
export function BuyerCheckoutScreen() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { user } = useAuth();
  const intent = readCheckoutIntent(user?.id);
  const productSlug = searchParams.get('product')?.trim() || intent?.productSlug.trim() || '';
  const requestedPlanId = searchParams.get('planId') ?? undefined;
  const requestedOrderId = searchParams.get('orderId') ?? undefined;
  const { data: product, isLoading, isError } = useProduct(productSlug);
  const [open, setOpen] = useState(true);

  if (!productSlug) {
    return (
      <main className="workspace-screen buyer-checkout-screen" id="main-content" tabIndex={-1}>
        <PageHeader
          title="Hoàn tất mua bản quyền"
          description="Chọn sản phẩm và gói bản quyền phù hợp từ danh mục để bắt đầu quy trình thanh toán."
        />
        <Section className="buyer-checkout-empty">
          <EmptyState
            icon={<ShoppingCartOutlined />}
            title="Chưa có sản phẩm nào được chọn để thanh toán"
            description="Hãy duyệt danh mục phần mềm để chọn sản phẩm và cấu hình gói bản quyền. Đơn hàng chỉ được tạo sau khi bạn xác nhận cấu hình."
            action={
              <Button type="primary" href="/buyer/products">
                Quay về danh mục
              </Button>
            }
          />
        </Section>
      </main>
    );
  }

  if (isLoading) {
    return (
      <main className="workspace-screen buyer-checkout-screen" id="main-content" tabIndex={-1}>
        <PageHeader title="Hoàn tất mua bản quyền" />
        <LoadingState variant="detail" label="Đang tải thông tin gói giá" />
      </main>
    );
  }

  if (isError) {
    return (
      <main className="workspace-screen buyer-checkout-screen" id="main-content" tabIndex={-1}>
        <PageHeader title="Hoàn tất mua bản quyền" />
        <ErrorState
          title="Không thể tải gói giá"
          message="Danh mục đang tạm thời không khả dụng."
          action={
            <Button type="primary" href="/buyer/products">
              Quay về danh mục
            </Button>
          }
        />
      </main>
    );
  }

  if (!product) {
    return (
      <main className="workspace-screen buyer-checkout-screen" id="main-content" tabIndex={-1}>
        <PageHeader title="Hoàn tất mua bản quyền" />
        <Section>
          <EmptyState
            icon={<ShoppingCartOutlined />}
            title="Sản phẩm chưa sẵn sàng"
            description="Sản phẩm chưa được công bố hoặc đã thay đổi. Quay lại danh mục để chọn sản phẩm khác."
            action={
              <Button type="primary" href="/buyer/products">
                Quay về danh mục
              </Button>
            }
          />
        </Section>
      </main>
    );
  }

  // Chỉ tái sử dụng đơn hàng đang chờ từ `checkoutIntent` khi khớp đúng sản phẩm và gói (tránh nhầm sang đơn của gói khác).
  const matchingIntent =
    intent?.productSlug === productSlug && (!requestedPlanId || intent.planId === requestedPlanId)
      ? intent
      : undefined;
  // Ưu tiên `orderId` trên URL, fallback về đơn chưa hoàn tất trong `checkoutIntent` để tiếp tục thanh toán SePay thay vì tạo đơn trùng.
  const resumableOrderId = requestedOrderId ?? matchingIntent?.orderId;
  // Chỉ tự chọn gói mặc định khi có param, đang tiếp tục đơn cũ, hoặc sản phẩm chỉ có duy nhất 1 gói.
  const planId =
    requestedPlanId ??
    (resumableOrderId ? matchingIntent?.planId : undefined) ??
    (product.plans.length === 1 ? product.plans[0]?.id : undefined);
  const previewOffer =
    (planId ? product.plans.find((offer) => offer.id === planId) : undefined) ?? product.plans[0];

  return (
    <main className="workspace-screen buyer-checkout-screen" id="main-content" tabIndex={-1}>
      <PageHeader
        breadcrumb={[
          { label: 'Sản phẩm', to: '/buyer/products' },
          { label: product.name, to: `/buyer/products/${encodeURIComponent(productSlug)}` },
          { label: 'Thanh toán' },
        ]}
        title="Hoàn tất mua bản quyền"
        description="Xác nhận cấu hình gói, chấp thuận điều khoản dịch vụ và hoàn tất thanh toán an toàn qua SePay."
        actions={
          <Button href={`/buyer/products/${encodeURIComponent(productSlug)}`}>
            Quay lại sản phẩm
          </Button>
        }
      />

      <div className="buyer-checkout-layout">
        <div className="buyer-checkout-steps">
          <Section
            title="Quy trình mua bản quyền"
            description="Đơn hàng chỉ được tạo sau khi bạn xác nhận cấu hình. Các đơn hiện có vẫn được giữ để tiếp tục."
          >
            <ol className="buyer-checkout-step-list">
              <li className="buyer-checkout-step-item">
                <span className="buyer-checkout-step-icon" aria-hidden="true">
                  <SlidersOutlined />
                </span>
                <div>
                  <h3>1. Chọn gói và tùy chỉnh cấu hình</h3>
                  <p>
                    Chọn gói bản quyền, số lượng thiết bị và thời hạn sử dụng phù hợp với nhu cầu của
                    bạn.
                  </p>
                </div>
              </li>
              <li className="buyer-checkout-step-item">
                <span className="buyer-checkout-step-icon" aria-hidden="true">
                  <FileTextOutlined />
                </span>
                <div>
                  <h3>2. Xem và đồng ý điều khoản dịch vụ</h3>
                  <p>
                    Kiểm tra tóm tắt đơn hàng và xác nhận đúng phiên bản điều khoản gắn với đơn hàng.
                  </p>
                </div>
              </li>
              <li className="buyer-checkout-step-item">
                <span className="buyer-checkout-step-icon" aria-hidden="true">
                  <CreditCardOutlined />
                </span>
                <div>
                  <h3>3. Thanh toán qua SePay và nhận bản quyền</h3>
                  <p>
                    Quét mã VietQR hoặc thanh toán trên cổng SePay. Bản quyền được xác nhận tự động
                    ngay sau khi giao dịch hoàn tất.
                  </p>
                </div>
              </li>
            </ol>

            {!open ? (
              <FormActions>
                <Button href={`/buyer/products/${encodeURIComponent(productSlug)}`}>
                  Quay lại sản phẩm
                </Button>
                <Button type="primary" onClick={() => setOpen(true)}>
                  {resumableOrderId ? 'Tiếp tục đơn hàng' : 'Tiếp tục mua'}
                </Button>
              </FormActions>
            ) : (
              <p className="buyer-checkout-modal-hint">
                <CheckCircleOutlined aria-hidden="true" /> Cửa sổ mua hàng đang mở để bạn hoàn tất
                các bước.
              </p>
            )}
          </Section>
        </div>

        {previewOffer ? (
          <aside className="buyer-checkout-aside">
            <OrderSummary
              sticky
              order={{
                productName: product.name,
                planName: previewOffer.label,
                maxActiveDevices: previewOffer.devices,
                total: previewOffer.priceVnd,
                ...(previewOffer.durationMonths !== undefined
                  ? { durationMonths: previewOffer.durationMonths }
                  : {}),
                ...(previewOffer.entitlements !== undefined
                  ? { entitlements: previewOffer.entitlements }
                  : {}),
                ...(user?.displayName ? { buyerName: user.displayName } : {}),
                ...(user?.email ? { buyerEmail: user.email } : {}),
              }}
            />
          </aside>
        ) : null}
      </div>

      {/* Modal đảm nhận các bước chọn gói, xác nhận điều khoản, khởi tạo thanh toán SePay và theo dõi trạng thái đơn. */}
      <PurchaseFlowModal
        {...(planId ? { initialPlanId: planId } : {})}
        onClose={() => setOpen(false)}
        // Ghi `orderId` và `planId` lên URL bằng `replace: true` để người dùng refresh vẫn quay lại đúng phiên thanh toán SePay.
        onOrderPrepared={(order) =>
          setSearchParams(
            { product: productSlug, planId: order.planId, orderId: order.id },
            { replace: true },
          )
        }
        open={open}
        product={product}
        {...(resumableOrderId ? { resumeOrderId: resumableOrderId } : {})}
      />
    </main>
  );
}
