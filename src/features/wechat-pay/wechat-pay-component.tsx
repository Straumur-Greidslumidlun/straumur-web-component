import { h } from "preact";
import { usePaymentMethodGroup } from "../../components/payment-method-group/payment-method-group-context";
import { StraumurCheckoutConfiguration } from "../../models/models";
import { SuccessResponse } from "../../services/models";
import { useI18n } from "../../localizations/i18n-context";
import PaymentMethodItem from "../../components/payment-method-item/payment-method-item";
import AdyenActionPay, { AdyenActionType } from "../../components/adyen-action-pay/adyen-action-pay";
import AdyenActionInstantCard from "../../components/adyen-action-pay/adyen-action-instant-card";
import AdyenLogo from "../../components/adyen-action-pay/adyen-logo";

interface WeChatPayComponentProps {
  configuration: StraumurCheckoutConfiguration;
  paymentMethods: SuccessResponse;
}

const MOBILE_USER_AGENT = /Android|iPhone|iPad|iPod|Mobile/i;

/**
 * Which WeChat Pay variant to submit: the redirect (wechatpayWeb) on desktop, the in-place QR code
 * (wechatpayQR) on mobile. Falls back to whichever variant the merchant actually has.
 */
export function resolveWeChatPayType(
  availableTypes: readonly string[],
  userAgent: string = typeof navigator === "undefined" ? "" : navigator.userAgent
): AdyenActionType {
  const hasQr = availableTypes.includes("wechatpayQR");
  const hasWeb = availableTypes.includes("wechatpayWeb");
  const isMobile = MOBILE_USER_AGENT.test(userAgent);

  if (hasQr && (isMobile || !hasWeb)) {
    return "wechatpayQR";
  }

  return hasWeb ? "wechatpayWeb" : "wechatpayQR";
}

/** WeChat Pay: Adyen's redirect on desktop, its in-place QR code on mobile. */
function WeChatPayComponent({ configuration, paymentMethods }: WeChatPayComponentProps): h.JSX.Element | null {
  const { i18n } = useI18n();
  const { activePaymentMethod, setActivePaymentMethod, isObscuredByThreeDS, isSolePaymentMethod, hasWeChatPay } =
    usePaymentMethodGroup();

  if (!hasWeChatPay || isObscuredByThreeDS("wechatpay")) {
    return null;
  }

  const types = (paymentMethods.paymentMethods.paymentMethods ?? []).map((x) => x.type);

  const logo = <AdyenLogo name="wechatpay" environment={configuration.environment} />;
  const title = i18n.t("wechatPay.title");
  const payBody = (
    <AdyenActionPay
      method="wechatpay"
      adyenType={resolveWeChatPayType(types)}
      buttonLabel={i18n.t("wechatPay.payButton")}
      configuration={configuration}
      paymentMethods={paymentMethods}
    />
  );

  // One-click card instead of a radio row: when the merchant lists WeChat Pay in instantPayments, or when it
  // is the only payment method and there is nothing to choose between (as Kortalán does). The QR code then
  // shows inside the card.
  const isInstant = configuration.instantPayments?.some((x) => x === "wechatpay") ?? false;

  if (isInstant || isSolePaymentMethod) {
    return (
      <AdyenActionInstantCard logo={logo} title={title}>
        {payBody}
      </AdyenActionInstantCard>
    );
  }

  return (
    <PaymentMethodItem
      icon={logo}
      title={title}
      isActive={activePaymentMethod === "wechatpay"}
      isSole={isSolePaymentMethod}
      logger={configuration.logger}
      paymentMethod="wechatpay"
      onChange={() => setActivePaymentMethod("wechatpay")}
    >
      {payBody}
    </PaymentMethodItem>
  );
}

export default WeChatPayComponent;
