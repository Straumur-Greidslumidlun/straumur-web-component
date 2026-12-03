import { h } from "preact";
import { usePaymentMethodGroup } from "../../components/payment-method-group/payment-method-group-context";
import { StraumurCheckoutConfiguration } from "../../models/models";
import { SuccessResponse } from "../../services/models";
import { useI18n } from "../../localizations/i18n-context";
import PaymentMethodItem from "../../components/payment-method-item/payment-method-item";
import AdyenActionPay from "../../components/adyen-action-pay/adyen-action-pay";
import AdyenActionInstantCard from "../../components/adyen-action-pay/adyen-action-instant-card";
import AdyenLogo from "../../components/adyen-action-pay/adyen-logo";

interface AlipayComponentProps {
  configuration: StraumurCheckoutConfiguration;
  paymentMethods: SuccessResponse;
}

/** Alipay: our pay button, then Adyen's redirect to Alipay (the return lands on submitDetails). */
function AlipayComponent({ configuration, paymentMethods }: AlipayComponentProps): h.JSX.Element | null {
  const { i18n } = useI18n();
  const { activePaymentMethod, setActivePaymentMethod, isObscuredByThreeDS, isSolePaymentMethod, hasAlipay } =
    usePaymentMethodGroup();

  if (!hasAlipay || isObscuredByThreeDS("alipay")) {
    return null;
  }

  const logo = <AdyenLogo name="alipay" environment={configuration.environment} />;
  const title = i18n.t("alipay.title");
  const payBody = (
    <AdyenActionPay
      method="alipay"
      adyenType="alipay"
      buttonLabel={i18n.t("alipay.payButton")}
      configuration={configuration}
      paymentMethods={paymentMethods}
    />
  );

  // One-click card instead of a radio row: when the merchant lists Alipay in instantPayments, or when it is
  // the only payment method and there is nothing to choose between (as Kortalán does).
  const isInstant = configuration.instantPayments?.some((x) => x === "alipay") ?? false;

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
      isActive={activePaymentMethod === "alipay"}
      isSole={isSolePaymentMethod}
      logger={configuration.logger}
      paymentMethod="alipay"
      onChange={() => setActivePaymentMethod("alipay")}
    >
      {payBody}
    </PaymentMethodItem>
  );
}

export default AlipayComponent;
